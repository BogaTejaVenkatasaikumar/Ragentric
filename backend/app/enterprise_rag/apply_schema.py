import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from app.enterprise_rag.db_pool import get_db_cursor

logger = logging.getLogger("ragentric.enterprise.apply_schema")

ddl = """
-- 1. Ensure required extensions exist
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 2. Create pgvector Semantic Cache table if not exists
CREATE TABLE IF NOT EXISTS semantic_cache (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id VARCHAR(255) NOT NULL,
    agent_id VARCHAR(255) NOT NULL,
    query_text TEXT NOT NULL,
    query_embedding vector(384) NOT NULL,
    response_text TEXT NOT NULL,
    sources JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
);

-- Indexes for semantic cache
CREATE INDEX IF NOT EXISTS idx_semantic_cache_tenant_agent
ON semantic_cache (company_id, agent_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_semantic_cache_embedding_hnsw
ON semantic_cache
USING hnsw (query_embedding vector_cosine_ops)
WITH (m = 16, ef_construction = 64);
"""

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    try:
        with get_db_cursor() as cur:
            cur.execute(ddl)
        logger.info("SUCCESS: semantic_cache table and HNSW index created or verified.")
    except Exception as exc:
        logger.error("Failed applying semantic_cache schema: %s", exc)
        raise SystemExit(1)
