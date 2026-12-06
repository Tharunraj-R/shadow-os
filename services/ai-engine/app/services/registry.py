import asyncio
from collections.abc import Iterable

from app.models.provider import ProviderSnapshot
from app.providers.base import AIProvider


class ProviderRegistry:
    def __init__(self, providers: Iterable[AIProvider]) -> None:
        self.providers: dict[str, AIProvider] = {}
        for provider in providers:
            if provider.name in self.providers:
                raise ValueError(f"Duplicate provider: {provider.name}")
            self.providers[provider.name] = provider

    async def discover(self) -> dict[str, ProviderSnapshot]:
        results = await asyncio.gather(*(provider.discover() for provider in self.providers.values()))
        return dict(zip(self.providers, results, strict=True))
