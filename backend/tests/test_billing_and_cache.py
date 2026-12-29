"""
Integration tests for unified Freemium billing (Free 70 / Pro 2000),
Razorpay HMAC idempotent webhooks, atomic SQL quota reservations,
and knowledge_version-scoped Response Caching.
"""
import hashlib
import hmac
import json
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings
from app.core.database import Base, get_db
from app.main import app
from app.models.entities import Company, Profile, Agent, AgentTemplate, ResponseCache
from app.services.cache_service import (
    _normalize_question,
    _make_cache_key,
    store_cached_response,
    get_cached_response,
)
from app.services.agent_runtime import AgentRuntime
from app.api.billing import PLANS


@pytest.fixture(scope="module")
def billing_engine():
    eng = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=eng)
    yield eng
    eng.dispose()


@pytest.fixture(scope="module")
def billing_client(billing_engine):
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=billing_engine)

    def _override_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_db
    client = TestClient(app)
    yield client, TestingSession
    app.dependency_overrides.pop(get_db, None)


def test_plan_definitions_and_quotas():
    assert "free" in PLANS
    assert "pro" in PLANS
    assert PLANS["free"]["monthly_quota"] == 70
    assert PLANS["free"]["messages_per_month"] == 70
    assert PLANS["pro"]["monthly_quota"] == 2000
    assert PLANS["pro"]["messages_per_month"] == 2000


def test_question_normalization_and_versioned_cache_key():
    q1 = "What is the company leave policy?"
    q2 = "what is the company leave policy"
    q3 = "  What is the company leave policy?  "

    n1 = _normalize_question(q1)
    n2 = _normalize_question(q2)
    n3 = _normalize_question(q3)
    assert n1 == n2 == n3

    agent_id = "test-agent-uuid-1234"
    k1 = _make_cache_key(agent_id, n1, company_id="comp-1", knowledge_version=1)
    k2 = _make_cache_key(agent_id, n2, company_id="comp-1", knowledge_version=1)
    k3 = _make_cache_key(agent_id, n2, company_id="comp-1", knowledge_version=2)
    assert k1 == k2
    assert k1 != k3


def test_cache_store_hit_and_version_invalidation(billing_client):
    _, SessionCls = billing_client
    db = SessionCls()
    try:
        user = Profile(email="cache_owner@example.com", full_name="Cache Owner", password_hash="x")
        db.add(user)
        db.flush()
        company = Company(name="Cache Co", slug="cache-co", monthly_quota=70, plan="free")
        db.add(company)
        db.flush()
        tpl = AgentTemplate(
            name="Support",
            slug="support-cache-test",
            category="Support",
            short_description="s",
            detailed_description="d",
            default_instructions="inst",
            default_fallback_message="fb",
            publication_status="published",
        )
        db.add(tpl)
        db.flush()
        agent = Agent(
            company_id=company.id,
            template_id=tpl.id,
            name="Cache Agent",
            created_by=user.id,
            knowledge_version=1,
        )
        db.add(agent)
        db.commit()

        test_q = "How do I request emergency medical leave?"
        test_ans = "Notify your manager immediately."

        store_cached_response(
            db=db,
            company_id=company.id,
            agent_id=agent.id,
            question=test_q,
            answer=test_ans,
            input_tokens=350,
            output_tokens=65,
            estimated_cost=0.00008,
            knowledge_version=1,
        )

        # Version 1 hits
        cached_v1 = get_cached_response(
            db=db,
            company_id=company.id,
            agent_id=agent.id,
            question="how do i request emergency medical leave",
            knowledge_version=1,
        )
        assert cached_v1 == test_ans

        # Version 2 misses immediately after doc edit
        cached_v2 = get_cached_response(
            db=db,
            company_id=company.id,
            agent_id=agent.id,
            question="how do i request emergency medical leave",
            knowledge_version=2,
        )
        assert cached_v2 is None
    finally:
        db.close()


def test_atomic_quota_reservation_and_refund(billing_client):
    _, SessionCls = billing_client
    db = SessionCls()
    try:
        comp = Company(name="Quota Co", slug="quota-co", monthly_quota=2, plan_quota=2, plan="free")
        db.add(comp)
        db.commit()
        db.refresh(comp)

        rt = AgentRuntime(db)
        assert rt._reserve_quota(comp, "api") is True
        assert rt._reserve_quota(comp, "widget") is True

        # 3rd message must fail with 429
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as exc:
            rt._reserve_quota(comp, "api")
        assert exc.value.status_code == 429

        # Refund 1 frees a slot
        rt._refund_quota(comp.id)
        db.expire_all()
        comp_refreshed = db.query(Company).filter(Company.id == comp.id).first()
        assert comp_refreshed.messages_used == 1
        assert rt._reserve_quota(comp_refreshed, "api") is True
    finally:
        db.close()


def test_razorpay_webhook_hmac_and_idempotency(billing_client, monkeypatch):
    client, SessionCls = billing_client
    monkeypatch.setattr(settings, "RAZORPAY_WEBHOOK_SECRET", "test_webhook_secret_123")

    db = SessionCls()
    comp = Company(name="Webhook Co", slug="webhook-co", monthly_quota=70, plan="free")
    db.add(comp)
    db.commit()
    comp_id = comp.id
    db.close()

    body = json.dumps({
        "event": "payment.captured",
        "payload": {"payment": {"entity": {"notes": {"company_id": comp_id}}}},
    }).encode("utf-8")
    sig = hmac.new(b"test_webhook_secret_123", body, hashlib.sha256).hexdigest()

    # Bad signature -> 401
    bad_resp = client.post(
        "/api/v1/billing/webhooks/razorpay",
        content=body,
        headers={"x-razorpay-signature": "bad", "x-razorpay-event-id": "evt_1"},
    )
    assert bad_resp.status_code == 401

    # Valid signature -> upgrades company
    ok_resp = client.post(
        "/api/v1/billing/webhooks/razorpay",
        content=body,
        headers={"x-razorpay-signature": sig, "x-razorpay-event-id": "evt_1"},
    )
    assert ok_resp.status_code == 200
    assert ok_resp.json()["status"] == "processed"

    # Duplicate delivery -> idempotent already_processed
    dup_resp = client.post(
        "/api/v1/billing/webhooks/razorpay",
        content=body,
        headers={"x-razorpay-signature": sig, "x-razorpay-event-id": "evt_1"},
    )
    assert dup_resp.status_code == 200
    assert dup_resp.json()["status"] == "already_processed"

    db = SessionCls()
    upgraded = db.query(Company).filter(Company.id == comp_id).first()
    assert upgraded.plan == "pro"
    assert upgraded.monthly_quota == 2000
    db.close()


def test_sse_stream_guaranteed_terminal_frame(billing_client):
    _, SessionCls = billing_client
    db = SessionCls()
    try:
        comp = Company(name="Stream Co", slug="stream-co", monthly_quota=5, plan_quota=5, plan="free")
        db.add(comp)
        db.flush()
        user = db.query(Profile).first()
        tpl = db.query(AgentTemplate).first()
        agent = Agent(
            company_id=comp.id,
            template_id=tpl.id,
            name="Stream Agent",
            created_by=user.id,
            status="published",
            knowledge_status="ready",
            knowledge_version=1,
        )
        db.add(agent)
        db.commit()

        rt = AgentRuntime(db)

        class _ExplodingProvider:
            def generate_chat_response_stream(self, **_kwargs):
                raise RuntimeError("boom")

        rt.provider = _ExplodingProvider()
        # Non-empty greeting triggers fast-path; use a regular question with no KB -> fallback done frame
        frames = list(rt.execute_chat_stream(comp.id, agent.id, "What is our refund window?", channel="api", request_id="req-test-1"))
        assert any('"type":"done"' in f or '"type":"error"' in f for f in frames)
    finally:
        db.close()


def test_ragentric_chat_html_xss_fixed():
    from pathlib import Path
    repo_root = Path(__file__).resolve().parents[2]
    assert not (repo_root / "frontend/public/ragentric_chat.html").exists()
    for rel in [
        "ragentric_chat.html",
        "backend/app/static/ragentric_chat.html",
    ]:
        html = (repo_root / rel).read_text(encoding="utf-8")
        assert 'onclick="toggleSnippet' not in html
        assert "event.target.closest" not in html
        assert "chip.addEventListener('click'" in html
        assert "preview.textContent = snippetText" in html
        assert "if (!receivedDone && fullText)" in html
