from abc import ABC, abstractmethod
from collections.abc import AsyncGenerator
from typing import Literal

from app.models.chat import Completion, Generation
from app.models.provider import ProviderSnapshot, ProviderState


class ProviderError(Exception):
    def __init__(self, state: ProviderState) -> None:
        self.state = state
        super().__init__(state.value)


class AIProvider(ABC):
    name: str
    display_name: str
    classification: Literal["local", "cloud"]
    supports_streaming = True

    @abstractmethod
    async def discover(self) -> ProviderSnapshot:
        """Report provider availability and installed model names."""

    @abstractmethod
    async def generate(self, generation: Generation) -> Completion:
        """Generate one complete assistant message."""

    @abstractmethod
    def stream(self, generation: Generation) -> AsyncGenerator[str | Completion, None]:
        """Yield text deltas followed by one terminal completion."""
