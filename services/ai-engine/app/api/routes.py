from typing import Annotated

from fastapi import APIRouter, Depends, Request

from app.core.config import HOST, PORT, Settings
from app.models.provider import ProviderSnapshot, ProviderState
from app.providers.cloud import CloudProvider
from app.schemas.status import (
    HealthResponse,
    ModelSummary,
    ModelsResponse,
    ProvidersResponse,
    ProviderStatus,
    SystemStatusResponse,
)

router = APIRouter(prefix="/api/v1")


async def discover(
    request: Request, include_cloud: bool = False
) -> dict[str, ProviderSnapshot]:
    registry = request.app.state.registry
    if include_cloud:
        return await registry.discover()
    return {"ollama": await registry.providers["ollama"].discover()}


Discovery = Annotated[dict[str, ProviderSnapshot], Depends(discover)]


def provider_statuses(
    request: Request, snapshots: dict[str, ProviderSnapshot]
) -> list[ProviderStatus]:
    statuses = []
    for name, snapshot in snapshots.items():
        provider = request.app.state.registry.providers[name]
        if isinstance(provider, CloudProvider):
            cloud = request.app.state.conversation.cloud
            eligible = (
                snapshot.state == ProviderState.NOT_CHECKED
                and cloud.cloud_enabled
                and not cloud.privacy_mode
                and cloud.routing_policy != "local_only"
            )
            statuses.append(
                ProviderStatus(
                    name=name,
                    status=ProviderState.APPROVAL_REQUIRED
                    if eligible
                    else snapshot.state,
                    display_name=provider.display_name,
                    classification=provider.classification,
                    enabled=bool(provider.config and provider.config.enabled),
                    configuration="configured"
                    if provider.configured
                    else "not_configured",
                    connectivity=ProviderState.NOT_CHECKED,
                    streaming=provider.supports_streaming,
                    approval_required=True,
                    catalog_source="configured",
                )
            )
        else:
            details = (
                dict(
                    display_name=provider.display_name,
                    classification=provider.classification,
                    enabled=True,
                    configuration="configured",
                    connectivity=snapshot.state,
                    streaming=provider.supports_streaming,
                    approval_required=False,
                    catalog_source="installed",
                )
                if len(snapshots) > 1
                else {}
            )
            statuses.append(ProviderStatus(name=name, status=snapshot.state, **details))
    return statuses


@router.get("/health")
async def health() -> HealthResponse:
    return HealthResponse()


@router.get("/system/status", response_model_exclude_none=True)
async def system_status(request: Request, snapshots: Discovery) -> SystemStatusResponse:
    settings: Settings = request.app.state.settings
    healthy = snapshots["ollama"].state == ProviderState.AVAILABLE
    return SystemStatusResponse(
        status="operational" if healthy else "degraded",
        bind_host=HOST,
        bind_port=PORT,
        connect_timeout_seconds=settings.connect_timeout_seconds,
        request_timeout_seconds=settings.request_timeout_seconds,
        providers=provider_statuses(request, snapshots),
    )


@router.get("/providers", response_model_exclude_none=True)
async def providers(request: Request, snapshots: Discovery) -> ProvidersResponse:
    return ProvidersResponse(providers=provider_statuses(request, snapshots))


@router.get("/models", response_model_exclude_none=True)
async def models(
    request: Request, snapshots: Discovery, include_eligibility: bool = False
) -> ModelsResponse:
    settings: Settings = request.app.state.settings
    return ModelsResponse(
        models=[
            ModelSummary(
                provider=provider,
                name=name,
                source="configured" if provider != "ollama" else None,
                verified=False if provider != "ollama" else None,
                generation_allowed=(name in settings.model_allowlist)
                if include_eligibility and provider == "ollama"
                else None,
            )
            for provider, snapshot in snapshots.items()
            for name in snapshot.model_names
        ],
        providers=provider_statuses(request, snapshots),
    )
