import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, HTTPException, Query, status, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_widget_session_token, decode_widget_session_token
from app.models.entities import Deployment, Agent, Company, CatalogIntegration, Conversation, Message
from app.schemas.all_schemas import (
    WidgetSessionRequest,
    WidgetSessionResponse,
    WidgetConfigResponse,
    WidgetThemeResponse,
    ChatResponse,
    sanitize_widget_theme,
    sanitize_widget_logo_safe,
    sanitize_cover_photo_safe,
)
from app.core.plans import get_plan_config
from app.core.rate_limit import enforce_rate_limit, get_client_ip
from app.services.agent_runtime import AgentRuntime
from app.services.insights_service import (
    ALLOWED_WIDGET_EVENT_TYPES,
    dispatch_handoff_notification,
    invalidate_roi_cache,
    record_analytics_event,
    record_knowledge_gap,
)

router = APIRouter(prefix="/widget", tags=["Website Widget"])


def _get_widget_cart_mode(agent_id: str, db: Session) -> str:
    integ = db.query(CatalogIntegration).filter(CatalogIntegration.agent_id == agent_id).first()
    return (integ.add_to_cart_mode if integ and integ.add_to_cart_mode else "event")

class WidgetMessageRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)
    session_token: str


class WidgetEventRequest(BaseModel):
    session_token: str
    event_type: str
    product_id: Optional[str] = None
    variant_id: Optional[str] = None
    revenue_amount: Optional[float] = Field(0.0, ge=0.0)
    currency: Optional[str] = "₹"
    metadata: Optional[Dict[str, Any]] = None


class WidgetFeedbackRequest(BaseModel):
    session_token: str
    message_id: Optional[str] = None
    rating: int = Field(..., ge=-1, le=1)
    comment: Optional[str] = Field(None, max_length=1000)


class WidgetHandoffRequest(BaseModel):
    session_token: str
    name: Optional[str] = Field(None, max_length=255)
    email: Optional[str] = Field(None, max_length=255)
    phone: Optional[str] = Field(None, max_length=64)
    note: Optional[str] = Field(None, max_length=2000)
    reason: Optional[str] = Field("user_requested", max_length=80)


def _resolve_widget_deployment(
    public_agent_id: str,
    origin: str,
    db: Session,
) -> tuple[Deployment, Agent, Optional[Company], str]:
    """Validate an active widget deployment, allowed origins, and published agent in one joined query."""
    row = (
        db.query(Deployment, Agent, Company, CatalogIntegration.add_to_cart_mode)
        .join(Agent, Agent.id == Deployment.agent_id)
        .outerjoin(Company, Company.id == Deployment.company_id)
        .outerjoin(CatalogIntegration, CatalogIntegration.agent_id == Agent.id)
        .filter(
            Deployment.public_id == public_agent_id,
            Deployment.deployment_type == "widget",
            Deployment.status == "active",
        )
        .first()
    )

    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Widget deployment not found or currently deactivated."
        )

    deployment, agent, company, cart_mode = row
    allowed = deployment.allowed_domains or ["*"]
    if "*" not in allowed:
        if not origin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Origin header is required to access this domain-restricted widget."
            )
        origin_host = origin.replace("https://", "").replace("http://", "").split("/")[0].split(":")[0].strip().lower()
        frontend_host = (
            (settings.FRONTEND_URL or "")
            .replace("https://", "")
            .replace("http://", "")
            .split("/")[0]
            .split(":")[0]
            .strip()
            .lower()
        )
        is_hosted_origin = bool(frontend_host and origin_host == frontend_host)
        match = is_hosted_origin or any(
            origin_host == d or origin_host.endswith("." + d)
            for raw_d in allowed
            for d in [raw_d.replace("https://", "").replace("http://", "").split("/")[0].split(":")[0].strip().lower().lstrip("*.")]
            if d
        )
        if not match:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Origin '{origin}' is not authorized to embed this agent widget."
            )

    if agent.status != "published":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This agent is currently not published."
        )

    return deployment, agent, company, (cart_mode or "event")


@router.get("/config/{public_agent_id}", response_model=WidgetConfigResponse)
def get_widget_config(
    public_agent_id: str,
    request: Request,
    db: Session = Depends(get_db)
):
    origin = request.headers.get("origin") or request.headers.get("referer") or ""
    _, agent, company, cart_mode = _resolve_widget_deployment(public_agent_id, origin, db)
    plan_cfg = get_plan_config(getattr(company, "plan", "free") if company else "free")
    cfg = agent.configuration or {}
    theme_data = sanitize_widget_theme(cfg.get("widget_theme"))
    welcome_msg = cfg.get("welcome_message") or f"Hi there! Welcome to {company.name if company else 'support'}. How can I assist you today?"
    return WidgetConfigResponse(
        agent_name=agent.name,
        company_name=company.name if company else None,
        company_logo=sanitize_widget_logo_safe(getattr(company, "logo_url", None)) if company else None,
        widget_logo=sanitize_widget_logo_safe(cfg.get("widget_logo")),
        cover_photo=sanitize_cover_photo_safe(cfg.get("cover_photo")),
        welcome_message=welcome_msg,
        add_to_cart_mode=cart_mode,
        show_branding=bool(plan_cfg.get("powered_by_badge", True)),
        theme=WidgetThemeResponse(**theme_data),
    )


@router.post("/sessions", response_model=WidgetSessionResponse)
def create_widget_session(
    data: WidgetSessionRequest,
    request: Request,
    db: Session = Depends(get_db)
):
    enforce_rate_limit(f"wgt_sess:{get_client_ip(request)}", limit=20, window_sec=60)
    header_origin = request.headers.get("origin") or request.headers.get("referer") or ""
    origin = header_origin or (data.origin if settings.APP_ENV != "production" else "") or ""
    _, agent, company, cart_mode = _resolve_widget_deployment(data.public_agent_id, origin, db)

    plan_cfg = get_plan_config(getattr(company, "plan", "free") if company else "free")

    session_id = f"wgt_{uuid.uuid4().hex[:16]}"
    session_token = create_widget_session_token(agent_id=agent.id, session_id=session_id)

    cfg = agent.configuration or {}
    theme_data = sanitize_widget_theme(cfg.get("widget_theme"))
    welcome_msg = cfg.get("welcome_message") or f"Hi there! Welcome to {company.name if company else 'support'}. How can I assist you today?"

    return WidgetSessionResponse(
        session_token=session_token,
        session_id=session_id,
        agent_name=agent.name,
        company_name=company.name if company else None,
        company_logo=sanitize_widget_logo_safe(getattr(company, "logo_url", None)) if company else None,
        welcome_message=welcome_msg,
        widget_logo=sanitize_widget_logo_safe(cfg.get("widget_logo")),
        cover_photo=sanitize_cover_photo_safe(cfg.get("cover_photo")),
        add_to_cart_mode=cart_mode,
        show_branding=bool(plan_cfg.get("powered_by_badge", True)),
        theme=WidgetThemeResponse(**theme_data),
    )

def _validate_widget_message_access(session_token: str, db: Session) -> tuple[Agent, str]:
    """Validate widget JWT, agent publication state, and active widget deployment in one query."""
    payload = decode_widget_session_token(session_token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Widget session expired or invalid. Please refresh the page to start a new chat."
        )

    agent_id = payload.get("agent_id")
    session_id = payload.get("session_id") or f"wgt_{uuid.uuid4().hex[:16]}"

    row = (
        db.query(Agent, Deployment.id)
        .outerjoin(
            Deployment,
            (Deployment.agent_id == Agent.id)
            & (Deployment.deployment_type == "widget")
            & (Deployment.status == "active"),
        )
        .filter(Agent.id == agent_id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")
    agent, active_widget_id = row
    if agent.status != "published":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This agent is currently paused or not published."
        )
    if not active_widget_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Widget deployment has been deactivated."
        )

    return agent, session_id


@router.post("/messages", response_model=ChatResponse)
def send_widget_message(
    data: WidgetMessageRequest,
    request: Request,
    db: Session = Depends(get_db)
):
    enforce_rate_limit(f"wgt_msg_ip:{get_client_ip(request)}", limit=30, window_sec=60)
    agent, session_id = _validate_widget_message_access(data.session_token, db)
    enforce_rate_limit(f"wgt_msg_sess:{session_id}", limit=20, window_sec=60)

    runtime = AgentRuntime(db)
    result = runtime.execute_chat(
        company_id=agent.company_id,
        agent_id=agent.id,
        user_message=data.message,
        channel="widget",
        session_id=session_id,
        request_id=getattr(request.state, "request_id", None),
    )
    return ChatResponse(**result)


@router.post("/messages/stream")
def send_widget_message_stream(
    data: WidgetMessageRequest,
    request: Request,
    db: Session = Depends(get_db)
):
    """Real-time SSE streaming chat endpoint for the embeddable website widget."""
    enforce_rate_limit(f"wgt_msg_ip:{get_client_ip(request)}", limit=30, window_sec=60)
    agent, session_id = _validate_widget_message_access(data.session_token, db)
    enforce_rate_limit(f"wgt_msg_sess:{session_id}", limit=20, window_sec=60)

    runtime = AgentRuntime(db)
    event_stream = runtime.execute_chat_stream(
        company_id=agent.company_id,
        agent_id=agent.id,
        user_message=data.message,
        channel="widget",
        session_id=session_id,
        request_id=getattr(request.state, "request_id", None),
    )
    return StreamingResponse(
        event_stream,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/events")
def track_widget_event(
    data: WidgetEventRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """Track storefront widget ROI events: product card views, variant clicks, ATC, conversions."""
    enforce_rate_limit(f"wgt_evt:{get_client_ip(request)}", limit=60, window_sec=60)
    if data.event_type not in ALLOWED_WIDGET_EVENT_TYPES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported event_type.")
    agent, session_id = _validate_widget_message_access(data.session_token, db)
    conv = db.query(Conversation.id).filter(
        Conversation.company_id == agent.company_id,
        Conversation.agent_id == agent.id,
        Conversation.session_id == session_id,
    ).first()
    ev = record_analytics_event(
        db=db,
        company_id=agent.company_id,
        agent_id=agent.id,
        event_type=data.event_type,
        session_id=session_id,
        conversation_id=str(conv[0]) if conv else None,
        product_id=data.product_id,
        variant_id=data.variant_id,
        revenue_amount=float(data.revenue_amount or 0.0),
        currency=data.currency or "₹",
        metadata_json=data.metadata or {},
    )
    return {"ok": True, "event_id": ev.id}


@router.post("/feedback")
def submit_widget_feedback(
    data: WidgetFeedbackRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """Record thumbs up (1) / thumbs down (-1) CSAT feedback on an assistant reply."""
    enforce_rate_limit(f"wgt_fb:{get_client_ip(request)}", limit=60, window_sec=60)
    if data.rating not in (1, -1):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Rating must be 1 or -1.")
    agent, session_id = _validate_widget_message_access(data.session_token, db)
    conv = db.query(Conversation).filter(
        Conversation.company_id == agent.company_id,
        Conversation.agent_id == agent.id,
        Conversation.session_id == session_id,
    ).first()
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")

    msg = None
    if data.message_id:
        msg = db.query(Message).filter(
            Message.id == data.message_id,
            Message.conversation_id == conv.id,
            Message.role == "assistant",
        ).first()
    if not msg:
        msg = (
            db.query(Message)
            .filter(Message.conversation_id == conv.id, Message.role == "assistant")
            .order_by(Message.created_at.desc())
            .first()
        )
    if not msg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assistant message not found.")

    msg.feedback = data.rating
    if data.comment is not None:
        msg.feedback_comment = data.comment.strip()[:1000]

    # Negative CSAT automatically logs a knowledge gap for the preceding user prompt
    if data.rating == -1:
        prev_user = (
            db.query(Message)
            .filter(
                Message.conversation_id == conv.id,
                Message.role == "user",
                Message.created_at <= msg.created_at,
            )
            .order_by(Message.created_at.desc())
            .first()
        )
        if prev_user and prev_user.content:
            record_knowledge_gap(
                db=db,
                company_id=agent.company_id,
                agent_id=agent.id,
                question=prev_user.content,
                reason="negative_csat",
                commit=False,
            )
    db.commit()
    invalidate_roi_cache(agent.company_id)
    return {
        "ok": True,
        "message_id": msg.id,
        "rating": data.rating,
        "offer_handoff": data.rating == -1,
    }


@router.post("/handoff")
def submit_widget_handoff(
    data: WidgetHandoffRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """Capture lead contact info (name, email, phone) and escalate thread to a human team."""
    enforce_rate_limit(f"wgt_ho:{get_client_ip(request)}", limit=10, window_sec=60)
    email = (data.email or "").strip() or None
    phone = (data.phone or "").strip() or None
    name = (data.name or "").strip() or None
    note = (data.note or "").strip() or ""
    if not email and not phone:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please share either an email address or phone number so our team can reach you.",
        )

    agent, session_id = _validate_widget_message_access(data.session_token, db)
    conv = db.query(Conversation).filter(
        Conversation.company_id == agent.company_id,
        Conversation.agent_id == agent.id,
        Conversation.session_id == session_id,
    ).first()
    now = datetime.now(timezone.utc)
    if not conv:
        conv = Conversation(
            id=str(uuid.uuid4()),
            company_id=agent.company_id,
            agent_id=agent.id,
            session_id=session_id,
            channel="widget",
            title=(note or f"Lead: {name or email or phone}")[:50],
        )
        db.add(conv)
        db.flush()

    if name:
        conv.lead_name = name
    if email:
        conv.lead_email = email
    if phone:
        conv.lead_phone = phone
    conv.handoff_status = "requested"
    conv.handoff_reason = (data.reason or "user_requested")[:80]
    conv.handoff_requested_at = now
    conv.updated_at = now

    if note:
        db.add(Message(conversation_id=conv.id, role="user", content=f"[Handoff Request] {note}", sources=[]))
    db.commit()

    record_analytics_event(
        db=db,
        company_id=agent.company_id,
        agent_id=agent.id,
        event_type="lead_captured",
        session_id=session_id,
        conversation_id=conv.id,
        metadata_json={"has_email": bool(email), "has_phone": bool(phone)},
    )
    record_analytics_event(
        db=db,
        company_id=agent.company_id,
        agent_id=agent.id,
        event_type="handoff_requested",
        session_id=session_id,
        conversation_id=conv.id,
        metadata_json={"reason": conv.handoff_reason},
    )

    dispatch_handoff_notification(
        db=db,
        company_id=agent.company_id,
        agent_id=agent.id,
        agent_name=agent.name,
        agent_cfg=agent.configuration if isinstance(agent.configuration, dict) else {},
        conversation_id=conv.id,
        event_type="handoff_requested",
        summary=note or conv.title or "Customer requested human support.",
        lead_info={"name": name, "email": email, "phone": phone},
        reason=conv.handoff_reason,
    )

    return {
        "ok": True,
        "conversation_id": conv.id,
        "handoff_status": conv.handoff_status,
        "message": "Thanks! Our team has received your details and will follow up shortly.",
    }


@router.get("/messages/poll")
def poll_widget_human_replies(
    session_token: str = Query(...),
    after_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """Lightweight poll allowing the widget to receive live replies posted by a human operator."""
    agent, session_id = _validate_widget_message_access(session_token, db)
    conv = db.query(Conversation).filter(
        Conversation.company_id == agent.company_id,
        Conversation.agent_id == agent.id,
        Conversation.session_id == session_id,
    ).first()
    if not conv:
        return {"human_takeover": False, "handoff_status": "none", "messages": []}

    msgs_q = db.query(Message).filter(
        Message.conversation_id == conv.id,
        Message.role == "assistant",
        Message.status == "human",
    ).order_by(Message.created_at.asc())
    all_human = msgs_q.all()
    if after_id:
        idx = next((i for i, m in enumerate(all_human) if m.id == after_id), -1)
        if idx >= 0:
            all_human = all_human[idx + 1:]

    return {
        "human_takeover": bool(conv.human_takeover),
        "handoff_status": conv.handoff_status or "none",
        "messages": [
            {
                "id": m.id,
                "content": m.content,
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
            for m in all_human
        ],
    }
