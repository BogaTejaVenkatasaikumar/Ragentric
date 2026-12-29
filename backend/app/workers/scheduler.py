"""
Standalone Background Worker Process for Ragentric.
Run separately from API containers when scaling horizontally:
    python -m app.workers.scheduler

Handles:
  - Due catalog store syncs (protected by Postgres advisory locks in CatalogService)
  - Pending product embedding backfill
  - Overdue subscription expiry / downgrade sweeps
"""

import json
import logging
import signal
import threading
import time

from app.core.config import settings
from app.core.database import SessionLocal


class _JsonLogFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "time": self.formatTime(record, "%Y-%m-%dT%H:%M:%S"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False, default=str)


_handler = logging.StreamHandler()
_handler.setFormatter(_JsonLogFormatter())
logging.basicConfig(level=logging.INFO, handlers=[_handler], force=True)
logger = logging.getLogger("agentforge.worker")

_STOP = threading.Event()


def _handle_signal(signum, _frame):
    logger.info(f"[Worker] Received signal {signum}, shutting down cleanly...")
    _STOP.set()


def run_worker_tick() -> None:
    """Execute one maintenance cycle safely with isolated DB session."""
    db = SessionLocal()
    try:
        from app.services.catalog_service import CatalogService
        CatalogService.sync_due_integrations(db)
        CatalogService.backfill_pending_embeddings(db, max_items=128)
    except Exception as exc:
        logger.warning(f"[Worker] Catalog sync tick error: {exc}")
    finally:
        db.close()

    billing_db = SessionLocal()
    try:
        from app.api.billing import expire_overdue_subscriptions
        expired = expire_overdue_subscriptions(billing_db)
        if expired:
            logger.info(f"[Worker] Expired {expired} overdue subscription(s) to Free tier.")
    except Exception as exc:
        logger.warning(f"[Worker] Subscription expiry tick error: {exc}")
    finally:
        billing_db.close()

    ig_db = SessionLocal()
    try:
        from app.api.instagram import refresh_expiring_instagram_tokens
        ig_updated = refresh_expiring_instagram_tokens(ig_db)
        if ig_updated:
            logger.info(f"[Worker] Refreshed/updated {ig_updated} expiring Instagram integration token(s).")
    except Exception as exc:
        logger.warning(f"[Worker] Instagram token refresh tick error: {exc}")
    finally:
        ig_db.close()


def main() -> None:
    settings.validate_production_settings()
    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)
    logger.info("[Worker] Ragentric background scheduler started.")

    consecutive_errors = 0
    while not _STOP.is_set():
        t0 = time.monotonic()
        try:
            run_worker_tick()
            consecutive_errors = 0
        except Exception as exc:
            consecutive_errors += 1
            logger.error(f"[Worker] Unexpected tick error ({consecutive_errors}): {exc}")

        wait_sec = min(120.0, 30.0 * (2 if consecutive_errors >= 2 else 1))
        elapsed = time.monotonic() - t0
        _STOP.wait(max(1.0, wait_sec - elapsed))

    logger.info("[Worker] Stopped cleanly.")


if __name__ == "__main__":
    main()
