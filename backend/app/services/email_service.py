"""
Transactional Email Service using Resend HTTP API (zero heavy SDK dependencies).
Gracefully no-ops in local development when RESEND_API_KEY is not configured.
"""

import html
import logging
import threading
from typing import Dict, Optional

import httpx

from app.core.config import settings

logger = logging.getLogger("agentforge.email")

RESEND_ENDPOINT = "https://api.resend.com/emails"


class EmailService:
    @classmethod
    def is_configured(cls) -> bool:
        return bool(getattr(settings, "RESEND_API_KEY", "").strip())

    @classmethod
    def send_email(cls, to_email: str, subject: str, html_body: str, text_body: Optional[str] = None) -> bool:
        recipient = (to_email or "").strip()
        api_key = (getattr(settings, "RESEND_API_KEY", "") or "").strip()
        if not recipient or not api_key:
            logger.debug(f"[Email] Skipped (configured={bool(api_key)}, to={bool(recipient)}) subject='{subject}'")
            return False

        payload: Dict[str, object] = {
            "from": getattr(settings, "EMAIL_FROM", "Ragentric <noreply@ragentric.com>"),
            "to": [recipient],
            "subject": subject,
            "html": html_body,
        }
        if text_body:
            payload["text"] = text_body

        try:
            with httpx.Client(timeout=6.0) as client:
                resp = client.post(
                    RESEND_ENDPOINT,
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                )
            if 200 <= resp.status_code < 300:
                logger.info(f"[Email] Sent '{subject}' to {recipient}")
                return True
            logger.warning(f"[Email] Failed ({resp.status_code}): {resp.text[:200]}")
            return False
        except Exception as exc:
            logger.warning(f"[Email] Exception sending '{subject}': {exc}")
            return False

    @classmethod
    def send_email_async(cls, to_email: str, subject: str, html_body: str, text_body: Optional[str] = None) -> None:
        if not cls.is_configured() or not (to_email or "").strip():
            return
        threading.Thread(
            target=cls.send_email,
            args=(to_email, subject, html_body, text_body),
            daemon=True,
        ).start()

    @classmethod
    def send_lead_notification(
        cls,
        to_email: str,
        agent_name: str,
        reason: str,
        summary: str,
        lead_info: Optional[dict] = None,
    ) -> None:
        lead = lead_info or {}
        esc = html.escape
        body = (
            f"<h3>New Escalation / Lead on {esc(agent_name)}</h3>"
            f"<p><strong>Reason:</strong> {esc(reason or 'user_requested')}</p>"
            f"<p><strong>Name:</strong> {esc(str(lead.get('name') or 'N/A'))}<br/>"
            f"<strong>Email:</strong> {esc(str(lead.get('email') or 'N/A'))}<br/>"
            f"<strong>Phone:</strong> {esc(str(lead.get('phone') or 'N/A'))}</p>"
            f"<p><strong>Summary:</strong> {esc((summary or '')[:400])}</p>"
        )
        cls.send_email_async(to_email, f"[Ragentric] New lead on {agent_name}", body)

    @classmethod
    def send_team_invite(cls, to_email: str, company_name: str, role: str, invite_url: str) -> None:
        esc = html.escape
        body = (
            f"<h3>You're invited to join {esc(company_name)} on Ragentric</h3>"
            f"<p>Role: <strong>{esc(role)}</strong></p>"
            f"<p><a href=\"{esc(invite_url)}\">Accept invitation</a></p>"
            f"<p>This link expires in 7 days.</p>"
        )
        cls.send_email_async(to_email, f"Join {company_name} on Ragentric", body)

    @classmethod
    def send_quota_alert(cls, to_email: str, company_name: str, pct: int, used: int, quota: int) -> None:
        esc = html.escape
        body = (
            f"<h3>Usage Alert for {esc(company_name)}</h3>"
            f"<p>You've used <strong>{pct}%</strong> ({used:,} / {quota:,}) of your monthly AI message quota.</p>"
            f"<p>Upgrade your plan anytime from AI Usage &amp; Billing to avoid interruptions.</p>"
        )
        cls.send_email_async(to_email, f"[Ragentric] {pct}% of monthly quota used", body)

    @classmethod
    def send_billing_receipt(cls, to_email: str, company_name: str, plan_name: str, amount_label: str, period_end: str) -> None:
        esc = html.escape
        body = (
            f"<h3>Payment Receipt — Ragentric {esc(plan_name)}</h3>"
            f"<p>Workspace: <strong>{esc(company_name)}</strong><br/>"
            f"Amount: <strong>{esc(amount_label)}</strong><br/>"
            f"Active through: <strong>{esc(period_end)}</strong></p>"
        )
        cls.send_email_async(to_email, f"Ragentric Receipt — {plan_name} ({amount_label})", body)
