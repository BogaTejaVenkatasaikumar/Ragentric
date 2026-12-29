"""
Ragentric Enterprise RAG Platform: Layer 4 & Layer 5 - High-Performance Multi-Tier Cache
Implements:
  - Tier 1: Fast-Path Gate (<3ms) with pre-compiled regex/keyword sets for zero-I/O responses
  - Tier 2: Redis L1 Exact Match (<3ms) with orjson binary serialization and pipelined UNLINK
  - Tier 3: PostgreSQL Semantic Cache (<12ms) with HNSW cosine similarity >= 0.94
"""

import os
import re
import time
import hashlib
import logging
from typing import Optional, Dict, Any, Tuple, List
import orjson
import redis

from app.enterprise_rag.config import enterprise_settings

logger = logging.getLogger("ragentric.enterprise.cache")

# ── Pre-Compiled Fast-Path Regexes & Keywords (Tier 1 <3ms Gate) ───────────────
_RE_GREETINGS = re.compile(
    r"^(hi|hello|hey|good\s+morning|good\s+afternoon|good\s+evening|howdy|greetings)[\s!.,?]*$",
    re.IGNORECASE
)
_RE_HOURS = re.compile(
    r"\b(operating\s+hours|business\s+hours|office\s+hours|what\s+are\s+your\s+hours|when\s+are\s+you\s+open|opening\s+time|closing\s+time)\b",
    re.IGNORECASE
)
_RE_CONTACT = re.compile(
    r"\b(contact\s+support|support\s+phone|support\s+email|phone\s+number|reach\s+out|human\s+support|contact\s+number|escalation\s+contact|talk\s+to\s+human|speak\s+with\s+agent)\b",
    re.IGNORECASE
)


def check_fast_path(
    user_message: str,
    agent_cfg: Dict[str, Any],
    agent_name: str = "Assistant",
    company_contact: Optional[str] = None
) -> Optional[Dict[str, Any]]:
    """
    Tier 1 Fast-Path Gate: Pre-compiled regex and keyword set lookups.
    Executes in < 3ms with zero I/O, zero DB, and zero LLM calls.
    Returns response dict or None if query requires knowledge retrieval.
    """
    msg = user_message.strip()
    if not msg:
        return None

    # 1. Pure Greeting Fast-Path
    if _RE_GREETINGS.match(msg) or (len(msg.split()) <= 2 and _RE_GREETINGS.match(msg.split()[0])):
        welcome = agent_cfg.get("welcome_message") or f"Hello! I am {agent_name}. How can I assist you today?"
        return {
            "tier": "tier1_fast_path",
            "type": "greeting",
            "response": welcome,
            "sources": []
        }

    # 2. Operating Hours Fast-Path
    op_hours = agent_cfg.get("operating_hours") or agent_cfg.get("business_hours")
    if op_hours and _RE_HOURS.search(msg):
        ans = f"Our official operating hours are: **{op_hours}**."
        return {
            "tier": "tier1_fast_path",
            "type": "operating_hours",
            "response": ans,
            "sources": [{"title": "Agent Settings (Operating Hours)", "snippet": str(op_hours), "source_type": "setting"}]
        }

    # 3. Support & Escalation Contact Fast-Path
    esc_contact = agent_cfg.get("escalation_contact") or company_contact
    if esc_contact and _RE_CONTACT.search(msg):
        ans = f"You can reach our official support team directly at: **{esc_contact}**."
        return {
            "tier": "tier1_fast_path",
            "type": "escalation_contact",
            "response": ans,
            "sources": [{"title": "Agent Settings (Support Contact)", "snippet": str(esc_contact), "source_type": "setting"}]
        }

    return None


# ── Redis Cache Manager with orjson & In-Process L1 Fallback ───────────────────
class RedisCacheManager:
    """
    High-performance distributed cache manager utilizing Redis connection pools
    with orjson binary serialization and in-process L1 memory fallback.
    """

    def __init__(self, redis_url: Optional[str] = None):
        self.redis_url = redis_url or enterprise_settings.REDIS_URL
        self._pool: Optional[redis.ConnectionPool] = None
        self._client: Optional[redis.Redis] = None
        # In-memory L1 fallback cache: key -> (payload_dict, expire_timestamp)
        self._l1_cache: Dict[str, Tuple[Dict[str, Any], float]] = {}
        self._init_redis_client()

    def _init_redis_client(self) -> None:
        """Initializes Redis ConnectionPool with fast timeouts (respecting REDIS_ENABLED)."""
        try:
            from app.core.config import settings as app_settings
            if not getattr(app_settings, "REDIS_ENABLED", True):
                logger.info("[RedisCache] REDIS_ENABLED=false — using in-memory L1 cache.")
                self._client = None
                return
        except Exception:
            pass
        try:
            self._pool = redis.ConnectionPool.from_url(
                self.redis_url,
                max_connections=enterprise_settings.REDIS_POOL_MAX_CONNECTIONS,
                decode_responses=False,  # Raw bytes for ultra-fast orjson
                socket_timeout=0.05,     # 50ms socket timeout
                socket_connect_timeout=0.05,
                health_check_interval=30
            )
            self._client = redis.Redis(connection_pool=self._pool)
            self._client.ping()
            logger.info("[RedisCache] Connected to Redis with binary orjson acceleration.")
        except Exception as e:
            logger.warning(f"[RedisCache] Redis connection failed ({e}). Using in-memory L1 cache.")
            self._client = None

    @staticmethod
    def normalize_query(query: str) -> str:
        """Normalizes input text for deterministic hashing."""
        q = query.lower().strip()
        q = re.sub(r"\s+", " ", q)
        q = q.rstrip("?!.,;:")
        return q

    @classmethod
    def generate_cache_key(cls, agent_id: str, query: str) -> str:
        """SHA-256 cache key matching enterprise specification."""
        normalized_q = cls.normalize_query(query)
        raw_key = f"{agent_id}|{normalized_q}"
        digest = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
        return f"rag:v1:{agent_id}:{digest}"

    def get_cached_response(self, agent_id: str, query: str) -> Optional[Dict[str, Any]]:
        """Retrieves cached response payload checking in-memory L1 and Redis L2."""
        cache_key = self.generate_cache_key(agent_id, query)
        now_ts = time.time()

        # 1. In-Memory L1 Cache Check (<0.001ms)
        if cache_key in self._l1_cache:
            payload, expires_ts = self._l1_cache[cache_key]
            if expires_ts > now_ts:
                return payload
            else:
                del self._l1_cache[cache_key]

        # 2. Redis L2 Check (<1.5ms) with orjson
        if self._client is not None:
            try:
                raw_bytes = self._client.get(cache_key)
                if raw_bytes:
                    payload = orjson.loads(raw_bytes)
                    ttl = self._client.ttl(cache_key)
                    if ttl > 0:
                        self._l1_cache[cache_key] = (payload, now_ts + ttl)
                    return payload
            except Exception as e:
                logger.debug(f"[RedisCache] Redis GET bypass: {e}")

        return None

    def set_cached_response(
        self,
        agent_id: str,
        query: str,
        payload: Dict[str, Any],
        ttl_seconds: Optional[int] = None
    ) -> bool:
        """Stores response payload in L1 memory and L2 Redis."""
        msg_text = payload.get("message", "").lower()
        if not msg_text or "couldn't verify" in msg_text or "could not verify" in msg_text:
            return False

        cache_key = self.generate_cache_key(agent_id, query)
        ttl = ttl_seconds or enterprise_settings.CACHE_DEFAULT_TTL_SEC
        now_ts = time.time()

        self._l1_cache[cache_key] = (payload, now_ts + ttl)

        if self._client is not None:
            try:
                raw_bytes = orjson.dumps(payload)
                self._client.setex(name=cache_key, time=ttl, value=raw_bytes)
                return True
            except Exception as e:
                logger.debug(f"[RedisCache] Redis SET error: {e}")
                return False

        return True

    def clear_agent_cache(self, agent_id: str) -> int:
        """Invalidates all cached responses for an agent using non-blocking UNLINK."""
        prefix = f"rag:v1:{agent_id}:"
        count = 0

        # Clear in-memory
        keys_to_del = [k for k in self._l1_cache if k.startswith(prefix)]
        for k in keys_to_del:
            del self._l1_cache[k]
            count += 1

        # Clear Redis via pipelined SCAN + UNLINK
        if self._client is not None:
            try:
                batch = []
                for key in self._client.scan_iter(match=f"{prefix}*", count=250):
                    batch.append(key)
                    if len(batch) >= 250:
                        self._client.unlink(*batch)
                        count += len(batch)
                        batch.clear()
                if batch:
                    self._client.unlink(*batch)
                    count += len(batch)
            except Exception as e:
                logger.warning(f"[RedisCache] Redis UNLINK failed for {agent_id}: {e}")

        return count


# ── Production Cache Manager (Tier 2 Redis + Tier 3 Semantic Cache) ────────────
class ProductionCacheManager:
    """
    Production-grade multi-tier cache manager for Ragentric:
    - Tier 2: Redis L1 exact match with orjson binary serialization (<3ms)
    - Tier 3: PostgreSQL semantic_cache via pgvector cosine similarity >= 0.94 (<12ms)
    - Non-blocking pipelined cache invalidation via SCAN + UNLINK
    """

    def __init__(self, redis_url: Optional[str] = None):
        redis_target = redis_url or enterprise_settings.REDIS_URL
        self._fallback_manager = cache_manager
        self.redis_client: Optional[redis.Redis] = None
        # Tracks (company_id, agent_id) pairs that currently have rows in semantic_cache
        # so empty tables skip remote PostgreSQL HNSW queries in <0.001ms.
        self._semantic_active_agents: set[Tuple[str, str]] = set()
        self._semantic_index_expires_at: float = 0.0
        self._semantic_refreshing: bool = False
        if self._fallback_manager._client is not None or (
            redis_target != self._fallback_manager.redis_url and self._redis_enabled()
        ):
            try:
                self.redis_client = redis.Redis.from_url(
                    redis_target,
                    decode_responses=False,  # Binary bytes for orjson
                    socket_timeout=0.05,
                    socket_connect_timeout=0.05,
                    retry_on_timeout=False,
                )
                self.redis_client.ping()
            except Exception:
                self.redis_client = None

    @staticmethod
    def _redis_enabled() -> bool:
        try:
            from app.core.config import settings as app_settings
            return bool(getattr(app_settings, "REDIS_ENABLED", True))
        except Exception:
            return True

    def refresh_semantic_cache_index(self, force: bool = False, background: bool = False) -> None:
        """
        Refreshes active (company_id, agent_id) pairs in semantic_cache every 60s.
        When background=True (used on the request hot path), runs stale-while-revalidate
        in a coalesced daemon thread so chat requests NEVER block on a remote Neon read.
        """
        now = time.monotonic()
        if not force and now < self._semantic_index_expires_at:
            return
        if background:
            if self._semantic_refreshing:
                return
            import threading
            self._semantic_refreshing = True
            # Extend expiry briefly to prevent a thundering herd while refreshing
            self._semantic_index_expires_at = now + 15.0

            def _bg():
                try:
                    self._refresh_semantic_index_sync()
                finally:
                    self._semantic_refreshing = False

            threading.Thread(target=_bg, name="semantic-cache-refresh", daemon=True).start()
            return
        self._refresh_semantic_index_sync()

    def _refresh_semantic_index_sync(self) -> None:
        now = time.monotonic()
        from app.enterprise_rag.db_pool import get_db_connection
        try:
            with get_db_connection() as conn:
                if getattr(conn, "closed", 1) == 0 and not getattr(conn, "autocommit", False):
                    conn.rollback()
                old_ac = conn.autocommit
                conn.autocommit = True
                try:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT DISTINCT company_id, agent_id FROM semantic_cache WHERE expires_at > NOW();"
                        )
                        rows = cur.fetchall()
                finally:
                    conn.autocommit = old_ac
            self._semantic_active_agents = {(str(r[0]), str(r[1])) for r in rows}
            self._semantic_index_expires_at = now + 60.0
        except Exception as e:
            logger.debug(f"[ProductionCacheManager] semantic index refresh skipped: {e}")
            self._semantic_index_expires_at = now + 15.0

    @staticmethod
    def _build_l1_key(company_id: str, agent_id: str, query: str, knowledge_version: int = 1) -> str:
        normalized = " ".join(query.strip().lower().split()).rstrip("?!.,;:")
        digest = hashlib.sha256(f"{company_id}:{agent_id}:{knowledge_version}:{normalized}".encode("utf-8")).hexdigest()
        return f"rag:v1:{company_id}:{agent_id}:{knowledge_version}:{digest}"

    def get_l1_exact(
        self,
        company_id: str,
        agent_id: str,
        query: str,
        knowledge_version: int = 1,
    ) -> Optional[Dict[str, Any]]:
        """Tier 2: Redis L1 Exact Match (<3ms) using orjson binary loads."""
        key = self._build_l1_key(company_id, agent_id, query, knowledge_version=knowledge_version)
        if self.redis_client:
            try:
                raw_bytes = self.redis_client.get(key)
                if raw_bytes:
                    return orjson.loads(raw_bytes)
            except Exception as exc:
                logger.debug(f"[ProductionCacheManager] Redis L1 bypass: {exc}")

        # In-memory L1 fallback scoped with knowledge_version
        cached = self._fallback_manager.get_cached_response(f"{agent_id}:v{knowledge_version}", query)
        if cached:
            return {"response": cached.get("message", ""), "sources": cached.get("sources", [])}
        return None

    def set_l1_exact(
        self,
        company_id: str,
        agent_id: str,
        query: str,
        payload: Dict[str, Any],
        ttl_seconds: int = 86400,
        knowledge_version: int = 1,
    ) -> None:
        """Stores in Tier 2 Redis with orjson binary dumps."""
        key = self._build_l1_key(company_id, agent_id, query, knowledge_version=knowledge_version)
        if self.redis_client:
            try:
                raw_bytes = orjson.dumps(payload)
                self.redis_client.setex(key, ttl_seconds, raw_bytes)
            except Exception as exc:
                logger.debug(f"[ProductionCacheManager] Redis L1 write skipped: {exc}")

        self._fallback_manager.set_cached_response(
            f"{agent_id}:v{knowledge_version}",
            query,
            {"message": payload.get("response", ""), "sources": payload.get("sources", [])},
            ttl_seconds,
        )

    def has_semantic_entries(self, company_id: str, agent_id: str) -> bool:
        """Non-blocking O(1) check whether semantic_cache may have rows for (company_id, agent_id)."""
        if time.monotonic() >= self._semantic_index_expires_at:
            self.refresh_semantic_cache_index(force=False, background=True)
        return (str(company_id), str(agent_id)) in self._semantic_active_agents

    def get_semantic_match(
        self,
        company_id: str,
        agent_id: str,
        query_embedding: List[float],
        similarity_threshold: float = 0.96,
        knowledge_version: int = 1,
    ) -> Optional[Dict[str, Any]]:
        """
        Tier 3: PostgreSQL Semantic Cache (single-RTT autocommit read).
        Skips remote DB completely when semantic_cache has no rows for (company_id, agent_id)
        and refreshes the active-agent index strictly in background (never blocks requests).
        """
        if not self.has_semantic_entries(company_id, agent_id):
            return None

        from psycopg2.extras import RealDictCursor
        from app.enterprise_rag.db_pool import get_db_connection

        max_distance = 1.0 - similarity_threshold
        sql = """
        SELECT
            response_text,
            sources,
            1.0 - (query_embedding <=> %s::vector) AS similarity
        FROM semantic_cache
        WHERE company_id = %s
          AND agent_id = %s
          AND COALESCE(knowledge_version, 1) = %s
          AND expires_at > NOW()
          AND (query_embedding <=> %s::vector) <= %s
        ORDER BY query_embedding <=> %s::vector
        LIMIT 1;
        """
        try:
            with get_db_connection() as conn:
                if getattr(conn, "closed", 1) == 0 and not getattr(conn, "autocommit", False):
                    conn.rollback()
                old_ac = conn.autocommit
                conn.autocommit = True
                try:
                    with conn.cursor(cursor_factory=RealDictCursor) as cur:
                        cur.execute(
                            sql,
                            (
                                query_embedding,
                                str(company_id),
                                str(agent_id),
                                int(knowledge_version),
                                query_embedding,
                                max_distance,
                                query_embedding,
                            ),
                        )
                        row = cur.fetchone()
                finally:
                    conn.autocommit = old_ac
                if row:
                    res = dict(row)
                    if isinstance(res.get("sources"), str):
                        try:
                            res["sources"] = orjson.loads(res["sources"])
                        except Exception:
                            pass
                    return res
        except Exception as e:
            logger.debug(f"[ProductionCacheManager] Semantic match query failed: {e}")
            return None

    def set_semantic_match(
        self,
        company_id: str,
        agent_id: str,
        query_text: str,
        query_embedding: List[float],
        response_text: str,
        sources: List[Dict[str, Any]],
        ttl_hours: int = 24,
        knowledge_version: int = 1,
    ) -> None:
        """Stores grounded response in PostgreSQL semantic_cache table."""
        from app.enterprise_rag.db_pool import get_db_connection

        sql = """
        INSERT INTO semantic_cache
            (company_id, agent_id, knowledge_version, query_text, query_embedding, response_text, sources, expires_at)
        VALUES
            (%s, %s, %s, %s, %s::vector, %s, %s::jsonb, NOW() + (%s || ' hours')::interval);
        """
        try:
            sources_json_str = orjson.dumps(sources).decode("utf-8")
            with get_db_connection() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        sql,
                        (
                            str(company_id),
                            str(agent_id),
                            int(knowledge_version),
                            query_text,
                            query_embedding,
                            response_text,
                            sources_json_str,
                            str(ttl_hours),
                        ),
                    )
                conn.commit()
                self._semantic_active_agents.add((str(company_id), str(agent_id)))
                self._semantic_index_expires_at = max(self._semantic_index_expires_at, time.monotonic() + 60.0)
        except Exception as e:
            logger.warning(f"[ProductionCacheManager] Failed to insert semantic cache: {e}")

    def invalidate_agent_cache(self, company_id: str, agent_id: str, clear_pg: bool = True) -> None:
        """Non-blocking cursor SCAN + UNLINK in Redis + optional PostgreSQL semantic cache purge."""
        self._semantic_active_agents.discard((str(company_id), str(agent_id)))
        from app.enterprise_rag.db_pool import get_db_connection

        pattern = f"rag:v1:{company_id}:{agent_id}:*"
        if self.redis_client:
            try:
                batch = []
                for key in self.redis_client.scan_iter(match=pattern, count=250):
                    batch.append(key)
                    if len(batch) >= 250:
                        self.redis_client.unlink(*batch)
                        batch.clear()
                if batch:
                    self.redis_client.unlink(*batch)
            except Exception as exc:
                logger.warning(f"Redis invalidation failed for agent {agent_id}: {exc}")

        # Clear in-memory
        self._fallback_manager.clear_agent_cache(agent_id)

        # Clear PostgreSQL semantic cache
        if not clear_pg:
            return
        try:
            with get_db_connection() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "DELETE FROM semantic_cache WHERE company_id = %s AND agent_id = %s;",
                        (str(company_id), str(agent_id)),
                    )
                conn.commit()
        except Exception as e:
            logger.warning(f"[ProductionCacheManager] Failed purging Postgres semantic_cache: {e}")


# ── Global Singletons ──────────────────────────────────────────────────────────
cache_manager = RedisCacheManager()
production_cache = ProductionCacheManager()
