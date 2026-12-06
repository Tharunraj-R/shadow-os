from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from time import monotonic

from app.core.cloud_config import CloudSettings


class CloudQuotaExceeded(Exception):
    pass


class CloudQuota:
    def __init__(self, config: CloudSettings) -> None:
        self.config = config
        self.active = 0
        self.minute: deque[float] = deque()
        self.day = None
        self.daily_count = 0

    @contextmanager
    def reserve(self) -> Iterator[None]:
        # Every check and mutation runs without yielding on the app event loop.
        now = monotonic()
        day = datetime.now(UTC).date()
        if self.day != day:
            self.day = day
            self.daily_count = 0
        while self.minute and self.minute[0] <= now - 60:
            self.minute.popleft()
        if (
            self.active >= self.config.cloud_max_concurrent_requests
            or len(self.minute) >= self.config.cloud_max_requests_per_minute
            or self.daily_count >= self.config.cloud_max_requests_per_day
        ):
            raise CloudQuotaExceeded()
        self.minute.append(now)
        self.daily_count += 1
        self.active += 1
        try:
            yield
        finally:
            self.active -= 1

