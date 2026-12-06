from dataclasses import dataclass
from enum import StrEnum


class ProviderState(StrEnum):
    AVAILABLE = "available"
    UNAVAILABLE = "unavailable"
    TIMEOUT = "timeout"
    INVALID_RESPONSE = "invalid_response"
    INTERRUPTED = "interrupted"
    DISABLED = "disabled"
    NOT_CONFIGURED = "not_configured"
    NOT_CHECKED = "not_checked"
    APPROVAL_REQUIRED = "approval_required"


@dataclass(frozen=True)
class ProviderSnapshot:
    state: ProviderState
    model_names: tuple[str, ...] = ()
