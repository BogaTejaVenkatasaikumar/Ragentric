import json
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.security import create_access_token
from app.main import app
from app.models.entities import AgentTemplate, AuditEvent


TENANT_A = "aaaaaaaa-0000-0000-0000-000000000001"
TENANT_B = "bbbbbbbb-0000-0000-0000-000000000002"


def _jwt(sub: str, email: str, name: str) -> str:
    return create_access_token({
        "sub": sub,
        "email": email,
        "user_metadata": {"full_name": name},
    })


@pytest.fixture(scope="module")
def roi_engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = SessionLocal()
    db.add(AgentTemplate(
        name="Ragentric Support Specialist",
        slug="ragentric-support-specialist",
        category="Customer Support",
        short_description="Grounded support agent",
        detailed_description="Grounded support agent",
        icon="Headphones",
        features=["Grounded"],
        example_use_cases=["Support"],
        required_setup_fields=[],
        required_knowledge_sources=["Docs"],
        default_instructions="Be accurate and concise.",
        default_fallback_message="I couldn't verify that information from our verified company knowledge.",
        allowed_capabilities=["knowledge_search", "human_escalation"],
        runtime_type="support_forge",
        version="1.0.0",
        publication_status="published",
    ))
    db.commit()
    db.close()
    yield engine
    Base.metadata.drop_all(bind=engine)


@pytest.fixture(scope="module")
def roi_client(roi_engine):
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=roi_engine)

    def _override_get_db():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    prev = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _override_get_db
    with TestClient(app) as c:
        yield c
    if prev is not None:
        app.dependency_overrides[get_db] = prev
    else:
        app.dependency_overrides.pop(get_db, None)


def test_knowledge_gaps_roi_csat_and_human_takeover(roi_client: TestClient, roi_engine):
    tok_a = _jwt(TENANT_A, "owner@a.shop", "Alice Shop")
    tok_b = _jwt(TENANT_B, "owner@b.shop", "Bob Shop")

    # 1. Onboard Tenant A & Tenant B
    assert roi_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {tok_a}"}).status_code == 200
    assert roi_client.post(
        "/api/v1/companies",
        json={"name": "Store A", "industry": "E-Commerce & Retail"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    assert roi_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 200
    assert roi_client.post(
        "/api/v1/companies",
        json={"name": "Store B", "industry": "E-Commerce & Retail"},
        headers={"Authorization": f"Bearer {tok_b}"},
    ).status_code == 200

    tpl = roi_client.get("/api/v1/templates").json()[0]
    agent_a = roi_client.post(
        "/api/v1/agents",
        json={"name": "Store A Bot", "template_id": tpl["id"], "configuration": {"escalation_contact": "help@a.shop"}},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    aid = agent_a["id"]
    assert roi_client.post(f"/api/v1/agents/{aid}/publish", headers={"Authorization": f"Bearer {tok_a}"}).status_code == 200

    deps = roi_client.get(f"/api/v1/agents/{aid}/deployments", headers={"Authorization": f"Bearer {tok_a}"}).json()
    widget_dep = next(d for d in deps if d["deployment_type"] == "widget")

    # 2. Start widget session
    sess = roi_client.post(
        "/api/v1/widget/sessions",
        json={"public_agent_id": widget_dep["public_id"], "origin": "https://a.shop"},
    ).json()
    stok = sess["session_token"]

    # 3. Ask two paraphrased unanswered questions -> should cluster into 1 gap with hit_count == 2
    r1 = roi_client.post("/api/v1/widget/messages", json={"session_token": stok, "message": "Do you offer student discounts?"})
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["is_fallback"] is True
    assert d1["offer_handoff"] is False
    assert d1["handoff_reason"] is None
    assert d1["message_id"]

    r2 = roi_client.post("/api/v1/widget/messages", json={"session_token": stok, "message": "student discount offer"})
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["is_fallback"] is True

    gaps = roi_client.get(f"/api/v1/agents/{aid}/knowledge-gaps?status=open", headers={"Authorization": f"Bearer {tok_a}"}).json()
    assert len(gaps) == 1
    assert gaps[0]["hit_count"] == 2
    gap_id = gaps[0]["id"]

    # Tenant B cannot read or convert Tenant A's gaps
    assert roi_client.get(f"/api/v1/agents/{aid}/knowledge-gaps", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 404
    assert roi_client.post(
        f"/api/v1/agents/{aid}/knowledge-gaps/{gap_id}/convert-to-faq",
        json={"answer": "hack"},
        headers={"Authorization": f"Bearer {tok_b}"},
    ).status_code == 404

    # 4. CSAT thumbs down logs a gap & requests handoff; thumbs up recorded cleanly
    fb_down = roi_client.post(
        "/api/v1/widget/feedback",
        json={"session_token": stok, "message_id": d1["message_id"], "rating": -1, "comment": "Need exact discount"},
    )
    assert fb_down.status_code == 200
    assert fb_down.json()["offer_handoff"] is True

    fb_up = roi_client.post(
        "/api/v1/widget/feedback",
        json={"session_token": stok, "message_id": d2["message_id"], "rating": 1},
    )
    assert fb_up.status_code == 200
    assert fb_up.json()["offer_handoff"] is False

    # 5. 1-Click convert knowledge gap to FAQ
    conv_res = roi_client.post(
        f"/api/v1/agents/{aid}/knowledge-gaps/{gap_id}/convert-to-faq",
        json={"answer": "Yes, students receive 15% off with a valid university email."},
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert conv_res.status_code == 200
    assert conv_res.json()["gap_status"] == "resolved_faq"
    assert roi_client.get(f"/api/v1/agents/{aid}/knowledge-gaps?status=open", headers={"Authorization": f"Bearer {tok_a}"}).json() == []

    # 5b. Explicit human request replies warmly without logging a knowledge gap
    hr = roi_client.post(
        "/api/v1/widget/messages",
        json={"session_token": stok, "message": "I am frustrated, let me talk to a real human"},
    )
    assert hr.status_code == 200
    hd = hr.json()
    assert hd["is_fallback"] is False
    assert hd["offer_handoff"] is True
    assert hd["handoff_reason"] == "user_requested"
    assert "connecting you with our team" in hd["message"].lower()
    assert roi_client.get(f"/api/v1/agents/{aid}/knowledge-gaps?status=open", headers={"Authorization": f"Bearer {tok_a}"}).json() == []

    # 6. Track Commerce ROI funnel events
    for ev_payload in [
        {"session_token": stok, "event_type": "product_card_viewed", "product_id": "p1"},
        {"session_token": stok, "event_type": "product_card_viewed", "product_id": "p2"},
        {"session_token": stok, "event_type": "variant_clicked", "product_id": "p1", "variant_id": "uk8"},
        {"session_token": stok, "event_type": "add_to_cart_clicked", "product_id": "p1", "variant_id": "uk8"},
        {"session_token": stok, "event_type": "conversion", "revenue_amount": 3699.0, "currency": "₹"},
    ]:
        assert roi_client.post("/api/v1/widget/events", json=ev_payload).status_code == 200

    # 7. Widget handoff requires email or phone, then captures lead & logs AuditEvent
    assert roi_client.post("/api/v1/widget/handoff", json={"session_token": stok, "name": "Ravi"}).status_code == 400
    ho = roi_client.post(
        "/api/v1/widget/handoff",
        json={
            "session_token": stok,
            "name": "Ravi Kumar",
            "email": "ravi@example.com",
            "phone": "+919876543210",
            "note": "Need bulk team order quote",
            "reason": "user_requested",
        },
    )
    assert ho.status_code == 200
    conv_id = ho.json()["conversation_id"]

    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=roi_engine)
    db = SessionLocal()
    try:
        audit_cnt = db.query(AuditEvent).filter(AuditEvent.action == "handoff_requested").count()
        assert audit_cnt >= 1
    finally:
        db.close()

    leads = roi_client.get(f"/api/v1/agents/{aid}/leads", headers={"Authorization": f"Bearer {tok_a}"}).json()
    assert len(leads) == 1
    assert leads[0]["lead_email"] == "ravi@example.com"

    # 8. Human operator replies -> sets human_takeover=True -> widget polls reply -> AI paused on stream & JSON
    rep = roi_client.post(
        f"/api/v1/agents/{aid}/conversations/{conv_id}/reply",
        json={"content": "Hi Ravi, I'm Priya from sales — happy to help with bulk pricing!"},
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert rep.status_code == 200
    assert rep.json()["status"] == "human"

    poll = roi_client.get(f"/api/v1/widget/messages/poll?session_token={stok}").json()
    assert poll["human_takeover"] is True
    assert len(poll["messages"]) == 1
    assert "Priya" in poll["messages"][0]["content"]

    # Stream while paused skips LLM and emits human_takeover: true
    with roi_client.stream("POST", "/api/v1/widget/messages/stream", json={"session_token": stok, "message": "Are you there?"}) as sresp:
        assert sresp.status_code == 200
        frames = [json.loads(line[6:]) for line in sresp.iter_lines() if line.startswith("data: ")]
    done_frame = next(f for f in frames if f.get("type") == "done")
    assert done_frame["human_takeover"] is True

    # Non-stream while paused also skips LLM
    paused_msg = roi_client.post("/api/v1/widget/messages", json={"session_token": stok, "message": "Sending details"}).json()
    assert paused_msg["human_takeover"] is True

    # Resume AI clears takeover and marks handoff resolved
    resumed = roi_client.post(
        f"/api/v1/agents/{aid}/conversations/{conv_id}/takeover",
        json={"human_takeover": False},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    assert resumed["human_takeover"] is False
    assert resumed["handoff_status"] == "resolved"

    # 9. Verify ROI analytics rollups
    roi = roi_client.get("/api/v1/analytics/roi?days=30", headers={"Authorization": f"Bearer {tok_a}"}).json()
    assert roi["total_replies"] >= 2
    assert roi["fallback_replies"] >= 2
    assert roi["csat_positive"] == 1
    assert roi["csat_negative"] == 1
    assert roi["csat_score"] == 50.0
    assert roi["leads_captured"] == 1
    assert roi["handoff_requests"] == 1
    assert roi["commerce"]["product_card_views"] == 2
    assert roi["commerce"]["variant_clicks"] == 1
    assert roi["commerce"]["add_to_cart_clicks"] == 1
    assert roi["commerce"]["atc_rate"] == 50.0
    assert roi["commerce"]["assisted_orders"] == 1
    assert roi["commerce"]["assisted_revenue"] == 3699.0

    # Tenant B ROI is isolated at 0
    roi_b = roi_client.get("/api/v1/analytics/roi?days=30", headers={"Authorization": f"Bearer {tok_b}"}).json()
    assert roi_b["total_replies"] == 0
    assert roi_b["commerce"]["assisted_revenue"] == 0.0
