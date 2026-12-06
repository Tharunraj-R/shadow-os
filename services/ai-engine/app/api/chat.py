import asyncio
import hmac
import json
from collections.abc import AsyncGenerator
from contextlib import aclosing
from time import perf_counter
from typing import Any

from anyio import CancelScope
from fastapi import APIRouter, Request
from pydantic import ValidationError
from starlette.requests import ClientDisconnect
from starlette.responses import JSONResponse, Response
from starlette.types import Message, Receive, Scope, Send

from app.core.middleware import error_response
from app.models.chat import Completion
from app.providers.base import ProviderError
from app.providers.cloud import CloudError, CloudProvider, timeout_error
from app.schemas.chat import (
    MAX_BODY_BYTES,
    AssistantMessage,
    ChatRequest,
    ChatResult,
    TokenUsage,
)
from app.services.conversation import ChatError, ConversationEngine, provider_error

router = APIRouter(prefix="/api/v1")


def authenticate(request: Request, engine: ConversationEngine) -> None:
    token = engine.settings.service_token
    if token is None or not token.get_secret_value().strip():
        raise ChatError(503, "generation_disabled", "Generation is unavailable.")
    authorization = request.headers.getlist("authorization")
    scheme, _, supplied = (
        authorization[0] if len(authorization) == 1 else ""
    ).partition(" ")
    matches = hmac.compare_digest(
        supplied.encode("latin-1"), token.get_secret_value().encode()
    )
    if not matches or scheme.lower() != "bearer":
        raise ChatError(
            401, "invalid_authentication", "Valid service authentication is required."
        )


async def read_body(request: Request) -> ChatRequest:
    media_type = (
        request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    )
    if media_type != "application/json" or request.url.query:
        raise ChatError(422, "invalid_request", "Invalid request.")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BODY_BYTES:
            raise ChatError(
                413, "request_too_large", "Request body exceeds 65536 bytes."
            )
        body.extend(chunk)
    try:
        return ChatRequest.model_validate_json(body)
    except ValidationError:
        raise ChatError(422, "invalid_request", "Invalid request.") from None


def completion_fields(result: Completion, started: float) -> dict[str, Any]:
    usage = None
    if result.prompt_tokens is not None or result.completion_tokens is not None:
        usage = TokenUsage(
            prompt_tokens=result.prompt_tokens,
            completion_tokens=result.completion_tokens,
        ).model_dump()
    duration = (
        result.duration_ns / 1_000_000
        if result.duration_ns is not None
        else (perf_counter() - started) * 1000
    )
    return {
        "status": "completed",
        "finish_reason": result.finish_reason,
        "usage": usage,
        "generation_duration_ms": duration,
    }


def safe_error(error: Exception) -> ChatError:
    if isinstance(error, ChatError):
        return error
    if isinstance(error, CloudError):
        return ChatError(error.status, error.code, error.message)
    if isinstance(error, ProviderError):
        return provider_error(error)
    if isinstance(error, TimeoutError):
        return ChatError(504, "generation_timeout", "Generation timed out.")
    return ChatError(500, "internal_error", "Internal service error.")


def chat_error_response(request: Request, error: ChatError) -> JSONResponse:
    response = error_response(request, error.status, error.code, error.message)
    if error.status == 401:
        response.headers["WWW-Authenticate"] = "Bearer"
    return response


async def send_event(
    send: Send, name: str, data: dict[str, Any], *, terminal: bool = False
) -> None:
    body = f"event: {name}\ndata: {json.dumps(data, ensure_ascii=True)}\n\n".encode()
    await send({"type": "http.response.body", "body": body, "more_body": not terminal})


async def stream_deltas(
    send: Send, identity: dict[str, str], chunks: AsyncGenerator[str | Completion, None]
) -> Completion:
    async with aclosing(chunks):
        await send_event(send, "start", identity)
        async for chunk in chunks:
            if isinstance(chunk, Completion):
                if chunk.content:
                    await send_event(
                        send, "delta", {**identity, "delta": chunk.content}
                    )
                return chunk
            await send_event(send, "delta", {**identity, "delta": chunk})
    raise ChatError(502, "generation_interrupted", "Generation ended early.")


class ChatResponse(Response):
    """Own generation and its disconnect listener through the last ASGI send."""

    def __init__(self, request: Request, body: ChatRequest, *, stream: bool) -> None:
        super().__init__()
        self.request = request
        self.chat_body = body
        self.stream_chat = stream

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def watch_disconnect() -> None:
            while (await receive())["type"] != "http.disconnect":
                pass

        async def send_to_client(message: Message) -> None:
            try:
                await send(message)
            except OSError:
                raise ClientDisconnect() from None

        generation = asyncio.create_task(self.respond(scope, receive, send_to_client))
        listener = asyncio.create_task(watch_disconnect())
        try:
            finished, _ = await asyncio.wait(
                (generation, listener), return_when=asyncio.FIRST_COMPLETED
            )
            for task in finished:
                task.result()
        except ClientDisconnect:
            pass
        finally:
            for task in (generation, listener):
                if not task.done():
                    task.cancel()
            with CancelScope(shield=True):
                await asyncio.gather(generation, listener, return_exceptions=True)

    async def respond(self, scope: Scope, receive: Receive, send: Send) -> None:
        engine: ConversationEngine = self.request.app.state.conversation
        identity = {"request_id": self.request.state.request_id}
        sse_started = False
        try:
            provider, generation = engine.resolve(self.chat_body)
            identity.update(provider=provider.name, model=generation.model)
            cloud = provider if isinstance(provider, CloudProvider) else None
            outbound = None
            if cloud is not None:
                outbound = cloud.prepare(generation, stream=self.stream_chat)
                await engine.authorize_cloud(self.chat_body, generation, outbound)
            with engine.reserve(provider):
                if cloud is None:
                    await engine.check_installation(provider, generation.model)
                if self.stream_chat:
                    await send(
                        {
                            "type": "http.response.start",
                            "status": 200,
                            "headers": [
                                (b"content-type", b"text/event-stream; charset=utf-8")
                            ],
                        }
                    )
                    sse_started = True
                started = perf_counter()
                deadline = (
                    engine.settings.generation_timeout_seconds
                    if cloud is None
                    else engine.cloud.cloud_request_timeout_seconds
                )
                try:
                    async with asyncio.timeout(deadline):
                        if self.stream_chat:
                            chunks = (
                                cloud.stream_prepared(outbound)
                                if cloud is not None and outbound
                                else provider.stream(generation)
                            )
                            result = await stream_deltas(send, identity, chunks)
                        elif cloud is not None and outbound:
                            result = await cloud.generate_prepared(outbound)
                        else:
                            result = await provider.generate(generation)
                except TimeoutError:
                    if cloud is not None:
                        raise timeout_error() from None
                    raise
            fields = completion_fields(result, started)
        except ClientDisconnect:
            raise
        except Exception as exc:
            error = safe_error(exc)
            if sse_started:
                await send_event(
                    send,
                    "error",
                    {
                        **identity,
                        "status": "failed",
                        "code": error.code,
                        "message": error.message,
                    },
                    terminal=True,
                )
            else:
                await chat_error_response(self.request, error)(scope, receive, send)
            return

        if sse_started:
            await send_event(send, "done", {**identity, **fields}, terminal=True)
        else:
            payload = ChatResult(
                **identity, message=AssistantMessage(content=result.content), **fields
            )
            await JSONResponse(payload.model_dump())(scope, receive, send)


async def handle_chat(request: Request, *, stream: bool) -> Response:
    try:
        authenticate(request, request.app.state.conversation)
        body = await read_body(request)
    except ChatError as error:
        return chat_error_response(request, error)
    except ClientDisconnect:
        return error_response(
            request, 400, "request_interrupted", "Request was interrupted."
        )
    return ChatResponse(request, body, stream=stream)


@router.post("/chat", response_model=ChatResult)
async def chat(request: Request) -> Response:
    return await handle_chat(request, stream=False)


@router.post("/chat/stream")
async def chat_stream(request: Request) -> Response:
    return await handle_chat(request, stream=True)
