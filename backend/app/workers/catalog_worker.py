"""Dedicated standalone background worker for catalog auto-pull and async chunked embeddings.

Run separately from web API workers in production:
  CATALOG_IN_PROCESS_SCHEDULER=false (on FastAPI web pods)
  python -m app.workers.catalog_worker (on dedicated worker container)
"""

import logging
import signal
import threading
import time

from app.core.database import SessionLocal
from app.services.catalog_service import CatalogService

logger = logging.getLogger("agentforge.catalog.worker")
_STOP = threading.Event()


def run_worker_tick() -> None:
    db = SessionLocal()
    try:
        synced = CatalogService.sync_due_integrations(db)
        embedded = CatalogService.backfill_pending_embeddings(db, max_items=256)
        if synced or embedded:
            logger.info(f"[CatalogWorker] tick complete: synced_agents={synced}, embedded_products={embedded}")
    except Exception as exc:
        logger.warning(f"[CatalogWorker] tick error: {exc}")
    finally:
        db.close()


def main(poll_interval_sec: float = 30.0) -> None:
    def _handle_stop(_sig, _frame):
        _STOP.set()

    signal.signal(signal.SIGINT, _handle_stop)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_stop)

    logger.info("[CatalogWorker] Started standalone catalog sync & embedding worker.")
    while not _STOP.is_set():
        t0 = time.monotonic()
        run_worker_tick()
        elapsed = time.monotonic() - t0
        wait_for = max(1.0, poll_interval_sec - elapsed)
        _STOP.wait(wait_for)
    logger.info("[CatalogWorker] Stopped cleanly.")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
