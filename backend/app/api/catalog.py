"""
Commerce & Catalog API Router
=============================
Manages per-agent product catalogs, CSV/JSON bulk uploads, Shopify & WooCommerce
live store sync, and HMAC-verified real-time webhooks so price & stock never lie.
"""

import hmac
import json
import logging
import math
import secrets
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, File, Header, HTTPException, Query, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import SessionLocal, get_db
from app.core.dependencies import get_current_company, verify_api_key
from app.core.rate_limit import enforce_rate_limit, get_client_ip
from app.core.security import decrypt_secret, encrypt_secret
from app.models.entities import Agent, CatalogIntegration, Company, Product, WebhookDelivery
from app.schemas.all_schemas import (
    CatalogIntegrationResponse,
    CatalogIntegrationSave,
    CatalogSyncResponse,
    PaginatedProductsResponse,
    ProductCreate,
    ProductResponse,
    ProductUpdate,
)
from app.services.catalog_service import (
    CatalogService,
    _bump_and_invalidate,
    _normalize_store_url,
    _sync_product_variant_rows,
    normalize_generic_product,
    normalize_shopify_product,
    normalize_woocommerce_product,
    validate_safe_external_url,
    verify_custom_signature,
    verify_shopify_hmac,
    verify_woocommerce_hmac,
)

logger = logging.getLogger("agentforge.catalog.api")

router = APIRouter(tags=["Commerce & Catalog"])


def _verify_agent(agent_id: str, company: Company, db: Session) -> Agent:
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id,
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found in this workspace.")
    return agent


def _integration_urls(agent_id: str) -> Dict[str, str]:
    base = settings.BACKEND_URL.rstrip("/")
    return {
        "shopify": f"{base}/api/v1/catalog/webhook/{agent_id}/shopify",
        "woocommerce": f"{base}/api/v1/catalog/webhook/{agent_id}/woocommerce",
        "custom": f"{base}/api/v1/catalog/webhook/{agent_id}/sync",
        "pull": f"{base}/api/v1/catalog/webhook/{agent_id}/pull",
    }


def _build_integration_response(
    integration: Optional[CatalogIntegration], agent_id: str
) -> CatalogIntegrationResponse:
    urls = _integration_urls(agent_id)
    if not integration:
        return CatalogIntegrationResponse(
            agent_id=agent_id,
            provider="shopify",
            store_url=None,
            has_access_token=False,
            has_api_secret=False,
            webhook_secret="",
            shopify_webhook_url=urls["shopify"],
            woocommerce_webhook_url=urls["woocommerce"],
            custom_sync_webhook_url=urls["custom"],
            pull_webhook_url=urls["pull"],
            currency="₹",
            add_to_cart_mode="event",
            auto_sync_interval_minutes=0,
            status="not_configured",
            last_synced_at=None,
            last_sync_count=0,
            last_error=None,
        )

    webhook_secret = decrypt_secret(integration.webhook_secret_enc) or ""
    return CatalogIntegrationResponse(
        agent_id=agent_id,
        provider=integration.provider,
        store_url=integration.store_url,
        has_access_token=bool(integration.access_token_enc),
        has_api_secret=bool(integration.api_secret_enc),
        webhook_secret=webhook_secret,
        shopify_webhook_url=urls["shopify"],
        woocommerce_webhook_url=urls["woocommerce"],
        custom_sync_webhook_url=urls["custom"],
        pull_webhook_url=urls["pull"],
        currency=integration.currency or "₹",
        add_to_cart_mode=integration.add_to_cart_mode or "event",
        auto_sync_interval_minutes=getattr(integration, "auto_sync_interval_minutes", 0) or 0,
        status=integration.status,
        last_synced_at=integration.last_synced_at,
        last_sync_count=integration.last_sync_count or 0,
        last_error=integration.last_error,
    )


# ── Console Product CRUD & Upload Endpoints ───────────────────────────────────

@router.get("/agents/{agent_id}/catalog/products", response_model=List[ProductResponse])
def list_catalog_products(
    agent_id: str,
    q: Optional[str] = None,
    include_archived: bool = False,
    page: int = Query(1, ge=1),
    page_size: int = Query(500, ge=1, le=500),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    query = db.query(Product).filter(
        Product.company_id == company.id,
        Product.agent_id == agent_id,
    )
    if not include_archived:
        query = query.filter(Product.is_active.is_(True))
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(
            (Product.title.ilike(like))
            | (Product.sku.ilike(like))
            | (Product.category.ilike(like))
        )
    offset = (page - 1) * page_size
    rows = query.order_by(Product.updated_at.desc()).offset(offset).limit(page_size).all()
    return [ProductResponse.model_validate(r) for r in rows]


@router.get("/agents/{agent_id}/catalog/products/paginated", response_model=PaginatedProductsResponse)
def list_catalog_products_paginated(
    agent_id: str,
    q: Optional[str] = None,
    in_stock: Optional[bool] = None,
    include_archived: bool = False,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    query = db.query(Product).filter(
        Product.company_id == company.id,
        Product.agent_id == agent_id,
    )
    if not include_archived:
        query = query.filter(Product.is_active.is_(True))
    if in_stock is not None:
        query = query.filter(Product.in_stock.is_(in_stock))
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(
            (Product.title.ilike(like))
            | (Product.sku.ilike(like))
            | (Product.category.ilike(like))
        )

    total = query.count()
    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
    safe_page = min(page, total_pages)
    offset = (safe_page - 1) * page_size
    rows = query.order_by(Product.updated_at.desc()).offset(offset).limit(page_size).all()

    pending_embeddings = 0
    if db.bind is not None and db.bind.dialect.name != "sqlite":
        pending_embeddings = db.query(Product.id).filter(
            Product.company_id == company.id,
            Product.agent_id == agent_id,
            Product.is_active.is_(True),
            Product.embedding.is_(None),
        ).count()

    return PaginatedProductsResponse(
        items=[ProductResponse.model_validate(r) for r in rows],
        total=total,
        page=safe_page,
        page_size=page_size,
        total_pages=total_pages,
        pending_embeddings=pending_embeddings,
    )


@router.post("/agents/{agent_id}/catalog/products", response_model=ProductResponse)
def create_or_upsert_product(
    agent_id: str,
    data: ProductCreate,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    item = normalize_generic_product(data.model_dump(), default_currency=data.currency, source_platform="manual")
    CatalogService.upsert_products(db, company.id, agent_id, [item], source_platform="manual")

    prod = None
    if item.get("external_id"):
        prod = db.query(Product).filter(
            Product.company_id == company.id,
            Product.agent_id == agent_id,
            Product.external_id == item["external_id"],
        ).first()
    if not prod and item.get("sku"):
        prod = db.query(Product).filter(
            Product.company_id == company.id,
            Product.agent_id == agent_id,
            Product.sku == item["sku"],
        ).first()
    if not prod:
        prod = db.query(Product).filter(
            Product.company_id == company.id,
            Product.agent_id == agent_id,
            Product.title == item["title"],
        ).order_by(Product.created_at.desc()).first()
    return ProductResponse.model_validate(prod)


@router.patch("/agents/{agent_id}/catalog/products/{product_id}", response_model=ProductResponse)
def update_catalog_product(
    agent_id: str,
    product_id: str,
    data: ProductUpdate,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    prod = db.query(Product).filter(
        Product.id == product_id,
        Product.company_id == company.id,
        Product.agent_id == agent_id,
    ).first()
    if not prod:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")

    updates = data.model_dump(exclude_unset=True)
    for field, val in updates.items():
        if field == "variants" and val is not None:
            setattr(prod, field, [v.model_dump() if hasattr(v, "model_dump") else v for v in val])
        else:
            setattr(prod, field, val)
    if "inventory_quantity" in updates and "in_stock" not in updates and updates["inventory_quantity"] is not None:
        prod.in_stock = updates["inventory_quantity"] > 0
    if "variants" in updates and updates["variants"] is not None:
        db.flush()
        _sync_product_variant_rows(db, prod, prod.variants)

    _bump_and_invalidate(db, company.id, agent_id)
    db.refresh(prod)
    return ProductResponse.model_validate(prod)


@router.delete("/agents/{agent_id}/catalog/products/{product_id}")
def delete_catalog_product(
    agent_id: str,
    product_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    deleted = db.query(Product).filter(
        Product.id == product_id,
        Product.company_id == company.id,
        Product.agent_id == agent_id,
    ).delete()
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Product not found.")
    _bump_and_invalidate(db, company.id, agent_id)
    return {"message": "Product deleted and live cache invalidated."}


@router.post("/agents/{agent_id}/catalog/upload", response_model=CatalogSyncResponse)
async def upload_catalog_file(
    agent_id: str,
    file: UploadFile = File(...),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    fname = (file.filename or "").lower()
    if not fname.endswith((".csv", ".json")):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported catalog format. Please upload a .csv or .json file.",
        )

    raw_bytes = await file.read()
    if len(raw_bytes) > 25 * 1024 * 1024:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Catalog file exceeds 25MB limit.")

    integ = db.query(CatalogIntegration).filter(
        CatalogIntegration.agent_id == agent_id,
        CatalogIntegration.company_id == company.id,
    ).first()
    currency = integ.currency if integ else "₹"

    try:
        items = CatalogService.parse_uploaded_catalog(file.filename or "catalog.csv", raw_bytes, default_currency=currency)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Failed to parse catalog file: {exc}")

    if not items:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No valid products found in uploaded file.")

    count = CatalogService.upsert_products(db, company.id, agent_id, items, source_platform="csv")
    return CatalogSyncResponse(
        synced_count=count,
        provider="csv",
        message=f"Imported {count} product(s) into live catalog.",
    )


# ── Store Integration (Shopify / WooCommerce / Custom Webhook) ────────────────

@router.get("/agents/{agent_id}/catalog/integration", response_model=CatalogIntegrationResponse)
def get_catalog_integration(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    integ = db.query(CatalogIntegration).filter(
        CatalogIntegration.agent_id == agent_id,
        CatalogIntegration.company_id == company.id,
    ).first()
    if not integ:
        # Auto-provision webhook secret so copyable URLs + secret are ready immediately
        raw_secret = f"rg_wh_{secrets.token_hex(16)}"
        integ = CatalogIntegration(
            company_id=company.id,
            agent_id=agent_id,
            provider="shopify",
            webhook_secret_enc=encrypt_secret(raw_secret) or raw_secret,
            currency="₹",
            add_to_cart_mode="event",
            auto_sync_interval_minutes=0,
            status="active",
        )
        db.add(integ)
        db.commit()
        db.refresh(integ)
    return _build_integration_response(integ, agent_id)


@router.post("/agents/{agent_id}/catalog/integration", response_model=CatalogIntegrationResponse)
def save_catalog_integration(
    agent_id: str,
    data: CatalogIntegrationSave,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    normalized_url = _normalize_store_url(data.store_url) if (data.store_url and data.store_url.strip()) else None
    if normalized_url:
        try:
            validate_safe_external_url(normalized_url)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))

    integ = db.query(CatalogIntegration).filter(
        CatalogIntegration.agent_id == agent_id,
        CatalogIntegration.company_id == company.id,
    ).first()

    if not integ:
        wh_secret = (data.webhook_secret or "").strip() or f"rg_wh_{secrets.token_hex(16)}"
        integ = CatalogIntegration(
            company_id=company.id,
            agent_id=agent_id,
            provider=data.provider,
            store_url=normalized_url,
            access_token_enc=encrypt_secret(data.access_token.strip()) if data.access_token else None,
            api_secret_enc=encrypt_secret(data.api_secret.strip()) if data.api_secret else None,
            webhook_secret_enc=encrypt_secret(wh_secret) or wh_secret,
            currency=data.currency,
            add_to_cart_mode=data.add_to_cart_mode,
            auto_sync_interval_minutes=data.auto_sync_interval_minutes,
            status="active",
        )
        db.add(integ)
    else:
        integ.provider = data.provider
        if data.store_url is not None:
            integ.store_url = normalized_url
        if data.access_token and data.access_token.strip():
            integ.access_token_enc = encrypt_secret(data.access_token.strip())
        if data.api_secret and data.api_secret.strip():
            integ.api_secret_enc = encrypt_secret(data.api_secret.strip())
        if data.webhook_secret and data.webhook_secret.strip():
            integ.webhook_secret_enc = encrypt_secret(data.webhook_secret.strip()) or data.webhook_secret.strip()
        integ.currency = data.currency
        integ.add_to_cart_mode = data.add_to_cart_mode
        integ.auto_sync_interval_minutes = data.auto_sync_interval_minutes
        integ.status = "active"
        integ.last_error = None

    db.commit()
    db.refresh(integ)
    return _build_integration_response(integ, agent_id)


@router.post("/agents/{agent_id}/catalog/sync", response_model=CatalogSyncResponse)
def sync_store_catalog_now(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(agent_id, company, db)
    integ = db.query(CatalogIntegration).filter(
        CatalogIntegration.agent_id == agent_id,
        CatalogIntegration.company_id == company.id,
    ).first()
    if not integ or not integ.store_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Configure your Store URL or Custom JSON Feed URL first before running live sync.",
        )

    try:
        count, msg = CatalogService.run_integration_sync(db, integ)
        return CatalogSyncResponse(synced_count=count, provider=integ.provider, message=msg)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.post("/agents/{agent_id}/catalog/sync/bulk", response_model=CatalogSyncResponse)
def bulk_sync_shopify_catalog(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Runs Shopify GraphQL Bulk Operations JSONL import for 10k-500k+ SKU catalogs."""
    _verify_agent(agent_id, company, db)
    integ = db.query(CatalogIntegration).filter(
        CatalogIntegration.agent_id == agent_id,
        CatalogIntegration.company_id == company.id,
    ).first()
    if not integ or integ.provider != "shopify" or not integ.store_url or not integ.access_token_enc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Bulk Sync requires a saved Shopify Store URL and Admin API Access Token.",
        )

    token = decrypt_secret(integ.access_token_enc) or ""
    try:
        count, msg = CatalogService.sync_shopify_bulk_operation(
            db=db,
            company_id=company.id,
            agent_id=agent_id,
            store_url=integ.store_url,
            access_token=token,
            currency=integ.currency or "₹",
        )
        integ.last_synced_at = datetime.now(timezone.utc)
        integ.last_sync_count = count
        integ.last_error = None
        integ.status = "active"
        db.commit()
        return CatalogSyncResponse(synced_count=count, provider="shopify", message=msg)
    except Exception as exc:
        integ.last_error = str(exc)[:500]
        integ.status = "error"
        db.commit()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.post("/agents/{agent_id}/catalog/embed-backfill")
def trigger_catalog_embedding_backfill(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Triggers asynchronous chunked vector backfill for products missing embeddings."""
    _verify_agent(agent_id, company, db)
    CatalogService.enqueue_product_embeddings(company.id, agent_id)
    pending = 0
    if db.bind is not None and db.bind.dialect.name != "sqlite":
        pending = db.query(Product.id).filter(
            Product.company_id == company.id,
            Product.agent_id == agent_id,
            Product.is_active.is_(True),
            Product.embedding.is_(None),
        ).count()
    return {"status": "queued", "pending_embeddings": pending}


# ── Real-Time Store Webhooks (No User Session; HMAC / API Key Verified) ──────

def _load_agent_integration_for_webhook(agent_id: str, db: Session) -> tuple[Agent, CatalogIntegration]:
    agent = db.query(Agent).filter(Agent.id == agent_id).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")
    integ = db.query(CatalogIntegration).filter(CatalogIntegration.agent_id == agent_id).first()
    if not integ:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Catalog integration is not configured for this agent.")
    return agent, integ


def _parse_iso_dt(raw_val: Optional[str]) -> Optional[datetime]:
    if not raw_val:
        return None
    try:
        dt = datetime.fromisoformat(str(raw_val).strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _claim_webhook_delivery(
    db: Session,
    prefix: str,
    agent_id: str,
    delivery_id: Optional[str],
    topic: str,
    resource_key: Optional[str] = None,
    triggered_at: Optional[datetime] = None,
) -> str:
    """
    Claims webhook delivery idempotently and drops out-of-order stale events.
    Returns 'process', 'duplicate', or 'stale'.
    """
    clean_id = (delivery_id or "").strip()
    if clean_id:
        pk = f"{prefix}:{agent_id}:{clean_id}"[:128]
        if db.query(WebhookDelivery.id).filter(WebhookDelivery.id == pk).first():
            return "duplicate"
    else:
        pk = f"{prefix}:{agent_id}:{secrets.token_hex(12)}"[:128]

    if triggered_at is not None and resource_key:
        latest = (
            db.query(WebhookDelivery)
            .filter(
                WebhookDelivery.agent_id == str(agent_id),
                WebhookDelivery.topic == topic,
                WebhookDelivery.resource_key == resource_key[:160],
                WebhookDelivery.triggered_at.isnot(None),
            )
            .order_by(WebhookDelivery.triggered_at.desc())
            .first()
        )
        if latest and latest.triggered_at is not None:
            prev_dt = latest.triggered_at
            if prev_dt.tzinfo is None:
                prev_dt = prev_dt.replace(tzinfo=timezone.utc)
            if triggered_at < prev_dt:
                return "stale"

    if clean_id or (triggered_at is not None and resource_key):
        try:
            db.add(WebhookDelivery(
                id=pk,
                agent_id=str(agent_id),
                topic=topic[:100],
                resource_key=resource_key[:160] if resource_key else None,
                triggered_at=triggered_at,
            ))
            db.commit()
        except IntegrityError:
            db.rollback()
            return "duplicate"
    return "process"


_MAX_WEBHOOK_BODY_BYTES = 10 * 1024 * 1024  # 10 MB safety cap


async def _read_body_limited(request: Request, max_bytes: int = _MAX_WEBHOOK_BODY_BYTES) -> bytes:
    """Stream request body with a hard byte ceiling to prevent OOM DoS on webhooks."""
    cl_header = request.headers.get("content-length")
    if cl_header:
        try:
            if int(cl_header) > max_bytes:
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail="Webhook payload exceeds maximum allowed size.",
                )
        except ValueError:
            pass
    chunks: List[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="Webhook payload exceeds maximum allowed size.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _run_with_fresh_session(work_fn: Callable[[Session], Any]) -> None:
    bg_db = SessionLocal()
    try:
        work_fn(bg_db)
    except Exception as exc:
        logger.warning(f"[CatalogWebhook] Background task error: {exc}")
    finally:
        bg_db.close()


@router.post("/catalog/webhook/{agent_id}/shopify")
async def shopify_catalog_webhook(
    agent_id: str,
    request: Request,
    background_tasks: BackgroundTasks,
    x_shopify_hmac_sha256: Optional[str] = Header(None),
    x_shopify_topic: Optional[str] = Header(None),
    x_shopify_webhook_id: Optional[str] = Header(None),
    x_shopify_triggered_at: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    Receives Shopify webhooks (`products/create`, `products/update`, `products/delete`, `inventory_levels/update`).
    Verifies raw-body HMAC, deduplicates via X-Shopify-Webhook-Id, prevents stale out-of-order updates,
    aggregates multi-location inventory, and processes asynchronously on Postgres for instant 200 OK.
    """
    enforce_rate_limit(f"wh_shopify:{agent_id}:{get_client_ip(request)}", limit=120, window_sec=60)
    raw_body = await _read_body_limited(request)
    agent, integ = _load_agent_integration_for_webhook(agent_id, db)
    secret = decrypt_secret(integ.webhook_secret_enc) or ""

    if not verify_shopify_hmac(raw_body, x_shopify_hmac_sha256, secret):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid Shopify HMAC signature.")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON webhook body.")

    topic = (x_shopify_topic or "").lower().strip() or "products/update"
    triggered_dt = _parse_iso_dt(x_shopify_triggered_at or payload.get("updated_at"))
    if topic == "inventory_levels/update":
        res_key = f"inv:{payload.get('inventory_item_id')}:{payload.get('location_id') or ''}"
    else:
        res_key = f"prod:{payload.get('id') or ''}" if payload.get("id") else None

    claim = _claim_webhook_delivery(
        db, "shopify", agent.id, x_shopify_webhook_id, topic, resource_key=res_key, triggered_at=triggered_dt
    )
    if claim != "process":
        return {"status": "ok", "topic": topic, claim: True}

    company_id = str(agent.company_id)
    aid = str(agent.id)
    store_url = integ.store_url or ""
    currency = integ.currency or "₹"
    is_pg = db.bind is not None and db.bind.dialect.name != "sqlite"

    if topic == "products/delete":
        ext_id = str(payload.get("id") or "")
        def _del(session: Session) -> int:
            return CatalogService.delete_by_external_id(session, company_id, aid, ext_id) if ext_id else 0
        if is_pg:
            background_tasks.add_task(_run_with_fresh_session, _del)
            return {"status": "ok", "topic": topic, "queued": True}
        return {"status": "ok", "topic": topic, "deleted": _del(db)}

    if topic == "inventory_levels/update":
        inv_item_id = payload.get("inventory_item_id")
        available = payload.get("available")
        location_id = payload.get("location_id")
        def _inv(session: Session) -> int:
            return CatalogService.apply_shopify_inventory_level(
                session,
                company_id,
                aid,
                str(inv_item_id),
                available,
                location_id=str(location_id) if location_id is not None else None,
                updated_at=triggered_dt,
            )
        if is_pg:
            background_tasks.add_task(_run_with_fresh_session, _inv)
            return {"status": "ok", "topic": topic, "queued": True}
        return {"status": "ok", "topic": topic, "updated": _inv(db)}

    item = normalize_shopify_product(payload, store_url=store_url, currency=currency)
    def _upsert(session: Session) -> int:
        return CatalogService.upsert_products(session, company_id, aid, [item], source_platform="shopify")
    if is_pg:
        background_tasks.add_task(_run_with_fresh_session, _upsert)
        return {"status": "ok", "topic": topic, "queued": True}
    return {"status": "ok", "topic": topic, "synced": _upsert(db)}


@router.post("/catalog/webhook/{agent_id}/woocommerce")
async def woocommerce_catalog_webhook(
    agent_id: str,
    request: Request,
    background_tasks: BackgroundTasks,
    x_wc_webhook_signature: Optional[str] = Header(None),
    x_wc_webhook_topic: Optional[str] = Header(None),
    x_wc_webhook_delivery_id: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    Receives WooCommerce webhooks (`product.created`, `product.updated`, `product.deleted`).
    Verifies X-WC-Webhook-Signature using HMAC-SHA256 and deduplicates deliveries.
    """
    enforce_rate_limit(f"wh_wc:{agent_id}:{get_client_ip(request)}", limit=120, window_sec=60)
    raw_body = await _read_body_limited(request)
    if raw_body.startswith(b"webhook_id="):
        return {"status": "ok", "ping": True}

    agent, integ = _load_agent_integration_for_webhook(agent_id, db)
    secret = decrypt_secret(integ.webhook_secret_enc) or ""

    if not verify_woocommerce_hmac(raw_body, x_wc_webhook_signature, secret):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid WooCommerce HMAC signature.")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON webhook body.")

    topic = (x_wc_webhook_topic or "").lower().strip() or "product.updated"
    triggered_dt = _parse_iso_dt(payload.get("date_modified_gmt") or payload.get("date_modified"))
    res_key = f"wc:{payload.get('id') or ''}" if payload.get("id") else None
    claim = _claim_webhook_delivery(
        db, "wc", agent.id, x_wc_webhook_delivery_id, topic, resource_key=res_key, triggered_at=triggered_dt
    )
    if claim != "process":
        return {"status": "ok", "topic": topic, claim: True}

    company_id = str(agent.company_id)
    aid = str(agent.id)
    store_url = integ.store_url or ""
    currency = integ.currency or "₹"
    is_pg = db.bind is not None and db.bind.dialect.name != "sqlite"

    if "delete" in topic:
        ext_id = str(payload.get("id") or "")
        def _del(session: Session) -> int:
            return CatalogService.delete_by_external_id(session, company_id, aid, ext_id) if ext_id else 0
        if is_pg:
            background_tasks.add_task(_run_with_fresh_session, _del)
            return {"status": "ok", "topic": topic, "queued": True}
        return {"status": "ok", "topic": topic, "deleted": _del(db)}

    item = normalize_woocommerce_product(payload, store_url=store_url, currency=currency)
    def _upsert(session: Session) -> int:
        return CatalogService.upsert_products(session, company_id, aid, [item], source_platform="woocommerce")
    if is_pg:
        background_tasks.add_task(_run_with_fresh_session, _upsert)
        return {"status": "ok", "topic": topic, "queued": True}
    return {"status": "ok", "topic": topic, "synced": _upsert(db)}


class CustomSyncPayload(BaseModel):
    products: Optional[List[Dict[str, Any]]] = None
    updates: Optional[List[Dict[str, Any]]] = None
    delete_external_ids: Optional[List[str]] = None


@router.post("/catalog/webhook/{agent_id}/sync")
async def custom_catalog_sync_webhook(
    agent_id: str,
    request: Request,
    x_ragentric_signature: Optional[str] = Header(None),
    x_api_key: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    Real-time developer push API & webhook for inventory/price sync.
    Authenticates via EITHER `X-Ragentric-Signature` (HMAC-SHA256) OR `X-API-Key`.
    Accepts `products` (full upsert), `updates` (targeted price/in_stock patches by SKU),
    and `delete_external_ids`.
    """
    enforce_rate_limit(f"wh_sync:{agent_id}:{get_client_ip(request)}", limit=60, window_sec=60)
    raw_body = await _read_body_limited(request)
    agent = db.query(Agent).filter(Agent.id == agent_id).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    authorized = False
    if x_api_key:
        auth_company, scoped_agent_id = verify_api_key(x_api_key=x_api_key, db=db)
        if auth_company.id == agent.company_id and (not scoped_agent_id or scoped_agent_id == agent.id):
            authorized = True
    elif x_ragentric_signature:
        integ = db.query(CatalogIntegration).filter(CatalogIntegration.agent_id == agent.id).first()
        secret = decrypt_secret(integ.webhook_secret_enc) if integ else None
        if secret and verify_custom_signature(raw_body, x_ragentric_signature, secret):
            authorized = True

    if not authorized:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid X-API-Key or X-Ragentric-Signature header.",
        )

    try:
        raw_json = json.loads(raw_body.decode("utf-8"))
        payload = CustomSyncPayload(**raw_json)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid payload: {exc}")

    integ = db.query(CatalogIntegration).filter(CatalogIntegration.agent_id == agent.id).first()
    currency = integ.currency if integ else "₹"

    synced = 0
    updated = 0
    deleted = 0

    if payload.products:
        items = [normalize_generic_product(p, default_currency=currency, source_platform="api") for p in payload.products]
        synced = CatalogService.upsert_products(db, agent.company_id, agent.id, items, source_platform="api")

    if payload.updates:
        updated = CatalogService.apply_targeted_updates(db, agent.company_id, agent.id, payload.updates)

    if payload.delete_external_ids:
        for ext_id in payload.delete_external_ids:
            deleted += CatalogService.delete_by_external_id(db, agent.company_id, agent.id, str(ext_id))

    return {
        "status": "ok",
        "synced": synced,
        "updated": updated,
        "deleted": deleted,
    }


@router.post("/catalog/webhook/{agent_id}/pull", response_model=CatalogSyncResponse)
async def trigger_automatic_pull_webhook(
    agent_id: str,
    request: Request,
    x_webhook_secret: Optional[str] = Header(None),
    x_ragentric_signature: Optional[str] = Header(None),
    x_shopify_hmac_sha256: Optional[str] = Header(None),
    x_wc_webhook_signature: Optional[str] = Header(None),
    x_api_key: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    Automatic Pull-Trigger Webhook.
    When an external store, Shopify, WooCommerce, cron job, or automation tool pings
    this endpoint (even with an empty body), Ragentric verifies the header auth and
    immediately pulls the latest catalog from the configured Store / JSON Feed URL.
    """
    enforce_rate_limit(f"wh_pull:{agent_id}:{get_client_ip(request)}", limit=30, window_sec=60)
    raw_body = await _read_body_limited(request)
    agent, integ = _load_agent_integration_for_webhook(agent_id, db)
    secret = decrypt_secret(integ.webhook_secret_enc) or ""

    authorized = False
    if x_api_key:
        auth_company, scoped_agent_id = verify_api_key(x_api_key=x_api_key, db=db)
        if auth_company.id == agent.company_id and (not scoped_agent_id or scoped_agent_id == agent.id):
            authorized = True
    elif x_webhook_secret and secret and hmac.compare_digest(x_webhook_secret.strip(), secret):
        authorized = True
    elif x_ragentric_signature and secret and verify_custom_signature(raw_body, x_ragentric_signature, secret):
        authorized = True
    elif x_shopify_hmac_sha256 and secret and verify_shopify_hmac(raw_body, x_shopify_hmac_sha256, secret):
        authorized = True
    elif x_wc_webhook_signature and secret and verify_woocommerce_hmac(raw_body, x_wc_webhook_signature, secret):
        authorized = True

    if not authorized:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid X-Webhook-Secret, X-API-Key, or HMAC signature.",
        )

    integ_id = str(integ.id)
    bind = db.get_bind()

    def _run_sync_isolated() -> tuple[int, str, str]:
        with Session(bind=bind) as sync_db:
            fresh_integ = sync_db.query(CatalogIntegration).filter(CatalogIntegration.id == integ_id).first()
            if not fresh_integ:
                raise ValueError("Catalog integration not found.")
            count, msg = CatalogService.run_integration_sync(sync_db, fresh_integ)
            return count, msg, fresh_integ.provider

    try:
        count, msg, provider_name = await run_in_threadpool(_run_sync_isolated)
        return CatalogSyncResponse(synced_count=count, provider=provider_name, message=msg)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
