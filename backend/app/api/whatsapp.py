"""
WhatsApp Business Cloud API Integration
========================================
Production-grade webhook handler for Meta WhatsApp Cloud API.

Endpoints:
  GET  /api/v1/integrations/whatsapp/webhook/{agent_id}  — Meta webhook handshake
  POST /api/v1/integrations/whatsapp/webhook/{agent_id}  — Incoming message handler
  GET  /api/v1/integrations/whatsapp/{agent_id}          — Get integration status
  POST /api/v1/integrations/whatsapp/{agent_id}          — Save/update credentials
  POST /api/v1/integrations/whatsapp/{agent_id}/pause    — Pause integration
  POST /api/v1/integrations/whatsapp/{agent_id}/resume   — Resume integration
  DELETE /api/v1/integrations/whatsapp/{agent_id}        — Disconnect integration
  POST /api/v1/integrations/whatsapp/{agent_id}/test     — Send test message

Setup Flow for a user:
  1. User clicks "Connect WhatsApp" in Agent Workspace.
  2. Frontend calls POST /integrations/whatsapp/{agent_id} with their Meta credentials.
  3. Backend generates a unique verify_token and returns the webhook URL to show the user.
  4. User pastes the webhook URL + verify_token into their Meta App Dashboard.
  5. Meta calls GET /webhook/{agent_id} — backend responds with hub.challenge.
  6. Integration is now ACTIVE. All WhatsApp messages are routed through the agent's RAG pipeline.
"""

import hmac
import json
import logging
import re
import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.dependencies import get_current_company
from app.core.security import decrypt_secret, encrypt_secret
from app.models.entities import Agent, Company, WebhookDelivery, WhatsAppIntegration
from app.services.agent_runtime import AgentRuntime

logger = logging.getLogger("agentforge.whatsapp")

router = APIRouter(prefix="/integrations/whatsapp", tags=["WhatsApp Integration"])

# Bounded worker pool so webhook bursts cannot exhaust the DB connection pool
_WA_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="wa-worker")
_MAX_WA_BODY_BYTES = 2 * 1024 * 1024

# ── Pydantic Schemas ──────────────────────────────────────────────────────────


class WhatsAppConnectRequest(BaseModel):
    phone_number_id: str = Field(..., description="Meta Phone Number ID from Developer Console")
    business_phone: str = Field(..., description="WhatsApp Business phone number e.g. +919876543210")
    access_token: str = Field(..., description="Meta System User Access Token (long-lived)")
    waba_id: Optional[str] = Field(None, description="WhatsApp Business Account ID (optional)")


class WhatsAppSimulateRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)
    from_number: Optional[str] = Field("+919876543210")


class WhatsAppIntegrationResponse(BaseModel):
    agent_id: str
    status: str
    business_phone: Optional[str] = None
    phone_number_id: Optional[str] = None
    waba_id: Optional[str] = None
    verify_token: Optional[str] = None
    webhook_url: str
    messages_received: int = 0
    messages_sent: int = 0
    last_message_at: Optional[datetime] = None
    last_error: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


# ── Helpers ───────────────────────────────────────────────────────────────────

def _get_webhook_url(agent_id: str) -> str:
    """Returns the full public webhook URL for a given agent."""
    base = settings.BACKEND_URL.rstrip("/")
    return f"{base}/api/v1/integrations/whatsapp/webhook/{agent_id}"


def _build_integration_response(
    integration: Optional[WhatsAppIntegration], agent_id: str
) -> WhatsAppIntegrationResponse:
    """Builds a uniform WhatsAppIntegrationResponse from a DB model or empty state."""
    if not integration:
        now = datetime.now(timezone.utc)
        return WhatsAppIntegrationResponse(
            agent_id=agent_id,
            status="not_configured",
            business_phone=None,
            phone_number_id=None,
            waba_id=None,
            verify_token="",
            webhook_url=_get_webhook_url(agent_id),
            messages_received=0,
            messages_sent=0,
            last_message_at=None,
            last_error=None,
            created_at=now,
            updated_at=now,
        )

    return WhatsAppIntegrationResponse(
        agent_id=agent_id,
        status=integration.status,
        business_phone=integration.business_phone,
        phone_number_id=integration.phone_number_id,
        waba_id=integration.waba_id,
        verify_token=integration.verify_token,
        webhook_url=_get_webhook_url(agent_id),
        messages_received=integration.messages_received,
        messages_sent=integration.messages_sent,
        last_message_at=integration.last_message_at,
        last_error=integration.last_error,
        created_at=integration.created_at,
        updated_at=integration.updated_at,
    )


def _send_whatsapp_message(
    phone_number_id: str,
    access_token: str,
    to: str,
    text: str,
) -> bool:
    """
    Dispatches a text message via Meta WhatsApp Cloud API.
    Returns True on success, False on failure.
    Automatically truncates messages to WhatsApp's 4096-char limit.
    """
    text = text[: settings.WHATSAPP_MAX_MSG_CHARS]
    url = f"https://graph.facebook.com/{settings.WHATSAPP_API_VERSION}/{phone_number_id}/messages"
    payload = {
        "messaging_product": "whatsapp",
        "recipient_type": "individual",
        "to": to,
        "type": "text",
        "text": {"preview_url": False, "body": text},
    }
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
    }
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(url, json=payload, headers=headers)
            if resp.status_code == 200:
                logger.info(f"WhatsApp message sent to {to}")
                return True
            else:
                logger.error(
                    f"WhatsApp API error {resp.status_code}: {resp.text[:300]}"
                )
                return False
    except Exception as exc:
        logger.exception(f"WhatsApp send failed: {exc}")
        return False


def _send_typing_indicator(phone_number_id: str, access_token: str, wa_id: str):
    """Sends a 'typing...' read-receipt so users see the bot is processing."""
    url = f"https://graph.facebook.com/{settings.WHATSAPP_API_VERSION}/{phone_number_id}/messages"
    payload = {
        "messaging_product": "whatsapp",
        "status": "read",
        "message_id": wa_id,
    }
    headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}
    try:
        with httpx.Client(timeout=5.0) as client:
            client.post(url, json=payload, headers=headers)
    except Exception:
        pass  # Non-critical; don't block message processing


def _process_whatsapp_message_background(
    db_session_factory,
    integration_id: str,
    agent_id: str,
    company_id: str,
    from_number: str,
    message_text: str,
    message_id: str,
):
    """
    Background thread: runs the full RAG pipeline and dispatches the reply to WhatsApp.
    Uses a fresh DB session (thread-safe).
    """
    from app.core.database import SessionLocal

    db: Session = SessionLocal()
    try:
        # Reload integration with fresh session
        integration = db.query(WhatsAppIntegration).filter(
            WhatsAppIntegration.id == integration_id
        ).first()
        if not integration or integration.status != "active":
            return

        decrypted_token = decrypt_secret(integration.access_token)
        if not decrypted_token:
            return

        # Send typing indicator (shows "typing..." in WhatsApp UI)
        _send_typing_indicator(
            integration.phone_number_id,
            decrypted_token,
            message_id,
        )

        # Run the full Ragentric RAG pipeline
        runtime = AgentRuntime(db)
        result = runtime.execute_chat(
            company_id=company_id,
            agent_id=agent_id,
            user_message=message_text,
            channel="whatsapp",
            session_id=f"wa_{from_number}",  # Per-user persistent session
        )

        # Strip markdown formatting for WhatsApp plain-text
        answer = result.get("answer") or result.get("message") or "I'm sorry, I couldn't process your request right now."
        answer = _strip_markdown_for_whatsapp(answer)

        # Send reply back to customer on WhatsApp
        success = _send_whatsapp_message(
            phone_number_id=integration.phone_number_id,
            access_token=decrypted_token,
            to=from_number,
            text=answer,
        )

        # Update stats
        integration.messages_sent = (integration.messages_sent or 0) + (1 if success else 0)
        integration.last_message_at = datetime.now(timezone.utc)
        if not success:
            integration.last_error = "Failed to deliver WhatsApp reply via Meta Graph API"
        db.commit()

    except Exception as exc:
        logger.exception(f"WhatsApp background processing error: {exc}")
        try:
            integration = db.query(WhatsAppIntegration).filter(
                WhatsAppIntegration.id == integration_id
            ).first()
            if integration:
                integration.last_error = str(exc)[:500]
                db.commit()
        except Exception:
            pass
    finally:
        db.close()


def _strip_markdown_for_whatsapp(text: str) -> str:
    """
    WhatsApp uses its own light formatting:
      *bold*, _italic_, ~strikethrough~, ```code```
    This function converts common Markdown to WhatsApp-safe plain text.
    """
    # Remove markdown headers (### Title -> Title)
    text = re.sub(r"^#{1,6}\s+", "", text, flags=re.MULTILINE)
    # Convert **bold** to *bold* (WhatsApp bold)
    text = re.sub(r"\*\*(.+?)\*\*", r"*\1*", text)
    # Convert __underline__ to _italic_ (closest WhatsApp equivalent)
    text = re.sub(r"__(.+?)__", r"_\1_", text)
    # Remove [text](url) links — keep just the text
    text = re.sub(r"\[(.+?)\]\(.+?\)", r"\1", text)
    # Remove HTML tags if any
    text = re.sub(r"<[^>]+>", "", text)
    # Collapse excess blank lines
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


# ── Webhook Endpoints ─────────────────────────────────────────────────────────

@router.get("/webhook/{agent_id}", response_class=PlainTextResponse)
def whatsapp_webhook_verify(
    agent_id: str,
    hub_mode: Optional[str] = Query(None, alias="hub.mode"),
    hub_verify_token: Optional[str] = Query(None, alias="hub.verify_token"),
    hub_challenge: Optional[str] = Query(None, alias="hub.challenge"),
    db: Session = Depends(get_db),
):
    """
    Meta Webhook Handshake Verification.
    Meta calls this endpoint once when you register the webhook URL in the
    Developer Console. We validate the verify_token and echo back hub.challenge.
    """
    if not hub_mode or hub_mode != "subscribe":
        raise HTTPException(status_code=403, detail="Invalid hub.mode")

    if not hub_verify_token or not hub_challenge:
        raise HTTPException(status_code=400, detail="Missing verification parameters")

    integration = db.query(WhatsAppIntegration).filter(
        WhatsAppIntegration.agent_id == agent_id
    ).first()

    if not integration:
        raise HTTPException(status_code=404, detail="WhatsApp integration not found for this agent")

    if not hmac.compare_digest(hub_verify_token, integration.verify_token):
        logger.warning(f"WhatsApp webhook verification failed for agent {agent_id}: token mismatch")
        raise HTTPException(status_code=403, detail="Verify token mismatch")

    # Mark integration as active on first successful verification
    if integration.status == "pending_verification":
        integration.status = "active"
        db.commit()
        logger.info(f"WhatsApp integration ACTIVATED for agent {agent_id}")

    return PlainTextResponse(hub_challenge)


@router.post("/webhook/{agent_id}")
async def whatsapp_webhook_receive(
    agent_id: str,
    request: Request,
    db: Session = Depends(get_db),
):
    """
    Receives incoming WhatsApp messages from Meta.
    Validates the X-Hub-Signature-256 header (production security).
    Processes messages asynchronously to return 200 OK within Meta's 20-second timeout.
    """
    cl_header = request.headers.get("content-length")
    if cl_header:
        try:
            if int(cl_header) > _MAX_WA_BODY_BYTES:
                raise HTTPException(status_code=413, detail="Webhook payload too large")
        except ValueError:
            pass
    body_chunks = []
    total_bytes = 0
    async for chunk in request.stream():
        total_bytes += len(chunk)
        if total_bytes > _MAX_WA_BODY_BYTES:
            raise HTTPException(status_code=413, detail="Webhook payload too large")
        body_chunks.append(chunk)
    body_bytes = b"".join(body_chunks)

    integration = db.query(WhatsAppIntegration).filter(
        WhatsAppIntegration.agent_id == agent_id,
    ).first()

    if not integration:
        # Return 200 so Meta does not retry; we just ignore unknown agents
        return {"status": "ignored"}

    if integration.status == "paused":
        return {"status": "paused"}

    agent = db.query(Agent.status).filter(Agent.id == agent_id).first()
    if not agent or agent[0] != "published":
        return {"status": "agent_paused"}

    # ── Production Security: Verify Meta's X-Hub-Signature-256 ──────────────
    signature_header = request.headers.get("X-Hub-Signature-256", "")
    app_secret = getattr(settings, "WHATSAPP_APP_SECRET", "") or ""
    if app_secret:
        if not signature_header.startswith("sha256="):
            logger.warning(f"WhatsApp: missing or malformed signature header for agent {agent_id}")
            raise HTTPException(status_code=403, detail="Invalid webhook signature")
        import hashlib
        expected_sig = "sha256=" + hmac.new(
            app_secret.encode("utf-8"),
            body_bytes,
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected_sig, signature_header):
            logger.warning(f"WhatsApp: signature mismatch for agent {agent_id}")
            raise HTTPException(status_code=403, detail="Invalid webhook signature")
    elif settings.APP_ENV == "production":
        logger.error("WhatsApp webhook rejected: WHATSAPP_APP_SECRET is not configured in production.")
        raise HTTPException(status_code=503, detail="WhatsApp webhook secret is not configured.")
    elif integration.access_token and signature_header:
        if not signature_header.startswith("sha256="):
            logger.warning(f"WhatsApp: malformed signature header for agent {agent_id}")
            raise HTTPException(status_code=403, detail="Malformed webhook signature")

    # ── Parse the incoming payload ───────────────────────────────────────────
    try:
        payload = json.loads(body_bytes)
    except json.JSONDecodeError:
        return {"status": "invalid_payload"}

    # Meta webhook schema: payload → entry[] → changes[] → value → messages[]
    try:
        entries = payload.get("entry", [])
        for entry in entries:
            for change in entry.get("changes", []):
                value = change.get("value", {})
                messages = value.get("messages", [])

                for msg in messages:
                    # Only handle text messages (future: add image/audio handling)
                    if msg.get("type") != "text":
                        continue

                    from_number = msg.get("from", "")          # Customer's WhatsApp number
                    message_text = msg.get("text", {}).get("body", "").strip()
                    message_id = msg.get("id", "")

                    if not from_number or not message_text:
                        continue

                    # Deduplicate Meta webhook retries by message_id
                    if message_id:
                        dedup_id = f"wa:{agent_id}:{message_id}"[:128]
                        try:
                            db.add(WebhookDelivery(
                                id=dedup_id,
                                agent_id=str(agent_id),
                                topic="whatsapp.message",
                                resource_key=from_number[:160],
                            ))
                            db.commit()
                        except IntegrityError:
                            db.rollback()
                            logger.info(f"WhatsApp duplicate message ignored | agent={agent_id} | msg_id={message_id}")
                            continue

                    logger.info(
                        f"WhatsApp message received | agent={agent_id} | from={from_number} | "
                        f"chars={len(message_text)}"
                    )

                    # Update received counter
                    integration.messages_received = (integration.messages_received or 0) + 1
                    integration.last_message_at = datetime.now(timezone.utc)
                    db.commit()

                    # Dispatch to bounded worker pool (must return 200 to Meta within timeout)
                    _WA_EXECUTOR.submit(
                        _process_whatsapp_message_background,
                        None,
                        integration.id,
                        agent_id,
                        integration.company_id,
                        from_number,
                        message_text,
                        message_id,
                    )

    except Exception as exc:
        logger.exception(f"WhatsApp payload parsing error: {exc}")

    # Always return 200 to Meta within timeout (never let Meta retry spam)
    return {"status": "ok"}


# ── Integration Management Endpoints ─────────────────────────────────────────

@router.get("/{agent_id}", response_model=WhatsAppIntegrationResponse)
def get_whatsapp_integration(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Get the current WhatsApp integration status for an agent."""
    agent = db.query(Agent).filter(
        Agent.id == agent_id, Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found")

    integration = db.query(WhatsAppIntegration).filter(
        WhatsAppIntegration.agent_id == agent_id
    ).first()

    return _build_integration_response(integration, agent_id)


@router.post("/{agent_id}", response_model=WhatsAppIntegrationResponse)
def save_whatsapp_integration(
    agent_id: str,
    data: WhatsAppConnectRequest,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """
    Save or update WhatsApp credentials for an agent.
    Creates a new integration if one does not exist, or updates existing.
    Returns the webhook URL and verify_token the user must register in Meta Console.
    """
    agent = db.query(Agent).filter(
        Agent.id == agent_id, Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found")

    integration = db.query(WhatsAppIntegration).filter(
        WhatsAppIntegration.agent_id == agent_id
    ).first()

    encrypted_token = encrypt_secret(data.access_token)

    if integration:
        # Update existing
        integration.phone_number_id = data.phone_number_id
        integration.business_phone = data.business_phone
        integration.access_token = encrypted_token
        integration.waba_id = data.waba_id
        integration.last_error = None
        # Reset to pending if credentials changed (re-verification needed)
        if integration.status == "error":
            integration.status = "pending_verification"
    else:
        # Create new with auto-generated secure verify_token
        integration = WhatsAppIntegration(
            company_id=company.id,
            agent_id=agent_id,
            phone_number_id=data.phone_number_id,
            business_phone=data.business_phone,
            access_token=encrypted_token,
            waba_id=data.waba_id,
            verify_token=f"ragentric_{secrets.token_urlsafe(32)}",
            status="pending_verification",
        )
        db.add(integration)

    db.commit()
    db.refresh(integration)

    logger.info(f"WhatsApp integration saved for agent {agent_id} (company {company.id})")
    return _build_integration_response(integration, agent_id)


@router.post("/{agent_id}/pause")
def pause_whatsapp_integration(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Temporarily pause the WhatsApp integration (bot stops replying)."""
    integration = db.query(WhatsAppIntegration).filter(
        WhatsAppIntegration.agent_id == agent_id,
        WhatsAppIntegration.company_id == company.id,
    ).first()
    if not integration:
        raise HTTPException(status_code=404, detail="Integration not found")

    integration.status = "paused"
    db.commit()
    return {"status": "paused", "message": "WhatsApp bot paused. Messages will not be answered until resumed."}


@router.post("/{agent_id}/resume")
def resume_whatsapp_integration(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Resume a paused WhatsApp integration."""
    integration = db.query(WhatsAppIntegration).filter(
        WhatsAppIntegration.agent_id == agent_id,
        WhatsAppIntegration.company_id == company.id,
    ).first()
    if not integration:
        raise HTTPException(status_code=404, detail="Integration not found")

    integration.status = "active"
    db.commit()
    return {"status": "active", "message": "WhatsApp bot resumed and is now responding to messages."}


@router.delete("/{agent_id}")
def disconnect_whatsapp_integration(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """Permanently disconnect and delete the WhatsApp integration for this agent."""
    integration = db.query(WhatsAppIntegration).filter(
        WhatsAppIntegration.agent_id == agent_id,
        WhatsAppIntegration.company_id == company.id,
    ).first()
    if not integration:
        raise HTTPException(status_code=404, detail="Integration not found")

    db.delete(integration)
    db.commit()
    logger.info(f"WhatsApp integration disconnected for agent {agent_id}")
    return {"status": "disconnected"}


@router.post("/{agent_id}/test")
def send_test_message(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    """
    Send a test WhatsApp message to the connected business phone number
    to verify credentials and connectivity.
    """
    integration = db.query(WhatsAppIntegration).filter(
        WhatsAppIntegration.agent_id == agent_id,
        WhatsAppIntegration.company_id == company.id,
    ).first()
    if not integration:
        raise HTTPException(status_code=404, detail="Integration not found")
    decrypted_token = decrypt_secret(integration.access_token)
    if not integration.phone_number_id or not decrypted_token or not integration.business_phone:
        raise HTTPException(status_code=400, detail="Credentials incomplete. Please save your Meta credentials first.")

    test_message = (
        "✅ *Ragentric WhatsApp Test*\n\n"
        "Your WhatsApp integration is working correctly!\n"
        "This AI agent will now automatically respond to customer messages on this number.\n\n"
        "_Powered by Ragentric_"
    )

    success = _send_whatsapp_message(
        phone_number_id=integration.phone_number_id,
        access_token=decrypted_token,
        to=integration.business_phone,
        text=test_message,
    )

    if success:
        return {"status": "sent", "message": f"Test message delivered to {integration.business_phone}"}
    else:
        raise HTTPException(
            status_code=502,
            detail="Failed to send test message. Please verify your Phone Number ID and Access Token in Meta Console.",
        )


@router.post("/{agent_id}/simulate")
async def simulate_whatsapp_message(
    agent_id: str,
    data: WhatsAppSimulateRequest,
    company: Company = Depends(get_current_company),
):
    """
    Simulate an incoming WhatsApp query and return the exact grounded response
    formatted for WhatsApp with sources and response time.
    Works for live interactive testing in the dashboard.
    """
    import asyncio

    company_id = str(company.id)

    def _run_chat():
        from app.core.database import SessionLocal
        thread_db = SessionLocal()
        try:
            agent = thread_db.query(Agent).filter(
                Agent.id == agent_id, Agent.company_id == company_id
            ).first()
            if not agent:
                return None
            runtime = AgentRuntime(thread_db)
            return runtime.execute_chat(
                company_id=company_id,
                agent_id=str(agent.id),
                user_message=data.message,
                channel="whatsapp",
                session_id=f"wa_sim_{data.from_number}",
            )
        finally:
            thread_db.close()

    start_time = time.time()
    try:
        result = await asyncio.wait_for(
            asyncio.to_thread(_run_chat),
            timeout=60.0  # Allows cold-start embedding load if query arrives immediately after boot
        )
    except asyncio.TimeoutError:
        logger.warning(f"WhatsApp simulate timed out for agent {agent_id}")
        raise HTTPException(
            status_code=504,
            detail="Response timed out. The AI is taking too long — please try again."
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception(f"WhatsApp simulate error for agent {agent_id}: {exc}")
        raise HTTPException(status_code=500, detail=f"Simulation error: {str(exc)[:200]}")

    if result is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    latency_ms = int((time.time() - start_time) * 1000)
    answer = result.get("answer") or result.get("message") or ""
    wa_formatted = _strip_markdown_for_whatsapp(answer)

    return {
        "reply": wa_formatted,
        "raw_answer": answer,
        "sources": result.get("sources", []),
        "latency_ms": latency_ms,
        "status": "success",
    }
