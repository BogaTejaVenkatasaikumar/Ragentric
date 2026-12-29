import hashlib
import logging
import re
import threading
import time
import weakref
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import httpx
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.entities import (
    Agent,
    AnalyticsEvent,
    AuditEvent,
    Conversation,
    KnowledgeGap,
    Message,
)

logger = logging.getLogger("agentforge.insights")

_STOPWORDS = {
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "do", "does", "did", "can", "could", "would", "should", "will", "shall",
    "may", "might", "have", "has", "had", "i", "me", "my", "you", "your",
    "we", "our", "they", "their", "it", "its", "this", "that", "these", "those",
    "in", "on", "at", "to", "for", "of", "with", "about", "from", "by", "as",
    "and", "or", "but", "if", "so", "what", "when", "where", "which", "who",
    "how", "why", "please", "tell", "give", "show", "need", "want", "any",
}

_HUMAN_REQUEST_PATTERNS = [
    r"\btalk to (?:a |an )?(?:human|person|agent|rep|representative|someone|support)\b",
    r"\bspeak (?:to|with) (?:a |an )?(?:human|person|agent|rep|representative|manager|someone)\b",
    r"\b(?:live|real) (?:human|agent|person|support)\b",
    r"\bconnect me (?:to|with) (?:support|a human|an agent|someone)\b",
    r"\bescalate\b",
    r"\bcall me\b",
    r"\bcontact (?:support|human)\b",
]

_NEGATIVE_SENTIMENT_PATTERNS = [
    r"\b(?:terrible|awful|horrible|worst|useless|pathetic|scam|fraud|ridiculous)\b",
    r"\b(?:angry|furious|frustrated|disappointed|unacceptable|fed up)\b",
    r"\b(?:not helpful|didn't help|does not help|wrong answer|completely wrong|broken)\b",
    r"\b(?:refund now|cancel my order|waste of time)\b",
]

ALLOWED_WIDGET_EVENT_TYPES = {
    "product_card_viewed",
    "variant_clicked",
    "add_to_cart_clicked",
    "conversion",
    "lead_captured",
    "handoff_requested",
}

# Engine-scoped 15s cache for ROI analytics (prevents cross-engine collisions in tests)
_ROI_CACHE: "weakref.WeakKeyDictionary[object, Dict[str, Tuple[dict, float]]]" = weakref.WeakKeyDictionary()
_ROI_CACHE_TTL = 15.0


def invalidate_roi_cache(company_id: Optional[str] = None) -> None:
    if not company_id:
        _ROI_CACHE.clear()
        return
    cid = str(company_id)
    for bucket in list(_ROI_CACHE.values()):
        for k in [k for k in bucket if k.startswith(f"{cid}:")]:
            bucket.pop(k, None)


def _normalize_stem(token: str) -> str:
    if len(token) > 4 and token.endswith("ies"):
        return token[:-3] + "y"
    if len(token) > 4 and token.endswith("es") and not token.endswith(("ses", "xes")):
        return token[:-2]
    if len(token) > 3 and token.endswith("s") and not token.endswith("ss"):
        return token[:-1]
    return token


def make_gap_cluster_key(question: str) -> str:
    cleaned = re.sub(r"[^\w\s]", " ", (question or "").lower())
    raw_tokens = [t for t in cleaned.split() if t]
    meaningful = sorted({_normalize_stem(t) for t in raw_tokens if t not in _STOPWORDS})
    sig = " ".join(meaningful[:6]) if meaningful else " ".join(raw_tokens[:8])
    return hashlib.sha256(sig.encode("utf-8")).hexdigest()[:32]


def detect_handoff_signal(user_message: str, is_fallback: bool = False) -> Tuple[bool, Optional[str]]:
    text_lower = (user_message or "").lower()
    for pat in _HUMAN_REQUEST_PATTERNS:
        if re.search(pat, text_lower):
            return True, "user_requested"
    for pat in _NEGATIVE_SENTIMENT_PATTERNS:
        if re.search(pat, text_lower):
            return True, "negative_sentiment"
    # Do not auto-open the lead form on low-confidence/unanswered fallbacks;
    # users can click "Talk to human" or thumbs-down -> "Talk to team" instead.
    return False, None


def is_fallback_answer(answer: str, fallback_msg: str = "") -> bool:
    norm = (answer or "").lower().strip()
    if not norm:
        return False
    if fallback_msg and norm.startswith(fallback_msg.lower().strip()[:48]):
        return True
    return (
        norm.startswith("i couldn't verify that information")
        or norm.startswith("i could not verify that information")
        or norm.startswith("i searched both our company knowledge base")
    )


def record_knowledge_gap(
    db: Session,
    company_id: str,
    agent_id: str,
    question: str,
    reason: str = "no_knowledge",
    commit: bool = False,
) -> Optional[KnowledgeGap]:
    q = (question or "").strip()
    if len(q) < 4:
        return None
    norm_simple = re.sub(r"[^\w\s]", "", q.lower()).strip()
    if norm_simple in {"hi", "hello", "hey", "thanks", "thank you", "ok", "okay", "bye"}:
        return None

    ckey = make_gap_cluster_key(q)
    now = datetime.now(timezone.utc)
    gap = (
        db.query(KnowledgeGap)
        .filter(
            KnowledgeGap.company_id == str(company_id),
            KnowledgeGap.agent_id == str(agent_id),
            KnowledgeGap.cluster_key == ckey,
        )
        .first()
    )
    if gap:
        gap.hit_count = int(gap.hit_count or 0) + 1
        gap.last_seen_at = now
        samples = list(gap.sample_questions or [])
        if q not in samples and len(samples) < 5:
            samples.append(q)
            gap.sample_questions = samples
        if gap.status == "resolved_faq":
            gap.status = "open"
        if reason and gap.reason == "no_knowledge":
            gap.reason = reason
    else:
        gap = KnowledgeGap(
            company_id=str(company_id),
            agent_id=str(agent_id),
            cluster_key=ckey,
            canonical_question=q[:500],
            sample_questions=[q[:500]],
            reason=reason or "no_knowledge",
            hit_count=1,
            status="open",
            last_seen_at=now,
            created_at=now,
        )
        db.add(gap)

    if commit:
        db.commit()
        db.refresh(gap)
    invalidate_roi_cache(company_id)
    return gap


def record_analytics_event(
    db: Session,
    company_id: str,
    agent_id: str,
    event_type: str,
    session_id: Optional[str] = None,
    conversation_id: Optional[str] = None,
    product_id: Optional[str] = None,
    variant_id: Optional[str] = None,
    revenue_amount: float = 0.0,
    currency: str = "₹",
    metadata_json: Optional[Dict[str, Any]] = None,
    commit: bool = True,
) -> AnalyticsEvent:
    ev = AnalyticsEvent(
        company_id=str(company_id),
        agent_id=str(agent_id),
        session_id=session_id,
        conversation_id=conversation_id,
        event_type=event_type,
        product_id=str(product_id)[:64] if product_id else None,
        variant_id=str(variant_id)[:128] if variant_id else None,
        revenue_amount=max(0.0, float(revenue_amount or 0.0)),
        currency=(currency or "₹")[:16],
        metadata_json=metadata_json or {},
    )
    db.add(ev)
    if commit:
        db.commit()
        db.refresh(ev)
    invalidate_roi_cache(company_id)
    return ev


def _post_handoff_webhook(webhook_url: str, payload: Dict[str, Any]) -> None:
    try:
        from app.services.catalog_service import validate_safe_external_url
        safe_url = validate_safe_external_url(webhook_url)
        with httpx.Client(timeout=5.0, follow_redirects=False) as client:
            client.post(safe_url, json=payload)
    except Exception as exc:
        logger.warning(f"[Handoff] Webhook delivery failed (non-fatal): {exc}")


def dispatch_handoff_notification(
    db: Session,
    company_id: str,
    agent_id: str,
    agent_name: str,
    agent_cfg: Optional[Dict[str, Any]],
    conversation_id: Optional[str],
    event_type: str,
    summary: str,
    lead_info: Optional[Dict[str, Any]] = None,
    reason: Optional[str] = None,
) -> None:
    """Record an AuditEvent ticket entry and fire SSRF-safe Slack/custom webhook if configured."""
    cfg = agent_cfg or {}
    meta = {
        "agent_id": str(agent_id),
        "agent_name": agent_name,
        "conversation_id": str(conversation_id) if conversation_id else None,
        "reason": reason,
        "summary": summary[:400],
        "lead": lead_info or {},
        "handoff_email": cfg.get("handoff_email") or cfg.get("escalation_contact"),
    }
    try:
        db.add(AuditEvent(
            company_id=str(company_id),
            actor_id=None,
            action=event_type,
            resource_type="conversation",
            resource_id=str(conversation_id or agent_id),
            metadata_json=meta,
        ))
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.warning(f"[Handoff] Failed to record AuditEvent: {exc}")

    webhook_url = (cfg.get("handoff_webhook_url") or "").strip()
    if webhook_url:
        lead_parts = []
        if lead_info:
            if lead_info.get("name"):
                lead_parts.append(f"Name: {lead_info['name']}")
            if lead_info.get("email"):
                lead_parts.append(f"Email: {lead_info['email']}")
            if lead_info.get("phone"):
                lead_parts.append(f"Phone: {lead_info['phone']}")
        lead_line = f"\n" + " | ".join(lead_parts) if lead_parts else ""
        slack_payload = {
            "text": f"*[Ragentric {event_type.replace('_', ' ').title()}]* Agent: *{agent_name}* ({reason or 'escalation'})\n{summary[:300]}{lead_line}",
            "event": event_type,
            "agent_id": str(agent_id),
            "conversation_id": str(conversation_id) if conversation_id else None,
            "reason": reason,
            "lead": lead_info or {},
        }
        t = threading.Thread(target=_post_handoff_webhook, args=(webhook_url, slack_payload), daemon=True)
        t.start()

    notify_email = (cfg.get("handoff_email") or cfg.get("escalation_contact") or "").strip()
    if "@" in notify_email:
        try:
            from app.services.email_service import EmailService
            EmailService.send_lead_notification(
                to_email=notify_email,
                agent_name=agent_name,
                reason=reason or event_type,
                summary=summary,
                lead_info=lead_info,
            )
        except Exception as exc:
            logger.debug(f"[Handoff] Email notification skipped: {exc}")


def build_roi_analytics(
    db: Session,
    company_id: str,
    days: int = 30,
    agent_id: Optional[str] = None,
) -> Dict[str, Any]:
    cid = str(company_id)
    clamped_days = max(1, min(365, int(days or 30)))
    cache_key = f"{cid}:{clamped_days}:{agent_id or 'all'}"
    now_ts = time.time()
    bind = db.get_bind()
    bucket: Optional[Dict[str, Tuple[dict, float]]] = None
    if bind is not None:
        try:
            bucket = _ROI_CACHE.get(bind)
            if bucket is None:
                bucket = {}
                _ROI_CACHE[bind] = bucket
            cached = bucket.get(cache_key)
            if cached and cached[1] > now_ts:
                return cached[0]
        except TypeError:
            bucket = None

    since = datetime.now(timezone.utc) - timedelta(days=clamped_days)

    agents_q = db.query(Agent.id, Agent.name).filter(Agent.company_id == cid)
    if agent_id:
        agents_q = agents_q.filter(Agent.id == str(agent_id))
    agent_rows = agents_q.all()
    agent_map = {str(r[0]): r[1] for r in agent_rows}

    per_agent: Dict[str, Dict[str, Any]] = {
        aid: {
            "agent_id": aid,
            "agent_name": name,
            "total_replies": 0,
            "fallback_replies": 0,
            "deflected_replies": 0,
            "deflection_rate": None,
            "csat_positive": 0,
            "csat_negative": 0,
            "csat_score": None,
            "open_gaps": 0,
            "leads_captured": 0,
            "handoff_requests": 0,
            "product_card_views": 0,
            "variant_clicks": 0,
            "add_to_cart_clicks": 0,
            "assisted_orders": 0,
            "assisted_revenue": 0.0,
        }
        for aid, name in agent_map.items()
    }

    # 1. Assistant message deflection & CSAT aggregates
    msg_q = (
        db.query(
            Conversation.agent_id,
            Message.is_fallback,
            Message.feedback,
            func.count(Message.id),
        )
        .join(Conversation, Message.conversation_id == Conversation.id)
        .filter(
            Conversation.company_id == cid,
            Message.role == "assistant",
            Message.status != "human",
            Message.created_at >= since,
        )
    )
    if agent_id:
        msg_q = msg_q.filter(Conversation.agent_id == str(agent_id))
    for aid, is_fb, fb_score, cnt in msg_q.group_by(Conversation.agent_id, Message.is_fallback, Message.feedback).all():
        a_entry = per_agent.get(str(aid))
        if not a_entry:
            continue
        c = int(cnt or 0)
        a_entry["total_replies"] += c
        if is_fb:
            a_entry["fallback_replies"] += c
        if fb_score == 1:
            a_entry["csat_positive"] += c
        elif fb_score == -1:
            a_entry["csat_negative"] += c

    # 2. Open knowledge gaps
    gap_q = db.query(KnowledgeGap.agent_id, func.count(KnowledgeGap.id)).filter(
        KnowledgeGap.company_id == cid,
        KnowledgeGap.status == "open",
    )
    if agent_id:
        gap_q = gap_q.filter(KnowledgeGap.agent_id == str(agent_id))
    for aid, cnt in gap_q.group_by(KnowledgeGap.agent_id).all():
        if str(aid) in per_agent:
            per_agent[str(aid)]["open_gaps"] = int(cnt or 0)

    # 3. Active takeovers & handoff conversations
    conv_q = db.query(
        Conversation.agent_id,
        Conversation.handoff_status,
        Conversation.human_takeover,
        func.count(Conversation.id),
    ).filter(Conversation.company_id == cid)
    if agent_id:
        conv_q = conv_q.filter(Conversation.agent_id == str(agent_id))
    active_takeovers = 0
    needs_human_count = 0
    for aid, hs, ht, cnt in conv_q.group_by(Conversation.agent_id, Conversation.handoff_status, Conversation.human_takeover).all():
        c = int(cnt or 0)
        if ht:
            active_takeovers += c
        if hs in ("requested", "escalated"):
            needs_human_count += c

    # 4. Analytics events (Commerce funnel + leads + handoffs)
    ev_q = db.query(
        AnalyticsEvent.agent_id,
        AnalyticsEvent.event_type,
        func.count(AnalyticsEvent.id),
        func.coalesce(func.sum(AnalyticsEvent.revenue_amount), 0.0),
        func.max(AnalyticsEvent.currency),
    ).filter(
        AnalyticsEvent.company_id == cid,
        AnalyticsEvent.created_at >= since,
    )
    if agent_id:
        ev_q = ev_q.filter(AnalyticsEvent.agent_id == str(agent_id))

    currency = "₹"
    for aid, ev_type, cnt, rev_sum, cur in ev_q.group_by(AnalyticsEvent.agent_id, AnalyticsEvent.event_type).all():
        a_entry = per_agent.get(str(aid))
        if not a_entry:
            continue
        c = int(cnt or 0)
        if cur:
            currency = cur
        if ev_type == "product_card_viewed":
            a_entry["product_card_views"] += c
        elif ev_type == "variant_clicked":
            a_entry["variant_clicks"] += c
        elif ev_type == "add_to_cart_clicked":
            a_entry["add_to_cart_clicks"] += c
        elif ev_type == "conversion":
            a_entry["assisted_orders"] += c
            a_entry["assisted_revenue"] = round(a_entry["assisted_revenue"] + float(rev_sum or 0.0), 2)
        elif ev_type == "lead_captured":
            a_entry["leads_captured"] += c
        elif ev_type == "handoff_requested":
            a_entry["handoff_requests"] += c

    # Roll up totals
    total_replies = 0
    total_fallbacks = 0
    csat_pos = 0
    csat_neg = 0
    open_gaps = 0
    leads_captured = 0
    handoff_requests = 0
    card_views = 0
    variant_clicks = 0
    atc_clicks = 0
    assisted_orders = 0
    assisted_revenue = 0.0

    for entry in per_agent.values():
        entry["deflected_replies"] = max(0, entry["total_replies"] - entry["fallback_replies"])
        if entry["total_replies"] > 0:
            entry["deflection_rate"] = round((entry["deflected_replies"] / entry["total_replies"]) * 100, 1)
        rated = entry["csat_positive"] + entry["csat_negative"]
        if rated > 0:
            entry["csat_score"] = round((entry["csat_positive"] / rated) * 100, 1)

        total_replies += entry["total_replies"]
        total_fallbacks += entry["fallback_replies"]
        csat_pos += entry["csat_positive"]
        csat_neg += entry["csat_negative"]
        open_gaps += entry["open_gaps"]
        leads_captured += entry["leads_captured"]
        handoff_requests += entry["handoff_requests"]
        card_views += entry["product_card_views"]
        variant_clicks += entry["variant_clicks"]
        atc_clicks += entry["add_to_cart_clicks"]
        assisted_orders += entry["assisted_orders"]
        assisted_revenue += entry["assisted_revenue"]

    deflected_total = max(0, total_replies - total_fallbacks)
    deflection_rate = round((deflected_total / total_replies) * 100, 1) if total_replies > 0 else None
    total_rated = csat_pos + csat_neg
    csat_score = round((csat_pos / total_rated) * 100, 1) if total_rated > 0 else None
    atc_rate = round((atc_clicks / card_views) * 100, 1) if card_views > 0 else None

    result = {
        "days": clamped_days,
        "currency": currency,
        "total_replies": total_replies,
        "fallback_replies": total_fallbacks,
        "deflected_replies": deflected_total,
        "deflection_rate": deflection_rate,
        "csat_positive": csat_pos,
        "csat_negative": csat_neg,
        "csat_score": csat_score,
        "open_knowledge_gaps": open_gaps,
        "leads_captured": leads_captured,
        "handoff_requests": handoff_requests,
        "needs_human_conversations": needs_human_count,
        "active_takeovers": active_takeovers,
        "commerce": {
            "product_card_views": card_views,
            "variant_clicks": variant_clicks,
            "add_to_cart_clicks": atc_clicks,
            "atc_rate": atc_rate,
            "assisted_orders": assisted_orders,
            "assisted_revenue": round(assisted_revenue, 2),
        },
        "agents": sorted(
            per_agent.values(),
            key=lambda x: (x["assisted_revenue"], x["add_to_cart_clicks"], x["total_replies"]),
            reverse=True,
        ),
    }
    if bucket is not None:
        bucket[cache_key] = (result, now_ts + _ROI_CACHE_TTL)
    return result
