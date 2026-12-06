import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from threading import Lock

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.cloud_config import CLOUD_NAMES, CloudProviderSettings, CloudSettings
from app.core.config import Settings
from app.main import create_app
from app.providers.cloud import MAX_EVENT_BYTES, MAX_RESPONSE_BYTES, CloudError
from app.schemas.chat import ChatRequest
from app.services.approvals import ApprovalScope
from app.services.usage_limits import CloudQuota, CloudQuotaExceeded

AUTH = {"Authorization": "Bearer test-service-token"}
KEY = "test-credential"
MODEL = "example-test-model"


def model_for(provider):
    return f"example/{MODEL}" if provider in {"huggingface", "openrouter"} else MODEL


BODY = {
    "messages": [
        {"role": "user", "content": "First message"},
        {"role": "assistant", "content": "Prior answer"},
        {"role": "user", "content": "Last message"},
    ],
    "model": MODEL,
    "options": {"max_tokens": 37},
    "approval_reference": "test-grant",
}
URLS = {
    "gemini": "https://generativelanguage.googleapis.com/v1beta/models/" + MODEL,
    "groq": "https://api.groq.com/openai/v1/chat/completions",
    "huggingface": "https://router.huggingface.co/v1/chat/completions",
    "claude": "https://api.anthropic.com/v1/messages",
    "openai": "https://api.openai.com/v1/responses",
    "openrouter": "https://openrouter.ai/api/v1/chat/completions",
}


@dataclass
class Grant:
    identifier: str
    user: str
    scope: ApprovalScope
    issued: datetime
    expires: datetime
    used: bool = False


class TestGrantVerifier:
    __test__ = False

    def __init__(self) -> None:
        self.grant: Grant | None = None
        self.lock = Lock()
        self.authenticated_user = "trusted-test-identity"

    async def verify_and_consume(self, reference: str, scope: ApprovalScope) -> bool:
        await asyncio.sleep(0)
        with self.lock:
            grant = self.grant
            now = datetime.now(UTC)
            if (
                grant is None
                or grant.used
                or reference != grant.identifier
                or grant.user != self.authenticated_user
                or scope != grant.scope
                or not grant.issued <= now < grant.expires
            ):
                return False
            grant.used = True
            return True


def issue(client, verifier, body, *, stream=False):
    engine = client.app.state.conversation
    provider, generation = engine.resolve(ChatRequest.model_validate(body))
    outbound = provider.prepare(generation, stream=stream)
    now = datetime.now(UTC)
    verifier.grant = Grant(
        "test-grant",
        verifier.authenticated_user,
        ApprovalScope(
            provider.name,
            generation.model,
            outbound.url,
            outbound.digest,
            generation.max_tokens,
            engine.cloud.cloud_max_input_bytes,
            engine.cloud.cloud_request_timeout_seconds,
            frozenset({"system_instructions", "user_message", "conversation_history"}),
        ),
        now - timedelta(seconds=1),
        now + timedelta(seconds=10),
    )


def unexpected(request):
    pytest.fail(f"Unexpected network traffic to {request.url.host}")


@pytest.fixture
def setup(monkeypatch):
    # Completely isolate settings and transports, including from a local .env.
    for name in CLOUD_NAMES:
        for field, value in {
            "ENABLED": "true",
            "API_KEY": KEY,
            "DEFAULT_MODEL": "",
            "MODEL_ALLOWLIST": json.dumps([model_for(name)]),
            "DOWNSTREAM_PROVIDER": "test-provider",
        }.items():
            monkeypatch.setenv(f"SHADOW_AI_{name.upper()}_{field}", value)
    for field, value in {
        "CLOUD_ENABLED": "true",
        "PRIVACY_MODE": "false",
        "ROUTING_POLICY": "local_first_approval",
        "CLOUD_MAX_REQUESTS_PER_MINUTE": "5",
        "CLOUD_MAX_REQUESTS_PER_DAY": "50",
        "CLOUD_MAX_OUTPUT_TOKENS": "512",
        "CLOUD_MAX_INPUT_BYTES": "20480",
        "CLOUD_MAX_CONCURRENT_REQUESTS": "1",
        "CLOUD_REQUEST_TIMEOUT_SECONDS": "1",
    }.items():
        monkeypatch.setenv(f"SHADOW_AI_{field}", value)

    def client(handler=unexpected, *, provider="groq", verifier=None, local=unexpected):
        app = create_app(
            Settings(
                _env_file=None,
                service_token="test-service-token",
                system_prompt="Server prompt",
            ),
            transport=httpx.MockTransport(local),
            cloud_transports={
                name: httpx.MockTransport(handler if name == provider else unexpected)
                for name in CLOUD_NAMES
            },
            approval_verifier=verifier,
        )
        return TestClient(app, base_url="http://localhost")

    return client


def result(provider, *, usage=True, tool=False, length=False):
    if provider == "gemini":
        payload = {
            "candidates": [
                {
                    "content": {
                        "parts": [{"functionCall": {}} if tool else {"text": "Hello"}]
                    },
                    "finishReason": "MAX_TOKENS" if length else "STOP",
                }
            ],
        }
        if usage:
            payload["usageMetadata"] = {
                "promptTokenCount": 3,
                "candidatesTokenCount": 2,
            }
        return payload
    if provider == "claude":
        payload = {
            "content": [{"type": "tool_use" if tool else "text", "text": "Hello"}],
            "stop_reason": "max_tokens" if length else "end_turn",
        }
    elif provider == "openai":
        payload = {
            "output": [
                {
                    "type": "function_call" if tool else "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "Hello"}],
                }
            ],
            "status": "incomplete" if length else "completed",
            "incomplete_details": {"reason": "max_output_tokens"} if length else None,
        }
    else:
        message = {"role": "assistant", "content": "Hello"}
        if tool:
            message["tool_calls"] = [{"id": "example"}]
        payload = {
            "choices": [
                {"message": message, "finish_reason": "length" if length else "stop"}
            ]
        }
    if usage:
        payload["usage"] = (
            {"input_tokens": 3, "output_tokens": 2}
            if provider in {"claude", "openai"}
            else {"prompt_tokens": 3, "completion_tokens": 2}
        )
    return payload


def event(payload):
    data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
    return b"data: " + data + b"\r\n\r\n"


def events(name):
    if name == "gemini":
        return [result(name)]
    if name == "openai":
        return [
            {"type": "response.output_text.delta", "delta": "Hello"},
            {"type": "response.completed", "response": result(name)},
        ]
    if name == "claude":
        return [
            {
                "type": "message_start",
                "message": {"content": [], "usage": {"input_tokens": 3}},
            },
            {
                "type": "content_block_start",
                "index": 0,
                "content_block": {"type": "text", "text": ""},
            },
            {
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": "Hello"},
            },
            {"type": "content_block_stop", "index": 0},
            {
                "type": "message_delta",
                "delta": {"stop_reason": "end_turn"},
                "usage": {"output_tokens": 2},
            },
            {"type": "message_stop"},
        ]
    return [
        {
            "choices": [{"delta": {"content": "Hello"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 3, "completion_tokens": 2},
        },
        b"[DONE]",
    ]


def expected_request(request, provider, stream):
    assert request.method == "POST"
    url = URLS[provider]
    if provider == "gemini":
        url += ":streamGenerateContent?alt=sse" if stream else ":generateContent"
    assert str(request.url) == url
    body = json.loads(request.content)
    if provider == "gemini":
        assert request.headers["x-goog-api-key"] == KEY
        assert "authorization" not in request.headers
        assert body["systemInstruction"]["parts"] == [{"text": "Server prompt"}]
        assert body["contents"] == [
            {
                "role": "model" if msg["role"] == "assistant" else "user",
                "parts": [{"text": msg["content"]}],
            }
            for msg in BODY["messages"]
        ]
        assert body["generationConfig"] == {"maxOutputTokens": 37}
    else:
        assert body["model"] == model_for(provider)
        assert body["stream"] is stream
        if provider == "claude":
            assert request.headers["x-api-key"] == KEY
            assert request.headers["anthropic-version"] == "2023-06-01"
            assert "authorization" not in request.headers
            assert body["system"] == "Server prompt"
            assert body["messages"] == BODY["messages"]
        else:
            assert request.headers["authorization"] == f"Bearer {KEY}"
        if provider == "openai":
            assert body["instructions"] == "Server prompt"
            assert body["input"] == BODY["messages"]
            assert body["max_output_tokens"] == 37
            assert body["store"] is body["background"] is False
            assert body["tools"] == []
            assert body["tool_choice"] == "none"
        else:
            if provider != "claude":
                assert body["messages"] == [
                    {"role": "system", "content": "Server prompt"},
                    *BODY["messages"],
                ]
            assert (
                body["max_completion_tokens" if provider == "groq" else "max_tokens"]
                == 37
            )
        if provider == "openrouter":
            assert body["provider"] == {
                "only": ["test-provider"],
                "allow_fallbacks": False,
                "require_parameters": True,
                "data_collection": "deny",
            }
    return body


def parse_sse(response):
    records = []
    for item in response.text.strip().split("\n\n"):
        name, _, body = item.partition("\ndata: ")
        records.append((name.removeprefix("event: "), json.loads(body)))
    assert all(
        value["request_id"] == response.headers["X-Request-ID"] for _, value in records
    )
    return records


@pytest.mark.parametrize("provider", CLOUD_NAMES)
@pytest.mark.parametrize("mode", ["json", "missing-usage", "stream", "length"])
def test_generation(setup, provider, mode):
    stream = mode == "stream"
    verifier = TestGrantVerifier()

    def handler(request):
        body = expected_request(request, provider, stream)
        envelope = {
            "method": "POST",
            "provider": provider,
            "model": model_for(provider),
            "destination": str(request.url),
            "body": body,
        }
        canonical = json.dumps(envelope, sort_keys=True, separators=(",", ":")).encode()
        assert verifier.grant.scope.request_digest == sha256(canonical).hexdigest()
        if stream:
            return httpx.Response(
                200,
                content=b"".join(map(event, events(provider))),
                headers={"content-type": "text/event-stream"},
            )
        return httpx.Response(
            200,
            json=result(
                provider, usage=mode != "missing-usage", length=mode == "length"
            ),
        )

    with setup(handler, provider=provider, verifier=verifier) as client:
        body = {**BODY, "provider": provider, "model": model_for(provider)}
        issue(client, verifier, body, stream=stream)
        response = client.post(
            "/api/v1/chat" + ("/stream" if stream else ""), json=body, headers=AUTH
        )
        assert response.status_code == 200, response.text
        if stream:
            records = parse_sse(response)
            assert [name for name, _ in records] == ["start", "delta", "done"]
            assert records[1][1]["delta"] == "Hello"
            data = records[-1][1]
        else:
            data = response.json()
            assert data["message"] == {"role": "assistant", "content": "Hello"}
        assert data["finish_reason"] == ("length" if mode == "length" else "stop")
        assert data["usage"] == (
            None
            if mode == "missing-usage"
            else {"prompt_tokens": 3, "completion_tokens": 2}
        )
        assert data["generation_duration_ms"] > 0


@pytest.mark.parametrize("provider", CLOUD_NAMES)
@pytest.mark.parametrize(
    ("failure", "code"),
    [
        (401, "provider_authentication_failed"),
        (403, "provider_authentication_failed"),
        (402, "provider_billing_required"),
        (429, "provider_rate_limited"),
        (500, "provider_unavailable"),
        (503, "provider_unavailable"),
        (307, "provider_invalid_response"),
        (400, "unsupported_model_capability"),
        ("connect", "provider_unavailable"),
        ("timeout", "provider_timeout"),
        ("json", "provider_invalid_response"),
        ("empty", "provider_invalid_response"),
        ("tool", "provider_invalid_response"),
        ("oversize", "provider_invalid_response"),
    ],
)
def test_cloud_errors(setup, provider, failure, code, caplog):
    verifier = TestGrantVerifier()
    calls = []

    def handler(request):
        calls.append(request.url)
        if isinstance(failure, int):
            return httpx.Response(
                failure, text=KEY, headers={"location": "https://example.test/"}
            )
        if failure == "connect":
            raise httpx.ConnectError(KEY)
        if failure == "timeout":
            raise httpx.ReadTimeout(KEY)
        if failure == "tool":
            return httpx.Response(200, json=result(provider, tool=True))
        content = {
            "json": b"bad json",
            "empty": b"",
            "oversize": b" " * (MAX_RESPONSE_BYTES + 1),
        }
        return httpx.Response(200, content=content[failure])

    with setup(handler, provider=provider, verifier=verifier) as client:
        body = {**BODY, "provider": provider, "model": model_for(provider)}
        issue(client, verifier, body)
        response = client.post("/api/v1/chat", json=body, headers=AUTH)
        assert response.json()["code"] == code
        assert len(calls) == 1
        assert client.app.state.conversation.cloud_quota.active == 0
        assert client.app.state.conversation.cloud_quota.daily_count == 1
        assert KEY not in response.text and KEY not in caplog.text


@pytest.mark.parametrize("provider", CLOUD_NAMES)
@pytest.mark.parametrize(
    ("failure", "code"),
    [
        ("invalid", "provider_invalid_response"),
        ("oversize", "provider_invalid_response"),
        ("truncated", "generation_interrupted"),
    ],
)
def test_incomplete_streams(setup, provider, failure, code):
    verifier = TestGrantVerifier()

    def handler(request):
        data = {
            "invalid": event(b"broken JSON"),
            "oversize": event(b"x" * MAX_EVENT_BYTES),
            "truncated": (
                event(events(provider)[0])[:-2]
                if provider == "gemini"
                else b"".join(map(event, events(provider)[:-1]))
            ),
        }[failure]
        return httpx.Response(
            200, content=data, headers={"content-type": "text/event-stream"}
        )

    with setup(handler, provider=provider, verifier=verifier) as client:
        body = {**BODY, "provider": provider, "model": model_for(provider)}
        issue(client, verifier, body, stream=True)
        response = client.post("/api/v1/chat/stream", json=body, headers=AUTH)
        records = parse_sse(response)
        assert records[0][0] == "start"
        assert [name for name, _ in records if name in {"done", "error"}] == ["error"]
        assert records[-1][1]["code"] == code
        assert client.app.state.conversation.cloud_quota.active == 0


@pytest.mark.parametrize("provider", CLOUD_NAMES)
def test_cloud_context_window_rejected(setup, provider):
    with setup() as client:
        body = {
            **BODY,
            "provider": provider,
            "model": model_for(provider),
            "options": {"context_window": 2048},
        }
        response = client.post("/api/v1/chat", json=body, headers=AUTH)
        assert response.json()["code"] == "unsupported_provider_option"


@pytest.mark.parametrize(
    ("field", "value", "code"),
    [
        ("PRIVACY_MODE", "true", "privacy_mode_enabled"),
        ("CLOUD_ENABLED", "false", "cloud_disabled"),
        ("GROQ_ENABLED", "false", "provider_disabled"),
        ("ROUTING_POLICY", "local_only", "cloud_disabled"),
        ("ROUTING_POLICY", "invalid", "privacy_mode_enabled"),
        ("GROQ_API_KEY", "", "provider_not_configured"),
        ("GROQ_MODEL_ALLOWLIST", "bad JSON", "provider_not_configured"),
        ("GROQ_MODEL_ALLOWLIST", '["https://evil.test"]', "provider_not_configured"),
        ("GROQ_MODEL_ALLOWLIST", '["different-model"]', "model_not_allowed"),
        ("CLOUD_MAX_INPUT_BYTES", "20", "request_too_large"),
    ],
)
def test_cloud_policy_guards(setup, monkeypatch, field, value, code):
    monkeypatch.setenv(f"SHADOW_AI_{field}", value)
    with setup() as client:
        response = client.post(
            "/api/v1/chat", json={**BODY, "provider": "groq"}, headers=AUTH
        )
        assert response.json()["code"] == code


@pytest.mark.parametrize("policy", ["manual", "local_first_approval"])
def test_production_cloud_approval_denied(setup, monkeypatch, policy):
    monkeypatch.setenv("SHADOW_AI_ROUTING_POLICY", policy)
    with setup() as client:
        body = {**BODY, "provider": "groq"}
        missing = {
            key: value for key, value in body.items() if key != "approval_reference"
        }
        for payload, error in [
            (missing, "cloud_approval_required"),
            (body, "invalid_cloud_approval"),
            ({**body, "cloud_approved": True}, "invalid_request"),
            ({**body, "user_id": "caller-controlled"}, "invalid_request"),
            ({**body, "provider_url": "https://example.test"}, "invalid_request"),
        ]:
            response = client.post("/api/v1/chat", json=payload, headers=AUTH)
            assert response.status_code in {403, 422}
            assert response.json()["code"] == error


@pytest.mark.parametrize(
    "failure", ["expired", "future", "identity", "digest", "stream", "reference"]
)
def test_bad_grant_rejected(setup, failure):
    verifier = TestGrantVerifier()
    with setup(verifier=verifier) as client:
        body = {**BODY, "provider": "groq"}
        issue(client, verifier, body)
        endpoint = "/api/v1/chat"
        if failure == "expired":
            verifier.grant.expires = datetime.now(UTC)
        elif failure == "future":
            verifier.grant.issued += timedelta(days=1)
        elif failure == "identity":
            verifier.grant.user = "different-user"
        elif failure == "digest":
            body = {**body, "options": {"max_tokens": 36}}
        elif failure == "stream":
            endpoint += "/stream"
        else:
            body["approval_reference"] = "different-grant"
        response = client.post(endpoint, json=body, headers=AUTH)
        assert response.status_code == 403
        assert response.json()["code"] == "invalid_cloud_approval"


def test_concurrent_approval_replay(setup):
    verifier = TestGrantVerifier()
    calls = []

    def handler(request):
        calls.append(request.url)
        return httpx.Response(200, json=result("groq"))

    with setup(handler, verifier=verifier) as client:
        body = {**BODY, "provider": "groq"}
        issue(client, verifier, body)
        with ThreadPoolExecutor(max_workers=2) as executor:
            first, second = [
                executor.submit(client.post, "/api/v1/chat", json=body, headers=AUTH)
                for _ in range(2)
            ]
            assert sorted(
                [
                    first.result(timeout=5).status_code,
                    second.result(timeout=5).status_code,
                ]
            ) == [
                200,
                403,
            ]
        response = client.post("/api/v1/chat", json=body, headers=AUTH)
        assert response.json()["code"] == "invalid_cloud_approval"
        assert len(calls) == 1


def test_cloud_discovery_and_local_no_fallback(setup, monkeypatch):
    def local(request):
        assert request.url.path == "/api/tags"
        return httpx.Response(200, json={"models": []})

    monkeypatch.setenv("SHADOW_AI_GEMINI_ENABLED", "false")
    with setup(local=local) as client:
        response = client.get("/api/v1/models?include_cloud=true")
        providers = {item["name"]: item for item in response.json()["providers"]}
        assert providers["gemini"]["status"] == "disabled"
        assert providers["groq"]["status"] == "approval_required"
        assert providers["groq"]["connectivity"] == "not_checked"
        assert {
            "provider": "groq",
            "name": MODEL,
            "source": "configured",
            "verified": False,
        } in response.json()["models"]
        assert KEY not in response.text
        response = client.post(
            "/api/v1/chat", json={"messages": BODY["messages"]}, headers=AUTH
        )
        assert response.json()["code"] == "model_not_installed"


def test_quota_atomic_and_charges_failed_attempt():
    quota = CloudQuota(
        CloudSettings.model_construct(
            cloud_max_requests_per_day=1,
            cloud_max_concurrent_requests=1,
        )
    )
    with pytest.raises(RuntimeError, match="upstream failed"):
        with quota.reserve():
            with pytest.raises(CloudQuotaExceeded), quota.reserve():
                pytest.fail("Capacity was exceeded")
            raise RuntimeError("upstream failed")
    assert quota.active == 0
    with pytest.raises(CloudQuotaExceeded), quota.reserve():
        pytest.fail("Daily quota was exceeded")


@pytest.mark.parametrize("provider", CLOUD_NAMES)
def test_cancelled_cloud_stream_closes_upstream(setup, provider):
    class HeldStream(httpx.AsyncByteStream):
        def __init__(self):
            self.entered = asyncio.Event()
            self.closed = False

        async def __aiter__(self):
            self.entered.set()
            await asyncio.Future()
            yield b""

        async def aclose(self):
            self.closed = True

    async def run():
        stream = HeldStream()

        def handler(request):
            return httpx.Response(
                200, headers={"content-type": "text/event-stream"}, stream=stream
            )

        app = setup(handler, provider=provider, verifier=TestGrantVerifier()).app
        async with app.router.lifespan_context(app):
            engine = app.state.conversation
            body = {**BODY, "provider": provider, "model": model_for(provider)}
            adapter, generation = engine.resolve(ChatRequest.model_validate(body))

            async def generate():
                with engine.reserve(adapter):
                    async for _ in adapter.stream(generation):
                        pytest.fail("Unexpected output")

            task = asyncio.create_task(generate())
            await asyncio.wait_for(stream.entered.wait(), timeout=2)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert stream.closed
            assert engine.cloud_quota.active == 0

    asyncio.run(run())


def test_internal_destination_guard(setup):
    async def run():
        app = setup(verifier=TestGrantVerifier()).app
        async with app.router.lifespan_context(app):
            engine = app.state.conversation
            body = {**BODY, "provider": "groq"}
            adapter, generation = engine.resolve(ChatRequest.model_validate(body))
            outbound = adapter.prepare(generation, stream=False)
            with pytest.raises(CloudError) as failure:
                await adapter.generate_prepared(
                    replace(outbound, url="https://evil.test")
                )
            assert failure.value.code == "provider_invalid_response"

    asyncio.run(run())


def test_default_cloud_settings():
    assert CloudSettings.model_construct().privacy_mode
    assert not CloudSettings.model_construct().cloud_enabled
    assert CloudSettings.model_construct().routing_policy == "local_first_approval"
    assert not CloudProviderSettings.model_construct().enabled


@pytest.mark.parametrize("stream", [False, True])
def test_gemini_prompt_block(setup, stream):
    verifier = TestGrantVerifier()

    def handler(request):
        payload = {"promptFeedback": {"blockReason": "SAFETY"}}
        if stream:
            return httpx.Response(
                200,
                content=event(payload),
                headers={"content-type": "text/event-stream"},
            )
        return httpx.Response(200, json=payload)

    with setup(handler, provider="gemini", verifier=verifier) as client:
        body = {**BODY, "provider": "gemini"}
        issue(client, verifier, body, stream=stream)
        path = "/api/v1/chat/stream" if stream else "/api/v1/chat"
        response = client.post(path, json=body, headers=AUTH)
        if stream:
            records = parse_sse(response)
            assert [name for name, _ in records] == ["start", "error"]
            assert records[-1][1]["code"] == "provider_content_blocked"
        else:
            assert response.status_code == 422
            assert response.json()["code"] == "provider_content_blocked"


def test_quota_rolling_minute():
    quota = CloudQuota(
        CloudSettings.model_construct(
            cloud_max_requests_per_minute=1,
            cloud_max_requests_per_day=5,
        )
    )
    with quota.reserve():
        pass
    with pytest.raises(CloudQuotaExceeded), quota.reserve():
        pytest.fail("Minute quota was exceeded")
    assert quota.daily_count == 1


def test_cloud_browser_and_service_auth(setup):
    body = {**BODY, "provider": "groq"}
    with setup() as client:
        browser = client.post(
            "/api/v1/chat", json=body, headers={**AUTH, "Origin": "null"}
        )
        invalid = client.post(
            "/api/v1/chat", json=body, headers={"Authorization": "Bearer invalid"}
        )
        assert browser.json()["code"] == "browser_request_denied"
        assert invalid.json()["code"] == "invalid_authentication"


def test_production_ollama_destination_must_be_loopback():
    async def run():
        app = create_app(
            Settings(_env_file=None, ollama_base_url="https://example.test")
        )
        with pytest.raises(ValueError, match="loopback"):
            async with app.router.lifespan_context(app):
                pytest.fail("A non-loopback Ollama endpoint was accepted")

    asyncio.run(run())
