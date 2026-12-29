"""
Ragentric Enterprise RAG Platform Package
Distributed, production-grade retrieval pipeline designed for 100,000+ chunks with sub-50ms latency.

Uses lazy imports so importing lightweight submodules (like cache_service.check_fast_path)
does not eagerly load PyTorch, SentenceTransformers, or Celery.
"""

__all__ = [
    "enterprise_settings",
    "EnterpriseRAGSettings",
    "init_db_pool",
    "close_db_pool",
    "get_db_connection",
    "get_db_cursor",
    "HybridSearchEngine",
    "RedisCacheManager",
    "cache_manager",
    "celery_app",
    "ingest_document_task",
    "parse_and_chunk_document_stair",
]


def __getattr__(name: str):
    if name in ("enterprise_settings", "EnterpriseRAGSettings"):
        from app.enterprise_rag import config
        return getattr(config, name)
    if name in ("init_db_pool", "close_db_pool", "get_db_connection", "get_db_cursor"):
        from app.enterprise_rag import db_pool
        return getattr(db_pool, name)
    if name == "HybridSearchEngine":
        from app.enterprise_rag.search_service import HybridSearchEngine
        return HybridSearchEngine
    if name in ("RedisCacheManager", "cache_manager"):
        from app.enterprise_rag import cache_service
        return getattr(cache_service, name)
    if name in ("celery_app", "ingest_document_task", "parse_and_chunk_document_stair"):
        from app.enterprise_rag import tasks
        return getattr(tasks, name)
    raise AttributeError(f"module 'app.enterprise_rag' has no attribute {name!r}")
