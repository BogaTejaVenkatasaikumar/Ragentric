"""
Lightweight RAG & Generation Latency Evaluation Harness.

Measures:
  1. Query embedding latency (cold API call vs LRU cache hit)
  2. PostgreSQL single-pass CTE hybrid search latency (p50 / p95) and hit scores
  3. Catalog single-CTE hybrid search smoke check (ensures SET LOCAL + CTE works in SQLAlchemy)
  4. Gemini async streaming TTFT & completion latency (cold vs warm HTTP/2 keep-alive)

Usage:
  cd backend
  python scripts/eval_rag.py
"""

import asyncio
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from sqlalchemy import text
from app.core.config import settings
from app.core.database import SessionLocal, engine
from app.enterprise_rag.search_service import execute_hybrid_search, get_search_engine
from app.providers.gemini_provider import GeminiProvider
from app.services.catalog_service import CatalogService
from app.services.knowledge_service import encode_query_cached


def _pct(vals: list[float], p: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round((p / 100.0) * (len(s) - 1)))))
    return s[idx]


async def _bench_gemini_ttft() -> None:
    if not settings.GOOGLE_API_KEY:
        print("\n[LLM] GOOGLE_API_KEY not set — skipping live TTFT benchmark.")
        return
    provider = GeminiProvider(api_key=settings.GOOGLE_API_KEY, model=settings.GEMINI_MODEL)
    print(f"\n[LLM] Async streaming TTFT ({provider.model_name}, watchdog={settings.LLM_TTFT_WATCHDOG_SEC}s):")
    for label, prompt in [
        ("cold", "Summarize in one sentence what RAG is."),
        ("warm", "List two benefits of hybrid search in bullets."),
    ]:
        t0 = time.perf_counter()
        ttft = None
        chunks = []
        async for piece in provider.generate_chat_response_stream_async(
            system_prompt="You are a concise assistant.",
            messages=[{"role": "user", "content": prompt}],
            context_sources=[
                {
                    "title": "Architecture",
                    "snippet": "RAG grounds answers in retrieved documents. Hybrid search combines dense vector similarity and lexical BM25/GIN matching for higher recall and precision.",
                    "source_type": "document",
                }
            ],
            fallback_message="I couldn't verify that.",
            max_output_tokens=120,
            route_mode="fast",
        ):
            if ttft is None and piece:
                ttft = (time.perf_counter() - t0) * 1000
            if piece:
                chunks.append(piece)
        total = (time.perf_counter() - t0) * 1000
        meta = provider.last_stream_meta or {}
        print(f"  {label}: TTFT={ttft or -1:.0f}ms  total={total:.0f}ms  model={meta.get('model')}  chars={len(''.join(chunks))}")


def main() -> None:
    print("=== Ragentric RAG & Generation Eval Harness ===")

    # Pick an active agent that has chunks in document_chunks
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT company_id, agent_id, COUNT(*) AS cnt "
                "FROM document_chunks GROUP BY 1, 2 ORDER BY cnt DESC LIMIT 1"
            )
        ).fetchone()
    if not row:
        print("[RAG] No rows in document_chunks — skipping retrieval benchmark.")
        return
    company_id, agent_id, chunk_count = str(row[0]), str(row[1]), int(row[2])
    print(f"[RAG] Target agent={agent_id} company={company_id} chunks={chunk_count}")

    queries = [
        "what is the main topic covered in this document",
        "key definitions and core concepts",
        "formulas or important metrics",
        "summary and conclusion",
        "how does this work and what are the limitations",
    ]

    # 1. Embedding latency (cold vs warm LRU)
    eng = get_search_engine()
    print(f"[Embed] active_model={eng._active_embedding_model}")
    cold_embs = []
    cached_embs = []
    q_vecs = {}
    for q in queries:
        t0 = time.perf_counter()
        v = encode_query_cached(q)
        cold_embs.append((time.perf_counter() - t0) * 1000)
        q_vecs[q] = v

        t1 = time.perf_counter()
        encode_query_cached(q)
        cached_embs.append((time.perf_counter() - t1) * 1000)
    print(
        f"  cold p50={_pct(cold_embs, 50):.0f}ms p95={_pct(cold_embs, 95):.0f}ms | "
        f"LRU hit p50={_pct(cached_embs, 50):.3f}ms"
    )

    # 2. Hybrid SQL retrieval latency (precomputed vecs + multi-part query test)
    sql_ms = []
    hits = 0
    top_scores = []
    for q in queries:
        t0 = time.perf_counter()
        res = execute_hybrid_search(
            agent_id=agent_id,
            query_text=q,
            company_id=company_id,
            query_embedding=q_vecs.get(q),
            top_k=3,
            max_per_doc=3,
            min_dense_sim=0.30,
        )
        sql_ms.append((time.perf_counter() - t0) * 1000)
        if res:
            hits += 1
            top_scores.append(float(res[0].get("dense_similarity", 0.0)))
    print(
        f"[SQL Hybrid] hits={hits}/{len(queries)}  "
        f"p50={_pct(sql_ms, 50):.0f}ms  p95={_pct(sql_ms, 95):.0f}ms  "
        f"avg_top_dense={(statistics.mean(top_scores) if top_scores else 0.0):.3f}"
    )

    # 3. Single-CTE Catalog search smoke check via SQLAlchemy
    db = SessionLocal()
    try:
        t0 = time.perf_counter()
        ids, cos_map = CatalogService._pg_hybrid_candidates(
            db=db,
            company_id=company_id,
            agent_id=agent_id,
            q_clean="running shoes under 3000",
            tokens=["running", "shoes", "3000"],
            query_embedding=q_vecs.get(queries[0]),
            max_price=3000.0,
            min_price=None,
            only_in_stock=True,
        )
        print(f"[Catalog Single-CTE] OK in {(time.perf_counter() - t0)*1000:.0f}ms (ids={len(ids)}, cos={len(cos_map)})")
    finally:
        db.close()

    # 4. Gemini async streaming TTFT
    asyncio.run(_bench_gemini_ttft())


if __name__ == "__main__":
    main()
