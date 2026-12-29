"""
Production SaaS hardening tests covering:
  - Fail-fast production configuration validation
  - Rate limiting (HTTP 429 + Retry-After)
  - Plan max_agents enforcement on POST /api/v1/agents
  - Razorpay subscription webhook lifecycle + overdue auto-expiry
  - Multi-workspace team invites, seat cap enforcement, GDPR export & owner-confirmed deletion
  - Object storage abstraction round-trip & path traversal guard
  - Widget show_branding flag by plan (Free=True, Pro/Growth=False)
  - Readiness probe reporting redis & worker_mode
"""

import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.billing import expire_overdue_subscriptions
from app.core.config import Settings, settings
from app.core.database import Base, get_db
from app.core.rate_limit import enforce_rate_limit, reset_rate_limiter
from app.core.security import create_access_token
from app.main import app
from app.models.entities import (
    Agent,
    AgentTemplate,
    Company,
    CompanyMember,
    Deployment,
    Profile,
)
from app.services.storage_service import StorageService
from fastapi import HTTPException


@pytest.fixture(scope="module")
def saas_env():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    def _override_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_db
    client = TestClient(app)

    db = TestingSession()
    tpl = AgentTemplate(
        id="tpl-saas-1",
        name="Support Specialist",
        slug="support-saas-test",
        category="Customer Support",
        short_description="Support",
        detailed_description="Support",
        default_instructions="Be grounded.",
        default_fallback_message="Could not verify.",
        publication_status="published",
    )
    owner = Profile(id="usr-saas-owner", email="owner@saas.example", full_name="Owner User", password_hash="x")
    member = Profile(id="usr-saas-member", email="member@saas.example", full_name="Member User", password_hash="x")
    comp = Company(
        id="comp-saas-free",
        name="Free Store",
        slug="free-store",
        plan="free",
        monthly_quota=70,
        subscription_status="active",
    )
    db.add_all([tpl, owner, member, comp])
    db.flush()
    db.add(CompanyMember(company_id=comp.id, user_id=owner.id, role="owner"))
    db.commit()
    db.close()

    reset_rate_limiter()
    try:
        yield client, TestingSession
    finally:
        reset_rate_limiter()
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()


def _auth_headers(user_id: str, email: str, workspace_id: str | None = None):
    token = create_access_token({"sub": user_id, "email": email})
    headers = {"Authorization": f"Bearer {token}"}
    if workspace_id:
        headers["X-Workspace-Id"] = workspace_id
    return headers


def test_production_config_fail_fast():
    bad = Settings(
        APP_ENV="production",
        JWT_SECRET="CHANGE_ME_short",
        ADMIN_BOOTSTRAP_KEY="agentforge-bootstrap-admin-secret-2026",
        SUPABASE_JWT_SECRET="",
        DATABASE_URL="sqlite:///./dev.db",
        FRONTEND_URL="http://localhost:5173",
        BACKEND_URL="http://localhost:8000",
        WIDGET_BASE_URL="http://localhost:8000",
    )
    issues = bad.production_config_issues()
    assert len(issues) >= 6
    with pytest.raises(RuntimeError):
        bad.validate_production_settings()

    good = Settings(
        APP_ENV="production",
        JWT_SECRET="x" * 48,
        ADMIN_BOOTSTRAP_KEY="strong-non-default-bootstrap-secret",
        SUPABASE_JWT_SECRET="y" * 48,
        DATABASE_URL="postgresql://user:pass@db.example.com:5432/ragentric",
        FRONTEND_URL="https://app.ragentric.com",
        BACKEND_URL="https://api.ragentric.com",
        WIDGET_BASE_URL="https://cdn.ragentric.com",
    )
    good.validate_production_settings()


def test_rate_limiter_enforces_429_with_retry_after():
    reset_rate_limiter()
    enforce_rate_limit("test_rl_key", limit=2, window_sec=60)
    enforce_rate_limit("test_rl_key", limit=2, window_sec=60)
    with pytest.raises(HTTPException) as exc_info:
        enforce_rate_limit("test_rl_key", limit=2, window_sec=60)
    assert exc_info.value.status_code == 429
    assert int(exc_info.value.headers["Retry-After"]) >= 1
    reset_rate_limiter()


def test_max_agents_enforced_and_widget_branding_by_plan(saas_env):
    client, SessionCls = saas_env
    headers = _auth_headers("usr-saas-owner", "owner@saas.example")

    created_ids = []
    for i in range(3):
        res = client.post(
            "/api/v1/agents",
            headers=headers,
            json={"name": f"Agent {i+1}", "template_id": "tpl-saas-1", "configuration": {}},
        )
        assert res.status_code == 200, res.text
        created_ids.append(res.json()["id"])

    # 4th agent on Free plan (max_agents=3) MUST be rejected with 403
    blocked = client.post(
        "/api/v1/agents",
        headers=headers,
        json={"name": "Agent 4", "template_id": "tpl-saas-1", "configuration": {}},
    )
    assert blocked.status_code == 403
    assert "3/3" in blocked.json()["detail"]

    # Widget branding flag: True on Free, False on Pro/Growth
    db = SessionCls()
    try:
        ag = db.query(Agent).filter(Agent.id == created_ids[0]).first()
        ag.status = "published"
        dep = Deployment(
            company_id="comp-saas-free",
            agent_id=ag.id,
            deployment_type="widget",
            public_id="pub-saas-free-1",
            allowed_domains=["*"],
            status="active",
        )
        db.add(dep)
        db.commit()

        cfg_free = client.get("/api/v1/widget/config/pub-saas-free-1")
        assert cfg_free.status_code == 200
        assert cfg_free.json()["show_branding"] is True

        comp = db.query(Company).filter(Company.id == "comp-saas-free").first()
        comp.plan = "pro"
        db.commit()

        cfg_pro = client.get("/api/v1/widget/config/pub-saas-free-1")
        assert cfg_pro.status_code == 200
        assert cfg_pro.json()["show_branding"] is False

        # Restore free for subsequent tests
        comp.plan = "free"
        db.commit()
    finally:
        db.close()


def test_subscription_webhooks_and_auto_expiry(saas_env):
    client, SessionCls = saas_env
    orig_secret = settings.RAZORPAY_WEBHOOK_SECRET
    settings.RAZORPAY_WEBHOOK_SECRET = "test_rzp_webhook_secret"

    def _send_webhook(event_id: str, event_type: str, plan: str = "growth", sub_id: str = "sub_123"):
        body_dict = {
            "event": event_type,
            "payload": {
                "subscription": {
                    "entity": {
                        "id": sub_id,
                        "notes": {"company_id": "comp-saas-free", "plan": plan},
                        "current_end": int((datetime.now(timezone.utc) + timedelta(days=30)).timestamp()),
                    }
                }
            },
        }
        raw = json.dumps(body_dict).encode("utf-8")
        sig = hmac.new(settings.RAZORPAY_WEBHOOK_SECRET.encode("utf-8"), raw, hashlib.sha256).hexdigest()
        return client.post(
            "/api/v1/billing/webhooks/razorpay",
            content=raw,
            headers={"X-Razorpay-Signature": sig, "X-Razorpay-Event-Id": event_id, "Content-Type": "application/json"},
        )

    try:
        r1 = _send_webhook("evt-sub-act-1", "subscription.activated", plan="growth")
        assert r1.status_code == 200
        assert r1.json()["status"] == "processed"

        db = SessionCls()
        try:
            comp = db.query(Company).filter(Company.id == "comp-saas-free").first()
            assert comp.plan == "growth"
            assert comp.monthly_quota == 10000
            assert comp.subscription_status == "active"
            assert comp.subscription_id == "sub_123"
            assert comp.current_period_end is not None
        finally:
            db.close()

        # Halted sets past_due
        r2 = _send_webhook("evt-sub-halt-1", "subscription.halted", plan="growth")
        assert r2.status_code == 200
        db = SessionCls()
        try:
            comp = db.query(Company).filter(Company.id == "comp-saas-free").first()
            assert comp.subscription_status == "past_due"
            # Simulate period expiry -> auto-downgrade back to Free
            comp.current_period_end = datetime.now(timezone.utc) - timedelta(hours=1)
            db.commit()
            expired = expire_overdue_subscriptions(db)
            assert expired == 1
            db.refresh(comp)
            assert comp.plan == "free"
            assert comp.monthly_quota == 70
            assert comp.subscription_status == "expired"
        finally:
            db.close()
    finally:
        settings.RAZORPAY_WEBHOOK_SECRET = orig_secret


def test_team_invites_seat_cap_export_and_deletion(saas_env):
    client, SessionCls = saas_env
    owner_headers = _auth_headers("usr-saas-owner", "owner@saas.example")
    member_headers = _auth_headers("usr-saas-member", "member@saas.example")

    # Free plan allows only 1 seat (owner already occupies it) -> invite blocked
    blocked_inv = client.post(
        "/api/v1/companies/invites",
        headers=owner_headers,
        json={"email": "member@saas.example", "role": "member"},
    )
    assert blocked_inv.status_code == 403

    # Upgrade to Pro (5 seats) -> invite succeeds
    db = SessionCls()
    try:
        comp = db.query(Company).filter(Company.id == "comp-saas-free").first()
        comp.plan = "pro"
        db.commit()
    finally:
        db.close()

    inv = client.post(
        "/api/v1/companies/invites",
        headers=owner_headers,
        json={"email": "member@saas.example", "role": "admin"},
    )
    assert inv.status_code == 200, inv.text
    token = inv.json()["invite_token"]

    acc = client.post("/api/v1/companies/invites/accept", headers=member_headers, json={"token": token})
    assert acc.status_code == 200
    assert acc.json()["company_id"] == "comp-saas-free"

    mine = client.get("/api/v1/companies/mine", headers=member_headers)
    assert mine.status_code == 200
    assert any(w["id"] == "comp-saas-free" for w in mine.json())

    # Cannot remove the last owner
    del_owner = client.delete("/api/v1/companies/members/usr-saas-owner", headers=owner_headers)
    assert del_owner.status_code == 400

    # Export returns structured workspace snapshot
    exp = client.get("/api/v1/companies/export", headers=owner_headers)
    assert exp.status_code == 200
    assert exp.json()["workspace"]["id"] == "comp-saas-free"
    assert len(exp.json()["agents"]) == 3

    # Wrong confirm_name blocked on delete
    bad_del = client.request("DELETE", "/api/v1/companies/current", headers=owner_headers, json={"confirm_name": "Wrong"})
    assert bad_del.status_code == 400

    # Exact confirm_name deletes workspace cleanly
    ok_del = client.request("DELETE", "/api/v1/companies/current", headers=owner_headers, json={"confirm_name": "Free Store"})
    assert ok_del.status_code == 200
    assert ok_del.json()["ok"] is True


def test_storage_service_and_readiness_probe(saas_env):
    client, _ = saas_env
    key = StorageService.put_bytes("comp_t/agent_t/doc_t/../../secret.txt", b"hello ragentric", "text/plain")
    assert ".." not in key
    assert StorageService.get_bytes(key) == b"hello ragentric"
    StorageService.delete(key)
    assert StorageService.get_bytes(key) is None

    rd = client.get("/api/readiness")
    assert rd.status_code == 200
    body = rd.json()
    assert "redis" in body
    assert "worker_mode" in body
