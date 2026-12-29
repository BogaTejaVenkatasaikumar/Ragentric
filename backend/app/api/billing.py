"""
Billing API for Ragentric — Freemium (Free / Pro) plan management with Razorpay.

Plans:
  free — 70 messages/month — ₹0     (up to 3 agents)
  pro  — 2000 messages/month — ₹699  (up to 25 agents + API keys + branding)

Endpoints:
  GET  /api/v1/billing/plans              — list all plans with pricing info
  GET  /api/v1/billing/status             — current plan, usage, costs, cache savings
  POST /api/v1/billing/create-order       — create a Razorpay order and return order_id + key_id
  POST /api/v1/billing/verify-payment     — verify signature, upgrade plan on success
  POST /api/v1/billing/webhooks/razorpay  — idempotent HMAC-verified Razorpay webhook
  POST /api/v1/billing/downgrade          — downgrade back to free
  GET  /api/v1/billing/cache-stats        — cache hit stats and token savings
"""
import hashlib
import hmac
import json
import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, Optional, Tuple

import razorpay
from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import case, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.dependencies import get_current_company, get_current_user
from app.core.plans import PLAN_CONFIG
from app.models.entities import Company, ProcessedWebhook, Profile, ResponseCache, UsageEvent

logger = logging.getLogger("agentforge")

router = APIRouter(prefix="/billing", tags=["Billing & Plans"])

# ── Plan definitions (Single Source of Truth) ────────────────────────────────
PLANS = PLAN_CONFIG
_BILLING_STATUS_CACHE: Dict[str, Tuple[dict, float]] = {}


def invalidate_billing_cache(company_id: str) -> None:
    _BILLING_STATUS_CACHE.pop(str(company_id), None)

# ── Razorpay client (lazy initialisation) ────────────────────────────────────
def _get_razorpay_client() -> razorpay.Client:
    if not settings.RAZORPAY_KEY_ID or not settings.RAZORPAY_KEY_SECRET:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Payment gateway is not configured. Please contact support.",
        )
    return razorpay.Client(
        auth=(settings.RAZORPAY_KEY_ID, settings.RAZORPAY_KEY_SECRET)
    )


# ── Helpers ───────────────────────────────────────────────────────────────────
def _get_current_month_usage(db: Session, company_id: str) -> int:
    """Count all production messages this month (excluding test playground messages)."""
    now_utc = datetime.now(timezone.utc)
    month_start = now_utc.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return (
        db.query(UsageEvent)
        .filter(
            UsageEvent.company_id == company_id,
            UsageEvent.created_at >= month_start,
            or_(UsageEvent.channel.is_(None), UsageEvent.channel != "test"),
        )
        .count()
    )


def _get_plan_quota(company: Company) -> int:
    """Return the message quota for this company based on plan."""
    if company.plan_quota is not None:
        return company.plan_quota
    return PLANS.get(company.plan or "free", PLANS["free"])["messages_per_month"]


# ── Pydantic schemas ──────────────────────────────────────────────────────────
class VerifyPaymentRequest(BaseModel):
    razorpay_order_id: str
    razorpay_payment_id: str
    razorpay_signature: str
    plan: Optional[str] = "pro"


class CreateOrderRequest(BaseModel):
    plan: Optional[str] = "pro"


class BillingDetailsUpdate(BaseModel):
    billing_email: Optional[str] = Field(None, max_length=255)
    gst_number: Optional[str] = Field(None, max_length=40)


def _invalidate_all_billing_caches(company_id: str) -> None:
    invalidate_billing_cache(company_id)
    try:
        from app.services.agent_runtime import invalidate_runtime_company_cache
        from app.api.usage import invalidate_usage_cache
        from app.core.cache_sync import publish_invalidation
        invalidate_runtime_company_cache(company_id)
        invalidate_usage_cache(company_id)
        publish_invalidation("billing", company_id=company_id)
    except Exception:
        pass


def expire_overdue_subscriptions(db: Session) -> int:
    """Downgrade non-renewed or expired paid workspaces back to Free once current_period_end passes."""
    now = datetime.now(timezone.utc)
    overdue = (
        db.query(Company)
        .filter(
            Company.plan != "free",
            Company.current_period_end.isnot(None),
            Company.current_period_end < now,
        )
        .all()
    )
    count = 0
    free_quota = PLANS["free"]["monthly_quota"]
    for comp in overdue:
        comp.plan = "free"
        comp.monthly_quota = free_quota
        comp.plan_quota = free_quota
        comp.subscription_status = "expired"
        comp.subscription_id = None
        count += 1
    if count:
        db.commit()
        for comp in overdue:
            _invalidate_all_billing_caches(comp.id)
    return count


# ── Routes ────────────────────────────────────────────────────────────────────

@router.get("/plans")
def list_plans():
    """Return all available plans with pricing and features."""
    return {"plans": list(PLANS.values())}


@router.get("/status")
def get_billing_status(
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """
    Return current plan, usage this month, estimated AI token cost,
    and cache savings (tokens + money saved by caching repeated questions).
    """
    cid = str(company.id)
    now_ts = time.time()
    cached = _BILLING_STATUS_CACHE.get(cid)
    if cached and cached[1] > now_ts:
        return cached[0]

    plan_slug = company.plan or "free"
    plan_info = PLANS.get(plan_slug, PLANS["free"])
    quota = _get_plan_quota(company)

    now_utc = datetime.now(timezone.utc)
    month_start = now_utc.replace(day=1, hour=0, minute=0, second=0, microsecond=0)

    is_prod_msg = or_(UsageEvent.channel.is_(None), UsageEvent.channel != "test")
    token_stats = (
        db.query(
            func.coalesce(func.sum(UsageEvent.input_tokens), 0),
            func.coalesce(func.sum(UsageEvent.output_tokens), 0),
            func.coalesce(func.sum(UsageEvent.estimated_cost), 0.0),
            func.coalesce(func.sum(case((is_prod_msg, 1), else_=0)), 0),
        )
        .filter(
            UsageEvent.company_id == company.id,
            UsageEvent.created_at >= month_start,
        )
        .first()
    )

    input_toks = int(token_stats[0]) if token_stats else 0
    output_toks = int(token_stats[1]) if token_stats else 0
    ai_cost_this_month = round(float(token_stats[2]) if token_stats else 0.0, 6)
    used = int(token_stats[3]) if token_stats else 0
    remaining = max(0, quota - used)
    pct = round(min(100.0, used / quota * 100), 1) if quota > 0 else 100.0

    cache_stats = (
        db.query(
            func.coalesce(func.sum(ResponseCache.hit_count), 0),
            func.coalesce(func.sum(ResponseCache.input_tokens_saved), 0),
            func.coalesce(func.sum(ResponseCache.output_tokens_saved), 0),
            func.coalesce(func.sum(ResponseCache.cost_saved), 0.0),
        )
        .filter(
            ResponseCache.company_id == company.id,
            ResponseCache.created_at >= month_start,
        )
        .first()
    )

    cache_hits = int(cache_stats[0]) if cache_stats else 0
    cache_in_saved = int(cache_stats[1]) if cache_stats else 0
    cache_out_saved = int(cache_stats[2]) if cache_stats else 0
    cache_cost_saved = round(float(cache_stats[3]) if cache_stats else 0.0, 6)

    payload = {
        "plan": plan_slug,
        "plan_name": plan_info["name"],
        "plan_price_usd": plan_info["price_usd"],
        "plan_price_inr": plan_info["price_inr"],
        "max_agents": plan_info.get("max_agents", 3),
        "max_upload_mb": plan_info.get("max_upload_mb", 10),
        "max_seats": plan_info.get("max_seats", 1),
        "powered_by_badge": bool(plan_info.get("powered_by_badge", True)),
        "subscription_id": getattr(company, "subscription_id", None),
        "subscription_status": getattr(company, "subscription_status", "active") or "active",
        "current_period_end": company.current_period_end.isoformat() if getattr(company, "current_period_end", None) else None,
        "billing_email": getattr(company, "billing_email", None),
        "gst_number": getattr(company, "gst_number", None),
        "messages_used_this_month": used,
        "messages_quota": quota,
        "messages_remaining": remaining,
        "usage_percentage": pct,
        "input_tokens_this_month": input_toks,
        "output_tokens_this_month": output_toks,
        "ai_cost_this_month_usd": ai_cost_this_month,
        "cache_hits_this_month": cache_hits,
        "cache_tokens_saved": cache_in_saved + cache_out_saved,
        "cache_cost_saved_usd": cache_cost_saved,
        "features": plan_info["features"],
    }
    _BILLING_STATUS_CACHE[cid] = (payload, now_ts + 15.0)
    return payload


@router.patch("/details")
def update_billing_details(
    payload: BillingDetailsUpdate,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Save GST number and billing email for invoices and payment receipts."""
    if payload.billing_email is not None:
        company.billing_email = payload.billing_email.strip() or None
    if payload.gst_number is not None:
        company.gst_number = payload.gst_number.strip().upper() or None
    db.commit()
    _invalidate_all_billing_caches(company.id)
    return {
        "ok": True,
        "billing_email": company.billing_email,
        "gst_number": company.gst_number,
    }


def _resolve_paid_plan(plan_slug: Optional[str]) -> Tuple[str, dict]:
    slug = (plan_slug or "pro").strip().lower()
    if slug not in ("pro", "growth"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported paid plan.")
    return slug, PLANS[slug]


@router.post("/create-subscription")
def create_razorpay_subscription(
    body: Optional[CreateOrderRequest] = None,
    user: Profile = Depends(get_current_user),
    company: Company = Depends(get_current_company),
):
    """Create a recurring monthly Razorpay Subscription when RAZORPAY_*_PLAN_ID is configured."""
    plan_slug, plan_info = _resolve_paid_plan(body.plan if body else "pro")
    plan_id = (
        settings.RAZORPAY_PRO_PLAN_ID if plan_slug == "pro" else settings.RAZORPAY_GROWTH_PLAN_ID
    ).strip()
    if not plan_id:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Recurring subscription plan ID for {plan_info['name']} is not configured yet.",
        )
    client = _get_razorpay_client()
    try:
        sub = client.subscription.create({
            "plan_id": plan_id,
            "total_count": 120,
            "customer_notify": 1,
            "notes": {
                "company_id": str(company.id),
                "company_name": company.name or "Unknown",
                "plan": plan_slug,
                "user_email": user.email or "",
            },
        })
    except Exception as exc:
        logger.error("Razorpay subscription creation failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to create recurring subscription. Please try again.",
        )
    return {
        "subscription_id": sub["id"],
        "plan": plan_slug,
        "key_id": settings.RAZORPAY_KEY_ID,
        "company_name": company.name or "Ragentric",
        "user_email": company.billing_email or user.email or "",
        "description": f"Ragentric {plan_info['name']} — {plan_info['messages_per_month']:,} messages/month (auto-renewing)",
    }


@router.post("/create-order")
def create_razorpay_order(
    body: Optional[CreateOrderRequest] = None,
    user: Profile = Depends(get_current_user),
    company: Company = Depends(get_current_company),
):
    """Create a 30-day Razorpay order for Pro (₹699) or Growth (₹2,999)."""
    plan_slug, plan_info = _resolve_paid_plan(body.plan if body else "pro")
    if company.plan == plan_slug and company.subscription_status == "active":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"You are already on the {plan_info['name']} plan.",
        )

    client = _get_razorpay_client()

    # Amount is in paise (₹699 = 69900 paise, ₹2,999 = 299900 paise)
    amount_paise = plan_info["price_inr"] * 100

    order_data = {
        "amount": amount_paise,
        "currency": "INR",
        "receipt": f"ragentric_{plan_slug}_{company.id[:8]}",
        "notes": {
            "company_id": str(company.id),
            "company_name": company.name or "Unknown",
            "plan": plan_slug,
            "user_email": user.email or "",
        },
    }

    try:
        order = client.order.create(data=order_data)
    except Exception as exc:
        logger.error("Razorpay order creation failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to create payment order. Please try again.",
        )

    return {
        "order_id": order["id"],
        "amount": order["amount"],
        "currency": order["currency"],
        "plan": plan_slug,
        "key_id": settings.RAZORPAY_KEY_ID,
        "company_name": company.name or "Ragentric",
        "user_email": company.billing_email or user.email or "",
        "user_name": getattr(user, "full_name", None) or getattr(user, "name", None) or "",
        "description": f"Ragentric {plan_info['name']} — {plan_info['messages_per_month']:,} messages/month (30 days)",
    }


@router.post("/verify-payment")
def verify_razorpay_payment(
    payload: VerifyPaymentRequest,
    user: Profile = Depends(get_current_user),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Verify Razorpay HMAC-SHA256 signature and activate a 30-day billing period."""
    plan_slug, plan_info = _resolve_paid_plan(payload.plan)
    if company.plan == plan_slug and company.current_period_end and company.current_period_end > datetime.now(timezone.utc):
        return {
            "success": True,
            "message": f"You are already on the {plan_info['name']} plan!",
            "plan": plan_slug,
            "messages_quota": plan_info["messages_per_month"],
            "current_period_end": company.current_period_end.isoformat(),
        }

    if not settings.RAZORPAY_KEY_SECRET:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Payment gateway is not configured. Please contact support.",
        )

    # Build the signature verification string: order_id|payment_id
    body = f"{payload.razorpay_order_id}|{payload.razorpay_payment_id}"
    expected_sig = hmac.new(
        settings.RAZORPAY_KEY_SECRET.encode("utf-8"),
        body.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_sig, payload.razorpay_signature):
        logger.warning(
            "Razorpay signature mismatch for company=%s order=%s",
            company.id,
            payload.razorpay_order_id,
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Payment verification failed. Invalid signature.",
        )

    period_end = datetime.now(timezone.utc) + timedelta(days=30)
    company.plan = plan_slug
    company.monthly_quota = plan_info["messages_per_month"]
    company.plan_quota = plan_info["messages_per_month"]
    company.subscription_status = "active"
    company.current_period_end = period_end
    db.commit()

    _invalidate_all_billing_caches(company.id)
    try:
        from app.services.email_service import EmailService
        EmailService.send_billing_receipt(
            to_email=company.billing_email or user.email or "",
            company_name=company.name or "Workspace",
            plan_name=plan_info["name"],
            amount_label=f"₹{plan_info['price_inr']}",
            period_end=period_end.strftime("%Y-%m-%d"),
        )
    except Exception:
        pass

    logger.info(
        "Plan upgraded to %s: company=%s payment=%s period_end=%s",
        plan_slug.upper(),
        company.id,
        payload.razorpay_payment_id,
        period_end.isoformat(),
    )

    return {
        "success": True,
        "message": f"Payment successful! {plan_info['name']} ({plan_info['messages_per_month']:,} messages/month) active through {period_end.strftime('%Y-%m-%d')}.",
        "plan": plan_slug,
        "messages_quota": plan_info["messages_per_month"],
        "current_period_end": period_end.isoformat(),
        "payment_id": payload.razorpay_payment_id,
    }


@router.post("/webhooks/razorpay")
async def razorpay_webhook(
    request: Request,
    x_razorpay_signature: Optional[str] = Header(default=None),
    x_razorpay_event_id: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    """
    Idempotent HMAC-SHA256 verified Razorpay webhook handler.
    Upgrades company plan to Pro even if user closes the browser mid-checkout.
    """
    if not settings.RAZORPAY_WEBHOOK_SECRET:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Razorpay webhook secret is not configured.",
        )

    if not x_razorpay_signature:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing webhook signature")

    raw_body = await request.body()
    expected_sig = hmac.new(
        settings.RAZORPAY_WEBHOOK_SECRET.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_sig, x_razorpay_signature):
        logger.warning("Razorpay webhook signature mismatch")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid webhook signature")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid JSON payload")

    payload_hash = hashlib.sha256(raw_body).hexdigest()
    event_id = x_razorpay_event_id or payload.get("id") or f"rzp_{payload_hash[:32]}"
    event_type = payload.get("event", "")

    # Extract company_id & plan from payment, order, or subscription notes
    p_data = payload.get("payload", {})
    payment_notes = (p_data.get("payment", {}).get("entity", {}) or {}).get("notes") or {}
    order_notes = (p_data.get("order", {}).get("entity", {}) or {}).get("notes") or {}
    sub_entity = (p_data.get("subscription", {}).get("entity", {}) or {})
    sub_notes = sub_entity.get("notes") or {}
    company_id = payment_notes.get("company_id") or order_notes.get("company_id") or sub_notes.get("company_id")
    target_plan = (payment_notes.get("plan") or order_notes.get("plan") or sub_notes.get("plan") or "pro").lower()
    if target_plan not in ("pro", "growth"):
        target_plan = "pro"

    # Idempotency check + atomic state transition within one transaction
    existing = db.query(ProcessedWebhook).filter(ProcessedWebhook.event_id == event_id).first()
    if existing:
        return {"status": "already_processed", "event_id": event_id}

    try:
        db.add(ProcessedWebhook(
            event_id=event_id,
            provider="razorpay",
            company_id=company_id,
            payload_hash=payload_hash,
        ))
        should_invalidate = False
        if company_id:
            company = db.query(Company).filter(Company.id == company_id).first()
            if company:
                if event_type in ("payment.captured", "order.paid", "subscription.activated", "subscription.charged"):
                    plan_info = PLANS[target_plan]
                    company.plan = target_plan
                    company.monthly_quota = plan_info["monthly_quota"]
                    company.plan_quota = plan_info["monthly_quota"]
                    company.subscription_status = "active"
                    if sub_entity.get("id"):
                        company.subscription_id = str(sub_entity["id"])
                    sub_end_ts = sub_entity.get("current_end")
                    company.current_period_end = (
                        datetime.fromtimestamp(int(sub_end_ts), tz=timezone.utc)
                        if sub_end_ts
                        else datetime.now(timezone.utc) + timedelta(days=30)
                    )
                    should_invalidate = True
                elif event_type in ("subscription.pending", "subscription.halted"):
                    company.subscription_status = "past_due"
                    should_invalidate = True
                elif event_type in ("subscription.cancelled", "subscription.completed"):
                    company.subscription_status = "cancelled"
                    should_invalidate = True
        db.commit()
        if should_invalidate and company_id:
            _invalidate_all_billing_caches(company_id)
    except IntegrityError:
        db.rollback()
        return {"status": "already_processed", "event_id": event_id}

    logger.info("Processed Razorpay webhook event=%s type=%s company=%s", event_id, event_type, company_id)
    return {"status": "processed", "event_id": event_id, "event": event_type}


@router.post("/downgrade")
def downgrade_to_free(
    user: Profile = Depends(get_current_user),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Downgrade workspace to Free plan (70 messages/month) and cancel active Razorpay subscription if present."""
    if company.plan == "free":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You are already on the Free plan.",
        )
    if company.subscription_id and settings.RAZORPAY_KEY_ID and settings.RAZORPAY_KEY_SECRET:
        try:
            _get_razorpay_client().subscription.cancel(company.subscription_id)
        except Exception as exc:
            logger.warning("Failed to cancel Razorpay subscription %s: %s", company.subscription_id, exc)
    free_quota = PLANS["free"]["monthly_quota"]
    company.plan = "free"
    company.monthly_quota = free_quota
    company.plan_quota = free_quota
    company.subscription_status = "cancelled"
    company.subscription_id = None
    company.current_period_end = None
    db.commit()
    _invalidate_all_billing_caches(company.id)
    return {
        "success": True,
        "message": f"Downgraded to Free plan ({free_quota} messages/month).",
        "plan": "free",
        "messages_quota": free_quota,
    }


@router.get("/cache-stats")
def get_cache_stats(
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Return detailed cache statistics for this workspace."""
    entries = (
        db.query(ResponseCache)
        .filter(
            ResponseCache.company_id == company.id,
            ResponseCache.expires_at > datetime.now(timezone.utc),
        )
        .order_by(ResponseCache.hit_count.desc())
        .limit(20)
        .all()
    )

    total_hits = sum(e.hit_count for e in entries)
    total_saved = sum(e.cost_saved for e in entries)

    return {
        "active_cache_entries": len(entries),
        "total_cache_hits": total_hits,
        "total_cost_saved_usd": round(total_saved, 6),
        "top_cached_questions": [
            {
                "question": e.question_normalized[:100],
                "hit_count": e.hit_count,
                "cost_saved_usd": round(e.cost_saved, 6),
                "expires_at": e.expires_at.isoformat(),
            }
            for e in entries[:10]
        ],
    }
