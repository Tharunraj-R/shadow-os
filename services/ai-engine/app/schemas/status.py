from typing import Literal

from pydantic import BaseModel

from app.models.provider import ProviderState


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"


class ProviderStatus(BaseModel):
    name: str
    status: ProviderState
    display_name: str | None = None
    classification: Literal["local", "cloud"] | None = None
    enabled: bool | None = None
    configuration: Literal["configured", "not_configured"] | None = None
    connectivity: ProviderState | None = None
    streaming: bool | None = None
    approval_required: bool | None = None
    catalog_source: Literal["installed", "configured"] | None = None


class ProvidersResponse(BaseModel):
    providers: list[ProviderStatus]


class ModelSummary(BaseModel):
    provider: str
    name: str
    source: Literal["configured"] | None = None
    verified: bool | None = None
    generation_allowed: bool | None = None


class ModelsResponse(ProvidersResponse):
    models: list[ModelSummary]


class SystemStatusResponse(ProvidersResponse):
    status: Literal["operational", "degraded"]
    bind_host: Literal["127.0.0.1"]
    bind_port: Literal[8000]
    connect_timeout_seconds: float
    request_timeout_seconds: float


class ErrorResponse(BaseModel):
    code: str
    message: str
    request_id: str
