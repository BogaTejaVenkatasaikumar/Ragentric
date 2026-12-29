from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import declarative_base, sessionmaker
from sqlalchemy.pool import NullPool, QueuePool
import logging
import time
from app.core.config import settings

logger = logging.getLogger("agentforge.database")

db_url = settings.DATABASE_URL
connect_args = {}

if db_url.startswith("sqlite"):
    connect_args = {"check_same_thread": False}
    engine = create_engine(db_url, connect_args=connect_args)
else:
    if db_url.startswith("postgres://"):
        db_url = db_url.replace("postgres://", "postgresql+psycopg2://", 1)
    elif db_url.startswith("postgresql://"):
        db_url = db_url.replace("postgresql://", "postgresql+psycopg2://", 1)
    
    # TCP keepalive + fast connect timeout for PostgreSQL / Neon proxies
    # (prevents 25-30s stalls when IPv6/idle NAT sockets drop before IPv4 fallback).
    connect_args = {
        "keepalives": 1,
        "keepalives_idle": 15,
        "keepalives_interval": 5,
        "keepalives_count": 3,
        "connect_timeout": 4,
    }

    # Use QueuePool with pool_pre_ping & short recycle even for Neon -pooler.
    # Holding a small warm client pool eliminates ~1.5-2.5s TLS handshakes per HTTP request
    # while pool_pre_ping=True + pool_recycle=120 recovers cleanly from idle compute sleep.
    is_pooler = "-pooler." in db_url
    engine = create_engine(
        db_url,
        connect_args=connect_args,
        pool_pre_ping=True,
        pool_recycle=120,
        pool_timeout=5,
        pool_size=5 if is_pooler else 10,
        max_overflow=10 if is_pooler else 20,
    )

    if not is_pooler:
        @event.listens_for(engine, "connect")
        def _set_pg_statement_timeout(dbapi_conn, _connection_record):
            cursor = dbapi_conn.cursor()
            try:
                cursor.execute("SET statement_timeout = 15000")
            except Exception:
                pass
            finally:
                cursor.close()

# Enable SQLite foreign-key enforcement
if db_url.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _enable_sqlite_fk(dbapi_conn, _connection_record):
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

SessionLocal = sessionmaker(autocommit=False, autoflush=False, expire_on_commit=False, bind=engine)

Base = declarative_base()


def get_db():
    """
    Yields a pooled database session. SQLAlchemy pool_pre_ping handles
    stale Neon compute sockets cleanly without an extra manual SELECT 1 round-trip.
    """
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def check_db_connection() -> bool:
    """Test that at least one DB connection can be established."""
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


def _prewarm_pool():
    """No-op stub for backward compatibility."""
    pass


def ensure_pg_schema_upgrades():
    """Idempotently apply PostgreSQL schema migrations, composite indexes, HNSW vector index, and GIN FTS index."""
    if engine.dialect.name != "postgresql":
        return
    stmts = [
        "ALTER TABLE document_chunks ALTER COLUMN document_id DROP NOT NULL;",
        "ALTER TABLE document_chunks ALTER COLUMN embedding DROP NOT NULL;",
        "ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS faq_id VARCHAR(36) REFERENCES faqs(id) ON DELETE CASCADE;",
        "ALTER TABLE response_cache ADD COLUMN IF NOT EXISTS sources_json JSONB;",
        "CREATE INDEX IF NOT EXISTS ix_document_chunks_faq_id ON document_chunks(faq_id);",
        "CREATE INDEX IF NOT EXISTS idx_chunks_tenant ON document_chunks(company_id, agent_id);",
        "CREATE INDEX IF NOT EXISTS ix_response_cache_lookup ON response_cache(company_id, agent_id, knowledge_version, cache_key);",
        "CREATE INDEX IF NOT EXISTS ix_conversations_lookup ON conversations(company_id, agent_id, session_id);",
        "CREATE INDEX IF NOT EXISTS ix_usage_events_company_created ON usage_events(company_id, created_at);",
        "CREATE INDEX IF NOT EXISTS ix_products_tenant_agent ON products(company_id, agent_id);",
        "CREATE INDEX IF NOT EXISTS ix_products_ext ON products(company_id, agent_id, external_id);",
        "CREATE INDEX IF NOT EXISTS ix_products_sku ON products(company_id, agent_id, sku);",
        "CREATE INDEX IF NOT EXISTS ix_products_agent_active_price ON products(company_id, agent_id, is_active, price);",
        "CREATE INDEX IF NOT EXISTS ix_products_sync_gen ON products(company_id, agent_id, source_platform, sync_generation_id);",
        "CREATE INDEX IF NOT EXISTS ix_products_fts_gin ON products USING gin (to_tsvector('english', coalesce(title,'') || ' ' || coalesce(category,'') || ' ' || coalesce(brand,'') || ' ' || coalesce(description,'')));",
        "CREATE INDEX IF NOT EXISTS ix_product_variants_inv_lookup ON product_variants(company_id, agent_id, inventory_item_id);",
        "CREATE INDEX IF NOT EXISTS ix_product_variants_sku_lookup ON product_variants(company_id, agent_id, sku);",
        "CREATE INDEX IF NOT EXISTS ix_product_variants_filter ON product_variants(product_id, in_stock, price);",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception as exc:
                logger.warning(f"Schema upgrade statement skipped ({stmt[:60]}...): {exc}")
        try:
            conn.execute(text(
                "CREATE INDEX IF NOT EXISTS idx_chunks_embedding_hnsw "
                "ON document_chunks USING hnsw (embedding vector_cosine_ops) "
                "WITH (m = 16, ef_construction = 64);"
            ))
        except Exception as exc:
            logger.warning(f"HNSW vector index creation skipped: {exc}")
        try:
            conn.execute(text(
                "CREATE INDEX IF NOT EXISTS ix_products_embedding_hnsw "
                "ON products USING hnsw (embedding vector_cosine_ops) "
                "WITH (m = 16, ef_construction = 64);"
            ))
        except Exception as exc:
            logger.warning(f"Products HNSW vector index creation skipped: {exc}")


