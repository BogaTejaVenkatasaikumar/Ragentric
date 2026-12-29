import logging
from typing import Optional, Tuple
from fastapi import APIRouter, Depends, HTTPException, Request, status, Header
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import get_current_company_id, verify_api_key
from app.models.entities import Company, Agent
from app.services.agent_runtime import AgentRuntime, _RUNTIME_AGENT_CACHE, _snapshot_agent
from app.schemas.all_schemas import ChatRequest, ChatResponse

logger = logging.getLogger("agentforge.chat")

router = APIRouter(prefix="/agents", tags=["Agent Chat & Test"])


class TestChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)
    session_id: Optional[str] = None


@router.post("/{agent_id}/test/stream")
def test_agent_chat_stream(
    agent_id: str,
    data: TestChatRequest,
    request: Request,
    db: Session = Depends(get_db),
    company_id: str = Depends(get_current_company_id),
):
    """
    Real-time streaming chat endpoint for Test Playground.
    Authenticated with active user session. Channel = 'test' (free quota).
    """
    import time as _time
    now_ts = _time.time()
    agent_key = (company_id, agent_id)
    cached_agent = _RUNTIME_AGENT_CACHE.get(agent_key)
    if not (cached_agent and cached_agent[1] > now_ts):
        agent = db.query(Agent).filter(
            Agent.id == agent_id,
            Agent.company_id == company_id
        ).first()
        if not agent:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found in workspace.")
        _RUNTIME_AGENT_CACHE[agent_key] = (_snapshot_agent(agent), now_ts + 120.0)

    runtime = AgentRuntime(db)
    event_stream = runtime.execute_chat_stream(
        company_id=company_id,
        agent_id=agent_id,
        user_message=data.message,
        channel="test",
        session_id=data.session_id,
        request_id=getattr(request.state, "request_id", None),
    )

    return StreamingResponse(
        event_stream,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"
        }
    )


@router.post("/{agent_id}/chat/stream")
def public_agent_chat_stream(
    agent_id: str,
    data: TestChatRequest,
    request: Request,
    db: Session = Depends(get_db),
    auth_data: Tuple[Company, Optional[str]] = Depends(verify_api_key)
):
    """
    Production real-time streaming endpoint authenticated with X-API-Key.
    """
    company, scoped_agent_id = auth_data
    from app.core.rate_limit import enforce_rate_limit
    enforce_rate_limit(f"api_chat:{company.id}", limit=60, window_sec=60)
    if scoped_agent_id and scoped_agent_id != agent_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="API key is not authorized for this agent.")

    agent = db.query(Agent).filter(Agent.id == agent_id, Agent.company_id == company.id).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    runtime = AgentRuntime(db)
    event_stream = runtime.execute_chat_stream(
        company_id=agent.company_id,
        agent_id=agent.id,
        user_message=data.message,
        channel="api",
        session_id=data.session_id,
        request_id=getattr(request.state, "request_id", None),
    )

    return StreamingResponse(
        event_stream,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"
        }
    )


@router.post("/{agent_id}/chat", response_model=ChatResponse)
def public_agent_chat(
    agent_id: str,
    data: ChatRequest,
    request: Request,
    db: Session = Depends(get_db),
    auth_data: Tuple[Company, Optional[str]] = Depends(verify_api_key)
):
    """
    Production JSON chat endpoint authenticated with X-API-Key.
    """
    company, scoped_agent_id = auth_data
    from app.core.rate_limit import enforce_rate_limit
    enforce_rate_limit(f"api_chat:{company.id}", limit=60, window_sec=60)
    if scoped_agent_id and scoped_agent_id != agent_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="API key is not authorized for this agent.")

    agent = db.query(Agent).filter(Agent.id == agent_id, Agent.company_id == company.id).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    runtime = AgentRuntime(db)
    result = runtime.execute_chat(
        company_id=agent.company_id,
        agent_id=agent.id,
        user_message=data.message,
        channel="api",
        session_id=data.session_id,
        request_id=getattr(request.state, "request_id", None),
    )

    return ChatResponse(
        message=result["message"],
        session_id=result["session_id"],
        sources=result["sources"],
        latency_ms=result["latency_ms"]
    )
