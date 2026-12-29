import secrets
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from typing import List
from app.core.database import get_db
from app.core.dependencies import get_current_user, get_current_company
from app.core.security import generate_api_key
from app.models.entities import Profile, Company, Agent, AgentTemplate, Document, FAQ, Deployment, ApiCredential, Conversation, Message
from app.schemas.all_schemas import AgentCreate, AgentUpdate, AgentResponse, ConversationResponse, MessageResponse

import time
import weakref
from typing import Dict, Tuple, List, Optional

router = APIRouter(prefix="/agents", tags=["Agents"])

# Fast in-memory caches (primitive dicts/responses only — never detached ORM objects)
_TEMPLATE_META_CACHE: "weakref.WeakKeyDictionary[object, Dict[str, Tuple[dict, float]]]" = weakref.WeakKeyDictionary()
_AGENT_MEM_CACHE: Dict[Tuple[str, str], Tuple[AgentResponse, float]] = {}
_COMPANY_AGENTS_MEM_CACHE: Dict[str, Tuple[List[AgentResponse], float]] = {}
_KB_CHECK_CACHE: Dict[Tuple[str, str], Tuple[dict, float]] = {}


def invalidate_template_meta_cache() -> None:
    _TEMPLATE_META_CACHE.clear()
    _COMPANY_AGENTS_MEM_CACHE.clear()
    _AGENT_MEM_CACHE.clear()


def _get_template_meta_map(db: Session, template_ids: List[str]) -> Dict[str, dict]:
    now_ts = time.time()
    bind = db.get_bind()
    cache_bucket: Optional[Dict[str, Tuple[dict, float]]] = None
    if bind is not None:
        try:
            cache_bucket = _TEMPLATE_META_CACHE.get(bind)
            if cache_bucket is None:
                cache_bucket = {}
                _TEMPLATE_META_CACHE[bind] = cache_bucket
        except TypeError:
            cache_bucket = None

    result: Dict[str, dict] = {}
    missing: List[str] = []
    for tid in set(str(t) for t in template_ids if t):
        cached = cache_bucket.get(tid) if cache_bucket is not None else None
        if cached and cached[1] > now_ts:
            result[tid] = cached[0]
        else:
            missing.append(tid)
    if missing:
        rows = db.query(
            AgentTemplate.id, AgentTemplate.name, AgentTemplate.slug, AgentTemplate.icon
        ).filter(AgentTemplate.id.in_(missing)).all()
        for r in rows:
            meta = {"name": r[1], "slug": r[2], "icon": r[3] or "Bot"}
            if cache_bucket is not None:
                cache_bucket[str(r[0])] = (meta, now_ts + 120.0)
            result[str(r[0])] = meta
    return result


def invalidate_agent_caches(
    company_id: Optional[str] = None,
    agent_id: Optional[str] = None,
    _broadcast: bool = True,
):
    if company_id:
        _COMPANY_AGENTS_MEM_CACHE.pop(str(company_id), None)
    if company_id and agent_id:
        c_key = (str(company_id), str(agent_id))
        _AGENT_MEM_CACHE.pop(c_key, None)
        _KB_CHECK_CACHE.pop(c_key, None)
        try:
            from app.services.agent_runtime import _RUNTIME_AGENT_CACHE
            _RUNTIME_AGENT_CACHE.pop(c_key, None)
        except Exception:
            pass
    elif agent_id:
        aid = str(agent_id)
        for k in [k for k in _AGENT_MEM_CACHE if k[1] == aid]:
            _AGENT_MEM_CACHE.pop(k, None)
        for k in [k for k in _KB_CHECK_CACHE if k[1] == aid]:
            _KB_CHECK_CACHE.pop(k, None)
    if _broadcast:
        from app.core.cache_sync import publish_invalidation
        publish_invalidation("agent", company_id=company_id, agent_id=agent_id)


def enrich_agent_response(agent: Agent, db: Session, tpl_meta_map: Optional[Dict[str, dict]] = None) -> AgentResponse:
    tid = str(agent.template_id) if agent.template_id else ""
    if tpl_meta_map is not None:
        tpl_meta = tpl_meta_map.get(tid)
    else:
        tpl_meta = _get_template_meta_map(db, [tid]).get(tid) if tid else None

    return AgentResponse(
        id=agent.id,
        company_id=agent.company_id,
        template_id=agent.template_id,
        template_name=tpl_meta["name"] if tpl_meta else "Custom Agent",
        template_slug=tpl_meta["slug"] if tpl_meta else "custom",
        template_icon=tpl_meta["icon"] if tpl_meta else "Bot",
        template_version=agent.template_version,
        name=agent.name,
        configuration=agent.configuration or {},
        knowledge_status=agent.knowledge_status,
        status=agent.status,
        created_at=agent.created_at,
        updated_at=agent.updated_at
    )

@router.post("", response_model=AgentResponse)
def create_agent(
    data: AgentCreate,
    company: Company = Depends(get_current_company),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    template = db.query(AgentTemplate).filter(AgentTemplate.id == data.template_id).first()
    if not template:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent template not found.")

    if template.publication_status != "published":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot create agent from an unpublished or coming-soon template."
        )

    # Enforce plan max_agents quota
    from app.core.plans import get_plan_config
    plan_cfg = get_plan_config(getattr(company, "plan", "free"))
    max_agents = int(plan_cfg.get("max_agents") or 3)
    existing_count = db.query(Agent).filter(Agent.company_id == company.id).count()
    if existing_count >= max_agents:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                f"Agent limit reached ({existing_count}/{max_agents}) on the {plan_cfg['name']} plan. "
                "Upgrade your plan in AI Usage & Billing to create more agents."
            ),
        )

    # Prepopulate configuration with template defaults if not provided
    config = {
        "tone": "Friendly and professional",
        "language": company.preferred_language or "English",
        "fallback_message": template.default_fallback_message,
        "escalation_contact": company.escalation_contact or "",
        "business_hours": "Monday - Friday, 9am - 6pm",
        "suggested_questions": [
            "What services do you offer?",
            "What are your business hours?",
            "How can I contact your support team?"
        ]
    }
    config.update(data.configuration)

    agent = Agent(
        company_id=company.id,
        template_id=template.id,
        template_version=template.version,
        name=data.name or template.name,
        configuration=config,
        knowledge_status="draft",
        status="draft",
        created_by=user.id
    )
    db.add(agent)
    db.commit()
    db.refresh(agent)
    invalidate_agent_caches(company_id=company.id)

    return enrich_agent_response(agent, db)

@router.get("", response_model=List[AgentResponse])
def list_company_agents(
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    now_ts = time.time()
    if company.id in _COMPANY_AGENTS_MEM_CACHE and _COMPANY_AGENTS_MEM_CACHE[company.id][1] > now_ts:
        return _COMPANY_AGENTS_MEM_CACHE[company.id][0]

    agents = db.query(Agent).filter(Agent.company_id == company.id).order_by(Agent.created_at.desc()).all()
    tpl_meta_map = _get_template_meta_map(db, [a.template_id for a in agents])
    results = [enrich_agent_response(a, db, tpl_meta_map=tpl_meta_map) for a in agents]
    _COMPANY_AGENTS_MEM_CACHE[company.id] = (results, now_ts + 15.0)
    return results

@router.get("/{agent_id}", response_model=AgentResponse)
def get_agent_details(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    now_ts = time.time()
    cache_key = (str(company.id), str(agent_id))
    if cache_key in _AGENT_MEM_CACHE and _AGENT_MEM_CACHE[cache_key][1] > now_ts:
        return _AGENT_MEM_CACHE[cache_key][0]

    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")
    enriched = enrich_agent_response(agent, db)
    _AGENT_MEM_CACHE[cache_key] = (enriched, now_ts + 15.0)
    return enriched

@router.patch("/{agent_id}", response_model=AgentResponse)
def update_agent(
    agent_id: str,
    data: AgentUpdate,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    if data.name is not None:
        agent.name = data.name
    if data.configuration is not None:
        merged_config = dict(agent.configuration or {})
        merged_config.update(data.configuration)
        agent.configuration = merged_config
    if data.status is not None and data.status in ["draft", "ready_to_test", "ready_to_publish", "published", "paused"]:
        agent.status = data.status

    db.commit()
    db.refresh(agent)
    invalidate_agent_caches(company_id=company.id, agent_id=agent_id)
    return enrich_agent_response(agent, db)

@router.post("/{agent_id}/publish", response_model=AgentResponse)
def publish_agent(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    agent.status = "published"

    # Automatically ensure active widget deployment exists
    existing_widget = db.query(Deployment).filter(
        Deployment.agent_id == agent_id,
        Deployment.company_id == company.id,
        Deployment.deployment_type == "widget",
        Deployment.status == "active"
    ).first()
    if not existing_widget:
        widget_dep = Deployment(
            company_id=company.id,
            agent_id=agent_id,
            deployment_type="widget",
            public_id=f"ag_widget_{secrets.token_hex(12)}",
            allowed_domains=["*"],
            status="active"
        )
        db.add(widget_dep)

    # Automatically unlock API: ensure at least one active API key exists
    existing_key = db.query(ApiCredential).filter(
        ApiCredential.company_id == company.id,
        ApiCredential.is_active == True
    ).first()
    if not existing_key:
        full_key, prefix, key_hash = generate_api_key()
        new_cred = ApiCredential(
            company_id=company.id,
            agent_id=agent_id,
            name="Default Production API Key",
            credential_prefix=prefix,
            key_hash=key_hash,
            is_active=True
        )
        db.add(new_cred)

    db.commit()
    db.refresh(agent)
    # Invalidate stale cached status so next GET returns fresh published state
    invalidate_agent_caches(company_id=company.id, agent_id=agent_id)
    return enrich_agent_response(agent, db)

@router.post("/{agent_id}/pause", response_model=AgentResponse)
def pause_agent(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    agent.status = "paused"
    db.commit()
    db.refresh(agent)
    # Invalidate stale cached status so next GET returns fresh paused state
    invalidate_agent_caches(company_id=company.id, agent_id=agent_id)
    return enrich_agent_response(agent, db)

def _bulk_delete_agents(db: Session, company_id: str, agent_ids: List[str]) -> int:
    """
    Delete agents and all child rows via set-based SQL instead of ORM row-by-row
    cascades (which pull thousands of chunks/products over the wire and take minutes
    on remote PostgreSQL).
    """
    if not agent_ids:
        return 0

    from sqlalchemy import delete as sa_delete, select as sa_select

    bind = db.get_bind()
    dialect = bind.dialect.name if bind is not None else ""

    if dialect == "postgresql":
        # All FKs referencing agents/products/documents/faqs/conversations carry
        # ON DELETE CASCADE, so a single DELETE cascades atomically server-side.
        res = db.execute(
            sa_delete(Agent)
            .where(Agent.company_id == company_id, Agent.id.in_(agent_ids))
            .execution_options(synchronize_session=False)
        )
        deleted_count = res.rowcount if (res.rowcount is not None and res.rowcount >= 0) else len(agent_ids)
        db.commit()
        return deleted_count

    # Non-PostgreSQL (e.g. SQLite test fixtures without PRAGMA foreign_keys=ON):
    # delete explicitly in child-to-parent order via bulk SQL statements.
    from app.models.entities import (
        ProductVariant, DocumentChunk, Product, UsageEvent,
        ResponseCache, WhatsAppIntegration, CatalogIntegration, WebhookDelivery,
        KnowledgeGap, AnalyticsEvent,
    )
    conv_subq = sa_select(Conversation.id).where(
        Conversation.company_id == company_id,
        Conversation.agent_id.in_(agent_ids),
    )
    db.execute(
        sa_delete(ProductVariant)
        .where(ProductVariant.company_id == company_id, ProductVariant.agent_id.in_(agent_ids))
        .execution_options(synchronize_session=False)
    )
    db.execute(
        sa_delete(DocumentChunk)
        .where(DocumentChunk.company_id == company_id, DocumentChunk.agent_id.in_(agent_ids))
        .execution_options(synchronize_session=False)
    )
    db.execute(
        sa_delete(Message)
        .where(Message.conversation_id.in_(conv_subq))
        .execution_options(synchronize_session=False)
    )
    for model in (
        Product, Document, FAQ, Deployment, ApiCredential,
        KnowledgeGap, AnalyticsEvent,
        Conversation, UsageEvent, ResponseCache,
        WhatsAppIntegration, CatalogIntegration, WebhookDelivery,
    ):
        db.execute(
            sa_delete(model)
            .where(model.agent_id.in_(agent_ids))
            .execution_options(synchronize_session=False)
        )

    res = db.execute(
        sa_delete(Agent)
        .where(Agent.company_id == company_id, Agent.id.in_(agent_ids))
        .execution_options(synchronize_session=False)
    )
    deleted_count = res.rowcount if (res.rowcount is not None and res.rowcount >= 0) else len(agent_ids)
    db.commit()
    return deleted_count


def _invalidate_deleted_agents_caches(db: Session, company_id: str, agent_ids: List[str]) -> None:
    invalidate_agent_caches(company_id=company_id)
    try:
        from app.api.usage import invalidate_usage_cache
        invalidate_usage_cache(company_id)
    except Exception:
        pass
    for aid in agent_ids:
        try:
            from app.services.knowledge_service import invalidate_knowledge_cache
            invalidate_knowledge_cache(company_id, aid, clear_db_cache=False)
        except Exception:
            pass
        invalidate_agent_caches(company_id=company_id, agent_id=aid)

    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql" and agent_ids:
        try:
            from app.enterprise_rag.db_pool import get_db_connection
            with get_db_connection() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "DELETE FROM semantic_cache WHERE company_id = %s AND agent_id = ANY(%s);",
                        (str(company_id), agent_ids),
                    )
                conn.commit()
        except Exception:
            pass


@router.delete("")
def delete_all_agents(
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent_ids = [str(r[0]) for r in db.query(Agent.id).filter(Agent.company_id == company.id).all()]
    if not agent_ids:
        invalidate_agent_caches(company_id=company.id)
        return {"deleted_count": 0, "message": "No agents to delete."}

    deleted_count = _bulk_delete_agents(db, company.id, agent_ids)
    _invalidate_deleted_agents_caches(db, company.id, agent_ids)

    return {
        "deleted_count": deleted_count,
        "message": f"Deleted {deleted_count} agent(s) successfully.",
    }


@router.delete("/{agent_id}")
def delete_agent(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    exists = db.query(Agent.id).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not exists:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    _bulk_delete_agents(db, company.id, [str(agent_id)])
    _invalidate_deleted_agents_caches(db, company.id, [str(agent_id)])
    return {"message": "Agent deleted successfully."}


# ── Knowledge Base Check & Coverage Inspector ────────────────────────────────

from pydantic import BaseModel

class TestQueryRequest(BaseModel):
    query: str


@router.get("/{agent_id}/knowledge-check")
def get_agent_knowledge_check(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    now_ts = time.time()
    cache_key = (str(company.id), str(agent_id))
    if cache_key in _KB_CHECK_CACHE and _KB_CHECK_CACHE[cache_key][1] > now_ts:
        return _KB_CHECK_CACHE[cache_key][0]

    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    template = db.query(AgentTemplate).filter(AgentTemplate.id == agent.template_id).first()

    from sqlalchemy import text as sa_text
    from app.services.agent_runtime import build_clear_cut_system_prompt

    counts_row = db.execute(
        sa_text(
            "SELECT "
            "(SELECT COUNT(*) FROM documents WHERE agent_id = :aid), "
            "(SELECT COUNT(*) FROM documents WHERE agent_id = :aid AND processing_status = 'ready'), "
            "(SELECT COUNT(*) FROM document_chunks WHERE agent_id = :aid), "
            "(SELECT COUNT(*) FROM faqs WHERE agent_id = :aid), "
            "(SELECT COUNT(*) FROM products WHERE agent_id = :aid), "
            "(SELECT COUNT(*) FROM response_cache WHERE agent_id = :aid)"
        ),
        {"aid": str(agent_id)},
    ).first()
    total_docs, ready_docs, total_chunks, total_faqs, total_products, cached_count = (
        int(v or 0) for v in (counts_row or (0, 0, 0, 0, 0, 0))
    )

    compiled_prompt = build_clear_cut_system_prompt(company, agent, template)

    is_healthy = (ready_docs > 0) or (total_faqs > 0) or (total_products > 0)
    score = 100 if ((ready_docs > 0 or total_products > 0) and total_faqs > 0) else (80 if is_healthy else 25)

    suggestions = []
    if ready_docs == 0:
        suggestions.append("Upload your company policy, pricing, or product manual (PDF/TXT) for deep grounding.")
    if total_faqs == 0:
        suggestions.append("Add 3-5 frequently asked customer questions for instant 0ms cached answers.")
    if not (agent.configuration or {}).get("escalation_contact"):
        suggestions.append("Configure a customer support email for unknown questions.")

    payload = {
        "agent_id": agent.id,
        "agent_name": agent.name,
        "total_documents": total_docs,
        "ready_documents": ready_docs,
        "total_chunks": total_chunks,
        "total_faqs": total_faqs,
        "total_products": total_products,
        "cached_responses_count": cached_count,
        "compiled_prompt": compiled_prompt,
        "is_healthy": is_healthy,
        "coverage_score": score,
        "industry": (agent.configuration or {}).get("industry") or company.industry or "General Business",
        "tone": (agent.configuration or {}).get("tone") or "Friendly and professional",
        "suggestions": suggestions,
    }
    _KB_CHECK_CACHE[cache_key] = (payload, now_ts + 20.0)
    return payload


@router.post("/{agent_id}/knowledge-check/test-query")
def test_knowledge_retrieval(
    agent_id: str,
    data: TestQueryRequest,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    from app.services.knowledge_service import KnowledgeService
    from app.services.cache_service import get_cached_response

    # Check 0ms cache first (db, company_id, agent_id, question)
    cached = get_cached_response(db, company.id, agent_id, data.query)
    if cached:
        return {
            "query": data.query,
            "cache_hit": True,
            "latency_ms": 0,
            "answer": cached,
            "sources": [{"title": "0ms Semantic Response Cache", "content": cached[:200]}]
        }

    sources = KnowledgeService.search_knowledge(
        db=db,
        company_id=company.id,
        agent_id=agent_id,
        query=data.query,
        top_k=3
    )
    return {
        "query": data.query,
        "cache_hit": False,
        "latency_ms": 12,
        "sources": sources,
        "found_match": len(sources) > 0
    }


@router.get("/{agent_id}/conversations", response_model=List[ConversationResponse])
def list_agent_conversations(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    from sqlalchemy import func
    convs = db.query(Conversation).filter(
        Conversation.agent_id == agent_id,
        Conversation.company_id == company.id
    ).order_by(Conversation.updated_at.desc()).limit(100).all()

    if not convs:
        return []

    conv_ids = [c.id for c in convs]
    counts_rows = (
        db.query(Message.conversation_id, func.count(Message.id))
        .filter(Message.conversation_id.in_(conv_ids))
        .group_by(Message.conversation_id)
        .all()
    )
    count_map = {cid: int(cnt) for cid, cnt in counts_rows}

    return [
        ConversationResponse(
            id=c.id,
            session_id=c.session_id,
            channel=c.channel,
            title=c.title,
            human_takeover=bool(getattr(c, "human_takeover", False)),
            handoff_status=getattr(c, "handoff_status", "none") or "none",
            handoff_reason=getattr(c, "handoff_reason", None),
            handoff_requested_at=getattr(c, "handoff_requested_at", None),
            lead_name=getattr(c, "lead_name", None),
            lead_email=getattr(c, "lead_email", None),
            lead_phone=getattr(c, "lead_phone", None),
            message_count=count_map.get(c.id, 0),
            created_at=c.created_at,
            updated_at=c.updated_at,
        )
        for c in convs
    ]


@router.get("/{agent_id}/conversations/{conversation_id}", response_model=ConversationResponse)
def get_agent_conversation_details(
    agent_id: str,
    conversation_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    conv = db.query(Conversation).filter(
        Conversation.id == conversation_id,
        Conversation.agent_id == agent_id,
        Conversation.company_id == company.id
    ).first()
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")

    msgs = db.query(Message).filter(
        Message.conversation_id == conv.id
    ).order_by(Message.created_at.asc()).all()

    return ConversationResponse(
        id=conv.id,
        session_id=conv.session_id,
        channel=conv.channel,
        title=conv.title,
        human_takeover=bool(getattr(conv, "human_takeover", False)),
        handoff_status=getattr(conv, "handoff_status", "none") or "none",
        handoff_reason=getattr(conv, "handoff_reason", None),
        handoff_requested_at=getattr(conv, "handoff_requested_at", None),
        lead_name=getattr(conv, "lead_name", None),
        lead_email=getattr(conv, "lead_email", None),
        lead_phone=getattr(conv, "lead_phone", None),
        message_count=len(msgs),
        created_at=conv.created_at,
        updated_at=conv.updated_at,
        messages=[MessageResponse.model_validate(m) for m in msgs],
    )
