import json
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import aclosing, asynccontextmanager
from dataclasses import dataclass
from hashlib import sha256
from typing import Any
from urllib.parse import quote

import httpx
from anyio import CancelScope

from app.core.cloud_config import CloudProviderSettings
from app.models.chat import Completion, Generation
from app.models.provider import ProviderSnapshot, ProviderState
from app.providers.base import AIProvider, ProviderError

DESTINATIONS = {
    "gemini": "https://generativelanguage.googleapis.com/v1beta/models/",
    "groq": "https://api.groq.com/openai/v1/chat/completions",
    "huggingface": "https://router.huggingface.co/v1/chat/completions",
    "claude": "https://api.anthropic.com/v1/messages",
    "openai": "https://api.openai.com/v1/responses",
    "openrouter": "https://openrouter.ai/api/v1/chat/completions",
}
DISPLAY_NAMES = {
    "gemini": "Google Gemini",
    "groq": "Groq",
    "huggingface": "Hugging Face",
    "claude": "Anthropic Claude",
    "openai": "OpenAI",
    "openrouter": "OpenRouter",
}
MAX_RESPONSE_BYTES = 1024 * 1024
MAX_EVENT_BYTES = 64 * 1024
CHAT_PROTOCOL = {"groq", "huggingface", "openrouter"}


class CloudError(ProviderError):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(ProviderState.INVALID_RESPONSE)
        self.status = status
        self.code = code
        self.message = message


def invalid() -> CloudError:
    return CloudError(
        502, "provider_invalid_response", "Cloud provider returned invalid text data."
    )


def blocked() -> CloudError:
    return CloudError(
        422, "provider_content_blocked", "Cloud provider blocked the content."
    )


def interrupted() -> CloudError:
    return CloudError(
        502, "generation_interrupted", "Cloud provider did not complete generation."
    )


def canonical(value: object) -> bytes:
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()


@dataclass(frozen=True)
class Outbound:
    provider: str
    model: str
    url: str
    body: bytes

    @property
    def digest(self) -> str:
        envelope = {
            "method": "POST",
            "provider": self.provider,
            "model": self.model,
            "destination": self.url,
            "body": json.loads(self.body),
        }
        return sha256(canonical(envelope)).hexdigest()


def require(condition: bool) -> None:
    if not condition:
        raise invalid()


def text_value(value: Any) -> str:
    require(isinstance(value, str))
    value.encode("utf-8")
    return value


def tokens(value: Any) -> int | None:
    require(value is None or (type(value) is int and value >= 0))
    return value


def finish_reason(reason: Any) -> str:
    if reason in (
        "content_filter",
        "SAFETY",
        "RECITATION",
        "BLOCKLIST",
        "PROHIBITED_CONTENT",
        "SPII",
        "refusal",
        "MODEL_ARMOR",
    ):
        raise blocked()
    if reason in ("stop", "STOP", "end_turn", "stop_sequence", "completed"):
        return "stop"
    if reason in ("length", "MAX_TOKENS", "max_tokens", "max_output_tokens"):
        return "length"
    raise invalid()


def http_error(status: int) -> CloudError:
    code, message, client_status = {
        400: (
            "unsupported_model_capability",
            "Provider rejected the generation parameters.",
            422,
        ),
        401: ("provider_authentication_failed", "Provider authentication failed.", 502),
        403: ("provider_authentication_failed", "Provider access was denied.", 502),
        402: ("provider_billing_required", "Provider billing is required.", 502),
        404: (
            "unsupported_model_capability",
            "Configured model is unavailable for this operation.",
            422,
        ),
        422: (
            "unsupported_model_capability",
            "Provider rejected the generation parameters.",
            422,
        ),
        429: ("provider_rate_limited", "Provider rate limit was reached.", 429),
    }.get(
        status,
        (
            ("provider_unavailable", "Cloud provider is unavailable.", 503)
            if status >= 500
            else (
                "provider_invalid_response",
                "Cloud provider returned an unexpected status.",
                502,
            )
        ),
    )
    return CloudError(client_status, code, message)


def timeout_error() -> CloudError:
    return CloudError(504, "provider_timeout", "Cloud generation timed out.")


class CloudProvider(AIProvider):
    classification = "cloud"

    def __init__(
        self,
        name: str,
        client: httpx.AsyncClient | None,
        config: CloudProviderSettings | None,
    ) -> None:
        self.name = name
        self.display_name = DISPLAY_NAMES[name]
        self.client = client
        self.config = config

    @property
    def configured(self) -> bool:
        return bool(
            self.config
            and self.config.configured
            and all(self.valid_model(model) for model in self.config.model_allowlist)
            and (self.name != "openrouter" or self.config.downstream_provider)
        )

    def valid_model(self, model: str) -> bool:
        if self.name == "huggingface":
            return "/" in model
        if ":" in model:
            return False
        if self.name in {"gemini", "openai", "claude"}:
            return "/" not in model
        if self.name == "groq":
            return not model.lower().startswith("groq/compound")
        return "/" in model

    async def discover(self) -> ProviderSnapshot:
        config = self.config
        if config is None:
            return ProviderSnapshot(ProviderState.NOT_CONFIGURED)
        if not config.enabled:
            return ProviderSnapshot(ProviderState.DISABLED)
        if not self.configured:
            return ProviderSnapshot(ProviderState.NOT_CONFIGURED)
        return ProviderSnapshot(
            ProviderState.NOT_CHECKED, tuple(config.model_allowlist)
        )

    def destination(self, model: str, *, stream: bool) -> str:
        url = DESTINATIONS[self.name]
        if self.name == "gemini":
            action = "streamGenerateContent?alt=sse" if stream else "generateContent"
            url += quote(model, safe="") + ":" + action
        return url

    def prepare(self, generation: Generation, *, stream: bool) -> Outbound:
        assert (
            self.config is not None and generation.model in self.config.model_allowlist
        )
        url = self.destination(generation.model, stream=stream)
        system = generation.messages[0].content
        history = [
            {"role": message.role, "content": message.content}
            for message in generation.messages[1:]
        ]
        body: dict[str, Any]
        if self.name == "gemini":
            body = {
                "systemInstruction": {"parts": [{"text": system}]},
                "contents": [
                    {
                        "role": "model" if item["role"] == "assistant" else "user",
                        "parts": [{"text": item["content"]}],
                    }
                    for item in history
                ],
                "generationConfig": {"maxOutputTokens": generation.max_tokens},
            }
            options = body["generationConfig"]
        elif self.name == "openai":
            body = {
                "model": generation.model,
                "instructions": system,
                "input": history,
                "max_output_tokens": generation.max_tokens,
                "stream": stream,
                "store": False,
                "background": False,
                "tools": [],
                "tool_choice": "none",
            }
            options = body
        elif self.name == "claude":
            body = {
                "model": generation.model,
                "system": system,
                "messages": history,
                "max_tokens": generation.max_tokens,
                "stream": stream,
            }
            options = body
        else:
            body = {
                "model": generation.model,
                "stream": stream,
                "messages": [{"role": "system", "content": system}, *history],
                (
                    "max_completion_tokens" if self.name == "groq" else "max_tokens"
                ): generation.max_tokens,
            }
            if stream and self.name == "openrouter":
                body["stream_options"] = {"include_usage": True}
            if self.name == "openrouter":
                body["provider"] = {
                    "only": [self.config.downstream_provider],
                    "allow_fallbacks": False,
                    "require_parameters": True,
                    "data_collection": "deny",
                }
            options = body
        if generation.temperature is not None:
            options["temperature"] = generation.temperature
        return Outbound(self.name, generation.model, url, canonical(body))

    @asynccontextmanager
    async def exchange(
        self, outbound: Outbound, *, stream: bool
    ) -> AsyncIterator[httpx.Response]:
        require(
            self.client is not None
            and self.config is not None
            and self.config.enabled
            and self.configured
            and outbound.provider == self.name
            and outbound.model in self.config.model_allowlist
            and outbound.url == self.destination(outbound.model, stream=stream)
        )
        assert self.config is not None and self.client is not None
        key = self.config.api_key.get_secret_value()
        headers = {"Content-Type": "application/json", "Accept-Encoding": "identity"}
        if self.name == "gemini":
            headers["x-goog-api-key"] = key
        elif self.name == "claude":
            headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"})
        else:
            headers["Authorization"] = f"Bearer {key}"
        try:
            request = httpx.Request(
                "POST", outbound.url, headers=headers, content=outbound.body
            )
            response = await self.client.send(
                request, stream=True, follow_redirects=False
            )
            try:
                if response.status_code != 200:
                    raise http_error(response.status_code)
                if (
                    response.headers.get("content-encoding", "identity").lower()
                    != "identity"
                ):
                    raise invalid()
                yield response
            finally:
                with CancelScope(shield=True):
                    await response.aclose()
        except httpx.TimeoutException:
            raise timeout_error() from None
        except (httpx.RemoteProtocolError, httpx.ReadError):
            raise interrupted() from None
        except httpx.HTTPError:
            raise CloudError(
                503, "provider_unavailable", "Cloud provider is unavailable."
            ) from None
        except (
            ValueError,
            KeyError,
            IndexError,
            TypeError,
            AttributeError,
            RecursionError,
        ):
            raise invalid() from None

    async def generate(self, generation: Generation) -> Completion:
        return await self.generate_prepared(self.prepare(generation, stream=False))

    async def generate_prepared(self, outbound: Outbound) -> Completion:
        async with self.exchange(outbound, stream=False) as response:
            body = bytearray()
            async for chunk in response.aiter_bytes(chunk_size=8192):
                require(len(body) + len(chunk) <= MAX_RESPONSE_BYTES)
                body.extend(chunk)
            return parse_completion(self.name, json.loads(body))

    async def stream(
        self, generation: Generation
    ) -> AsyncGenerator[str | Completion, None]:
        async with aclosing(
            self.stream_prepared(self.prepare(generation, stream=True))
        ) as events:
            async for event in events:
                yield event

    async def stream_prepared(
        self, outbound: Outbound
    ) -> AsyncGenerator[str | Completion, None]:
        accumulator = StreamState(self.name)
        async with self.exchange(outbound, stream=True) as response:
            require(
                response.headers.get("content-type", "").split(";")[0].strip().lower()
                == "text/event-stream"
            )
            async for event in event_data(response):
                delta = accumulator.accept(event)
                if delta:
                    yield delta
                if accumulator.terminal:
                    break
            if not accumulator.reason or (
                not accumulator.terminal and self.name != "gemini"
            ):
                raise interrupted()
            require(accumulator.has_text)
            result = Completion("", accumulator.reason, *accumulator.usage, None)
        yield result


async def event_data(response: httpx.Response) -> AsyncIterator[bytes]:
    line = bytearray()
    pending: list[bytes] = []
    size = total = 0
    async for chunk in response.aiter_bytes():
        total += len(chunk)
        require(total <= MAX_RESPONSE_BYTES)
        for index, piece in enumerate(chunk.split(b"\n")):
            if index:
                value = bytes(line).removesuffix(b"\r")
                line.clear()
                if value.startswith(b"data:"):
                    pending.append(value[5:].removeprefix(b" "))
                    size += len(value) + 1
                    require(size <= MAX_EVENT_BYTES)
                elif not value and pending:
                    yield b"\n".join(pending)
                    pending.clear()
                    size = 0
            line.extend(piece)
            require(len(line) <= MAX_EVENT_BYTES)
    if line or pending:
        raise interrupted()


def usage_of(name: str, payload: dict) -> tuple[int | None, int | None]:
    if name == "gemini":
        usage = payload.get("usageMetadata") or {}
        return tokens(usage.get("promptTokenCount")), tokens(
            usage.get("candidatesTokenCount")
        )
    usage = payload.get("usage") or {}
    if name in CHAT_PROTOCOL:
        usage = usage or (payload.get("x_groq") or {}).get("usage") or {}
        return tokens(usage.get("prompt_tokens")), tokens(
            usage.get("completion_tokens")
        )
    return tokens(usage.get("input_tokens")), tokens(usage.get("output_tokens"))


def chat_text(message: dict, *, fragment: bool) -> str:
    require(
        not any(message.get(key) for key in ("tool_calls", "function_call", "audio"))
    )
    require(message.get("role", "assistant") == "assistant")
    if message.get("refusal"):
        raise blocked()
    content = message.get("content")
    return "" if fragment and content is None else text_value(content)


def gemini_text(payload: dict) -> tuple[str, str | None]:
    if (payload.get("promptFeedback") or {}).get("blockReason"):
        raise blocked()
    candidates = payload.get("candidates", [])
    if not candidates:
        require("usageMetadata" in payload)
        return "", None
    require(len(candidates) == 1)
    candidate = candidates[0]
    reason = candidate.get("finishReason")
    normalized = finish_reason(reason) if reason else None
    parts = (candidate.get("content") or {}).get("parts", [])
    for part in parts:
        require(set(part) == {"text"})
    return "".join(text_value(part["text"]) for part in parts), normalized


def parse_completion(name: str, payload: dict) -> Completion:
    if name in CHAT_PROTOCOL:
        (choice,) = payload["choices"]
        reason = finish_reason(choice["finish_reason"])
        text = chat_text(choice["message"], fragment=False)
    elif name == "gemini":
        text, reason = gemini_text(payload)
    elif name == "claude":
        reason = finish_reason(payload["stop_reason"])
        blocks = payload["content"]
        require(all(block["type"] == "text" for block in blocks))
        text = "".join(text_value(block["text"]) for block in blocks)
    else:
        status = payload["status"]
        if status == "incomplete":
            reason = finish_reason(payload["incomplete_details"]["reason"])
        elif status == "completed":
            reason = "stop"
        else:
            raise interrupted()
        output = payload["output"]
        require(
            all(
                item["type"] == "message" and item["role"] == "assistant"
                for item in output
            )
        )
        blocks = [block for item in output for block in item["content"]]
        if any(block["type"] == "refusal" for block in blocks):
            raise blocked()
        require(all(block["type"] == "output_text" for block in blocks))
        text = "".join(text_value(block["text"]) for block in blocks)
    require(bool(text.strip()) and reason is not None)
    return Completion(text, reason, *usage_of(name, payload), None)


class StreamState:
    def __init__(self, name: str) -> None:
        self.name = name
        self.display_name = DISPLAY_NAMES[name]
        self.reason: str | None = None
        self.usage: tuple[int | None, int | None] = (None, None)
        self.terminal = False
        self.has_text = False
        self.claude_block: int | None = None
        self.claude_started = False

    def accept(self, event: bytes) -> str:
        if self.name in CHAT_PROTOCOL and event == b"[DONE]":
            self.terminal = True
            return ""
        payload = json.loads(event)
        require(isinstance(payload, dict))
        if payload.get("error") or payload.get("type") in {"error", "response.failed"}:
            raise interrupted()
        if self.name in CHAT_PROTOCOL:
            choices = payload["choices"]
            require(len(choices) <= 1)
            delta = ""
            if choices:
                choice = choices[0]
                require(self.reason is None)
                if choice.get("finish_reason") is not None:
                    self.reason = finish_reason(choice["finish_reason"])
                delta = chat_text(choice["delta"], fragment=True)
        elif self.name == "gemini":
            delta, reason = gemini_text(payload)
            require(self.reason is None or (not delta and not reason))
            self.reason = reason or self.reason
        elif self.name == "claude":
            delta = self.claude(payload)
        else:
            delta = self.openai(payload)
        if self.name != "openai":
            source = (
                payload.get("message", {})
                if payload.get("type") == "message_start"
                else payload
            )
            current = usage_of(self.name, source)
            self.usage = tuple(
                previous if latest is None else latest
                for previous, latest in zip(self.usage, current, strict=True)
            )
        self.has_text |= bool(delta.strip())
        return delta

    def claude(self, payload: dict) -> str:
        kind = payload["type"]
        if kind == "ping":
            return ""
        if kind == "message_start":
            require(not self.claude_started and payload["message"]["content"] == [])
            self.claude_started = True
            return ""
        require(self.claude_started)
        if kind == "content_block_start":
            require(self.reason is None and self.claude_block is None)
            require(
                type(payload["index"]) is int
                and payload["content_block"]["type"] == "text"
            )
            self.claude_block = payload["index"]
            return text_value(payload["content_block"]["text"])
        if kind == "content_block_delta":
            require(
                self.claude_block is not None and payload["index"] == self.claude_block
            )
            require(payload["delta"]["type"] == "text_delta")
            return text_value(payload["delta"]["text"])
        if kind == "content_block_stop":
            require(
                self.claude_block is not None and payload["index"] == self.claude_block
            )
            self.claude_block = None
        elif kind == "message_delta":
            require(self.claude_block is None)
            self.reason = finish_reason(payload["delta"]["stop_reason"])
        elif kind == "message_stop":
            require(self.claude_block is None and self.reason is not None)
            self.terminal = True
        else:
            raise invalid()
        return ""

    def openai(self, payload: dict) -> str:
        kind = payload["type"]
        if kind.startswith("response.refusal."):
            raise blocked()
        if kind == "response.output_text.delta":
            return text_value(payload["delta"])
        if kind in {"response.completed", "response.incomplete"}:
            result = parse_completion("openai", payload["response"])
            self.reason = result.finish_reason
            self.usage = result.prompt_tokens, result.completion_tokens
            self.terminal = True
        elif kind in {"response.output_item.added", "response.output_item.done"}:
            require(payload["item"]["type"] == "message")
        elif kind in {"response.content_part.added", "response.content_part.done"}:
            if payload["part"]["type"] == "refusal":
                raise blocked()
            require(payload["part"]["type"] == "output_text")
        else:
            require(
                kind
                in {
                    "response.created",
                    "response.in_progress",
                    "response.output_text.done",
                }
            )
        return ""
