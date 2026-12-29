"""
Lightweight cross-worker in-memory cache invalidation over Redis Pub/Sub.
When Redis is disabled or unavailable, publishes are safe no-ops and existing
short local TTLs (15s-60s) continue to bound staleness.
"""

import json
import logging
import os
import threading
from typing import Optional

logger = logging.getLogger("agentforge.cache_sync")

_CHANNEL = "ragentric:cache_invalidate"
_WORKER_ID = f"{os.getpid()}-{id(object())}"
_STARTED = False
_START_LOCK = threading.Lock()


def _get_redis_client():
    try:
        from app.enterprise_rag.cache_service import production_cache
        return getattr(production_cache, "_client", None)
    except Exception:
        return None


def publish_invalidation(
    kind: str,
    company_id: Optional[str] = None,
    agent_id: Optional[str] = None,
    user_id: Optional[str] = None,
) -> None:
    """Broadcast a targeted cache invalidation event to sibling workers."""
    client = _get_redis_client()
    if client is None:
        return
    try:
        payload = json.dumps({
            "origin": _WORKER_ID,
            "kind": kind,
            "company_id": str(company_id) if company_id else None,
            "agent_id": str(agent_id) if agent_id else None,
            "user_id": str(user_id) if user_id else None,
        })
        client.publish(_CHANNEL, payload)
    except Exception as exc:
        logger.debug(f"[CacheSync] Publish skipped: {exc}")


def _apply_local_invalidation(msg: dict) -> None:
    if msg.get("origin") == _WORKER_ID:
        return
    kind = msg.get("kind")
    cid = msg.get("company_id")
    aid = msg.get("agent_id")
    uid = msg.get("user_id")

    try:
        if kind == "agent":
            from app.api.agents import invalidate_agent_caches
            invalidate_agent_caches(company_id=cid, agent_id=aid, _broadcast=False)
        elif kind == "billing" and cid:
            from app.api.billing import invalidate_billing_cache
            from app.api.usage import invalidate_usage_cache
            from app.services.agent_runtime import invalidate_runtime_company_cache
            invalidate_billing_cache(cid)
            invalidate_usage_cache(cid)
            invalidate_runtime_company_cache(cid)
        elif kind == "user_company" and uid:
            from app.core.dependencies import _USER_COMPANY_ID_CACHE
            _USER_COMPANY_ID_CACHE.pop(str(uid), None)
    except Exception as exc:
        logger.debug(f"[CacheSync] Local invalidation error ({kind}): {exc}")


def start_invalidation_listener(stop_event: threading.Event) -> None:
    """Start a single daemon Redis Pub/Sub listener per worker process."""
    global _STARTED
    with _START_LOCK:
        if _STARTED:
            return
        client = _get_redis_client()
        if client is None:
            return
        _STARTED = True

    def _run():
        pubsub = None
        try:
            pubsub = client.pubsub(ignore_subscribe_messages=True)
            pubsub.subscribe(_CHANNEL)
            while not stop_event.is_set():
                message = pubsub.get_message(timeout=1.0)
                if not message or message.get("type") != "message":
                    continue
                raw = message.get("data")
                if isinstance(raw, bytes):
                    raw = raw.decode("utf-8", errors="ignore")
                try:
                    data = json.loads(raw)
                except Exception:
                    continue
                if isinstance(data, dict):
                    _apply_local_invalidation(data)
        except Exception as exc:
            logger.debug(f"[CacheSync] Listener stopped: {exc}")
        finally:
            if pubsub is not None:
                try:
                    pubsub.close()
                except Exception:
                    pass

    threading.Thread(target=_run, daemon=True, name="ragentric-cache-sync").start()
