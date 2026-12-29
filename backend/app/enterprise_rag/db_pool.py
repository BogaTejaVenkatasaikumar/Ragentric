"""
Ragentric Enterprise RAG Platform: Thread-Safe Database Pool Manager
Wraps psycopg2.pool.ThreadedConnectionPool with pgvector registration and context managers.
"""

import logging
import time
from contextlib import contextmanager
from typing import Dict, Generator, Set
import psycopg2
from psycopg2 import pool
from psycopg2.extensions import connection as PgConnection, cursor as PgCursor
import pgvector.psycopg2
from app.enterprise_rag.config import enterprise_settings

logger = logging.getLogger("ragentric.enterprise.db")

_DB_POOL: pool.ThreadedConnectionPool | None = None
_CONN_LAST_OK: Dict[int, float] = {}
_PGVECTOR_REGISTERED: Set[int] = set()
_POOL_HEALTH_SKIP_SEC = 45.0


def _conn_key(conn: PgConnection) -> int:
    """Use PostgreSQL backend PID (unique per physical session) instead of Python id(conn)."""
    try:
        pid = conn.get_backend_pid()
        if pid:
            return int(pid)
    except Exception:
        pass
    return id(conn)


def _resolved_db_url() -> str:
    db_url = enterprise_settings.DATABASE_URL
    if not db_url:
        from app.core.config import settings as app_settings
        db_url = app_settings.DATABASE_URL
    if db_url.startswith("postgresql+psycopg2://"):
        db_url = "postgresql://" + db_url[len("postgresql+psycopg2://"):]
    elif db_url.startswith("postgres://"):
        db_url = "postgresql://" + db_url[len("postgres://"):]
    if "sslmode=" not in db_url and "neon.tech" in db_url:
        db_url += "?sslmode=require" if "?" not in db_url else "&sslmode=require"
    return db_url


def init_db_pool() -> pool.ThreadedConnectionPool:
    """
    Initializes the ThreadedConnectionPool using application configuration.
    Registers pgvector on each acquired connection.
    """
    global _DB_POOL
    if _DB_POOL is None or _DB_POOL.closed:
        try:
            logger.info(
                f"[DBPool] Initializing ThreadedConnectionPool (min={enterprise_settings.DB_POOL_MIN_CONN}, "
                f"max={enterprise_settings.DB_POOL_MAX_CONN})"
            )
            db_url = _resolved_db_url()
            # Note: Neon PgBouncer (-pooler) rejects startup `options='-c statement_timeout=...'`.
            # Apply `SET LOCAL statement_timeout = ...;` per transaction instead.
            _DB_POOL = pool.ThreadedConnectionPool(
                minconn=enterprise_settings.DB_POOL_MIN_CONN,
                maxconn=enterprise_settings.DB_POOL_MAX_CONN,
                dsn=db_url,
                connect_timeout=4,
            )
            logger.info("[DBPool] PostgreSQL ThreadedConnectionPool created successfully.")
        except Exception as e:
            logger.critical(f"[DBPool] Failed to initialize ThreadedConnectionPool: {e}", exc_info=True)
            raise
    return _DB_POOL


def close_db_pool() -> None:
    """Closes all connections in the pool upon application shutdown."""
    global _DB_POOL
    if _DB_POOL is not None and not _DB_POOL.closed:
        logger.info("[DBPool] Closing ThreadedConnectionPool.")
        _DB_POOL.closeall()
        _DB_POOL = None


def _is_connection_healthy(conn: PgConnection | None) -> bool:
    """Verifies that a connection is actively open and ends the probe transaction cleanly."""
    if conn is None or getattr(conn, "closed", 1) != 0:
        return False
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT 1;")
        if not getattr(conn, "autocommit", False):
            conn.rollback()
        return True
    except Exception:
        return False


@contextmanager
def get_db_connection() -> Generator[PgConnection, None, None]:
    """
    Thread-safe context manager to borrow and return connections from the pool.
    Validates health and self-heals against serverless (Neon) idle disconnections.
    Automatically registers pgvector types on the borrowed connection.
    """
    pool_instance = init_db_pool()
    conn: PgConnection | None = None
    is_direct_fallback = False
    max_retries = min(enterprise_settings.DB_POOL_MAX_CONN, 10)

    # Attempt to borrow a healthy, live connection from pool
    for attempt in range(max_retries):
        try:
            candidate = pool_instance.getconn()
            ckey = _conn_key(candidate)
            now_mono = time.monotonic()
            last_ok = _CONN_LAST_OK.get(ckey, 0.0)
            is_healthy = (
                getattr(candidate, "closed", 1) == 0
                and ((now_mono - last_ok) < _POOL_HEALTH_SKIP_SEC or _is_connection_healthy(candidate))
            )
            if is_healthy:
                conn = candidate
                _CONN_LAST_OK[ckey] = now_mono
                break
            else:
                # Discard dead / closed connection from pool permanently
                _CONN_LAST_OK.pop(ckey, None)
                _PGVECTOR_REGISTERED.discard(ckey)
                try:
                    pool_instance.putconn(candidate, close=True)
                except Exception:
                    pass
        except Exception as e:
            logger.warning(f"[DBPool] Error borrowing connection from pool (attempt {attempt+1}): {e}")

    # Fallback: if pool returned stale connections, create a fresh direct connection
    if conn is None:
        logger.info("[DBPool] Creating fresh direct connection fallback.")
        db_url = _resolved_db_url()
        conn = psycopg2.connect(db_url, connect_timeout=4, application_name="ragentric_db_fallback")
        is_direct_fallback = True

    ckey = _conn_key(conn)
    try:
        # Register pgvector vector type handler once per physical backend session
        if ckey not in _PGVECTOR_REGISTERED:
            try:
                pgvector.psycopg2.register_vector(conn)
                _PGVECTOR_REGISTERED.add(ckey)
            except Exception:
                pass
        yield conn
    except Exception as exc:
        _CONN_LAST_OK.pop(ckey, None)
        if conn and getattr(conn, "closed", 1) == 0:
            try:
                conn.rollback()
            except Exception:
                pass
        logger.error(f"[DBPool] Database operation failed, rolled back: {exc}")
        raise
    finally:
        if is_direct_fallback and conn:
            _CONN_LAST_OK.pop(ckey, None)
            _PGVECTOR_REGISTERED.discard(ckey)
            try:
                conn.close()
            except Exception:
                pass
        elif conn and pool_instance and not pool_instance.closed:
            if getattr(conn, "closed", 1) == 0:
                if not getattr(conn, "autocommit", False):
                    try:
                        # Ensure no lingering idle-in-transaction state is returned to pool
                        if conn.get_transaction_status() != psycopg2.extensions.TRANSACTION_STATUS_IDLE:
                            conn.rollback()
                    except Exception:
                        pass
                _CONN_LAST_OK[ckey] = time.monotonic()
                try:
                    pool_instance.putconn(conn)
                except Exception as e:
                    logger.warning(f"[DBPool] Error returning connection to pool: {e}")
            else:
                _CONN_LAST_OK.pop(ckey, None)
                _PGVECTOR_REGISTERED.discard(ckey)
                try:
                    pool_instance.putconn(conn, close=True)
                except Exception:
                    pass


@contextmanager
def get_db_cursor(commit: bool = False) -> Generator[PgCursor, None, None]:
    """
    Context manager yielding a cursor from a borrowed connection.
    Handles commit or rollback automatically based on execution success.
    """
    with get_db_connection() as conn:
        cursor = conn.cursor()
        try:
            yield cursor
            if commit:
                conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            cursor.close()


class EnterpriseDBPool:
    """Class wrapper providing static/class interface for enterprise components."""
    @classmethod
    def initialize(cls, minconn: int = 2, maxconn: int = 20) -> None:
        init_db_pool()

    @classmethod
    def close(cls) -> None:
        close_db_pool()

    @classmethod
    @contextmanager
    def get_connection(cls):
        with get_db_connection() as conn:
            yield conn

