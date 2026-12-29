import csv
import io
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import get_current_company
from app.models.entities import Agent, Company, Conversation, FAQ, KnowledgeGap, Message
from app.schemas.all_schemas import ConversationResponse, FAQResponse, MessageResponse
from app.services.insights_service import build_roi_analytics, invalidate_roi_cache
from app.services.knowledge_service import KnowledgeService, invalidate_knowledge_cache

router = APIRouter(tags=["Insights, Knowledge Gaps & Handoff"])


def _verify_agent(db: Session, company_id: str, agent_id: str) -> Agent:
    agent = db.query(Agent).filter(Agent.id == agent_id, Agent.company_id == company_id).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found in this workspace.")
    return agent


class ConvertGapRequest(BaseModel):
    question: Optional[str] = Field(None, max_length=500)
    answer: str = Field(..., min_length=1, max_length=8000)


class TakeoverRequest(BaseModel):
    human_takeover: bool
    handoff_status: Optional[str] = None


class HumanReplyRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=4000)


class LeadStatusUpdateRequest(BaseModel):
    status: Literal["none", "requested", "escalated", "resolved"]


_HANDOFF_PREFIX = "[Handoff Request]"
_CSV_FORMULA_RE = re.compile(r"^[=+\-@\t\r]")


def _csv_safe(value: Any) -> str:
    text = "" if value is None else str(value)
    if text and _CSV_FORMULA_RE.match(text):
        return "'" + text
    return text


def _load_agent_leads(
    db: Session,
    company_id: str,
    agent_id: str,
    limit: int = 500,
) -> List[Dict[str, Any]]:
    convs = (
        db.query(Conversation)
        .filter(
            Conversation.company_id == company_id,
            Conversation.agent_id == agent_id,
            or_(
                Conversation.lead_email.isnot(None),
                Conversation.lead_phone.isnot(None),
                Conversation.handoff_status.in_(["requested", "escalated"]),
            ),
        )
        .order_by(Conversation.updated_at.desc())
        .limit(limit)
        .all()
    )
    if not convs:
        return []

    conv_ids = [c.id for c in convs]
    note_rows = (
        db.query(Message.conversation_id, Message.content)
        .filter(
            Message.conversation_id.in_(conv_ids),
            Message.role == "user",
            Message.content.like(f"{_HANDOFF_PREFIX}%"),
        )
        .order_by(Message.created_at.desc())
        .all()
    )
    note_map: Dict[str, str] = {}
    for cid, content in note_rows:
        if cid not in note_map and isinstance(content, str):
            note_map[cid] = content.replace(_HANDOFF_PREFIX, "", 1).strip()

    return [
        {
            "conversation_id": c.id,
            "session_id": c.session_id,
            "channel": c.channel,
            "lead_name": c.lead_name,
            "lead_email": c.lead_email,
            "lead_phone": c.lead_phone,
            "note": note_map.get(c.id) or (c.title if c.title and not c.title.startswith("Lead:") else None),
            "handoff_status": c.handoff_status or "none",
            "handoff_reason": c.handoff_reason,
            "human_takeover": bool(c.human_takeover),
            "handoff_requested_at": c.handoff_requested_at.isoformat() if c.handoff_requested_at else None,
            "created_at": c.created_at.isoformat() if c.created_at else None,
            "updated_at": c.updated_at.isoformat() if c.updated_at else None,
        }
        for c in convs
    ]


# ── Knowledge Gaps → 1-Click FAQ ──────────────────────────────────────────────
@router.get("/agents/{agent_id}/knowledge-gaps")
def list_knowledge_gaps(
    agent_id: str,
    status_filter: str = Query("open", alias="status"),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
) -> List[Dict[str, Any]]:
    _verify_agent(db, company.id, agent_id)
    q = db.query(KnowledgeGap).filter(
        KnowledgeGap.company_id == company.id,
        KnowledgeGap.agent_id == agent_id,
    )
    if status_filter and status_filter != "all":
        q = q.filter(KnowledgeGap.status == status_filter)
    gaps = q.order_by(KnowledgeGap.hit_count.desc(), KnowledgeGap.last_seen_at.desc()).limit(50).all()
    return [
        {
            "id": g.id,
            "canonical_question": g.canonical_question,
            "sample_questions": g.sample_questions or [],
            "reason": g.reason,
            "hit_count": g.hit_count,
            "status": g.status,
            "resolved_faq_id": g.resolved_faq_id,
            "last_seen_at": g.last_seen_at.isoformat() if g.last_seen_at else None,
            "created_at": g.created_at.isoformat() if g.created_at else None,
        }
        for g in gaps
    ]


@router.post("/agents/{agent_id}/knowledge-gaps/{gap_id}/convert-to-faq")
def convert_gap_to_faq(
    agent_id: str,
    gap_id: str,
    data: ConvertGapRequest,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    agent = _verify_agent(db, company.id, agent_id)
    gap = db.query(KnowledgeGap).filter(
        KnowledgeGap.id == gap_id,
        KnowledgeGap.company_id == company.id,
        KnowledgeGap.agent_id == agent_id,
    ).first()
    if not gap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge gap not found.")

    faq_question = (data.question or gap.canonical_question).strip()
    faq_answer = data.answer.strip()

    faq = FAQ(
        company_id=company.id,
        agent_id=agent_id,
        question=faq_question[:500],
        answer=faq_answer,
    )
    db.add(faq)
    db.flush()

    gap.status = "resolved_faq"
    gap.resolved_faq_id = faq.id
    agent.knowledge_status = "ready"
    agent.knowledge_version = (getattr(agent, "knowledge_version", 1) or 1) + 1
    if agent.status == "draft":
        agent.status = "ready_to_test"

    db.commit()
    db.refresh(faq)
    try:
        KnowledgeService.sync_faq_chunks(db, company.id, agent_id, faq_id=faq.id)
    except Exception:
        pass
    invalidate_knowledge_cache(company.id, agent_id)
    invalidate_roi_cache(company.id)

    return {
        "message": "Knowledge gap converted to FAQ and indexed.",
        "faq": FAQResponse.model_validate(faq).model_dump(mode="json"),
        "gap_id": gap.id,
        "gap_status": gap.status,
    }


@router.post("/agents/{agent_id}/knowledge-gaps/{gap_id}/dismiss")
def dismiss_knowledge_gap(
    agent_id: str,
    gap_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(db, company.id, agent_id)
    gap = db.query(KnowledgeGap).filter(
        KnowledgeGap.id == gap_id,
        KnowledgeGap.company_id == company.id,
        KnowledgeGap.agent_id == agent_id,
    ).first()
    if not gap:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge gap not found.")
    gap.status = "dismissed"
    db.commit()
    invalidate_roi_cache(company.id)
    return {"message": "Knowledge gap dismissed.", "gap_id": gap.id, "status": gap.status}


# ── Outcome & Revenue Analytics (ROI) ─────────────────────────────────────────
@router.get("/analytics/roi")
def get_roi_analytics(
    days: int = Query(30, ge=1, le=365),
    agent_id: Optional[str] = Query(None),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    if agent_id:
        _verify_agent(db, company.id, agent_id)
    return build_roi_analytics(db, company.id, days=days, agent_id=agent_id)


# ── Leads, Human Takeover & Operator Reply ────────────────────────────────────
@router.get("/agents/{agent_id}/leads")
def list_agent_leads(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(db, company.id, agent_id)
    return _load_agent_leads(db, company.id, agent_id, limit=500)


@router.patch("/agents/{agent_id}/leads/{conversation_id}/status")
def update_lead_status(
    agent_id: str,
    conversation_id: str,
    data: LeadStatusUpdateRequest,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(db, company.id, agent_id)
    conv = (
        db.query(Conversation)
        .filter(
            Conversation.id == conversation_id,
            Conversation.agent_id == agent_id,
            Conversation.company_id == company.id,
        )
        .first()
    )
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lead conversation not found.")
    conv.handoff_status = data.status
    conv.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(conv)
    invalidate_roi_cache(company.id)
    return {
        "conversation_id": conv.id,
        "handoff_status": conv.handoff_status,
        "updated_at": conv.updated_at.isoformat() if conv.updated_at else None,
    }


@router.get("/agents/{agent_id}/leads/export.csv")
def export_agent_leads_csv(
    agent_id: str,
    status_filter: Optional[str] = Query(None, alias="status"),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    agent = _verify_agent(db, company.id, agent_id)
    rows = _load_agent_leads(db, company.id, agent_id, limit=5000)
    if status_filter and status_filter in ("requested", "escalated", "resolved"):
        rows = [r for r in rows if r["handoff_status"] == status_filter]

    status_labels = {
        "requested": "New",
        "escalated": "In Progress",
        "resolved": "Resolved",
        "none": "None",
    }
    buf = io.StringIO()
    buf.write("\ufeff")  # UTF-8 BOM for Excel compatibility
    writer = csv.writer(buf)
    writer.writerow(["Name", "Email", "Mobile", "Submitted Date", "Time", "Status", "Note", "Channel", "Session ID"])
    for r in rows:
        raw_ts = r.get("handoff_requested_at") or r.get("created_at") or r.get("updated_at") or ""
        date_str, time_str = "", ""
        if raw_ts:
            try:
                dt = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
                date_str = dt.strftime("%Y-%m-%d")
                time_str = dt.strftime("%H:%M:%S")
            except ValueError:
                date_str = raw_ts
        writer.writerow([
            _csv_safe(r.get("lead_name") or ""),
            _csv_safe(r.get("lead_email") or ""),
            _csv_safe(r.get("lead_phone") or ""),
            _csv_safe(date_str),
            _csv_safe(time_str),
            _csv_safe(status_labels.get(r.get("handoff_status") or "none", r.get("handoff_status") or "")),
            _csv_safe(r.get("note") or ""),
            _csv_safe(r.get("channel") or ""),
            _csv_safe(r.get("session_id") or ""),
        ])

    slug = re.sub(r"[^a-z0-9]+", "-", (agent.name or "agent").lower()).strip("-") or "agent"
    return Response(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{slug}-leads.csv"'},
    )


@router.post("/agents/{agent_id}/conversations/{conversation_id}/takeover", response_model=ConversationResponse)
def set_conversation_takeover(
    agent_id: str,
    conversation_id: str,
    data: TakeoverRequest,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(db, company.id, agent_id)
    conv = db.query(Conversation).filter(
        Conversation.id == conversation_id,
        Conversation.agent_id == agent_id,
        Conversation.company_id == company.id,
    ).first()
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")

    conv.human_takeover = bool(data.human_takeover)
    if data.handoff_status in ("none", "requested", "escalated", "resolved"):
        conv.handoff_status = data.handoff_status
    elif data.human_takeover:
        conv.handoff_status = "escalated"
        if not conv.handoff_reason:
            conv.handoff_reason = "manual"
    else:
        if conv.handoff_status in ("requested", "escalated"):
            conv.handoff_status = "resolved"

    conv.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(conv)
    invalidate_roi_cache(company.id)

    msgs = db.query(Message).filter(Message.conversation_id == conv.id).order_by(Message.created_at.asc()).all()
    return ConversationResponse(
        id=conv.id,
        session_id=conv.session_id,
        channel=conv.channel,
        title=conv.title,
        human_takeover=bool(conv.human_takeover),
        handoff_status=conv.handoff_status or "none",
        handoff_reason=conv.handoff_reason,
        handoff_requested_at=conv.handoff_requested_at,
        lead_name=conv.lead_name,
        lead_email=conv.lead_email,
        lead_phone=conv.lead_phone,
        message_count=len(msgs),
        created_at=conv.created_at,
        updated_at=conv.updated_at,
        messages=[MessageResponse.model_validate(m) for m in msgs],
    )


@router.post("/agents/{agent_id}/conversations/{conversation_id}/reply", response_model=MessageResponse)
def post_human_operator_reply(
    agent_id: str,
    conversation_id: str,
    data: HumanReplyRequest,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    _verify_agent(db, company.id, agent_id)
    conv = db.query(Conversation).filter(
        Conversation.id == conversation_id,
        Conversation.agent_id == agent_id,
        Conversation.company_id == company.id,
    ).first()
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")

    conv.human_takeover = True
    conv.handoff_status = "escalated"
    conv.updated_at = datetime.now(timezone.utc)

    msg = Message(
        conversation_id=conv.id,
        role="assistant",
        content=data.content.strip(),
        sources=[],
        latency_ms=0,
        status="human",
        is_fallback=False,
    )
    db.add(msg)
    db.commit()
    db.refresh(msg)
    invalidate_roi_cache(company.id)
    return MessageResponse.model_validate(msg)
