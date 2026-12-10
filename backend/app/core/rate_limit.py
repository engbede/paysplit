"""In-process sliding-window rate limiter for auth, KYC, resolve, and Run Now routes."""

from __future__ import annotations

import threading
import time
from collections import defaultdict, deque

from fastapi import Request, status

from app.core.exceptions import ApiError


class SlidingWindowRateLimiter:
    """Simple bounded sliding-window rate limiter."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self.enabled: bool = True

    def clear(self) -> None:
        with self._lock:
            self._buckets.clear()

    def check(self, key: str, *, limit: int, window_seconds: int = 60) -> None:
        if not self.enabled:
            return
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            q = self._buckets[key]
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= limit:
                raise ApiError(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    code="RATE_LIMITED",
                    message="Too many requests. Please wait before trying again.",
                    headers={"Retry-After": str(window_seconds)},
                )
            q.append(now)


rate_limiter = SlidingWindowRateLimiter()


def enforce_rate_limit(scope: str, limit: int = 10, window_seconds: int = 60):
    async def _dep(request: Request) -> None:
        client_ip = request.client.host if request.client else "unknown"
        rate_limiter.check(f"{scope}:{client_ip}", limit=limit, window_seconds=window_seconds)

    return _dep
