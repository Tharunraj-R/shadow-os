import asyncio
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import asdict
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.models.chat import Completion, Generation
from app.models.provider import ProviderSnapshot, ProviderState
from app.providers.base import AIProvider, ProviderError

MAX_UPSTREAM_BYTES = 1024 * 1024


class OllamaModel(BaseModel):
    name: str = Field(min_length=1)


class OllamaTags(BaseModel):
    models: list[OllamaModel]


class OllamaMessage(BaseModel):
    model_config = ConfigDict(strict=True)

    role: Literal["assistant"]
    content: str


class OllamaChunk(BaseModel):
    model_config = ConfigDict(strict=True)

    model: str
    message: OllamaMessage
    done: bool
    done_reason: str | None = None
    prompt_eval_count: int | None = Field(default=None, ge=0, le=2**63 - 1)
    eval_count: int | None = Field(default=None, ge=0, le=2**63 - 1)
    total_duration: int | None = Field(default=None, ge=0, le=2**63 - 1)
    error: str | None = None

    def completion(self) -> Completion:
        return Completion(
            self.message.content,
            self.done_reason,
            self.prompt_eval_count,
            self.eval_count,
            self.total_duration,
        )


class OllamaProvider(AIProvider):
    name = "ollama"
    display_name = "Ollama"
    classification = "local"

    def __init__(
        self,
        client: httpx.AsyncClient,
        request_timeout_seconds: float,
        generation_timeout: httpx.Timeout,
        keep_alive: int,
    ) -> None:
        self.client = client
        self.request_timeout_seconds = request_timeout_seconds
        self.generation_timeout = generation_timeout
        self.keep_alive = keep_alive

    async def discover(self) -> ProviderSnapshot:
        try:
            async with asyncio.timeout(self.request_timeout_seconds):
                response = await self.client.get("api/tags")
                response.raise_for_status()
            tags = OllamaTags.model_validate_json(response.content)
        except (TimeoutError, httpx.TimeoutException):
            return ProviderSnapshot(ProviderState.TIMEOUT)
        except httpx.HTTPError:
            return ProviderSnapshot(ProviderState.UNAVAILABLE)
        except ValidationError:
            return ProviderSnapshot(ProviderState.INVALID_RESPONSE)
        return ProviderSnapshot(ProviderState.AVAILABLE, tuple(model.name for model in tags.models))

    @asynccontextmanager
    async def chat_request(
        self, generation: Generation, *, stream: bool
    ) -> AsyncIterator[httpx.Response]:
        payload = {
            "model": generation.model,
            "messages": [asdict(message) for message in generation.messages],
            "stream": stream,
            "keep_alive": self.keep_alive,
            "options": {
                "temperature": generation.temperature,
                "num_ctx": generation.context_window,
                "num_predict": generation.max_tokens,
            },
        }
        try:
            async with self.client.stream(
                "POST", "api/chat", json=payload, timeout=self.generation_timeout
            ) as response:
                response.raise_for_status()
                try:
                    yield response
                except httpx.TimeoutException:
                    raise
                except (httpx.ReadError, httpx.RemoteProtocolError):
                    raise ProviderError(ProviderState.INTERRUPTED) from None
                except httpx.DecodingError:
                    raise ProviderError(ProviderState.INVALID_RESPONSE) from None
        except httpx.TimeoutException:
            raise ProviderError(ProviderState.TIMEOUT) from None
        except httpx.HTTPError:
            raise ProviderError(ProviderState.UNAVAILABLE) from None

    @staticmethod
    async def bounded_bytes(response: httpx.Response) -> AsyncIterator[bytes]:
        size = 0
        async for chunk in response.aiter_bytes():
            size += len(chunk)
            if size > MAX_UPSTREAM_BYTES:
                raise ProviderError(ProviderState.INVALID_RESPONSE)
            yield chunk

    @staticmethod
    def parse_chunk(data: bytes, model: str) -> OllamaChunk:
        try:
            chunk = OllamaChunk.model_validate_json(data)
        except ValidationError:
            raise ProviderError(ProviderState.INVALID_RESPONSE) from None
        if chunk.model != model or chunk.error is not None:
            raise ProviderError(ProviderState.INVALID_RESPONSE)
        return chunk

    async def generate(self, generation: Generation) -> Completion:
        async with self.chat_request(generation, stream=False) as response:
            body = bytearray()
            async for chunk in self.bounded_bytes(response):
                body.extend(chunk)
            result = self.parse_chunk(bytes(body), generation.model)
            if not result.done:
                raise ProviderError(ProviderState.INVALID_RESPONSE)
        return result.completion()

    async def stream(self, generation: Generation) -> AsyncGenerator[str | Completion, None]:
        async with self.chat_request(generation, stream=True) as response:
            async for line in self.ndjson_lines(response):
                chunk = self.parse_chunk(line, generation.model)
                if chunk.done:
                    break
                if chunk.message.content:
                    yield chunk.message.content
            else:
                raise ProviderError(ProviderState.INTERRUPTED)
        yield chunk.completion()

    async def ndjson_lines(self, response: httpx.Response) -> AsyncIterator[bytes]:
        pending = bytearray()
        async for chunk in self.bounded_bytes(response):
            lines = chunk.split(b"\n")
            pending.extend(lines[0])
            for suffix in lines[1:]:
                if pending.strip():
                    yield bytes(pending)
                pending = bytearray(suffix)
        if pending.strip():
            yield bytes(pending)
