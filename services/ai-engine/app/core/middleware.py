import json
import logging
from collections.abc import Awaitable, Callable
from time import perf_counter
from uuid import uuid4

from fastapi import Request
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse, Response

from app.schemas.status import ErrorResponse

logger = logging.getLogger("uvicorn.error")


def error_response(request: Request, status: int, code: str, message: str) -> JSONResponse:
    body = ErrorResponse(code=code, message=message, request_id=request.state.request_id)
    return JSONResponse(body.model_dump(), status_code=status)


async def http_error(request: Request, error: HTTPException) -> JSONResponse:
    if error.status_code == 404:
        return error_response(request, 404, "not_found", "Endpoint not found.")
    if error.status_code == 405:
        response = error_response(request, 405, "method_not_allowed", "Method not allowed.")
        allow = (error.headers or {}).get("Allow")
        if allow:
            response.headers["Allow"] = allow
        return response
    return error_response(request, error.status_code, "http_error", "Request failed.")


async def validation_error(request: Request, _error: Exception) -> JSONResponse:
    return error_response(request, 422, "invalid_request", "Invalid request.")


async def request_context(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    request_id = uuid4().hex
    request.state.request_id = request_id
    started = perf_counter()
    failure_type = None
    headers = request.headers

    if "origin" in headers or any(name.startswith("sec-fetch-") for name in headers):
        response = error_response(
            request, 403, "browser_request_denied", "Browser requests are denied."
        )
    else:
        try:
            response = await call_next(request)
        except Exception as error:
            failure_type = type(error).__name__
            response = error_response(request, 500, "internal_error", "Internal service error.")

    response.headers["X-Request-ID"] = request_id
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"

    route = request.scope.get("route")
    logger.log(
        logging.ERROR if failure_type else logging.INFO,
        json.dumps({
            "event": "request_completed",
            "request_id": request_id,
            "method": request.method,
            "route": getattr(route, "path", None),
            "status_code": response.status_code,
            "duration_ms": round((perf_counter() - started) * 1000, 2),
            "failure_type": failure_type,
        }),
    )
    return response
