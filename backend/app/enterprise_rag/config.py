"""
Ragentric Enterprise RAG Platform: Central Configuration Module
Provides strictly validated settings via pydantic-settings.
"""

import os
from typing import Optional
from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class EnterpriseRAGSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=os.path.join(os.path.dirname(__file__), "..", "..", ".env"),
        env_file_encoding="utf-8",
        extra="ignore"
    )

    # ── Database & pgvector Settings ───────────────────────────────────────────
    DATABASE_URL: str = Field(
        default="",
        description="PostgreSQL connection string with pgvector enabled (loaded from env / app config)"
    )

    @model_validator(mode="after")
    def _fallback_database_url(self) -> "EnterpriseRAGSettings":
        if not self.DATABASE_URL:
            try:
                from app.core.config import settings as app_settings
                self.DATABASE_URL = app_settings.DATABASE_URL
            except Exception:
                self.DATABASE_URL = os.getenv("DATABASE_URL", "")
        return self
    DB_POOL_MIN_CONN: int = Field(default=2, description="Minimum open connections in pool")
    DB_POOL_MAX_CONN: int = Field(default=20, description="Maximum open connections in pool")
    DB_STATEMENT_TIMEOUT_MS: int = Field(default=5000, description="Statement timeout in ms")
    HNSW_EF_SEARCH: int = Field(default=40, description="HNSW search accuracy/speed tradeoff parameter")

    # ── Embedding Model Settings ──────────────────────────────────────────────
    EMBEDDING_MODEL_NAME: str = Field(
        default="sentence-transformers/all-MiniLM-L6-v2",
        description="Local dense neural embedding model"
    )
    EMBEDDING_DIM: int = Field(default=384, description="Embedding vector dimensions")
    EMBEDDING_BATCH_SIZE: int = Field(default=64, description="Inference batch size")

    # ── Distributed Redis Cache Settings ──────────────────────────────────────
    REDIS_URL: str = Field(
        default="redis://127.0.0.1:6379/0",
        description="Redis connection URL for caching and Celery broker"
    )
    REDIS_POOL_MAX_CONNECTIONS: int = Field(default=50, description="Max connections in Redis pool")
    CACHE_DEFAULT_TTL_SEC: int = Field(default=86400, description="Default cache TTL (24 hours)")

    # ── Celery Distributed Task Queue Settings ────────────────────────────────
    CELERY_BROKER_URL: Optional[str] = None
    CELERY_RESULT_BACKEND: Optional[str] = None

    # ── RAG Retrieval Parameters ──────────────────────────────────────────────
    RRF_K: int = Field(default=60, description="Reciprocal Rank Fusion smoothing constant")
    DEFAULT_TOP_K: int = Field(default=6, description="Default number of passages to retrieve")
    MAX_PER_DOC: int = Field(default=2, description="Maximum chunks per document (diversity capping)")
    SECTION_BOOST_WEIGHT: float = Field(default=0.08, description="STAIR section title boost weight")
    MAX_SECTION_BOOST: float = Field(default=0.20, description="Cap for STAIR section boost")

    # ── External AI Services (OCR & Fallback) ─────────────────────────────────
    GOOGLE_API_KEY: Optional[str] = Field(default=None, description="Google Gemini API key")
    OCR_MODEL_NAME: str = Field(default="gemini-2.5-flash", description="Gemini model for scanned PDF OCR")
    OCR_PAGE_THRESHOLD_CHARS: int = Field(default=40, description="Pages with fewer chars are treated as scanned")

    def get_celery_broker(self) -> str:
        return self.CELERY_BROKER_URL or self.REDIS_URL

    def get_celery_backend(self) -> str:
        return self.CELERY_RESULT_BACKEND or self.REDIS_URL


enterprise_settings = EnterpriseRAGSettings()
