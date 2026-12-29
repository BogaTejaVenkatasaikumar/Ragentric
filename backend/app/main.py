# Place at the very top of main.py before any ML imports to prevent OpenMP/PyTorch thread contention
import os
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"
os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"
try:
    import torch
    torch.set_num_threads(1)
except ImportError:
    pass

import json
import uuid
import time
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from starlette.datastructures import MutableHeaders
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
import os

from app.core.config import settings
from app.core.database import check_db_connection
from app.core.init_db import init_db
from app.api import (
    auth,
    companies,
    templates,
    admin,
    agents,
    knowledge,
    chat,
    deployments,
    widget,
    usage,
    billing,
    whatsapp,
    instagram,
    catalog,
    insights,
)

# Configure valid JSON structured logging (safe against quotes/newlines/tracebacks)
class JsonLogFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "time": self.formatTime(record, "%Y-%m-%dT%H:%M:%S"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key in ("request_id", "method", "path", "status", "latency_ms", "env", "error"):
            if hasattr(record, key):
                payload[key] = getattr(record, key)
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False, default=str)


_root_handler = logging.StreamHandler()
_root_handler.setFormatter(JsonLogFormatter())
logging.basicConfig(level=logging.INFO, handlers=[_root_handler], force=True)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)
logger = logging.getLogger("agentforge")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Optional Sentry error tracking when SENTRY_DSN is configured
    if getattr(settings, "SENTRY_DSN", "").strip():
        try:
            import sentry_sdk
            sentry_sdk.init(
                dsn=settings.SENTRY_DSN.strip(),
                environment=settings.APP_ENV,
                traces_sample_rate=0.1,
            )
            logger.info("Sentry observability initialized.")
        except ImportError:
            logger.warning("SENTRY_DSN is set but sentry-sdk is not installed.")
        except Exception as exc:
            logger.warning(f"Sentry init failed: {exc}")

    # Fail fast on insecure production configuration; warn in development
    settings.validate_production_settings()
    if settings.JWT_SECRET.startswith("CHANGE_ME"):
        logger.warning("JWT_SECRET is using the insecure default. Change it in .env before production.")
    if not settings.SUPABASE_JWT_SECRET:
        logger.warning("SUPABASE_JWT_SECRET is not set — user auth JWT verification will fall back to JWT_SECRET.")
    if not settings.GOOGLE_API_KEY and not settings.OPENAI_API_KEY:
        logger.warning("No AI provider key configured. Using local grounded fallback only.")
    # Initialize DB schema & seed data (skip create_all when USE_ALEMBIC=true)
    init_db()

    # Pre-initialize the AI provider singleton on the main thread so worker threads
    # never contend on Windows ssl.create_default_context().
    try:
        from app.services.agent_runtime import _get_provider
        _get_provider()
    except Exception as e:
        logger.warning(f"AI provider pre-init skipped: {e}")

    # Pre-warm DB pool, Gemini embedding TLS, and FlashRank ONNX in background
    # so startup stays non-blocking while eliminating the first-query cold stall.
    import threading

    def _bg_warm_rag():
        # 1. Pre-import & initialize Redis / in-memory cache + semantic cache index
        # so the first user chat never blocks on a lazy Redis connect probe.
        try:
            from app.enterprise_rag.cache_service import production_cache
            if settings.DATABASE_URL.startswith("postgresql"):
                production_cache.refresh_semantic_cache_index(force=True)
        except Exception as e:
            logger.warning(f"Cache pre-warm skipped: {e}")

        # 2. Pre-warm BOTH SQLAlchemy QueuePool and enterprise DBPool so request #1
        # never pays the 5-9s cold TLS / dead-IPv6 handshake.
        try:
            if settings.DATABASE_URL.startswith("postgresql"):
                from sqlalchemy import text as _sqla_text
                from app.core.database import engine as _sqla_engine
                with _sqla_engine.connect() as sconn:
                    sconn.execute(_sqla_text("SELECT 1"))
                # Pre-warm template snapshot cache so request #1 hits tpl=0ms
                from app.core.database import SessionLocal as _WarmSession
                from app.models.entities import AgentTemplate as _WarmTpl
                from app.services.agent_runtime import _RUNTIME_TEMPLATE_CACHE, _snapshot_template
                _wdb = _WarmSession()
                try:
                    _exp = time.time() + 600.0
                    for _t in _wdb.query(_WarmTpl).filter(_WarmTpl.publication_status == "published").all():
                        _RUNTIME_TEMPLATE_CACHE[_t.id] = (_snapshot_template(_t), _exp)
                finally:
                    _wdb.close()
                from app.enterprise_rag.db_pool import get_db_connection
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute("SELECT 1;")
        except Exception as e:
            logger.warning(f"Enterprise DB pool pre-warm skipped: {e}")

        # 3. Pre-warm local ONNX / embedding engine
        try:
            from app.enterprise_rag.search_service import get_search_engine
            from app.services.knowledge_service import encode_query_cached
            get_search_engine()
            encode_query_cached("warmup")
        except Exception as e:
            logger.warning(f"Embedding engine pre-warm skipped: {e}")

        # 4. Pre-warm Gemini client.aio HTTP/2 TLS keep-alive inside _ASYNC_STREAM_LOOP
        # so the first real chat avoids the 4-5s cold model/TLS setup spike.
        try:
            import asyncio
            from app.services.agent_runtime import _get_provider, _get_async_stream_loop
            from app.providers.gemini_provider import GeminiProvider
            prov = _get_provider()
            if isinstance(prov, GeminiProvider):
                async def _warm_aio():
                    cfg = prov._build_gen_config("Reply OK.", 4, prov.model_name)
                    st = await prov.client.aio.models.generate_content_stream(
                        model=prov.model_name, contents="hi", config=cfg
                    )
                    try:
                        await asyncio.wait_for(st.__anext__(), timeout=8.0)
                    finally:
                        if hasattr(st, "aclose"):
                            await st.aclose()
                fut = asyncio.run_coroutine_threadsafe(_warm_aio(), _get_async_stream_loop())
                fut.result(timeout=12.0)
                logger.info(f"[Warmup] Gemini async HTTP/2 stream warmed ({prov.model_name}).")
        except Exception as e:
            logger.warning(f"Gemini async stream pre-warm skipped: {e}")

        # 5. Pre-warm FlashRank ONNX reranker
        try:
            if getattr(settings, "RAG_USE_FLASHRANK", True):
                from app.services.knowledge_service import KnowledgeService
                KnowledgeService._get_flashrank()
                KnowledgeService._flashrank_rerank(
                    "warmup",
                    [
                        {"title": "w1", "snippet": "warmup document one"},
                        {"title": "w2", "snippet": "warmup document two"},
                        {"title": "w3", "snippet": "warmup document three"},
                        {"title": "w4", "snippet": "warmup document four"},
                    ],
                    top_k=1,
                    min_score=0.0,
                )
        except Exception as e:
            logger.warning(f"FlashRank pre-warm skipped: {e}")

    import sys
    stop_auto_sync = threading.Event()

    def _catalog_auto_pull_loop():
        from app.core.database import SessionLocal
        from app.services.catalog_service import CatalogService
        consecutive_errors = 0
        while not stop_auto_sync.wait(min(120.0, 30.0 * (2 if consecutive_errors >= 2 else 1))):
            sync_db = None
            try:
                sync_db = SessionLocal()
                CatalogService.sync_due_integrations(sync_db)
                CatalogService.backfill_pending_embeddings(sync_db, max_items=128)
                from app.api.billing import expire_overdue_subscriptions
                expire_overdue_subscriptions(sync_db)
                from app.api.instagram import refresh_expiring_instagram_tokens
                refresh_expiring_instagram_tokens(sync_db)
                consecutive_errors = 0
            except Exception as exc:
                consecutive_errors += 1
                if consecutive_errors == 1 or consecutive_errors % 5 == 0:
                    logger.warning(f"[CatalogAutoPull] Scheduler tick error (count={consecutive_errors}): {exc}")
            finally:
                if sync_db is not None:
                    try:
                        sync_db.close()
                    except Exception:
                        pass

    if "pytest" not in sys.modules:
        threading.Thread(target=_bg_warm_rag, daemon=True).start()
        if getattr(settings, "CATALOG_IN_PROCESS_SCHEDULER", True):
            threading.Thread(target=_catalog_auto_pull_loop, daemon=True).start()
        try:
            from app.core.cache_sync import start_invalidation_listener
            start_invalidation_listener(stop_auto_sync)
        except Exception as exc:
            logger.warning(f"[CacheSync] Startup skipped: {exc}")

    logger.info("Ragentric backend started", extra={"env": settings.APP_ENV})
    try:
        yield
    finally:
        stop_auto_sync.set()


app = FastAPI(
    title=settings.APP_NAME,
    description="Ragentric: Ready-made AI agents for small businesses and developers.",
    version="1.1.0",
    lifespan=lifespan
)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    request_id = getattr(request.state, "request_id", str(uuid.uuid4()))
    logger.exception(
        "Unhandled server exception",
        extra={"request_id": request_id, "path": request.url.path, "error": str(exc)},
    )
    headers = {
        "X-Request-ID": request_id,
        "X-Content-Type-Options": "nosniff",
    }
    origin = request.headers.get("origin") or ""
    path = request.url.path or ""
    is_widget = path.startswith(_WIDGET_CORS_PREFIXES)
    if origin and (is_widget or settings.APP_ENV != "production" or origin in _CONSOLE_ALLOWED_ORIGINS):
        headers["Access-Control-Allow-Origin"] = origin
        headers["Access-Control-Allow-Credentials"] = "true"
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error. Please try again.", "request_id": request_id},
        headers=headers,
    )


class ConditionalGZipMiddleware(GZipMiddleware):
    """Compress JSON/JS payloads while never buffering SSE token streams."""

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            path = scope.get("path", "")
            headers = dict(scope.get("headers", []))
            accept = headers.get(b"accept", b"").decode("latin-1").lower()
            if path.endswith("/stream") or "text/event-stream" in accept:
                await self.app(scope, receive, send)
                return
        await super().__call__(scope, receive, send)


# ── Request ID middleware ──────────────────────────────────────────────────────
@app.middleware("http")
async def add_request_id(request: Request, call_next):
    """Attach a unique X-Request-ID to every request and response for tracing."""
    request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
    request.state.request_id = request_id
    start = time.time()
    try:
        response: Response = await call_next(request)
    except Exception as exc:
        logger.error(
            "Unhandled exception",
            extra={"request_id": request_id, "path": request.url.path, "error": str(exc)}
        )
        raise
    latency_ms = int((time.time() - start) * 1000)
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Response-Time-Ms"] = str(latency_ms)
    logger.info(
        "request",
        extra={
            "request_id": request_id,
            "method": request.method,
            "path": request.url.path,
            "status": response.status_code,
            "latency_ms": latency_ms,
        }
    )
    return response


# ── CORS with Private Network Access & Production Origin Isolation ────────────
# Widget routes (/api/v1/widget/*, /widget.js, /static/*) permit customer origins
# (enforced by deployment.allowed_domains). Console/API routes restrict origins
# in production to FRONTEND_URL + CORS_ORIGINS, while staying permissive in dev.
_WIDGET_CORS_PREFIXES = ("/api/v1/widget", "/widget.js", "/static")


class RouteAwareCORSMiddleware(CORSMiddleware):
    def __init__(self, app, **kwargs):
        super().__init__(app, **kwargs)

    def is_allowed_origin(self, origin: str) -> bool:
        return super().is_allowed_origin(origin)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        is_widget_route = path.startswith(_WIDGET_CORS_PREFIXES)
        headers_dict = dict(scope.get("headers", []))
        origin_bytes = headers_dict.get(b"origin")
        origin = origin_bytes.decode("latin-1") if origin_bytes else ""

        # In production, enforce configured console origins for non-widget routes
        if (
            settings.APP_ENV == "production"
            and not is_widget_route
            and origin
            and origin not in _CONSOLE_ALLOWED_ORIGINS
        ):
            # Reject disallowed browser origin preflight cleanly
            if scope.get("method") == "OPTIONS":
                resp = JSONResponse({"detail": "CORS origin not allowed"}, status_code=403)
                await resp(scope, receive, send)
                return

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["X-Content-Type-Options"] = "nosniff"
                headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
                if not is_widget_route:
                    headers["X-Frame-Options"] = "SAMEORIGIN"
                if settings.APP_ENV == "production":
                    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
                if settings.APP_ENV != "production":
                    headers["Access-Control-Allow-Private-Network"] = "true"
                if (
                    settings.APP_ENV == "production"
                    and not is_widget_route
                    and origin
                    and origin not in _CONSOLE_ALLOWED_ORIGINS
                ):
                    if "access-control-allow-origin" in headers:
                        del headers["access-control-allow-origin"]
                    if "access-control-allow-credentials" in headers:
                        del headers["access-control-allow-credentials"]
            await send(message)

        await super().__call__(scope, receive, send_wrapper)


_CONSOLE_ALLOWED_ORIGINS = set(
    [o.rstrip("/") for o in settings.CORS_ORIGINS if o and o != "*"]
    + ([settings.FRONTEND_URL.rstrip("/")] if settings.FRONTEND_URL else [])
    + ([settings.BACKEND_URL.rstrip("/")] if settings.BACKEND_URL else [])
)

app.add_middleware(ConditionalGZipMiddleware, minimum_size=1000)

app.add_middleware(
    RouteAwareCORSMiddleware,
    allow_origin_regex=".*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Static files for widget ───────────────────────────────────────────────────
static_dir = os.path.join(os.path.dirname(__file__), "static")
if not os.path.exists(static_dir):
    os.makedirs(static_dir, exist_ok=True)
app.mount("/static", StaticFiles(directory=static_dir), name="static")


@app.get("/widget.js")
def serve_widget():
    widget_path = os.path.join(static_dir, "widget.js")
    return FileResponse(
        widget_path,
        media_type="application/javascript",
        headers={"Cache-Control": "public, max-age=300, stale-while-revalidate=3600"},
    )


# ── Health & Readiness ────────────────────────────────────────────────────────
@app.get("/api/health", tags=["System"])
def health_check():
    """Liveness probe: confirms the application process is running."""
    return {
        "status": "healthy",
        "app": settings.APP_NAME,
        "version": "1.1.0",
        "environment": settings.APP_ENV
    }


@app.get("/api/readiness", tags=["System"])
def readiness_check():
    """
    Readiness probe: confirms the application is ready to serve traffic.
    Verifies database connectivity and critical configuration.
    """
    issues = []

    db_ok = check_db_connection()
    if not db_ok:
        issues.append("database_unreachable")

    if settings.APP_ENV == "production":
        issues.extend(settings.production_config_issues())

    if issues:
        return JSONResponse(
            status_code=503,
            content={
                "status": "not_ready",
                "issues": issues,
                "app": settings.APP_NAME
            }
        )

    redis_status = "memory_fallback"
    try:
        from app.enterprise_rag.cache_service import production_cache
        if getattr(production_cache, "_client", None) is not None:
            redis_status = "connected"
    except Exception:
        pass

    return {
        "status": "ready",
        "database": "connected",
        "redis": redis_status,
        "worker_mode": "in_process" if settings.CATALOG_IN_PROCESS_SCHEDULER else "external_worker",
        "app": settings.APP_NAME,
        "ai_provider": "gemini" if settings.GOOGLE_API_KEY else ("openai" if settings.OPENAI_API_KEY else "local_fallback")
    }


# ── API v1 Routers ─────────────────────────────────────────────────────────
api_prefix = "/api/v1"
app.include_router(auth.router, prefix=api_prefix)
app.include_router(companies.router, prefix=api_prefix)
app.include_router(templates.router, prefix=api_prefix)
app.include_router(admin.router, prefix=api_prefix)
app.include_router(agents.router, prefix=api_prefix)
app.include_router(knowledge.router, prefix=api_prefix)
app.include_router(chat.router, prefix=api_prefix)
app.include_router(deployments.router, prefix=api_prefix)
app.include_router(widget.router, prefix=api_prefix)
app.include_router(usage.router, prefix=api_prefix)
app.include_router(billing.router, prefix=api_prefix)
app.include_router(whatsapp.router, prefix=api_prefix)
app.include_router(instagram.router, prefix=api_prefix)
app.include_router(catalog.router, prefix=api_prefix)
app.include_router(insights.router, prefix=api_prefix)
