from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from ipaddress import ip_address

import httpx
import uvicorn
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from pydantic import HttpUrl, ValidationError
from pydantic_settings import SettingsError
from starlette.exceptions import HTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.api.chat import router as chat_router
from app.api.routes import router
from app.core.cloud_config import CLOUD_NAMES, CloudProviderSettings, CloudSettings
from app.core.config import HOST, PORT, Settings
from app.core.middleware import http_error, request_context, validation_error
from app.providers.cloud import CloudProvider
from app.providers.ollama import OllamaProvider
from app.services.approvals import ApprovalVerifier
from app.services.conversation import ConversationEngine
from app.services.registry import ProviderRegistry


def create_app(
    settings: Settings | None = None,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    cloud_transports: dict[str, httpx.AsyncBaseTransport] | None = None,
    approval_verifier: ApprovalVerifier | None = None,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        config = settings if settings is not None else Settings()
        base_url = config.ollama_base_url
        if transport is None:
            host = (base_url.host or "").strip("[]")
            if host == "localhost":
                base_url = HttpUrl.build(
                    scheme=base_url.scheme,
                    host=HOST,
                    port=base_url.port,
                    path=(base_url.path or "").lstrip("/"),
                )
            else:
                try:
                    is_loopback = ip_address(host).is_loopback
                except ValueError:
                    is_loopback = False
                if not is_loopback:
                    raise ValueError("The Ollama endpoint must use a loopback address.")
        timeout = httpx.Timeout(
            config.request_timeout_seconds, connect=config.connect_timeout_seconds
        )
        async with AsyncExitStack() as stack:
            client = await stack.enter_async_context(
                httpx.AsyncClient(
                    base_url=str(base_url),
                    timeout=timeout,
                    transport=transport,
                    trust_env=False,
                    follow_redirects=False,
                )
            )
            try:
                cloud = CloudSettings()
            except (ValidationError, SettingsError):
                cloud = CloudSettings.model_construct()
            cloud_providers = []
            for name in CLOUD_NAMES:
                try:
                    provider_config = CloudProviderSettings(
                        _env_prefix=f"SHADOW_AI_{name.upper()}_"
                    )
                except (ValidationError, SettingsError):
                    provider_config = None
                cloud_client = None
                if (
                    approval_verifier is not None
                    and provider_config is not None
                    and provider_config.enabled
                    and cloud.cloud_enabled
                    and not cloud.privacy_mode
                    and cloud.routing_policy != "local_only"
                ):
                    cloud_client = await stack.enter_async_context(
                        httpx.AsyncClient(
                            timeout=httpx.Timeout(
                                cloud.cloud_request_timeout_seconds,
                                connect=config.connect_timeout_seconds,
                            ),
                            transport=(cloud_transports or {}).get(name),
                            trust_env=False,
                            follow_redirects=False,
                        )
                    )
                cloud_providers.append(
                    CloudProvider(name, cloud_client, provider_config)
                )
            application.state.settings = config
            registry = ProviderRegistry(
                [
                    OllamaProvider(
                        client,
                        config.request_timeout_seconds,
                        httpx.Timeout(
                            config.generation_timeout_seconds,
                            connect=config.connect_timeout_seconds,
                        ),
                        config.ollama_keep_alive,
                    ),
                    *cloud_providers,
                ]
            )
            application.state.registry = registry
            application.state.conversation = ConversationEngine(
                config, registry, cloud, approval_verifier
            )
            yield

    application = FastAPI(
        title="Shadow AI Engine",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        redirect_slashes=False,
    )
    application.add_middleware(TrustedHostMiddleware, allowed_hosts=[HOST, "localhost"])
    application.middleware("http")(request_context)
    application.add_exception_handler(HTTPException, http_error)
    application.add_exception_handler(RequestValidationError, validation_error)
    application.include_router(router)
    application.include_router(chat_router)
    return application


app = create_app()


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, access_log=False, proxy_headers=False)
