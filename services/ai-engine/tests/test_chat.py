import asyncio
import json
import secrets

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

MODEL = "qwen2.5:0.5b"
TEST_TOKEN = secrets.token_hex(32)
AUTH = {"Authorization": f"Bearer {TEST_TOKEN}"}
BODY = {"messages": [{"role": "user", "content": "private user input"}]}
COMPLETION = {
    "model": MODEL,
    "message": {"role": "assistant", "content": "private model output"},
    "done": True,
    "done_reason": "stop",
    "prompt_eval_count": 14,
    "eval_count": 5,
    "total_duration": 2_500_000,
}


def app_with(handler, **overrides):
    config = {
        "service_token": TEST_TOKEN,
        "model_allowlist": [MODEL],
        "connect_timeout_seconds": 1,
        "request_timeout_seconds": 3,
        "generation_timeout_seconds": 180,
        "max_concurrent_generations": 1,
        "context_window": 2048,
        "max_generated_tokens": 256,
        "temperature": 0.7,
        "ollama_keep_alive": 0,
        **overrides,
    }
    settings = Settings(_env_file=None, **config)
    return create_app(settings, transport=httpx.MockTransport(handler))


def client_with(handler, **overrides):
    return TestClient(app_with(handler, **overrides), base_url="http://127.0.0.1")


def installed(*names):
    return httpx.Response(200, json={"models": [{"name": name} for name in names]})


def never_called(_):
    pytest.fail("Rejected request reached Ollama")


def parse_events(response):
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    events = []
    for frame in response.text.strip().split("\n\n"):
        name, data = frame.splitlines()
        payload = json.loads(data.removeprefix("data: "))
        assert payload["request_id"] == response.headers["x-request-id"]
        events.append((name.removeprefix("event: "), payload))
    return events


def test_chat_forwards_multiturn_history_and_returns_real_metrics(caplog):
    caplog.set_level("INFO")
    messages = [
        {"role": "user", "content": "Earlier question"},
        {"role": "assistant", "content": "Earlier answer"},
        *BODY["messages"],
    ]

    def handler(request):
        if request.url.path == "/api/tags":
            assert request.extensions["timeout"]["read"] == 3
            return installed(MODEL, "llama3.1:8b")
        assert request.method == "POST"
        assert request.url.path == "/api/chat"
        assert request.extensions["timeout"]["read"] == 180
        assert "authorization" not in request.headers
        assert json.loads(request.content) == {
            "model": MODEL,
            "stream": False,
            "messages": [{"role": "system", "content": "Server prompt"}, *messages],
            "keep_alive": 0,
            "options": {"num_ctx": 2048, "num_predict": 64, "temperature": 0.7},
        }
        return httpx.Response(200, json=COMPLETION)

    with client_with(handler, system_prompt="Server prompt") as client:
        response = client.post(
            "/api/v1/chat", headers=AUTH, json={"messages": messages, "options": {"max_tokens": 64}}
        )
    assert response.status_code == 200
    assert response.json() == {
        "request_id": response.headers["x-request-id"],
        "provider": "ollama",
        "model": MODEL,
        "status": "completed",
        "finish_reason": "stop",
        "message": COMPLETION["message"],
        "usage": {"prompt_tokens": 14, "completion_tokens": 5},
        "generation_duration_ms": 2.5,
    }
    for value in (TEST_TOKEN, "private user input", "private model output", "Earlier answer"):
        assert value not in caplog.text
    assert response.headers["x-request-id"] in caplog.text


def test_metrics_are_optional():
    chunk = {key: COMPLETION[key] for key in ("model", "message", "done")}
    with client_with(
        lambda request: installed(MODEL) if request.method == "GET"
        else httpx.Response(200, json=chunk)
    ) as client:
        data = client.post("/api/v1/chat", headers=AUTH, json=BODY).json()
    assert data["usage"] is None
    assert data["finish_reason"] is None
    assert data["generation_duration_ms"] >= 0


@pytest.mark.parametrize("path", ["/api/v1/chat", "/api/v1/chat/stream"])
@pytest.mark.parametrize(
    ("token", "headers", "status", "code"),
    [
        (None, AUTH, 503, "generation_disabled"),
        ("", AUTH, 503, "generation_disabled"),
        (TEST_TOKEN, {}, 401, "invalid_authentication"),
        (TEST_TOKEN, {"Authorization": "Bearer invalid"}, 401, "invalid_authentication"),
    ],
    ids=["unset", "blank", "missing-header", "wrong-token"],
)
def test_authentication_precedes_body_parsing(path, token, headers, status, code, caplog):
    with client_with(never_called, service_token=token) as client:
        response = client.post(path, headers=headers, content="private malformed request")
    assert response.status_code == status
    assert response.json()["code"] == code
    assert response.json()["request_id"] == response.headers["x-request-id"]
    assert "private malformed request" not in caplog.text
    assert TEST_TOKEN not in caplog.text


@pytest.mark.parametrize(
    ("body", "code"),
    [
        ({}, "invalid_request"),
        ({"messages": []}, "invalid_request"),
        ({"messages": [{"role": "system", "content": "override"}]}, "invalid_request"),
        ({"messages": [{"role": "assistant", "content": "text"}]}, "invalid_request"),
        ({"messages": [{"role": "user", "content": "  "}]}, "invalid_request"),
        ({"messages": [{"role": "user", "content": "x" * 4097}]}, "invalid_request"),
        ({"messages": BODY["messages"] * 33}, "invalid_request"),
        ({"messages": [{"role": "user", "content": "x" * 4096}] * 5}, "invalid_request"),
        ({**BODY, "tools": []}, "invalid_request"),
        ({**BODY, "options": {"keep_alive": 50}}, "invalid_request"),
        ({**BODY, "options": {"max_tokens": 257}}, "invalid_request"),
        ({**BODY, "options": {"context_window": 2049}}, "invalid_request"),
        ({**BODY, "provider": "other"}, "unsupported_provider"),
        ({**BODY, "model": "llama3.1:8b"}, "model_disallowed"),
    ],
)
def test_rejects_invalid_requests_without_contacting_ollama(body, code):
    with client_with(never_called) as client:
        response = client.post("/api/v1/chat", headers=AUTH, json=body)
    assert response.status_code == 422
    assert response.json()["code"] == code


def test_raw_body_limit_and_browser_restriction():
    with client_with(never_called) as client:
        response = client.post(
            "/api/v1/chat", content=b" " * 65537,
            headers={**AUTH, "Content-Type": "application/json"},
        )
        assert response.status_code == 413
        assert response.json()["code"] == "request_too_large"
        response = client.post(
            "/api/v1/chat/stream", headers={**AUTH, "Origin": "http://localhost"}, json=BODY
        )
        assert response.status_code == 403
        assert "access-control-allow-origin" not in response.headers
        response = client.post(
            "/api/v1/chat?provider_url=http://example.test", headers=AUTH, json=BODY
        )
        assert response.status_code == 422
        assert response.json()["code"] == "invalid_request"


@pytest.mark.parametrize("path", ["/api/v1/chat", "/api/v1/chat/stream"])
def test_allowlisted_model_must_be_installed(path):
    def handler(request):
        assert request.url.path == "/api/tags"
        return installed(MODEL)

    with client_with(handler, model_allowlist=[MODEL, "llama3.1:8b"]) as client:
        response = client.post(path, headers=AUTH, json={**BODY, "model": "llama3.1:8b"})
    assert response.status_code == 422
    assert response.json()["code"] == "model_not_installed"
    assert response.json()["request_id"] == response.headers["x-request-id"]


def test_administrator_can_enable_an_installed_model():
    model = "llama3.1:8b"

    def handler(request):
        if request.method == "GET":
            return installed(MODEL, model)
        assert json.loads(request.content)["model"] == model
        return httpx.Response(200, json={**COMPLETION, "model": model})

    with client_with(handler, model_allowlist=[MODEL, model]) as client:
        response = client.post("/api/v1/chat", headers=AUTH, json={**BODY, "model": model})
    assert response.status_code == 200
    assert response.json()["model"] == model


@pytest.mark.parametrize(
    ("failure", "status", "code"),
    [
        (httpx.ConnectError, 503, "provider_unavailable"),
        (httpx.ReadTimeout, 504, "generation_timeout"),
        (RuntimeError, 500, "internal_error"),
        (None, 502, "invalid_upstream_response"),
    ],
)
def test_safe_generation_failures_release_capacity(failure, status, code, caplog):
    attempts = 0

    def handler(request):
        nonlocal attempts
        if request.method == "GET":
            return installed(MODEL)
        attempts += 1
        if attempts > 1:
            return httpx.Response(200, json=COMPLETION)
        if failure:
            raise failure("private upstream exception")
        return httpx.Response(200, text="private malformed output")

    with client_with(handler) as client:
        response = client.post("/api/v1/chat", headers=AUTH, json=BODY)
        assert response.status_code == status
        assert response.json()["code"] == code
        assert response.json()["request_id"] == response.headers["x-request-id"]
        assert "private" not in response.text
        assert client.post("/api/v1/chat", headers=AUTH, json=BODY).status_code == 200
    assert "private upstream exception" not in caplog.text
    assert "private malformed output" not in caplog.text


def line(chunk):
    return json.dumps(chunk).encode() + b"\n"


class TrackedStream(httpx.AsyncByteStream):
    def __init__(self, parts, *, block=False):
        self.parts = parts
        self.block = block
        self.waiting = asyncio.Event()
        self.closed = False

    async def __aiter__(self):
        for part in self.parts:
            yield part
        if self.block:
            self.waiting.set()
            await asyncio.Event().wait()

    async def aclose(self):
        await asyncio.sleep(0)
        self.closed = True


DELTA = line({
    "model": MODEL,
    "message": {"role": "assistant", "content": "first "},
    "done": False,
})


def test_stream_records_split_across_http_chunks():
    upstream = TrackedStream([DELTA[:9], DELTA[9:] + line(COMPLETION)])

    def handler(request):
        if request.method == "GET":
            return installed(MODEL)
        assert json.loads(request.content)["stream"] is True
        return httpx.Response(200, stream=upstream)

    with client_with(handler) as client:
        events = parse_events(client.post("/api/v1/chat/stream", headers=AUTH, json=BODY))
    assert [name for name, _ in events] == ["start", "delta", "delta", "done"]
    assert [payload["delta"] for name, payload in events if name == "delta"] == [
        "first ", "private model output",
    ]
    assert events[-1][1]["usage"] == {"prompt_tokens": 14, "completion_tokens": 5}
    assert events[-1][1]["generation_duration_ms"] == 2.5
    assert upstream.closed


@pytest.mark.parametrize(
    ("tail", "block", "code"),
    [
        ([], False, "generation_interrupted"),
        ([b'{"error":"private upstream error"}\n'], False, "invalid_upstream_response"),
        ([b'{invalid\n'], False, "invalid_upstream_response"),
        ([], True, "generation_timeout"),
    ],
)
def test_stream_errors_emit_one_terminal_error(tail, block, code):
    upstream = TrackedStream([DELTA, *tail], block=block)

    def handler(request):
        if request.method == "GET":
            return installed(MODEL)
        if json.loads(request.content)["stream"]:
            return httpx.Response(200, stream=upstream)
        return httpx.Response(200, json=COMPLETION)

    with client_with(handler, generation_timeout_seconds=0.05) as client:
        response = client.post("/api/v1/chat/stream", headers=AUTH, json=BODY)
        events = parse_events(response)
        assert [name for name, _ in events] == ["start", "delta", "error"]
        assert events[-1][1]["code"] == code
        assert events[-1][1]["status"] == "failed"
        assert "private upstream error" not in response.text
        assert upstream.closed
        assert client.post("/api/v1/chat", headers=AUTH, json=BODY).status_code == 200


def test_nonstreaming_total_deadline_closes_upstream():
    upstream = TrackedStream([], block=True)

    with client_with(
        lambda request: installed(MODEL) if request.method == "GET"
        else httpx.Response(200, stream=upstream),
        generation_timeout_seconds=0.05,
    ) as client:
        response = client.post("/api/v1/chat", headers=AUTH, json=BODY)
    assert response.status_code == 504
    assert response.json()["code"] == "generation_timeout"
    assert upstream.closed


@pytest.mark.parametrize("stream", [True, False])
def test_disconnect_closes_upstream_and_releases_capacity(stream):
    async def exercise():
        upstream = TrackedStream([DELTA] if stream else [], block=True)
        count = 0

        def handler(request):
            nonlocal count
            if request.method == "GET":
                return installed(MODEL)
            count += 1
            if count == 1:
                return httpx.Response(200, stream=upstream)
            return httpx.Response(200, json=COMPLETION)

        app = app_with(handler)
        inbound = asyncio.Queue()
        inbound.put_nowait({"type": "http.request", "body": json.dumps(BODY).encode()})
        received_delta = asyncio.Event()
        output = []

        async def send(message):
            output.append(message)
            if b"event: delta" in message.get("body", b""):
                received_delta.set()

        scope = {
            "type": "http",
            "asgi": {"spec_version": "2.4"},
            "method": "POST",
            "scheme": "http",
            "path": "/api/v1/chat/stream" if stream else "/api/v1/chat",
            "query_string": b"",
            "headers": [
                (b"host", b"127.0.0.1"),
                (b"authorization", AUTH["Authorization"].encode()),
                (b"content-type", b"application/json"),
            ],
        }
        async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1"
        ) as client:
            running = asyncio.create_task(app(scope, inbound.get, send))
            try:
                await asyncio.wait_for(upstream.waiting.wait(), 2)
                if stream:
                    await asyncio.wait_for(received_delta.wait(), 2)
                rejection = await client.post("/api/v1/chat", headers=AUTH, json=BODY)
                assert rejection.status_code == 429
                assert rejection.json()["code"] == "capacity_occupied"
                assert count == 1
                inbound.put_nowait({"type": "http.disconnect"})
                await asyncio.wait_for(running, 2)
                assert upstream.closed
                assert not any(b"event: done" in item.get("body", b"") for item in output)
                assert (await client.post("/api/v1/chat", headers=AUTH, json=BODY)).status_code == 200
            finally:
                if not running.done():
                    running.cancel()
                    await asyncio.gather(running, return_exceptions=True)

    asyncio.run(exercise())
