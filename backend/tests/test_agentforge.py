import pytest
import io
import json
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.config import settings
from app.core.security import create_access_token
from app.main import app
from app.models.entities import AgentTemplate


def _mint_supabase_jwt(sub: str, email: str, full_name: str) -> str:
    return create_access_token({
        "sub": sub,
        "email": email,
        "user_metadata": {"full_name": full_name},
    })


def _stream_test_message(client: TestClient, agent_id: str, token: str, message: str):
    with client.stream(
        "POST",
        f"/api/v1/agents/{agent_id}/test/stream",
        json={"message": message},
        headers={"Authorization": f"Bearer {token}"},
    ) as resp:
        assert resp.status_code == 200
        events = []
        for line in resp.iter_lines():
            if line and line.startswith("data: "):
                events.append(json.loads(line[len("data: "):]))
    text = "".join(ev["text"] for ev in events if ev.get("type") == "delta")
    return text, events


ALICE_ID = "11111111-1111-1111-1111-111111111111"
BOB_ID = "22222222-2222-2222-2222-222222222222"


# ── Module-scoped fixtures for a shared in-memory SQLite instance ─────────────
@pytest.fixture(scope="module")
def forge_engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = SessionLocal()
    support_forge = AgentTemplate(
        name="SupportForge",
        slug="support-forge",
        category="Customer Support",
        short_description="An AI customer support agent that answers questions using your business's approved knowledge.",
        detailed_description="SupportForge is a ready-made AI customer support assistant.",
        icon="Headphones",
        features=["Grounded answers", "Honest fallback"],
        example_use_cases=["E-commerce store support"],
        required_setup_fields=[],
        required_knowledge_sources=[],
        default_instructions="You are SupportForge. Answer accurately.",
        default_fallback_message="I couldn't verify that information from the available company knowledge.",
        allowed_capabilities=["knowledge_search"],
        runtime_type="support_forge",
        version="1.0.0",
        publication_status="published"
    )
    db.add(support_forge)
    db.commit()
    db.close()
    yield engine
    engine.dispose()


@pytest.fixture(scope="module")
def forge_client(forge_engine):
    """TestClient backed by the module-scoped DB."""
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=forge_engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    yield client
    app.dependency_overrides.pop(get_db, None)


def test_health_check(forge_client):
    resp = forge_client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "healthy"

    # Also verify readiness endpoint
    ready_resp = forge_client.get("/api/readiness")
    assert ready_resp.status_code == 200
    assert ready_resp.json()["status"] == "ready"
    assert ready_resp.json()["database"] == "connected"


def test_auth_and_workspace_onboarding(forge_client):
    token_a = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")
    token_b = _mint_supabase_jwt(BOB_ID, "bob@dentalclinic.com", "Dr Bob")

    # 1. Auto-provision Alice via /auth/me (starts as non-admin)
    me_a = forge_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token_a}"})
    assert me_a.status_code == 200
    assert me_a.json()["user"]["is_platform_admin"] is False

    # 2. Elevate Alice via bootstrap-admin
    reg_resp = forge_client.post(
        "/api/v1/auth/bootstrap-admin",
        json={"bootstrap_key": settings.ADMIN_BOOTSTRAP_KEY},
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert reg_resp.status_code == 200
    me_a_admin = forge_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token_a}"})
    assert me_a_admin.json()["user"]["is_platform_admin"] is True

    # 3. Onboard workspace A
    comp_resp = forge_client.post("/api/v1/companies", json={
        "name": "Acme Coffee Co",
        "industry": "Retail & Food",
        "preferred_language": "English",
        "escalation_contact": "support@acmecoffee.com"
    }, headers={"Authorization": f"Bearer {token_a}"})
    assert comp_resp.status_code == 200
    assert comp_resp.json()["name"] == "Acme Coffee Co"

    # 4. Auto-provision second user (standard user, Workspace B)
    me_b = forge_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token_b}"})
    assert me_b.status_code == 200
    assert me_b.json()["user"]["is_platform_admin"] is False

    # 5. Onboard workspace B
    comp_b = forge_client.post("/api/v1/companies", json={
        "name": "Bright Smile Clinic",
        "industry": "Healthcare",
        "preferred_language": "English",
        "escalation_contact": "reception@brightsmile.com"
    }, headers={"Authorization": f"Bearer {token_b}"})
    assert comp_b.status_code == 200


def test_marketplace_and_admin_publishing(forge_client):
    # 1. Public marketplace listing
    mkt_resp = forge_client.get("/api/v1/templates")
    assert mkt_resp.status_code == 200
    templates = mkt_resp.json()
    assert len(templates) >= 1
    assert any(t["slug"] == "support-forge" for t in templates)

    admin_token = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")

    # 3. Admin creates a new template in draft
    new_template_payload = {
        "name": "Custom Support Pro",
        "slug": "custom-support-pro",
        "category": "Customer Support",
        "short_description": "Enterprise customer support tier.",
        "detailed_description": "Customized support workflow.",
        "icon": "Headphones",
        "features": ["SLA alerts"],
        "example_use_cases": ["B2B SaaS"],
        "required_setup_fields": [],
        "required_knowledge_sources": [],
        "default_instructions": "Custom prompt.",
        "default_fallback_message": "Please consult support.",
        "allowed_capabilities": ["knowledge_search"],
        "runtime_type": "support_forge",
        "version": "1.0.0",
        "publication_status": "draft"
    }
    create_tpl = forge_client.post("/api/v1/admin/templates", json=new_template_payload, headers={"Authorization": f"Bearer {admin_token}"})
    assert create_tpl.status_code == 200
    tpl_id = create_tpl.json()["id"]

    # 4. Draft should NOT appear on public marketplace
    mkt_check = forge_client.get("/api/v1/templates")
    assert not any(t["slug"] == "custom-support-pro" for t in mkt_check.json())

    # 5. Publish the template via admin API
    pub_resp = forge_client.post(f"/api/v1/admin/templates/{tpl_id}/publish", headers={"Authorization": f"Bearer {admin_token}"})
    assert pub_resp.status_code == 200

    # 6. Now it automatically appears on public marketplace without frontend changes!
    mkt_check2 = forge_client.get("/api/v1/templates")
    assert any(t["slug"] == "custom-support-pro" for t in mkt_check2.json())

    # 7. Non-admin (Bob) cannot create/publish templates
    bob_token = _mint_supabase_jwt(BOB_ID, "bob@dentalclinic.com", "Dr Bob")
    forbidden_resp = forge_client.post("/api/v1/admin/templates", json=new_template_payload, headers={"Authorization": f"Bearer {bob_token}"})
    assert forbidden_resp.status_code == 403


def test_supportforge_agent_lifecycle_and_knowledge(forge_client):
    token_a = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")

    # Get SupportForge template ID
    mkt = forge_client.get("/api/v1/templates").json()
    sf_template = next(t for t in mkt if t["slug"] == "support-forge")

    # 1. Create SupportForge Agent
    agent_resp = forge_client.post("/api/v1/agents", json={
        "template_id": sf_template["id"],
        "name": "Acme Coffee Assistant",
        "configuration": {
            "business_hours": "Mon-Sun 7am - 8pm",
            "escalation_contact": "hello@acmecoffee.com"
        }
    }, headers={"Authorization": f"Bearer {token_a}"})
    assert agent_resp.status_code == 200
    agent_a_id = agent_resp.json()["id"]
    assert agent_resp.json()["status"] == "draft"

    # 2. Add an FAQ
    faq_resp = forge_client.post(f"/api/v1/agents/{agent_a_id}/faqs", json={
        "question": "What are your popular coffee roasts?",
        "answer": "Our most popular roasts are the Sunrise Ethiopian Light Roast ($18/bag) and the Dark Velvet Sumatran Blend ($19/bag)."
    }, headers={"Authorization": f"Bearer {token_a}"})
    assert faq_resp.status_code == 200

    # 3. Upload a text knowledge document
    doc_content = b"Acme Coffee Co return policy:\nWe accept unopened bags of coffee returned within 14 days of purchase for a full refund or exchange. Brew equipment has a 30-day warranty."
    file_payload = {
        "file": ("return_policy.txt", io.BytesIO(doc_content), "text/plain")
    }
    doc_resp = forge_client.post(f"/api/v1/agents/{agent_a_id}/documents", files=file_payload, headers={"Authorization": f"Bearer {token_a}"})
    assert doc_resp.status_code == 200
    assert doc_resp.json()["processing_status"] == "ready"

    # 4. Test Playground chat — Known question (FAQ match) via SSE stream
    ans1, _ = _stream_test_message(forge_client, agent_a_id, token_a, "Do you have any Ethiopian coffee?")
    assert "Sunrise Ethiopian Light Roast" in ans1

    # 5. Test Playground chat — Document match (Return policy) via SSE stream
    ans2, _ = _stream_test_message(forge_client, agent_a_id, token_a, "What is your return policy for coffee?")
    assert "14 days" in ans2

    # 6. Test Playground chat — Unknown question (honest fallback) via SSE stream
    ans3, _ = _stream_test_message(forge_client, agent_a_id, token_a, "Do you sell rocket fuel to Mars?")
    assert "I couldn't verify that information" in ans3
    assert "hello@acmecoffee.com" in ans3

    # 7. Publish the agent
    pub_resp = forge_client.post(f"/api/v1/agents/{agent_a_id}/publish", headers={"Authorization": f"Bearer {token_a}"})
    assert pub_resp.status_code == 200
    assert pub_resp.json()["status"] == "published"

    # 8. Check Usage tracking (wait briefly for background SSE persist or verify messages exist)
    usage_resp = forge_client.get("/api/v1/usage", headers={"Authorization": f"Bearer {token_a}"})
    assert usage_resp.status_code == 200


def test_stream_greeting_thanks_returns_polite_reply(forge_client):
    token_a = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")
    agents_a = forge_client.get("/api/v1/agents", headers={"Authorization": f"Bearer {token_a}"}).json()
    agent_a_id = agents_a[0]["id"]

    text, events = _stream_test_message(forge_client, agent_a_id, token_a, "thanks")
    done_ev = next((ev for ev in events if ev.get("type") == "done"), None)
    assert "You're welcome" in text
    assert "couldn't verify" not in text.lower()
    assert done_ev is not None
    assert done_ev.get("tier") == "tier1_greeting"


def test_knowledge_version_invalidates_cached_answer(forge_client):
    token_a = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")
    agent_a_id = forge_client.get("/api/v1/agents", headers={"Authorization": f"Bearer {token_a}"}).json()[0]["id"]

    # Seed FAQ 1 and ask about shipping cutoff
    faq1 = forge_client.post(f"/api/v1/agents/{agent_a_id}/faqs", json={
        "question": "What is the shipping cutoff time?",
        "answer": "Orders placed before 2:00 PM EST ship the same day."
    }, headers={"Authorization": f"Bearer {token_a}"})
    assert faq1.status_code == 200
    faq1_id = faq1.json()["id"]

    ans_v1, _ = _stream_test_message(forge_client, agent_a_id, token_a, "What is the shipping cutoff time?")
    assert "2:00 PM EST" in ans_v1

    # Delete FAQ 1 and add updated FAQ 2 -> knowledge_version increments and bypasses v1 cache
    del_faq = forge_client.delete(f"/api/v1/agents/{agent_a_id}/faqs/{faq1_id}", headers={"Authorization": f"Bearer {token_a}"})
    assert del_faq.status_code == 200
    faq2 = forge_client.post(f"/api/v1/agents/{agent_a_id}/faqs", json={
        "question": "What is the shipping cutoff time?",
        "answer": "Orders placed before 4:30 PM EST ship the same day."
    }, headers={"Authorization": f"Bearer {token_a}"})
    assert faq2.status_code == 200

    ans_v2, _ = _stream_test_message(forge_client, agent_a_id, token_a, "What is the shipping cutoff time?")
    assert "4:30 PM EST" in ans_v2


def test_strict_tenant_isolation(forge_client):
    token_a = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")
    token_b = _mint_supabase_jwt(BOB_ID, "bob@dentalclinic.com", "Dr Bob")

    # Get Alice's agent
    agents_a = forge_client.get("/api/v1/agents", headers={"Authorization": f"Bearer {token_a}"}).json()
    assert len(agents_a) > 0
    agent_a_id = agents_a[0]["id"]

    # Bob tries to access Alice's agent details
    bob_agent_access = forge_client.get(f"/api/v1/agents/{agent_a_id}", headers={"Authorization": f"Bearer {token_b}"})
    assert bob_agent_access.status_code == 404

    # Bob tries to list Alice's documents
    bob_docs_access = forge_client.get(f"/api/v1/agents/{agent_a_id}/documents", headers={"Authorization": f"Bearer {token_b}"})
    assert bob_docs_access.status_code == 404

    # Bob tries to chat with Alice's agent via test playground
    bob_chat_access = forge_client.post(f"/api/v1/agents/{agent_a_id}/test/stream", json={"message": "Hack attempt"}, headers={"Authorization": f"Bearer {token_b}"})
    assert bob_chat_access.status_code == 404


def test_widget_and_api_key_deployment(forge_client):
    token_a = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")
    agent_a_id = forge_client.get("/api/v1/agents", headers={"Authorization": f"Bearer {token_a}"}).json()[0]["id"]

    # Ensure agent is published
    pub_res = forge_client.post(f"/api/v1/agents/{agent_a_id}/publish", headers={"Authorization": f"Bearer {token_a}"})
    assert pub_res.status_code == 200
    assert pub_res.json()["status"] == "published"

    # 1. Create API Deployment Key
    key_resp = forge_client.post("/api/v1/credentials", json={
        "name": "Production Webhook Key",
        "agent_id": agent_a_id
    }, headers={"Authorization": f"Bearer {token_a}"})
    assert key_resp.status_code == 200
    raw_key = key_resp.json()["raw_key"]
    cred_id = key_resp.json()["id"]

    # Call API chat using X-API-Key
    api_chat_resp = forge_client.post(
        f"/api/v1/agents/{agent_a_id}/chat",
        headers={"X-API-Key": raw_key},
        json={"message": "Do you accept returns on unopened coffee?"}
    )
    assert api_chat_resp.status_code == 200
    assert "14 days" in api_chat_resp.json()["message"]

    # Revoke API key
    del_resp = forge_client.delete(f"/api/v1/credentials/{cred_id}", headers={"Authorization": f"Bearer {token_a}"})
    assert del_resp.status_code == 200

    # Subsequent request with revoked key must fail
    revoked_chat_resp = forge_client.post(
        f"/api/v1/agents/{agent_a_id}/chat",
        headers={"X-API-Key": raw_key},
        json={"message": "Hello"}
    )
    assert revoked_chat_resp.status_code == 401

    # 2. Create Widget Deployment
    wgt_deploy = forge_client.post(
        f"/api/v1/agents/{agent_a_id}/deployments",
        json={"deployment_type": "widget", "allowed_domains": ["*"]},
        headers={"Authorization": f"Bearer {token_a}"}
    )
    assert wgt_deploy.status_code == 200
    public_id = wgt_deploy.json()["public_id"]

    # Widget initializes session
    session_init = forge_client.post("/api/v1/widget/sessions", json={
        "public_agent_id": public_id
    })
    assert session_init.status_code == 200
    session_token = session_init.json()["session_token"]

    # Widget sends customer message (JSON and SSE streaming)
    widget_msg = forge_client.post("/api/v1/widget/messages", json={
        "message": "What coffee roasts do you offer?",
        "session_token": session_token
    })
    assert widget_msg.status_code == 200
    assert "Sunrise Ethiopian Light Roast" in widget_msg.json()["message"]

    with forge_client.stream(
        "POST",
        "/api/v1/widget/messages/stream",
        json={"message": "What coffee roasts do you offer?", "session_token": session_token},
    ) as stream_resp:
        assert stream_resp.status_code == 200
        stream_events = [
            json.loads(line[6:])
            for line in stream_resp.iter_lines()
            if line and line.startswith("data: ")
        ]
    stream_text = "".join(ev.get("text", "") for ev in stream_events if ev.get("type") == "delta")
    assert "Sunrise Ethiopian Light Roast" in stream_text
    assert any(ev.get("type") == "done" for ev in stream_events)

    # Verify widget.js uses Shadow DOM isolation and the streaming endpoint
    wgt_js = forge_client.get("/widget.js")
    assert wgt_js.status_code == 200
    assert "attachShadow" in wgt_js.text
    assert "/api/v1/widget/messages/stream" in wgt_js.text


def test_security_cache_isolation_and_conversations_and_prompt_fields(forge_client):
    token_a = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")
    token_b = _mint_supabase_jwt(BOB_ID, "bob@dentalclinic.com", "Dr Bob")

    agents_a = forge_client.get("/api/v1/agents", headers={"Authorization": f"Bearer {token_a}"}).json()
    agent_a_id = agents_a[0]["id"]

    # Warm Alice's per-agent & knowledge-check caches, then verify Bob cannot read them
    assert forge_client.get(f"/api/v1/agents/{agent_a_id}", headers={"Authorization": f"Bearer {token_a}"}).status_code == 200
    assert forge_client.get(f"/api/v1/agents/{agent_a_id}/knowledge-check", headers={"Authorization": f"Bearer {token_a}"}).status_code == 200
    assert forge_client.get(f"/api/v1/agents/{agent_a_id}", headers={"Authorization": f"Bearer {token_b}"}).status_code == 404
    assert forge_client.get(f"/api/v1/agents/{agent_a_id}/knowledge-check", headers={"Authorization": f"Bearer {token_b}"}).status_code == 404

    # Update wizard/workspace prompt keys and verify compiled prompt includes them
    patch_resp = forge_client.patch(
        f"/api/v1/agents/{agent_a_id}",
        json={
            "configuration": {
                "tone_of_voice": "Warm and concise",
                "operating_hours": "Tue-Sat 8am - 7pm",
                "operating_policies": "Never quote wholesale discounts without approval.",
                "preferred_language": "French",
            }
        },
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert patch_resp.status_code == 200
    kb_check = forge_client.get(
        f"/api/v1/agents/{agent_a_id}/knowledge-check",
        headers={"Authorization": f"Bearer {token_a}"},
    ).json()
    compiled = kb_check["compiled_prompt"]
    assert "Warm and concise" in compiled
    assert "Tue-Sat 8am - 7pm" in compiled
    assert "Never quote wholesale discounts without approval." in compiled
    assert "French" in compiled

    # Verify Conversations list and transcript endpoints work and enforce tenant isolation
    convs_resp = forge_client.get(
        f"/api/v1/agents/{agent_a_id}/conversations",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert convs_resp.status_code == 200
    convs = convs_resp.json()
    assert len(convs) >= 1
    conv_id = convs[0]["id"]

    detail_resp = forge_client.get(
        f"/api/v1/agents/{agent_a_id}/conversations/{conv_id}",
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert detail_resp.status_code == 200
    assert len(detail_resp.json()["messages"]) >= 2
    assert forge_client.get(
        f"/api/v1/agents/{agent_a_id}/conversations",
        headers={"Authorization": f"Bearer {token_b}"},
    ).status_code == 404

    # Verify Widget domain spoofing protection and deployment revocation enforcement
    spoof_res = forge_client.post(
        f"/api/v1/agents/{agent_a_id}/deployments",
        json={"deployment_type": "widget", "allowed_domains": ["example.com"]},
        headers={"Authorization": f"Bearer {token_a}"},
    )
    assert spoof_res.status_code == 200
    dep_id = spoof_res.json()["id"]
    pub_id = spoof_res.json()["public_id"]

    assert forge_client.get(
        f"/api/v1/widget/config/{pub_id}",
        headers={"Origin": "https://evil-example.com"},
    ).status_code == 403

    wgt_sess = forge_client.post(
        "/api/v1/widget/sessions",
        json={"public_agent_id": pub_id, "origin": "https://app.example.com"},
    )
    assert wgt_sess.status_code == 200
    wgt_token = wgt_sess.json()["session_token"]

    # Revoking the widget deployment must block existing session tokens too
    assert forge_client.post(
        f"/api/v1/deployments/{dep_id}/revoke",
        headers={"Authorization": f"Bearer {token_a}"},
    ).status_code == 200
    assert forge_client.post(
        "/api/v1/widget/messages",
        json={"message": "Still working?", "session_token": wgt_token},
    ).status_code == 403
    assert forge_client.post(
        "/api/v1/widget/messages/stream",
        json={"message": "Still streaming?", "session_token": wgt_token},
    ).status_code == 403


def test_delete_all_agents_workspace_scoped(forge_client):
    token_a = _mint_supabase_jwt(ALICE_ID, "owner@company-a.com", "Alice Founder")
    token_b = _mint_supabase_jwt(BOB_ID, "bob@dentalclinic.com", "Dr Bob")

    templates = forge_client.get("/api/v1/templates").json()
    tpl_id = templates[0]["id"]

    # Create 2 agents under Bob's workspace
    b1 = forge_client.post(
        "/api/v1/agents",
        json={"name": "Bob Bot 1", "template_id": tpl_id},
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert b1.status_code == 200
    bob_agent_1_id = b1.json()["id"]
    assert forge_client.post(
        "/api/v1/agents",
        json={"name": "Bob Bot 2", "template_id": tpl_id},
        headers={"Authorization": f"Bearer {token_b}"},
    ).status_code == 200

    # Attach CatalogIntegration + WhatsAppIntegration + Product + Document/Chunk + Conversation/Message
    from app.models.entities import (
        CatalogIntegration, Conversation, Document, DocumentChunk,
        Message, Product, ProductVariant, WhatsAppIntegration,
    )
    assert forge_client.get(
        f"/api/v1/agents/{bob_agent_1_id}/catalog/integration",
        headers={"Authorization": f"Bearer {token_b}"},
    ).status_code == 200
    assert forge_client.post(
        f"/api/v1/agents/{bob_agent_1_id}/catalog/products",
        json={
            "sku": "BOB-SHOE-1",
            "title": "Bob Sneaker",
            "price": 1999,
            "variants": [{"id": "bob-v1", "label": "UK 8", "price": 1999, "in_stock": True}],
        },
        headers={"Authorization": f"Bearer {token_b}"},
    ).status_code == 200
    db_gen = forge_client.app.dependency_overrides[get_db]()
    db = next(db_gen)
    try:
        bob_integration = db.query(CatalogIntegration).filter(CatalogIntegration.agent_id == bob_agent_1_id).first()
        assert bob_integration is not None
        cid = bob_integration.company_id
        doc = Document(
            company_id=cid,
            agent_id=bob_agent_1_id,
            filename="policy.txt",
            content_type="text/plain",
            size_bytes=128,
            processing_status="ready",
        )
        db.add(doc)
        db.flush()
        db.add(DocumentChunk(
            company_id=cid,
            agent_id=bob_agent_1_id,
            document_id=doc.id,
            content="Refunds within 30 days.",
        ))
        conv = Conversation(company_id=cid, agent_id=bob_agent_1_id, session_id="sess-bob-del")
        db.add(conv)
        db.flush()
        conv_id = conv.id
        db.add(Message(conversation_id=conv_id, role="user", content="Hi"))
        db.add(WhatsAppIntegration(
            company_id=cid,
            agent_id=bob_agent_1_id,
            phone_number_id="1234567890",
            access_token="enc_dummy",
            verify_token="vt_dummy",
        ))
        db.commit()
    finally:
        db.close()

    alice_before = forge_client.get("/api/v1/agents", headers={"Authorization": f"Bearer {token_a}"}).json()
    assert len(alice_before) >= 1

    # Bob deletes all agents in his workspace
    del_res = forge_client.delete("/api/v1/agents", headers={"Authorization": f"Bearer {token_b}"})
    assert del_res.status_code == 200
    assert del_res.json()["deleted_count"] == 2

    # Confirm child rows cascaded cleanly for bob_agent_1_id
    db_gen = forge_client.app.dependency_overrides[get_db]()
    db = next(db_gen)
    try:
        assert db.query(CatalogIntegration).filter(CatalogIntegration.agent_id == bob_agent_1_id).count() == 0
        assert db.query(WhatsAppIntegration).filter(WhatsAppIntegration.agent_id == bob_agent_1_id).count() == 0
        assert db.query(Product).filter(Product.agent_id == bob_agent_1_id).count() == 0
        assert db.query(ProductVariant).filter(ProductVariant.agent_id == bob_agent_1_id).count() == 0
        assert db.query(Document).filter(Document.agent_id == bob_agent_1_id).count() == 0
        assert db.query(DocumentChunk).filter(DocumentChunk.agent_id == bob_agent_1_id).count() == 0
        assert db.query(Conversation).filter(Conversation.agent_id == bob_agent_1_id).count() == 0
        assert db.query(Message).filter(Message.conversation_id == conv_id).count() == 0
    finally:
        db.close()

    # Bob now has 0 agents; Alice's workspace is untouched
    bob_after = forge_client.get("/api/v1/agents", headers={"Authorization": f"Bearer {token_b}"}).json()
    assert bob_after == []
    alice_after = forge_client.get("/api/v1/agents", headers={"Authorization": f"Bearer {token_a}"}).json()
    assert len(alice_after) == len(alice_before)

    # Deleting again when empty returns 0 cleanly
    del_empty = forge_client.delete("/api/v1/agents", headers={"Authorization": f"Bearer {token_b}"})
    assert del_empty.status_code == 200
    assert del_empty.json()["deleted_count"] == 0
