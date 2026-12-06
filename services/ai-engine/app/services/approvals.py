from dataclasses import dataclass
from typing import Literal, Protocol


@dataclass(frozen=True)
class ApprovalScope:
    provider: str
    model: str
    destination: str
    request_digest: str
    max_output_tokens: int
    max_input_bytes: int
    max_duration_seconds: float
    data_categories: frozenset[str]
    capability: Literal["EXTERNAL_API_ACCESS"] = "EXTERNAL_API_ACCESS"


class ApprovalVerifier(Protocol):
    async def verify_and_consume(self, reference: str, scope: ApprovalScope) -> bool:
        """Resolve trusted user identity independently of the reference.

        Match every scope field and the authenticated user's identity against
        the grant. Verify the unique grant identifier and its issue and expiry
        times. Atomically mark the grant used before returning True. A caller's
        reference is only a lookup hint and confers no authority.
        """


class DenyCloudApproval:
    async def verify_and_consume(self, reference: str, scope: ApprovalScope) -> bool:
        return False

