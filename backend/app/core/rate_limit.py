"""
Distributed Rate Limiter for public widget, chat, and handoff endpoints.
Uses Redis INCR+EXPIRE sliding/fixed buckets when Redis is connected, and falls back
automatically to a bounded thread-safe in-memory bucket for single-worker dev/tests.
"""

import logging
import math
import threading
import time
from collections import OrderedDict, deque
from typing import Deque, Optional, Tuple

from fastapi import HTTPException, Request, status

from app.core.config import settings

logger = logging.getLogger("agentforge.rate_limit")

_LOCK = threading.Lock()
_MAX_KEYS = 20_000
_BUCKETS: OrderedDict[str, Deque[float]] = OrderedDict()


def _get_redis_client():
    try:
        from app.enterprise_rag.cache_service import production_cache
        return getattr(production_cache, "_client", None)
    except Exception:
        return None


def get_client_ip(request: Optional[Request]) -> str:
    """
    Resolve client IP safely respecting TRUSTED_PROXY_COUNT.
    Reads from the right side of X-Forwarded-For to prevent client header spoofing.
    """
    if request is None:
        return "unknown"
    trusted_proxies = max(0, int(getattr(settings, "TRUSTED_PROXY_COUNT", 1)))
    if trusted_proxies > 0:
        forwarded = request.headers.get("x-forwarded-for") or ""
        if forwarded:
            ips = [ip.strip() for ip in forwarded.split(",") if ip.strip()]
            if ips:
                idx = max(0, len(ips) - trusted_proxies)
                return ips[idx]
        real_ip = (request.headers.get("x-real-ip") or "").strip()
        if real_ip:
            return real_ip
    return request.client.host if request.client and request.client.host else "unknown"


def check_rate_limit(key: str, limit: int, window_sec: int = 60) -> Tuple[bool, int]:
    """
    Returns (allowed, retry_after_seconds).
    Never fails open to crashing — falls back gracefully to in-memory if Redis errors.
    """
    if not getattr(settings, "RATE_LIMIT_ENABLED", True) or limit <= 0:
        return True, 0

    redis_client = _get_redis_client()
    if redis_client is not None:
        try:
            rkey = f"rl:{key}:{int(time.time() // window_sec)}"
            count = redis_client.incr(rkey)
            if count == 1:
                redis_client.expire(rkey, window_sec + 1)
            if count > limit:
                ttl = int(redis_client.ttl(rkey) or window_sec)
                return False, max(1, ttl)
            return True, 0
        except Exception as exc:
            logger.debug(f"[RateLimit] Redis fallback to memory: {exc}")

    now = time.monotonic()
    cutoff = now - float(window_sec)
    with _LOCK:
        dq = _BUCKETS.get(key)
        if dq is None:
            dq = deque()
            _BUCKETS[key] = dq
            while len(_BUCKETS) > _MAX_KEYS:
                _BUCKETS.popitem(last=False)
        else:
            _BUCKETS.move_to_end(key)

        while dq and dq[0] <= cutoff:
            dq.popleft()

        if len(dq) >= limit:
            retry_after = max(1, math.ceil((dq[0] + window_sec) - now))
            return False, retry_after

        dq.append(now)
        return True, 0


def enforce_rate_limit(key: str, limit: int, window_sec: int = 60, detail: Optional[str] = None) -> None:
    """Raise HTTP 429 with Retry-After when the request exceeds the configured rate limit."""
    allowed, retry_after = check_rate_limit(key, limit=limit, window_sec=window_sec)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=detail or "Too many requests. Please slow down and try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )


def reset_rate_limiter() -> None:
    """Clear in-memory rate limit buckets (used by automated tests)."""
    with _LOCK:
        _BUCKETS.clear()
