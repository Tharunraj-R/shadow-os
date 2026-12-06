import asyncio
from collections.abc import Iterator
from contextlib import contextmanager

from app.core.cloud_config import CloudSettings
from app.core.config import Settings
from app.models.chat import ChatMessage, Generation
from app.models.provider import ProviderState
from app.providers.base import AIProvider, ProviderError
from app.providers.cloud import CloudProvider, Outbound
from app.schemas.chat import ChatRequest
from app.services.approvals import ApprovalScope, ApprovalVerifier, DenyCloudApproval
from app.services.registry import ProviderRegistry
from app.services.usage_limits import CloudQuota, CloudQuotaExceeded


class ChatError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.message = message


def provider_error(error: ProviderError) -> ChatError:
    return {
        ProviderState.TIMEOUT: ChatError(
            504, "generation_timeout", "Generation timed out."
        ),
        ProviderState.UNAVAILABLE: ChatError(
            503, "provider_unavailable", "Ollama is unavailable."
        ),
        ProviderState.INVALID_RESPONSE: ChatError(
            502, "invalid_upstream_response", "Ollama returned an invalid response."
        ),
        ProviderState.INTERRUPTED: ChatError(
            502, "generation_interrupted", "The upstream response was interrupted."
        ),
    }[error.state]


class ConversationEngine:
    def __init__(
        self,
        settings: Settings,
        registry: ProviderRegistry,
        cloud: CloudSettings,
        verifier: ApprovalVerifier | None,
    ) -> None:
        self.cloud = cloud
        self.verifier = verifier if verifier is not None else DenyCloudApproval()
        self.cloud_quota = CloudQuota(cloud)
        self.settings = settings
        self.registry = registry
        self.active = 0

    @contextmanager
    def reserve(self, provider: AIProvider) -> Iterator[None]:
        if isinstance(provider, CloudProvider):
            try:
                with self.cloud_quota.reserve():
                    yield
            except CloudQuotaExceeded:
                raise ChatError(
                    429, "provider_quota_exceeded", "Cloud quota is exhausted."
                ) from None
            return
        # This check and increment run without yielding on the app's event loop.
        if self.active >= self.settings.max_concurrent_generations:
            raise ChatError(
                429, "capacity_occupied", "Generation capacity is occupied."
            )
        self.active += 1
        try:
            yield
        finally:
            self.active -= 1

    def resolve(self, body: ChatRequest) -> tuple[AIProvider, Generation]:
        provider = self.registry.providers.get(body.provider)
        if provider is None:
            raise ChatError(422, "unsupported_provider", "Provider is unsupported.")
        if isinstance(provider, CloudProvider):
            return provider, self.resolve_cloud(provider, body)
        if self.cloud.routing_policy == "manual" and not {"provider", "model"}.issubset(
            body.model_fields_set
        ):
            raise ChatError(
                422, "invalid_request", "Select a provider and model explicitly."
            )
        if body.model not in self.settings.model_allowlist:
            raise ChatError(422, "model_disallowed", "Model is not enabled.")
        options = body.options
        context = options.context_window or self.settings.context_window
        output = options.max_tokens or self.settings.max_generated_tokens
        if (
            context > self.settings.context_window
            or output > self.settings.max_generated_tokens
        ):
            raise ChatError(
                422, "invalid_request", "Generation options exceed server limits."
            )
        return provider, Generation(
            model=body.model,
            messages=(
                ChatMessage("system", self.settings.system_prompt),
                *(
                    ChatMessage(message.role, message.content)
                    for message in body.messages
                ),
            ),
            temperature=(
                self.settings.temperature
                if options.temperature is None
                else options.temperature
            ),
            context_window=context,
            max_tokens=output,
        )

    def resolve_cloud(self, provider: CloudProvider, body: ChatRequest) -> Generation:
        config = provider.config
        if self.cloud.privacy_mode:
            raise ChatError(
                403, "privacy_mode_enabled", "Privacy mode prohibits cloud generation."
            )
        if self.cloud.routing_policy == "local_only" or not self.cloud.cloud_enabled:
            raise ChatError(403, "cloud_disabled", "Cloud generation is disabled.")
        if config is not None and not config.enabled:
            raise ChatError(403, "provider_disabled", "Cloud provider is disabled.")
        if config is None or not provider.configured:
            raise ChatError(
                503, "provider_not_configured", "Cloud provider is not configured."
            )
        if (
            "model" not in body.model_fields_set
            or body.model not in config.model_allowlist
        ):
            raise ChatError(
                422, "model_not_allowed", "Select an explicitly allowed cloud model."
            )
        options = body.options
        if options.context_window is not None or (
            options.temperature is not None
            and (
                provider.name == "openai"
                or (provider.name == "claude" and options.temperature > 1)
            )
        ):
            raise ChatError(
                422,
                "unsupported_provider_option",
                "Unsupported cloud generation option.",
            )
        output = options.max_tokens or min(
            self.settings.max_generated_tokens, self.cloud.cloud_max_output_tokens
        )
        if output > self.cloud.cloud_max_output_tokens:
            raise ChatError(422, "invalid_request", "Output exceeds the cloud limit.")
        return Generation(
            model=body.model,
            messages=(
                ChatMessage("system", self.settings.system_prompt),
                *(
                    ChatMessage(message.role, message.content)
                    for message in body.messages
                ),
            ),
            temperature=options.temperature,
            context_window=self.settings.context_window,
            max_tokens=output,
        )

    async def authorize_cloud(
        self, body: ChatRequest, generation: Generation, outbound: Outbound
    ) -> None:
        if len(outbound.body) > self.cloud.cloud_max_input_bytes:
            raise ChatError(
                413, "request_too_large", "Cloud request exceeds the input size limit."
            )
        if body.approval_reference is None:
            raise ChatError(
                403, "cloud_approval_required", "Verified cloud approval is required."
            )
        categories = {"system_instructions", "user_message"}
        if len(body.messages) > 1:
            categories.add("conversation_history")
        scope = ApprovalScope(
            provider=outbound.provider,
            model=outbound.model,
            destination=outbound.url,
            request_digest=outbound.digest,
            max_output_tokens=generation.max_tokens,
            max_input_bytes=self.cloud.cloud_max_input_bytes,
            max_duration_seconds=self.cloud.cloud_request_timeout_seconds,
            data_categories=frozenset(categories),
        )
        try:
            async with asyncio.timeout(self.cloud.cloud_request_timeout_seconds):
                approved = await self.verifier.verify_and_consume(
                    body.approval_reference, scope
                )
        except Exception:
            approved = False
        if approved is not True:
            raise ChatError(
                403, "invalid_cloud_approval", "Cloud approval could not be verified."
            )

    async def check_installation(self, provider: AIProvider, model: str) -> None:
        snapshot = await provider.discover()
        if snapshot.state == ProviderState.TIMEOUT:
            raise ChatError(504, "discovery_timeout", "Model discovery timed out.")
        if snapshot.state != ProviderState.AVAILABLE:
            raise provider_error(ProviderError(snapshot.state))
        if model not in snapshot.model_names:
            raise ChatError(422, "model_not_installed", "Model is not installed.")
