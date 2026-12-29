import time
from datetime import datetime, timezone
from typing import Dict, Optional, Tuple
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from sqlalchemy import case, func, or_, and_
from app.core.database import get_db
from app.core.dependencies import get_current_company
from app.core.plans import PLAN_QUOTAS
from app.models.entities import Company, Agent, UsageEvent
from app.schemas.all_schemas import UsageSummaryResponse

router = APIRouter(prefix="/usage", tags=["Usage & Cost Controls"])

# Fast 15s in-memory cache to make dashboard and usage page render instantaneously
_USAGE_SUMMARY_CACHE: Dict[str, Tuple[UsageSummaryResponse, float]] = {}


def invalidate_usage_cache(company_id: str) -> None:
    """Clear cached usage and billing status summaries for a workspace after billing/quota/delete updates."""
    cid = str(company_id)
    for k in [k for k in _USAGE_SUMMARY_CACHE if k == cid or k.startswith(f"{cid}:")]:
        _USAGE_SUMMARY_CACHE.pop(k, None)
    try:
        from app.api.billing import invalidate_billing_cache
        invalidate_billing_cache(cid)
    except Exception:
        pass


def _build_usage_summary(
    db: Session,
    company: Company,
    agent_id: Optional[str] = None,
) -> UsageSummaryResponse:
    """Build workspace- or agent-scoped usage telemetry paired with workspace monthly quota."""
    month_start = datetime.now(timezone.utc).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    is_prod_this_month = and_(
        UsageEvent.created_at >= month_start,
        or_(UsageEvent.channel.is_(None), UsageEvent.channel != "test"),
    )

    if agent_id is None:
        stats = db.query(
            func.coalesce(func.sum(UsageEvent.input_tokens), 0),
            func.coalesce(func.sum(UsageEvent.output_tokens), 0),
            func.coalesce(func.sum(UsageEvent.estimated_cost), 0.0),
            func.coalesce(func.sum(case((is_prod_this_month, 1), else_=0)), 0),
        ).filter(UsageEvent.company_id == company.id).first()
        total_in = int(stats[0]) if stats else 0
        total_out = int(stats[1]) if stats else 0
        total_cost = float(stats[2]) if stats else 0.0
        company_monthly_msgs = int(stats[3]) if stats else 0
        scoped_monthly_msgs = company_monthly_msgs
        recent_filters = [UsageEvent.company_id == company.id]
    else:
        is_target_agent = UsageEvent.agent_id == agent_id
        stats = db.query(
            func.coalesce(func.sum(case((is_target_agent, UsageEvent.input_tokens), else_=0)), 0),
            func.coalesce(func.sum(case((is_target_agent, UsageEvent.output_tokens), else_=0)), 0),
            func.coalesce(func.sum(case((is_target_agent, UsageEvent.estimated_cost), else_=0.0)), 0.0),
            func.coalesce(func.sum(case((is_prod_this_month, 1), else_=0)), 0),
            func.coalesce(func.sum(case((and_(is_prod_this_month, is_target_agent), 1), else_=0)), 0),
        ).filter(UsageEvent.company_id == company.id).first()
        total_in = int(stats[0]) if stats else 0
        total_out = int(stats[1]) if stats else 0
        total_cost = float(stats[2]) if stats else 0.0
        company_monthly_msgs = int(stats[3]) if stats else 0
        scoped_monthly_msgs = int(stats[4]) if stats else 0
        recent_filters = [UsageEvent.company_id == company.id, UsageEvent.agent_id == agent_id]

    recent = db.query(UsageEvent).filter(*recent_filters).order_by(UsageEvent.created_at.desc()).limit(20).all()
    recent_events = [
        {
            "id": r.id,
            "agent_id": r.agent_id,
            "model": r.model,
            "channel": r.channel,
            "input_tokens": r.input_tokens,
            "output_tokens": r.output_tokens,
            "estimated_cost": round(r.estimated_cost, 5),
            "latency_ms": r.latency_ms,
            "retrieval_ms": getattr(r, "retrieval_ms", None),
            "ttft_ms": getattr(r, "ttft_ms", None),
            "cache_hit": bool(getattr(r, "cache_hit", False)),
            "request_id": getattr(r, "request_id", None),
            "created_at": r.created_at.isoformat(),
        }
        for r in recent
    ]

    plan = getattr(company, "plan", "free") or "free"
    plan_override = getattr(company, "plan_quota", None)
    quota = plan_override if plan_override is not None else PLAN_QUOTAS.get(plan, PLAN_QUOTAS["free"])
    remaining = max(0, quota - company_monthly_msgs)
    percentage = round((company_monthly_msgs / quota * 100), 1) if quota > 0 else 100.0

    return UsageSummaryResponse(
        total_messages=scoped_monthly_msgs,
        total_input_tokens=total_in,
        total_output_tokens=total_out,
        estimated_total_cost=round(total_cost, 4),
        monthly_quota=quota,
        quota_remaining=remaining,
        quota_percentage=percentage,
        plan=plan,
        plan_name=plan.title(),
        recent_events=recent_events,
    )


@router.get("", response_model=UsageSummaryResponse)
def get_company_usage(
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    now_ts = time.time()
    if company.id in _USAGE_SUMMARY_CACHE and _USAGE_SUMMARY_CACHE[company.id][1] > now_ts:
        return _USAGE_SUMMARY_CACHE[company.id][0]

    res = _build_usage_summary(db, company)
    _USAGE_SUMMARY_CACHE[company.id] = (res, now_ts + 15.0)
    return res


@router.get("/agents/{agent_id}", response_model=UsageSummaryResponse)
def get_agent_usage(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    now_ts = time.time()
    cache_key = f"{company.id}:{agent_id}"
    if cache_key in _USAGE_SUMMARY_CACHE and _USAGE_SUMMARY_CACHE[cache_key][1] > now_ts:
        return _USAGE_SUMMARY_CACHE[cache_key][0]

    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id,
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    res = _build_usage_summary(db, company, agent_id=agent_id)
    _USAGE_SUMMARY_CACHE[cache_key] = (res, now_ts + 15.0)
    return res
