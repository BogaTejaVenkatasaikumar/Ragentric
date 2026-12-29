"""
Response Cache Service for AgentForge.

Caches AI responses for repeated/near-identical questions per agent.
Cache key: SHA-256(agent_id + "|" + normalized_question)
TTL: CACHE_TTL_HOURS (default 24h) from config.

How it works:
  1. Before calling Gemini, check if this question was already answered for this agent.
  2. Cache HIT  → return stored answer instantly (0ms latency, $0 token cost).
  3. Cache MISS → call Gemini normally, then store result for future identical questions.
  4. Cache is tenant+agent scoped — strict isolation between companies.

Normalization strategy:
  - Lowercase + strip whitespace → "What is leave policy?" == "what is leave policy"
  - Collapse repeated spaces/newlines → consistent hashing
  - Strip trailing punctuation that doesn't change meaning
"""

import hashlib
import logging
import re
import time
from collections import OrderedDict
from datetime import datetime, timezone, timedelta
from typing import Optional, Dict, Tuple, List, Any
import numpy as np
from sqlalchemy import text
from sqlalchemy.orm import Session
from app.models.entities import ResponseCache
from app.core.config import settings

logger = logging.getLogger("agentforge.cache")

# Fast 0ms bounded LRU in-memory cache: key -> (company_id, agent_id, answer, expires_timestamp, sources)
_MAX_IN_MEMORY_CACHE = 5000
_IN_MEMORY_CACHE: "OrderedDict[str, Tuple[str, str, str, float, List[Dict[str, Any]]]]" = OrderedDict()

# Tier 2 Semantic Cache: (company_id, agent_id, knowledge_version) -> [(norm_vec, answer, expires_ts, sources)]
_SEMANTIC_CACHE: Dict[Tuple[str, str, int], List[Tuple[np.ndarray, str, float, List[Dict[str, Any]]]]] = {}
_MAX_SEMANTIC_ENTRIES_PER_AGENT = 200


def put_in_memory_cache(
    key: str,
    company_id: str,
    agent_id: str,
    answer: str,
    expires_ts: float,
    sources: Optional[List[Dict[str, Any]]] = None,
) -> None:
    """Insert or refresh an entry in the bounded LRU _IN_MEMORY_CACHE."""
    if _is_fallback_answer(answer):
        return
    _IN_MEMORY_CACHE[key] = (str(company_id), str(agent_id), answer, expires_ts, list(sources or []))
    _IN_MEMORY_CACHE.move_to_end(key)
    while len(_IN_MEMORY_CACHE) > _MAX_IN_MEMORY_CACHE:
        _IN_MEMORY_CACHE.popitem(last=False)


def _is_fallback_answer(text: str) -> bool:
    """Check if an answer is a fallback / unverified message."""
    if not text:
        return True
    lower = text.lower()
    return "couldn't verify" in lower or "could not verify" in lower or "cannot verify" in lower or "not verify that information" in lower


def clear_agent_cache(db: Optional[Session], agent_id: str) -> int:
    """Clear all cached responses for a specific agent (in memory and optionally database) without affecting other tenants."""
    global _IN_MEMORY_CACHE, _SEMANTIC_CACHE
    target_aid = str(agent_id)
    for k in [k for k, v in _IN_MEMORY_CACHE.items() if len(v) >= 2 and v[1] == target_aid]:
        _IN_MEMORY_CACHE.pop(k, None)
    for k in [k for k in _SEMANTIC_CACHE if k[1] == target_aid]:
        _SEMANTIC_CACHE.pop(k, None)

    deleted = 0
    if db is None:
        return deleted
    try:
        deleted = db.query(ResponseCache).filter(
            ResponseCache.agent_id == str(agent_id)
        ).delete()
        db.commit()
    except Exception as e:
        db.rollback()
        logger.warning(f"[Cache] Error clearing cache for agent {agent_id}: {e}")
    logger.info(f"[Cache] Cleared {deleted} cache entries for agent {agent_id}.")
    return deleted


def _normalize_question(question: str) -> str:
    """
    Normalize a question for consistent cache key generation.
    Two questions that differ only in case/punctuation/whitespace
    will produce the same cache key.
    """
    q = question.lower().strip()
    q = re.sub(r'\s+', ' ', q)       # collapse whitespace
    q = q.rstrip('?!.,')             # strip trailing punctuation
    return q


def _make_cache_key(
    agent_id: str,
    normalized_question: str,
    company_id: str = "",
    knowledge_version: int = 1,
) -> str:
    """SHA-256 hex digest scoped by company, agent, knowledge_version, and normalized question."""
    raw = f"{company_id}:{agent_id}:{knowledge_version}:{normalized_question}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def get_cached_response_with_sources(
    db: Session,
    company_id: str,
    agent_id: str,
    question: str,
    knowledge_version: int = 1,
) -> Optional[Tuple[str, List[Dict[str, Any]]]]:
    """
    Look up a cached answer and its sources for this agent+question+knowledge_version.
    Checks bounded LRU in-memory cache first, then PostgreSQL, committing hit_count updates.
    Returns (answer, sources) or None if not found / expired.
    """
    normalized = _normalize_question(question)
    key = _make_cache_key(agent_id, normalized, company_id=str(company_id), knowledge_version=knowledge_version)
    now_ts = time.time()

    # 1. Fast in-memory LRU check
    if key in _IN_MEMORY_CACHE:
        entry_tuple = _IN_MEMORY_CACHE[key]
        c_cid, c_aid, answer, expires_ts = entry_tuple[:4]
        cached_sources = entry_tuple[4] if len(entry_tuple) > 4 else []
        if c_cid == str(company_id) and c_aid == str(agent_id) and expires_ts > now_ts:
            if _is_fallback_answer(answer):
                _IN_MEMORY_CACHE.pop(key, None)
            else:
                _IN_MEMORY_CACHE.move_to_end(key)
                logger.info(f"[Cache] FAST IN-MEM HIT agent={agent_id[:8]} v={knowledge_version} key={key[:12]}...")
                return answer, list(cached_sources or [])
        elif expires_ts <= now_ts:
            _IN_MEMORY_CACHE.pop(key, None)

    # 2. Database check
    now = datetime.now(timezone.utc)
    entry = db.query(ResponseCache).filter(
        ResponseCache.company_id == company_id,
        ResponseCache.agent_id == agent_id,
        ResponseCache.knowledge_version == knowledge_version,
        ResponseCache.cache_key == key,
        ResponseCache.expires_at > now,
    ).first()

    if entry:
        if _is_fallback_answer(entry.answer):
            logger.info(f"[Cache] Found and purged stale fallback cache entry agent={agent_id[:8]} key={key[:12]}...")
            db.delete(entry)
            db.commit()
            return None

        try:
            db.execute(
                text("UPDATE response_cache SET hit_count = hit_count + 1 WHERE id = :id"),
                {"id": entry.id},
            )
            db.commit()
            new_hits = (entry.hit_count or 0) + 1
        except Exception:
            db.rollback()
            new_hits = entry.hit_count or 0

        raw_sources = getattr(entry, "sources_json", None) or []
        sources_list = list(raw_sources) if isinstance(raw_sources, list) else []
        expires_epoch = (
            entry.expires_at.replace(tzinfo=timezone.utc).timestamp()
            if entry.expires_at.tzinfo is None
            else entry.expires_at.timestamp()
        )
        put_in_memory_cache(key, str(company_id), str(agent_id), entry.answer, expires_epoch, sources_list)
        logger.info(
            f"[Cache] DB HIT agent={agent_id[:8]} key={key[:12]}... "
            f"hit #{new_hits}"
        )
        return entry.answer, sources_list

    logger.debug(f"[Cache] MISS agent={agent_id[:8]} key={key[:12]}...")
    return None


def get_cached_response(
    db: Session,
    company_id: str,
    agent_id: str,
    question: str,
    knowledge_version: int = 1,
) -> Optional[str]:
    """Backward-compatible lookup returning only the cached answer text."""
    hit = get_cached_response_with_sources(
        db=db,
        company_id=company_id,
        agent_id=agent_id,
        question=question,
        knowledge_version=knowledge_version,
    )
    return hit[0] if hit else None


def get_semantic_cached_with_sources(
    company_id: str,
    agent_id: str,
    query_embedding: Optional[List[float]],
    knowledge_version: int = 1,
    threshold: Optional[float] = None,
) -> Optional[Tuple[str, List[Dict[str, Any]]]]:
    """
    Tier 2 Semantic Cache Lookup: checks L2-normalized query embeddings scoped by
    (company_id, agent_id, knowledge_version) with cosine similarity >= threshold (default 0.96).
    Returns (answer, sources) or None.
    """
    if not query_embedding:
        return None
    bucket_key = (str(company_id), str(agent_id), int(knowledge_version))
    entries = _SEMANTIC_CACHE.get(bucket_key)
    if not entries:
        return None

    sim_threshold = threshold if threshold is not None else getattr(settings, "SEMANTIC_CACHE_THRESHOLD", 0.96)
    q_vec = np.asarray(query_embedding, dtype=np.float32)
    q_norm = float(np.linalg.norm(q_vec))
    if q_norm <= 0:
        return None
    q_vec = q_vec / q_norm

    now_ts = time.time()
    best_sim = -1.0
    best_answer: Optional[str] = None
    best_sources: List[Dict[str, Any]] = []
    active_entries: List[Tuple[np.ndarray, str, float, List[Dict[str, Any]]]] = []

    for item in entries:
        vec, ans, exp_ts = item[:3]
        src = item[3] if len(item) > 3 else []
        if exp_ts <= now_ts or _is_fallback_answer(ans):
            continue
        active_entries.append((vec, ans, exp_ts, list(src or [])))
        if vec.shape == q_vec.shape:
            sim = float(np.dot(vec, q_vec))
            if sim >= sim_threshold and sim > best_sim:
                best_sim = sim
                best_answer = ans
                best_sources = list(src or [])

    if len(active_entries) != len(entries):
        _SEMANTIC_CACHE[bucket_key] = active_entries

    if best_answer is not None:
        logger.info(
            f"[Cache] SEMANTIC HIT agent={str(agent_id)[:8]} v={knowledge_version} sim={best_sim:.4f}"
        )
        return best_answer, best_sources
    return None


def get_semantic_cached_response(
    company_id: str,
    agent_id: str,
    query_embedding: Optional[List[float]],
    knowledge_version: int = 1,
    threshold: Optional[float] = None,
) -> Optional[str]:
    """Backward-compatible lookup returning only cached answer text."""
    hit = get_semantic_cached_with_sources(
        company_id=company_id,
        agent_id=agent_id,
        query_embedding=query_embedding,
        knowledge_version=knowledge_version,
        threshold=threshold,
    )
    return hit[0] if hit else None


def store_cached_response(
    db: Session,
    company_id: str,
    agent_id: str,
    question: str,
    answer: str,
    input_tokens: int = 0,
    output_tokens: int = 0,
    estimated_cost: float = 0.0,
    commit: bool = True,
    knowledge_version: int = 1,
    query_embedding: Optional[List[float]] = None,
    sources: Optional[List[Dict[str, Any]]] = None,
) -> None:
    """
    Store a new cache entry in memory and DB.
    Never caches unverified/fallback messages.
    """
    if _is_fallback_answer(answer):
        logger.info(f"[Cache] Refusing to cache fallback/unverified response for agent={agent_id[:8]}")
        return

    normalized = _normalize_question(question)
    key = _make_cache_key(agent_id, normalized, company_id=str(company_id), knowledge_version=knowledge_version)
    now = datetime.now(timezone.utc)
    ttl_hours = getattr(settings, "CACHE_TTL_HOURS", 24)
    expires = now + timedelta(hours=ttl_hours)
    sources_list = list(sources or [])

    # Immediately store in fast bounded LRU memory cache
    put_in_memory_cache(key, str(company_id), str(agent_id), answer, expires.timestamp(), sources_list)

    # Store in Tier 2 semantic cache if query embedding is available
    if query_embedding:
        q_vec = np.asarray(query_embedding, dtype=np.float32)
        q_norm = float(np.linalg.norm(q_vec))
        if q_norm > 0:
            q_vec = q_vec / q_norm
            bucket_key = (str(company_id), str(agent_id), int(knowledge_version))
            bucket = _SEMANTIC_CACHE.setdefault(bucket_key, [])
            bucket.append((q_vec, answer, expires.timestamp(), sources_list))
            if len(bucket) > _MAX_SEMANTIC_ENTRIES_PER_AGENT:
                _SEMANTIC_CACHE[bucket_key] = bucket[-_MAX_SEMANTIC_ENTRIES_PER_AGENT:]

    # Upsert entry cleanly in ORM identity map
    existing = db.query(ResponseCache).filter(
        ResponseCache.company_id == company_id,
        ResponseCache.agent_id == agent_id,
        ResponseCache.knowledge_version == knowledge_version,
        ResponseCache.cache_key == key,
    ).first()

    if existing:
        existing.answer = answer
        existing.sources_json = sources_list
        existing.question_normalized = normalized
        existing.expires_at = expires
        existing.input_tokens_saved = input_tokens
        existing.output_tokens_saved = output_tokens
        existing.cost_saved = estimated_cost
    else:
        entry = ResponseCache(
            company_id=company_id,
            agent_id=agent_id,
            knowledge_version=knowledge_version,
            cache_key=key,
            question_normalized=normalized,
            answer=answer,
            sources_json=sources_list,
            hit_count=0,
            input_tokens_saved=input_tokens,
            output_tokens_saved=output_tokens,
            cost_saved=estimated_cost,
            expires_at=expires,
        )
        db.add(entry)
    if commit:
        db.commit()
    logger.info(
        f"[Cache] STORED agent={agent_id[:8]} key={key[:12]}... "
        f"expires={expires.strftime('%Y-%m-%dT%H:%M')}Z"
    )


def purge_expired_cache(db: Session) -> int:
    """Delete all expired cache entries. Safe to call on startup."""
    now = datetime.now(timezone.utc)
    deleted = db.query(ResponseCache).filter(
        ResponseCache.expires_at <= now
    ).delete()
    db.commit()
    if deleted:
        logger.info(f"[Cache] Purged {deleted} expired cache entries.")
    return deleted
