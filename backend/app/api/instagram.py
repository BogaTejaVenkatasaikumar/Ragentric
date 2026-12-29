"""
Instagram DM Automation (Meta Unified Login / Facebook Login for Business)
==========================================================================
Manychat-style 1-click OAuth onboarding + single global webhook router.

Endpoints:
  GET    /api/v1/integrations/instagram/webhook                — Global Meta webhook handshake
  POST   /api/v1/integrations/instagram/webhook                — Global incoming DM webhook
  GET    /api/v1/integrations/instagram/callback               — Meta OAuth redirect callback
  GET    /api/v1/integrations/instagram/{agent_id}             — Get integration status & stats
  GET    /api/v1/integrations/instagram/{agent_id}/oauth-url   — Build signed Unified Login URL
  POST   /api/v1/integrations/instagram/{agent_id}/pause       — Pause bot replies
  POST   /api/v1/integrations/instagram/{agent_id}/resume      — Resume bot replies
  DELETE /api/v1/integrations/instagram/{agent_id}             — Disconnect integration
  POST   /api/v1/integrations/instagram/{agent_id}/simulate    — Live DM simulator in dashboard
"""

import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional
from urllib.parse import quote, urlencode

import httpx
import jwt
from fastapi import APIRouter, Depends, Form, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse, RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.dependencies import get_current_company, get_current_user
from app.core.plans import get_plan_config
from app.core.security import decrypt_secret, encrypt_secret
from app.models.entities import Agent, Company, InstagramIntegration, Profile, WebhookDelivery
from app.services.agent_runtime import AgentRuntime

logger = logging.getLogger("agentforge.instagram")

router = APIRouter(prefix="/integrations/instagram", tags=["Instagram Integration"])

_IG_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="ig-worker")
_MAX_IG_BODY_BYTES = 2 * 1024 * 1024


# ── Pydantic Schemas ──────────────────────────────────────────────────────────

class InstagramSimulateRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)
    sender_id: Optional[str] = Field("ig_sim_user")


class InstagramIntegrationResponse(BaseModel):
    agent_id: str
    status: str
    ig_user_id: Optional[str] = None
    ig_username: Optional[str] = None
    account_name: Optional[str] = None
    profile_pic_url: Optional[str] = None
    webhook_url: Optional[str] = None
    redirect_uri: Optional[str] = None
    show_setup_urls: bool = False
    oauth_configured: bool = False
    plan_enabled: bool = True
    token_expires_at: Optional[datetime] = None
    messages_received: int = 0
    messages_sent: int = 0
    last_message_at: Optional[datetime] = None
    last_error: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


# ── Helpers ───────────────────────────────────────────────────────────────────

def _get_redirect_uri() -> str:
    if settings.INSTAGRAM_REDIRECT_URI.strip():
        return settings.INSTAGRAM_REDIRECT_URI.strip()
    return f"{settings.BACKEND_URL.rstrip('/')}/api/v1/integrations/instagram/callback"


def _get_webhook_url() -> str:
    return f"{settings.BACKEND_URL.rstrip('/')}/api/v1/integrations/instagram/webhook"


def _is_oauth_configured() -> bool:
    return bool(
        settings.META_APP_ID.strip()
        and settings.META_APP_SECRET.strip()
        and settings.INSTAGRAM_LOGIN_CONFIG_ID.strip()
    )


def _sign_oauth_state(agent_id: str, company_id: str) -> str:
    payload = {
        "sub": "ig_oauth_state",
        "agent_id": str(agent_id),
        "company_id": str(company_id),
        "exp": datetime.now(timezone.utc) + timedelta(minutes=15),
    }
    return jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


def _verify_oauth_state(state: str) -> Optional[Dict[str, Any]]:
    try:
        payload = jwt.decode(state, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
        if payload.get("sub") != "ig_oauth_state":
            return None
        if not payload.get("agent_id") or not payload.get("company_id"):
            return None
        return payload
    except Exception:
        return None


def _build_integration_response(
    integration: Optional[InstagramIntegration],
    agent_id: str,
    company: Company,
    is_admin: bool = False,
) -> InstagramIntegrationResponse:
    plan_cfg = get_plan_config(getattr(company, "plan", "free"))
    plan_enabled = bool(plan_cfg.get("instagram_enabled", False))
    oauth_configured = _is_oauth_configured()
    show_setup_urls = bool(is_admin and not oauth_configured)

    if not integration:
        return InstagramIntegrationResponse(
            agent_id=agent_id,
            status="not_configured",
            webhook_url=_get_webhook_url() if show_setup_urls else None,
            redirect_uri=_get_redirect_uri() if show_setup_urls else None,
            show_setup_urls=show_setup_urls,
            oauth_configured=oauth_configured,
            plan_enabled=plan_enabled,
        )

    return InstagramIntegrationResponse(
        agent_id=agent_id,
        status=integration.status,
        ig_user_id=integration.ig_user_id,
        ig_username=integration.ig_username,
        account_name=integration.account_name,
        profile_pic_url=integration.profile_pic_url,
        webhook_url=_get_webhook_url() if show_setup_urls else None,
        redirect_uri=_get_redirect_uri() if show_setup_urls else None,
        show_setup_urls=show_setup_urls,
        oauth_configured=oauth_configured,
        plan_enabled=plan_enabled,
        token_expires_at=integration.token_expires_at,
        messages_received=integration.messages_received or 0,
        messages_sent=integration.messages_sent or 0,
        last_message_at=integration.last_message_at,
        last_error=integration.last_error,
        created_at=integration.created_at,
        updated_at=integration.updated_at,
    )


def _b64url_decode(data: str) -> bytes:
    padded = data + "=" * ((4 - len(data) % 4) % 4)
    return base64.urlsafe_b64decode(padded.encode("ascii"))


def _parse_meta_signed_request(signed_request: str) -> Dict[str, Any]:
    """Verify and decode Meta's HMAC-SHA256 signed_request parameter."""
    app_secret = settings.META_APP_SECRET.strip()
    if not app_secret:
        raise HTTPException(status_code=503, detail="META_APP_SECRET is not configured.")
    if not signed_request or "." not in signed_request:
        raise HTTPException(status_code=400, detail="Invalid signed_request format.")
    encoded_sig, encoded_payload = signed_request.split(".", 1)
    try:
        sig = _b64url_decode(encoded_sig)
        payload_bytes = _b64url_decode(encoded_payload)
        data = json.loads(payload_bytes.decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=400, detail="Malformed signed_request payload.")

    if str(data.get("algorithm", "")).upper() != "HMAC-SHA256":
        raise HTTPException(status_code=400, detail="Unsupported signed_request algorithm.")

    expected = hmac.new(
        app_secret.encode("utf-8"),
        encoded_payload.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    if not hmac.compare_digest(sig, expected):
        raise HTTPException(status_code=403, detail="Invalid signed_request signature.")
    return data


def refresh_expiring_instagram_tokens(db: Session, lookahead_days: int = 7) -> int:
    """
    Refresh active Instagram tokens expiring within lookahead_days.
    Marks tokens as 'expired' when already past expiry and refresh fails.
    """
    now = datetime.now(timezone.utc)
    cutoff = now + timedelta(days=lookahead_days)
    candidates = (
        db.query(InstagramIntegration)
        .filter(
            InstagramIntegration.status == "active",
            InstagramIntegration.token_expires_at.isnot(None),
            InstagramIntegration.token_expires_at <= cutoff,
        )
        .all()
    )
    if not candidates:
        return 0

    app_id = settings.META_APP_ID.strip()
    app_secret = settings.META_APP_SECRET.strip()
    updated = 0

    for integ in candidates:
        exp = integ.token_expires_at
        if exp is not None and exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)

        current_token = decrypt_secret(integ.access_token)
        if not current_token or not (app_id and app_secret):
            if exp is not None and exp <= now:
                integ.status = "expired"
                integ.last_error = "Instagram authorization expired. Please reconnect."
                updated += 1
            continue

        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(
                    f"https://graph.facebook.com/{settings.INSTAGRAM_API_VERSION}/oauth/access_token",
                    params={
                        "grant_type": "fb_exchange_token",
                        "client_id": app_id,
                        "client_secret": app_secret,
                        "fb_exchange_token": current_token,
                    },
                )
            data = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
            if resp.status_code == 200 and data.get("access_token"):
                integ.access_token = encrypt_secret(data["access_token"])
                expires_in = data.get("expires_in")
                integ.token_expires_at = (
                    now + timedelta(seconds=int(expires_in)) if expires_in else None
                )
                integ.last_error = None
                updated += 1
            elif exp is not None and exp <= now:
                integ.status = "expired"
                integ.last_error = "Instagram authorization expired. Please reconnect."
                updated += 1
        except Exception as exc:
            logger.warning(f"Instagram token refresh error for {integ.ig_user_id}: {exc}")
            if exp is not None and exp <= now:
                integ.status = "expired"
                integ.last_error = "Instagram authorization expired. Please reconnect."
                updated += 1

    if updated:
        db.commit()
    return updated


def _format_for_instagram(text: str) -> str:
    """Convert markdown into clean Instagram DM plain text within IG's 1000-char limit."""
    out = re.sub(r"^#{1,6}\s+", "", text, flags=re.MULTILINE)
    out = re.sub(r"\*\*(.+?)\*\*", r"\1", out)
    out = re.sub(r"__(.+?)__", r"\1", out)
    out = re.sub(r"\[(.+?)\]\((https?://[^\s)]+)\)", r"\1 (\2)", out)
    out = re.sub(r"<[^>]+>", "", out)
    out = re.sub(r"\n{3,}", "\n\n", out).strip()
    max_chars = max(100, min(int(settings.INSTAGRAM_MAX_MSG_CHARS or 950), 990))
    return out[:max_chars] if len(out) > max_chars else out


def _send_instagram_message(
    ig_user_id: str,
    access_token: str,
    recipient_id: str,
    text: str,
) -> tuple[bool, Optional[str]]:
    """Send an Instagram DM via Meta Graph API. Returns (ok, error_message)."""
    url = f"https://graph.facebook.com/{settings.INSTAGRAM_API_VERSION}/{ig_user_id}/messages"
    payload = {
        "recipient": {"id": recipient_id},
        "message": {"text": _format_for_instagram(text)},
    }
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Content-Type": "application/json",
    }
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(url, json=payload, headers=headers)
            if resp.status_code == 200:
                logger.info(f"Instagram DM sent | ig_user_id={ig_user_id} | to={recipient_id}")
                return True, None
            err = f"Meta Graph API {resp.status_code}: {resp.text[:250]}"
            logger.error(f"Instagram send failed: {err}")
            return False, err
    except Exception as exc:
        err = f"Instagram send exception: {str(exc)[:250]}"
        logger.exception(err)
        return False, err


def _sanitize_meta_error(resp: httpx.Response) -> str:
    """Extract a short, secret-free summary from a Meta Graph API error response."""
    try:
        err = (resp.json() or {}).get("error") or {}
        if isinstance(err, dict):
            code = err.get("code")
            etype = err.get("type")
            msg = str(err.get("message") or "")
            msg = re.sub(r"EAA[A-Za-z0-9_-]+", "[REDACTED]", msg)[:140]
            return f"http={resp.status_code} code={code} type={etype} msg={msg}"
    except Exception:
        pass
    return f"http={resp.status_code}"


def _format_ig_account(ig: Dict[str, Any], token: str, page_id: Optional[str] = None, fallback_name: Optional[str] = None) -> Dict[str, Any]:
    return {
        "ig_user_id": str(ig["id"]),
        "page_id": str(page_id) if page_id else None,
        "ig_username": ig.get("username"),
        "account_name": ig.get("name") or fallback_name,
        "profile_pic_url": ig.get("profile_picture_url"),
        "token": token,
    }


def _query_ig_edge(
    client: httpx.Client,
    ver: str,
    edge_path: str,
    access_token: str,
    diag: Dict[str, Any],
    diag_key: str,
) -> Optional[Dict[str, Any]]:
    """Query a Graph API list edge returning IG Business/Creator accounts, falling back to minimal fields."""
    headers = {"Authorization": f"Bearer {access_token}"}
    for fields in ("id,username,name,profile_picture_url", "id,username"):
        try:
            resp = client.get(
                f"https://graph.facebook.com/{ver}/{edge_path}",
                params={"fields": fields},
                headers=headers,
            )
        except Exception as exc:
            diag[diag_key] = f"exc={type(exc).__name__}"
            return None
        if resp.status_code == 200:
            items = (resp.json() or {}).get("data") or []
            diag[diag_key] = f"ok(count={len(items)})"
            for ig in items:
                if isinstance(ig, dict) and ig.get("id"):
                    return _format_ig_account(ig, access_token)
            return None
        diag[diag_key] = _sanitize_meta_error(resp)
        # Only retry with minimal fields on field/parameter validation errors (HTTP 400)
        if resp.status_code != 400:
            return None
    return None


def _discover_instagram_account(
    client: httpx.Client,
    access_token: str,
) -> Optional[Dict[str, Any]]:
    """
    Resolve the connected Instagram Business/Creator account from a Unified Login token.
    Checks Meta's Business Integration System User edge (/me/assigned_instagram_accounts),
    Page-linked IG accounts (/me/accounts), Business Portfolios (/me/businesses/*),
    /me?fields=instagram_business_account, and /debug_token granular_scopes target_ids.
    """
    ver = settings.INSTAGRAM_API_VERSION
    headers = {"Authorization": f"Bearer {access_token}"}
    diag: Dict[str, Any] = {}
    checked_biz_ids: set[str] = set()

    # Path 1: Official Instagram API with Unified Login edge (System User Access Token)
    found = _query_ig_edge(client, ver, "me/assigned_instagram_accounts", access_token, diag, "assigned_ig")
    if found:
        return found

    # Path 2: Page-linked Instagram Business Account (classic Facebook Login for Business)
    try:
        resp = client.get(
            f"https://graph.facebook.com/{ver}/me/accounts",
            params={
                "fields": "id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}",
            },
            headers=headers,
        )
        if resp.status_code == 200:
            pages = (resp.json() or {}).get("data") or []
            diag["pages"] = f"ok(count={len(pages)})"
            for page in pages:
                ig = page.get("instagram_business_account")
                if ig and ig.get("id"):
                    return _format_ig_account(
                        ig,
                        token=page.get("access_token") or access_token,
                        page_id=page.get("id"),
                        fallback_name=page.get("name"),
                    )
        else:
            diag["pages"] = _sanitize_meta_error(resp)
    except Exception as exc:
        diag["pages"] = f"exc={type(exc).__name__}"

    # Helper to probe Business Portfolio IG edges
    def _probe_business_edges(biz_id: str, prefix: str) -> Optional[Dict[str, Any]]:
        if biz_id in checked_biz_ids:
            return None
        checked_biz_ids.add(biz_id)
        for edge in ("instagram_business_accounts", "owned_instagram_accounts", "client_instagram_accounts"):
            res = _query_ig_edge(client, ver, f"{biz_id}/{edge}", access_token, diag, f"{prefix}_{edge}")
            if res:
                return res
        return None

    # Path 3: Meta Business Portfolios (/me/businesses -> /{biz_id}/*instagram_accounts)
    try:
        biz_resp = client.get(
            f"https://graph.facebook.com/{ver}/me/businesses",
            params={"fields": "id,name"},
            headers=headers,
        )
        if biz_resp.status_code == 200:
            businesses = (biz_resp.json() or {}).get("data") or []
            diag["businesses"] = f"ok(count={len(businesses)})"
            for idx, biz in enumerate(businesses):
                biz_id = str(biz.get("id") or "").strip()
                if biz_id:
                    res = _probe_business_edges(biz_id, f"biz{idx}")
                    if res:
                        return res
        else:
            diag["businesses"] = _sanitize_meta_error(biz_resp)
    except Exception as exc:
        diag["businesses"] = f"exc={type(exc).__name__}"

    # Path 4: Direct /me instagram_business_account field
    try:
        me_resp = client.get(
            f"https://graph.facebook.com/{ver}/me",
            params={"fields": "id,name,instagram_business_account{id,username,name,profile_picture_url}"},
            headers=headers,
        )
        if me_resp.status_code == 200:
            me_data = me_resp.json() or {}
            ig = me_data.get("instagram_business_account")
            diag["me_ig"] = "present" if (ig and ig.get("id")) else "absent"
            if ig and ig.get("id"):
                return _format_ig_account(ig, access_token, fallback_name=me_data.get("name"))
        else:
            diag["me_ig"] = _sanitize_meta_error(me_resp)
    except Exception as exc:
        diag["me_ig"] = f"exc={type(exc).__name__}"

    # Path 5: debug_token granular_scopes (IG asset IDs OR Business Portfolio IDs)
    try:
        app_tok = f"{settings.META_APP_ID}|{settings.META_APP_SECRET}"
        dbg = client.get(
            f"https://graph.facebook.com/{ver}/debug_token",
            params={"input_token": access_token},
            headers={"Authorization": f"Bearer {app_tok}"},
        )
        if dbg.status_code == 200:
            dbg_data = (dbg.json() or {}).get("data") or {}
            scopes = dbg_data.get("granular_scopes") or []
            granted_scopes = [str(sc.get("scope")) for sc in scopes if sc.get("scope")]
            diag["debug_scopes"] = granted_scopes
            diag["token_type"] = dbg_data.get("type")
            candidate_ids: list[str] = []
            for sc in scopes:
                scope_name = str(sc.get("scope") or "")
                if (
                    scope_name.startswith("instagram_")
                    or scope_name == "business_management"
                ):
                    for tid in sc.get("target_ids") or []:
                        tid_str = str(tid).strip()
                        if tid_str and tid_str not in candidate_ids:
                            candidate_ids.append(tid_str)
            diag["target_id_count"] = len(candidate_ids)

            for idx, tid in enumerate(candidate_ids):
                # First try direct IG node lookup — require username so we never mistake a Business Portfolio for an IG account
                try:
                    ig_resp = client.get(
                        f"https://graph.facebook.com/{ver}/{tid}",
                        params={"fields": "id,username,name,profile_picture_url"},
                        headers=headers,
                    )
                    if ig_resp.status_code == 200:
                        ig = ig_resp.json() or {}
                        if ig.get("id") and ig.get("username"):
                            return _format_ig_account(ig, access_token)
                        diag[f"tid{idx}_node"] = "no_username"
                    else:
                        diag[f"tid{idx}_node"] = _sanitize_meta_error(ig_resp)
                except Exception as exc:
                    diag[f"tid{idx}_node"] = f"exc={type(exc).__name__}"

                # Otherwise treat tid as a Business Portfolio ID and check its IG edges
                res = _probe_business_edges(tid, f"tid{idx}")
                if res:
                    return res
        else:
            diag["debug_token"] = _sanitize_meta_error(dbg)
    except Exception as exc:
        diag["debug_token"] = f"exc={type(exc).__name__}"

    logger.warning(f"Instagram account discovery returned None | diag={json.dumps(diag, ensure_ascii=False)}")
    return None


def _try_subscribe_account_webhooks(client: httpx.Client, ig_user_id: str, page_id: Optional[str], token: str) -> None:
    """Best-effort webhook subscription so messages flow automatically after OAuth."""
    ver = settings.INSTAGRAM_API_VERSION
    target = page_id or ig_user_id
    try:
        resp = client.post(
            f"https://graph.facebook.com/{ver}/{target}/subscribed_apps",
            params={"subscribed_fields": "messages"},
            headers={"Authorization": f"Bearer {token}"},
        )
        if resp.status_code != 200:
            logger.warning(f"Instagram subscribed_apps returned {resp.status_code}: {resp.text[:200]}")
    except Exception as exc:
        logger.warning(f"Instagram subscribed_apps skipped: {exc}")


def _process_instagram_message_background(
    integration_id: str,
    agent_id: str,
    company_id: str,
    sender_id: str,
    message_text: str,
) -> None:
    """Background worker: run Ragentric AgentRuntime and reply to the Instagram sender."""
    from app.core.database import SessionLocal

    db: Session = SessionLocal()
    try:
        integration = db.query(InstagramIntegration).filter(
            InstagramIntegration.id == integration_id
        ).first()
        if not integration or integration.status != "active":
            return

        decrypted_token = decrypt_secret(integration.access_token)
        if not decrypted_token:
            integration.last_error = "Stored Instagram access token could not be decrypted."
            db.commit()
            return

        runtime = AgentRuntime(db)
        result = runtime.execute_chat(
            company_id=company_id,
            agent_id=agent_id,
            user_message=message_text,
            channel="instagram",
            session_id=f"ig_{sender_id}",
        )

        answer = (
            result.get("answer")
            or result.get("message")
            or "Sorry, I couldn't process your request right now."
        )
        ok, err_msg = _send_instagram_message(
            ig_user_id=integration.ig_user_id,
            access_token=decrypted_token,
            recipient_id=sender_id,
            text=answer,
        )

        integration.messages_sent = (integration.messages_sent or 0) + (1 if ok else 0)
        integration.last_message_at = datetime.now(timezone.utc)
        integration.last_error = None if ok else err_msg
        db.commit()
    except Exception as exc:
        logger.exception(f"Instagram background processing error: {exc}")
        try:
            integration = db.query(InstagramIntegration).filter(
                InstagramIntegration.id == integration_id
            ).first()
            if integration:
                integration.last_error = str(exc)[:500]
                db.commit()
        except Exception:
            pass
    finally:
        db.close()


# ── Global Webhook Endpoints (Single URL for ALL Connected Accounts) ─────────

@router.get("/webhook", response_class=PlainTextResponse)
def instagram_webhook_verify(
    hub_mode: Optional[str] = Query(None, alias="hub.mode"),
    hub_verify_token: Optional[str] = Query(None, alias="hub.verify_token"),
    hub_challenge: Optional[str] = Query(None, alias="hub.challenge"),
):
    """Global Meta webhook verification handshake."""
    expected_token = settings.INSTAGRAM_WEBHOOK_VERIFY_TOKEN.strip()
    if not expected_token:
        raise HTTPException(status_code=503, detail="INSTAGRAM_WEBHOOK_VERIFY_TOKEN is not configured.")
    if hub_mode != "subscribe" or not hub_verify_token or not hub_challenge:
        raise HTTPException(status_code=403, detail="Invalid webhook verification parameters.")
    if not hmac.compare_digest(hub_verify_token, expected_token):
        raise HTTPException(status_code=403, detail="Verify token mismatch.")
    return PlainTextResponse(hub_challenge)


@router.post("/webhook")
async def instagram_webhook_receive(
    request: Request,
    db: Session = Depends(get_db),
):
    """
    Single global webhook receiving incoming Instagram DMs for every connected agent.
    Routes each event using entry[].id == InstagramIntegration.ig_user_id.
    """
    cl_header = request.headers.get("content-length")
    if cl_header:
        try:
            if int(cl_header) > _MAX_IG_BODY_BYTES:
                raise HTTPException(status_code=413, detail="Webhook payload too large")
        except ValueError:
            pass

    body_chunks = []
    total_bytes = 0
    async for chunk in request.stream():
        total_bytes += len(chunk)
        if total_bytes > _MAX_IG_BODY_BYTES:
            raise HTTPException(status_code=413, detail="Webhook payload too large")
        body_chunks.append(chunk)
    body_bytes = b"".join(body_chunks)

    # Verify Meta X-Hub-Signature-256 HMAC
    app_secret = settings.META_APP_SECRET.strip()
    sig_header = request.headers.get("X-Hub-Signature-256", "")
    if app_secret:
        if not sig_header.startswith("sha256="):
            raise HTTPException(status_code=403, detail="Invalid webhook signature")
        expected_sig = "sha256=" + hmac.new(
            app_secret.encode("utf-8"), body_bytes, hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(expected_sig, sig_header):
            logger.warning("Instagram webhook signature mismatch")
            raise HTTPException(status_code=403, detail="Invalid webhook signature")
    elif settings.APP_ENV == "production":
        logger.error("Instagram webhook rejected: META_APP_SECRET is not configured in production.")
        raise HTTPException(status_code=503, detail="META_APP_SECRET is not configured.")

    try:
        payload = json.loads(body_bytes)
    except json.JSONDecodeError:
        return {"status": "invalid_payload"}

    if payload.get("object") != "instagram":
        return {"status": "ignored"}

    try:
        for entry in payload.get("entry") or []:
            ig_user_id = str(entry.get("id") or "").strip()
            if not ig_user_id:
                continue

            integration = db.query(InstagramIntegration).filter(
                InstagramIntegration.ig_user_id == ig_user_id
            ).first()
            if not integration or integration.status != "active":
                continue

            agent_row = db.query(Agent.status).filter(Agent.id == integration.agent_id).first()
            if not agent_row or agent_row[0] != "published":
                continue

            for msg_ev in entry.get("messaging") or []:
                msg = msg_ev.get("message") or {}
                if msg.get("is_echo"):
                    continue

                sender_id = str((msg_ev.get("sender") or {}).get("id") or "").strip()
                message_text = (msg.get("text") or "").strip()
                mid = str(msg.get("mid") or "").strip()

                if not sender_id or sender_id == ig_user_id or not message_text:
                    continue

                if mid:
                    # Meta IG mids share a long identical base64 prefix (thread/account ID)
                    # and only differ at the end — hash the full mid so messages never collide.
                    mid_hash = hashlib.sha256(mid.encode("utf-8")).hexdigest()
                    dedup_id = f"ig:{integration.agent_id}:{mid_hash}"
                    try:
                        db.add(WebhookDelivery(
                            id=dedup_id,
                            agent_id=str(integration.agent_id),
                            topic="instagram.message",
                            resource_key=sender_id[:160],
                        ))
                        db.commit()
                    except IntegrityError:
                        db.rollback()
                        logger.info(f"Instagram duplicate DM ignored | agent={integration.agent_id} | mid_hash={mid_hash[:16]}")
                        continue

                integration.messages_received = (integration.messages_received or 0) + 1
                integration.last_message_at = datetime.now(timezone.utc)
                db.commit()

                _IG_EXECUTOR.submit(
                    _process_instagram_message_background,
                    integration.id,
                    str(integration.agent_id),
                    str(integration.company_id),
                    sender_id,
                    message_text,
                )
    except Exception as exc:
        logger.exception(f"Instagram webhook parsing error: {exc}")

    return {"status": "ok"}


# ── OAuth Callback Endpoint (Public, protected by signed CSRF state) ──────────

@router.get("/callback")
def instagram_oauth_callback(
    code: Optional[str] = Query(None),
    state: Optional[str] = Query(None),
    error: Optional[str] = Query(None),
    error_description: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """Handles Meta Unified Login redirect, swaps code for token, and links IG account."""
    frontend_base = settings.FRONTEND_URL.rstrip("/")

    if error:
        reason = quote((error_description or error)[:160])
        return RedirectResponse(url=f"{frontend_base}/dashboard?ig=error&reason={reason}")

    state_data = _verify_oauth_state(state or "")
    if not state_data:
        return RedirectResponse(url=f"{frontend_base}/dashboard?ig=error&reason=invalid_state")

    agent_id = state_data["agent_id"]
    company_id = state_data["company_id"]
    agent_redirect = f"{frontend_base}/dashboard/agents/{agent_id}"

    if not code:
        return RedirectResponse(url=f"{agent_redirect}?ig=error&reason=missing_code")

    if not _is_oauth_configured():
        return RedirectResponse(url=f"{agent_redirect}?ig=error&reason=not_configured")

    agent = db.query(Agent).filter(Agent.id == agent_id, Agent.company_id == company_id).first()
    if not agent:
        return RedirectResponse(url=f"{frontend_base}/dashboard?ig=error&reason=agent_not_found")

    try:
        with httpx.Client(timeout=20.0) as client:
            tok_resp = client.get(
                f"https://graph.facebook.com/{settings.INSTAGRAM_API_VERSION}/oauth/access_token",
                params={
                    "client_id": settings.META_APP_ID,
                    "client_secret": settings.META_APP_SECRET,
                    "redirect_uri": _get_redirect_uri(),
                    "code": code,
                },
            )
            tok_data = tok_resp.json()
            if tok_resp.status_code != 200 or not tok_data.get("access_token"):
                logger.warning(f"Instagram token exchange failed: {tok_data}")
                return RedirectResponse(url=f"{agent_redirect}?ig=error&reason=token_exchange_failed")

            access_token = tok_data["access_token"]
            expires_in = tok_data.get("expires_in")
            expires_at = (
                datetime.now(timezone.utc) + timedelta(seconds=int(expires_in))
                if expires_in
                else None
            )

            account = _discover_instagram_account(client, access_token)
            if not account:
                return RedirectResponse(url=f"{agent_redirect}?ig=error&reason=no_ig_business_account")

            ig_user_id = account["ig_user_id"]
            token_to_store = account["token"]

            # Prevent cross-tenant takeover of an already-connected Instagram account
            existing_ig = db.query(InstagramIntegration).filter(
                InstagramIntegration.ig_user_id == ig_user_id
            ).first()
            if existing_ig and str(existing_ig.company_id) != str(company_id):
                return RedirectResponse(url=f"{agent_redirect}?ig=error&reason=account_already_connected")

            if existing_ig and str(existing_ig.agent_id) != str(agent_id):
                db.delete(existing_ig)
                db.flush()

            integration = db.query(InstagramIntegration).filter(
                InstagramIntegration.agent_id == agent_id
            ).first()

            encrypted = encrypt_secret(token_to_store)
            if integration:
                integration.ig_user_id = ig_user_id
                integration.page_id = account.get("page_id")
                integration.ig_username = account.get("ig_username")
                integration.account_name = account.get("account_name")
                integration.profile_pic_url = account.get("profile_pic_url")
                integration.access_token = encrypted
                integration.token_expires_at = expires_at
                integration.status = "active"
                integration.last_error = None
            else:
                integration = InstagramIntegration(
                    company_id=company_id,
                    agent_id=agent_id,
                    ig_user_id=ig_user_id,
                    page_id=account.get("page_id"),
                    ig_username=account.get("ig_username"),
                    account_name=account.get("account_name"),
                    profile_pic_url=account.get("profile_pic_url"),
                    access_token=encrypted,
                    token_expires_at=expires_at,
                    status="active",
                )
                db.add(integration)

            db.commit()

            # Best-effort auto-subscription to the messages webhook
            _try_subscribe_account_webhooks(client, ig_user_id, account.get("page_id"), token_to_store)

        logger.info(f"Instagram connected | agent={agent_id} | ig_user_id={ig_user_id}")
        return RedirectResponse(url=f"{agent_redirect}?ig=connected")
    except Exception as exc:
        logger.exception(f"Instagram OAuth callback error: {exc}")
        return RedirectResponse(url=f"{agent_redirect}?ig=error&reason=callback_failed")


# ── Meta Compliance Callbacks (Data Deletion & Deauthorize) ──────────────────

@router.post("/data-deletion")
def instagram_data_deletion_callback(
    signed_request: str = Form(...),
    db: Session = Depends(get_db),
):
    """
    Meta Data Deletion Callback URL (required for Meta App Review).
    Verifies signed_request, deletes stored Instagram integration records, and
    returns Meta's expected {url, confirmation_code} JSON response.
    """
    data = _parse_meta_signed_request(signed_request)
    meta_user_id = str(data.get("user_id") or "").strip()
    confirmation_code = f"rg_del_{secrets.token_hex(8)}"

    deleted_count = 0
    if meta_user_id:
        rows = (
            db.query(InstagramIntegration)
            .filter(
                (InstagramIntegration.ig_user_id == meta_user_id)
                | (InstagramIntegration.page_id == meta_user_id)
            )
            .all()
        )
        deleted_count = len(rows)
        for row in rows:
            db.delete(row)
        if deleted_count:
            db.commit()

    logger.info(
        f"Instagram data deletion processed | code={confirmation_code} | deleted={deleted_count}"
    )
    status_url = f"{settings.FRONTEND_URL.rstrip('/')}/data-deletion?code={confirmation_code}"
    return {
        "url": status_url,
        "confirmation_code": confirmation_code,
    }


@router.post("/deauthorize")
def instagram_deauthorize_callback(
    signed_request: str = Form(...),
    db: Session = Depends(get_db),
):
    """
    Meta Deauthorize Callback URL.
    Revokes stored access token and marks affected integrations expired when a
    customer removes Ragentric inside Instagram/Facebook settings.
    """
    data = _parse_meta_signed_request(signed_request)
    meta_user_id = str(data.get("user_id") or "").strip()

    updated = 0
    if meta_user_id:
        rows = (
            db.query(InstagramIntegration)
            .filter(
                (InstagramIntegration.ig_user_id == meta_user_id)
                | (InstagramIntegration.page_id == meta_user_id)
            )
            .all()
        )
        for row in rows:
            row.access_token = None
            row.status = "expired"
            row.last_error = "Disconnected from Meta / Instagram settings. Please reconnect."
            updated += 1
        if updated:
            db.commit()

    logger.info(f"Instagram deauthorize processed | updated={updated}")
    return {"status": "ok", "updated": updated}


# ── Authenticated Management Endpoints ────────────────────────────────────────

@router.get("/{agent_id}", response_model=InstagramIntegrationResponse)
def get_instagram_integration(
    agent_id: str,
    user: Profile = Depends(get_current_user),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    agent = db.query(Agent).filter(Agent.id == agent_id, Agent.company_id == company.id).first()
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found")

    integration = db.query(InstagramIntegration).filter(
        InstagramIntegration.agent_id == agent_id
    ).first()
    return _build_integration_response(
        integration,
        agent_id,
        company,
        is_admin=bool(getattr(user, "is_platform_admin", False)),
    )


@router.get("/{agent_id}/oauth-url")
def get_instagram_oauth_url(
    agent_id: str,
    user: Profile = Depends(get_current_user),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    agent = db.query(Agent).filter(Agent.id == agent_id, Agent.company_id == company.id).first()
    if not agent:
        raise HTTPException(status_code=404, detail="Agent not found")

    plan_cfg = get_plan_config(getattr(company, "plan", "free"))
    if not plan_cfg.get("instagram_enabled", False):
        raise HTTPException(
            status_code=403,
            detail="Instagram DM Automation requires a Pro or Growth plan.",
        )

    redirect_uri = _get_redirect_uri()
    is_admin = bool(getattr(user, "is_platform_admin", False))
    if not _is_oauth_configured():
        return {
            "configured": False,
            "auth_url": None,
            "redirect_uri": redirect_uri if is_admin else None,
            "webhook_url": _get_webhook_url() if is_admin else None,
            "message": (
                "Set META_APP_ID, META_APP_SECRET, and INSTAGRAM_LOGIN_CONFIG_ID in your backend environment to enable 1-click Instagram Login."
                if is_admin
                else "Instagram login is temporarily unavailable. Please contact support or try again shortly."
            ),
        }

    state = _sign_oauth_state(str(agent.id), str(company.id))
    params = urlencode({
        "client_id": settings.META_APP_ID.strip(),
        "config_id": settings.INSTAGRAM_LOGIN_CONFIG_ID.strip(),
        "override_default_response_type": "true",
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "state": state,
        "prompt": "login",
    })
    return {
        "configured": True,
        "auth_url": f"https://www.facebook.com/dialog/oauth?{params}",
        "redirect_uri": redirect_uri if is_admin else None,
        "webhook_url": _get_webhook_url() if is_admin else None,
    }


@router.post("/{agent_id}/pause")
def pause_instagram_integration(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    integration = db.query(InstagramIntegration).filter(
        InstagramIntegration.agent_id == agent_id,
        InstagramIntegration.company_id == company.id,
    ).first()
    if not integration:
        raise HTTPException(status_code=404, detail="Instagram integration not found")
    integration.status = "paused"
    db.commit()
    return {"status": "paused", "message": "Instagram DM replies paused."}


@router.post("/{agent_id}/resume")
def resume_instagram_integration(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    integration = db.query(InstagramIntegration).filter(
        InstagramIntegration.agent_id == agent_id,
        InstagramIntegration.company_id == company.id,
    ).first()
    if not integration:
        raise HTTPException(status_code=404, detail="Instagram integration not found")
    integration.status = "active"
    db.commit()
    return {"status": "active", "message": "Instagram DM replies resumed."}


@router.delete("/{agent_id}")
def disconnect_instagram_integration(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db),
):
    integration = db.query(InstagramIntegration).filter(
        InstagramIntegration.agent_id == agent_id,
        InstagramIntegration.company_id == company.id,
    ).first()
    if not integration:
        raise HTTPException(status_code=404, detail="Instagram integration not found")
    db.delete(integration)
    db.commit()
    return {"status": "disconnected"}


@router.post("/{agent_id}/simulate")
async def simulate_instagram_message(
    agent_id: str,
    data: InstagramSimulateRequest,
    company: Company = Depends(get_current_company),
):
    """Simulate an incoming Instagram DM using the live agent pipeline."""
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
                channel="instagram",
                session_id=f"ig_sim_{data.sender_id or 'user'}",
            )
        finally:
            thread_db.close()

    start_time = time.time()
    try:
        result = await asyncio.wait_for(asyncio.to_thread(_run_chat), timeout=60.0)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail="Response timed out. Please try again.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception(f"Instagram simulate error: {exc}")
        raise HTTPException(status_code=500, detail=f"Simulation error: {str(exc)[:200]}")

    if result is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    raw_answer = result.get("answer") or result.get("message") or ""
    return {
        "reply": _format_for_instagram(raw_answer),
        "raw_answer": raw_answer,
        "sources": result.get("sources", []),
        "latency_ms": int((time.time() - start_time) * 1000),
        "status": "success",
    }
