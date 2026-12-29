import base64
import hashlib
import hmac
import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api import instagram as ig_api
from app.core.config import settings
from app.core.database import Base, get_db
from app.core.dependencies import get_current_company, get_current_user
from app.core.security import decrypt_secret, encrypt_secret
from app.main import app
from app.models.entities import Agent, AgentTemplate, Company, InstagramIntegration, Profile


@pytest.fixture()
def isolated_db():
    """Run every Instagram integration test against a fast, isolated in-memory SQLite DB."""
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    def _override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_get_db
    try:
        with patch("app.core.database.SessionLocal", TestingSessionLocal):
            yield TestingSessionLocal
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(get_current_company, None)
        app.dependency_overrides.pop(get_current_user, None)
        Base.metadata.drop_all(bind=engine)
        engine.dispose()


def _seed_agent(session_factory, plan: str = "pro"):
    db = session_factory()
    try:
        uid = f"ig-user-{uuid.uuid4().hex[:8]}"
        user = Profile(id=uid, email=f"{uid}@example.com", full_name="IG Owner", password_hash="test_hash")
        comp = Company(id=f"ig-comp-{uuid.uuid4().hex[:8]}", name="IG Store", slug=f"ig-{uuid.uuid4().hex[:8]}", plan=plan)
        tpl = db.query(AgentTemplate).first()
        if not tpl:
            tpl = AgentTemplate(
                id=f"ig-tpl-{uuid.uuid4().hex[:8]}",
                name="IG Template",
                slug=f"ig-tpl-{uuid.uuid4().hex[:8]}",
                category="Support",
                short_description="Test",
                detailed_description="Test",
                default_instructions="Be helpful.",
                default_fallback_message="Sorry, unsure.",
                publication_status="published",
            )
            db.add(tpl)
            db.flush()
        agent = Agent(
            id=str(uuid.uuid4()),
            company_id=comp.id,
            template_id=tpl.id,
            template_version="1.0.0",
            name="IG Bot",
            configuration={},
            status="published",
            created_by=user.id,
        )
        db.add_all([user, comp, agent])
        db.commit()
        return comp.id, agent.id
    finally:
        db.close()


def _sign(body: bytes, secret: str) -> str:
    return "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


def test_instagram_webhook_verify_handshake():
    client = TestClient(app)
    with patch.object(settings, "INSTAGRAM_WEBHOOK_VERIFY_TOKEN", "verify_xyz"):
        ok = client.get(
            "/api/v1/integrations/instagram/webhook",
            params={"hub.mode": "subscribe", "hub.verify_token": "verify_xyz", "hub.challenge": "555123"},
        )
        assert ok.status_code == 200
        assert ok.text == "555123"

        bad = client.get(
            "/api/v1/integrations/instagram/webhook",
            params={"hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "555123"},
        )
        assert bad.status_code == 403


def test_instagram_oauth_plan_gate_and_url(isolated_db):
    free_comp_id, free_agent_id = _seed_agent(isolated_db, plan="free")
    pro_comp_id, pro_agent_id = _seed_agent(isolated_db, plan="pro")

    def _override_for(cid: str):
        def _dep():
            db = isolated_db()
            try:
                return db.query(Company).filter(Company.id == cid).first()
            finally:
                db.close()
        return _dep

    def _user_override(is_admin: bool):
        def _dep():
            return Profile(id="u1", email="u@example.com", full_name="U", password_hash="x", is_platform_admin=is_admin)
        return _dep

    client = TestClient(app)
    app.dependency_overrides[get_current_company] = _override_for(free_comp_id)
    app.dependency_overrides[get_current_user] = _user_override(False)
    free_resp = client.get(f"/api/v1/integrations/instagram/{free_agent_id}/oauth-url")
    assert free_resp.status_code == 403

    app.dependency_overrides[get_current_company] = _override_for(pro_comp_id)

    # Non-admin does not see internal env-var names or server URLs when unconfigured
    with (
        patch.object(settings, "META_APP_ID", ""),
        patch.object(settings, "META_APP_SECRET", ""),
        patch.object(settings, "INSTAGRAM_LOGIN_CONFIG_ID", ""),
    ):
        user_unconf = client.get(f"/api/v1/integrations/instagram/{pro_agent_id}/oauth-url")
        assert user_unconf.status_code == 200
        u_data = user_unconf.json()
        assert u_data["configured"] is False
        assert u_data["redirect_uri"] is None
        assert u_data["webhook_url"] is None
        assert "META_APP_SECRET" not in u_data["message"]

        app.dependency_overrides[get_current_user] = _user_override(True)
        admin_unconf = client.get(f"/api/v1/integrations/instagram/{pro_agent_id}/oauth-url")
        assert admin_unconf.status_code == 200
        a_data = admin_unconf.json()
        assert a_data["redirect_uri"] is not None
        assert "META_APP_SECRET" in a_data["message"]

    with (
        patch.object(settings, "META_APP_ID", "3667773400062562"),
        patch.object(settings, "META_APP_SECRET", "test_secret_123"),
        patch.object(settings, "INSTAGRAM_LOGIN_CONFIG_ID", "29789887720623438"),
    ):
        pro_resp = client.get(f"/api/v1/integrations/instagram/{pro_agent_id}/oauth-url")
        assert pro_resp.status_code == 200
        data = pro_resp.json()
        assert data["configured"] is True
        assert "config_id=29789887720623438" in data["auth_url"]
        assert "client_id=3667773400062562" in data["auth_url"]
        assert "override_default_response_type=true" in data["auth_url"]
        assert "display=popup" not in data["auth_url"]


def test_instagram_callback_rejects_bad_state():
    client = TestClient(app)
    resp = client.get(
        "/api/v1/integrations/instagram/callback",
        params={"code": "abc", "state": "forged-state"},
        follow_redirects=False,
    )
    assert resp.status_code in (302, 307)
    assert "ig=error" in resp.headers["location"]
    assert "invalid_state" in resp.headers["location"]


def test_instagram_webhook_signature_echo_dedup_and_reply(isolated_db):
    comp_id, agent_id = _seed_agent(isolated_db, plan="pro")
    ig_uid = f"1784{uuid.uuid4().hex[:10]}"

    db = isolated_db()
    try:
        integ = InstagramIntegration(
            company_id=comp_id,
            agent_id=agent_id,
            ig_user_id=ig_uid,
            ig_username="testshop",
            access_token=encrypt_secret("EAA_FAKE_TEST_TOKEN"),
            status="active",
        )
        db.add(integ)
        db.commit()
        integ_id = integ.id
    finally:
        db.close()

    secret = "ig_hmac_test_secret"
    client = TestClient(app)

    def _post_payload(payload_dict: dict, sig: str | None = None):
        raw = json.dumps(payload_dict).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if sig is not None:
            headers["X-Hub-Signature-256"] = sig
        return client.post("/api/v1/integrations/instagram/webhook", content=raw, headers=headers)

    incoming = {
        "object": "instagram",
        "entry": [
            {
                "id": ig_uid,
                "messaging": [
                    {
                        "sender": {"id": "sender_99"},
                        "recipient": {"id": ig_uid},
                        "message": {"mid": f"mid_{uuid.uuid4().hex}", "text": "Hi"},
                    }
                ],
            }
        ],
    }

    echo_payload = {
        "object": "instagram",
        "entry": [
            {
                "id": ig_uid,
                "messaging": [
                    {
                        "sender": {"id": ig_uid},
                        "recipient": {"id": "sender_99"},
                        "message": {"mid": f"mid_echo_{uuid.uuid4().hex}", "text": "Bot echo", "is_echo": True},
                    }
                ],
            }
        ],
    }

    def _sync_submit(fn, *args, **kwargs):
        fn(*args, **kwargs)
        return MagicMock()

    mock_runtime = MagicMock()
    mock_runtime.execute_chat.return_value = {"message": "**Hello!** How can I help?"}

    with (
        patch.object(settings, "META_APP_SECRET", secret),
        patch.object(ig_api._IG_EXECUTOR, "submit", side_effect=_sync_submit),
        patch("app.api.instagram.AgentRuntime", return_value=mock_runtime),
        patch("app.api.instagram._send_instagram_message", return_value=(True, None)) as mock_send,
    ):
        # Bad signature blocked
        bad_sig = _post_payload(incoming, sig="sha256=deadbeef")
        assert bad_sig.status_code == 403
        assert mock_runtime.execute_chat.call_count == 0

        # Valid incoming DM triggers runtime & reply once
        raw_inc = json.dumps(incoming).encode("utf-8")
        r1 = _post_payload(incoming, sig=_sign(raw_inc, secret))
        assert r1.status_code == 200
        assert mock_runtime.execute_chat.call_count == 1
        assert mock_send.call_count == 1
        assert mock_send.call_args.kwargs["recipient_id"] == "sender_99"
        assert mock_send.call_args.kwargs["text"] == "**Hello!** How can I help?"

        # Retry with identical mid is deduplicated
        r2 = _post_payload(incoming, sig=_sign(raw_inc, secret))
        assert r2.status_code == 200
        assert mock_runtime.execute_chat.call_count == 1

        # Distinct long Meta-style mids sharing an identical 100+ char prefix must NOT collide
        shared_prefix = (
            "aWdfZAG1faXRlbToxOklHTWVzc2FnZAUlEOjE3ODQxNDYxNTg3OTQyNjA3OjM0MDI4MjM2Njg0MTcxMDMwMTI0ND"
            "M1ODc4MjY2MzcwMTA5ODk"
        )
        msg_long_1 = {
            "object": "instagram",
            "entry": [{
                "id": ig_uid,
                "messaging": [{
                    "sender": {"id": "sender_99"},
                    "recipient": {"id": ig_uid},
                    "message": {"mid": f"{shared_prefix}AAAA_1111", "text": "What are hypermax?"},
                }],
            }],
        }
        msg_long_2 = {
            "object": "instagram",
            "entry": [{
                "id": ig_uid,
                "messaging": [{
                    "sender": {"id": "sender_99"},
                    "recipient": {"id": ig_uid},
                    "message": {"mid": f"{shared_prefix}BBBB_2222", "text": "What is sft?"},
                }],
            }],
        }
        raw_l1 = json.dumps(msg_long_1).encode("utf-8")
        raw_l2 = json.dumps(msg_long_2).encode("utf-8")
        assert _post_payload(msg_long_1, sig=_sign(raw_l1, secret)).status_code == 200
        assert _post_payload(msg_long_2, sig=_sign(raw_l2, secret)).status_code == 200
        assert mock_runtime.execute_chat.call_count == 3
        # Exact retry of msg_long_2 is still deduplicated
        assert _post_payload(msg_long_2, sig=_sign(raw_l2, secret)).status_code == 200
        assert mock_runtime.execute_chat.call_count == 3

        # Echo event is ignored
        raw_echo = json.dumps(echo_payload).encode("utf-8")
        r3 = _post_payload(echo_payload, sig=_sign(raw_echo, secret))
        assert r3.status_code == 200
        assert mock_runtime.execute_chat.call_count == 3

    # Verify stats persisted
    db = isolated_db()
    try:
        refreshed = db.query(InstagramIntegration).filter(InstagramIntegration.id == integ_id).first()
        assert refreshed.messages_received == 3
        assert refreshed.messages_sent == 3
    finally:
        db.close()

    # Format check strips markdown
    assert ig_api._format_for_instagram("### Hi\n**Bold** [Site](https://example.com)") == "Hi\nBold Site (https://example.com)"


def _make_signed_request(payload: dict, secret: str) -> str:
    body = base64.urlsafe_b64encode(json.dumps(payload).encode("utf-8")).rstrip(b"=").decode("ascii")
    sig = hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest()
    enc_sig = base64.urlsafe_b64encode(sig).rstrip(b"=").decode("ascii")
    return f"{enc_sig}.{body}"


def test_instagram_data_deletion_and_deauthorize_callbacks(isolated_db):
    comp_id, agent_id = _seed_agent(isolated_db, plan="pro")
    ig_uid = f"1784{uuid.uuid4().hex[:10]}"
    secret = "meta_compliance_secret"

    db = isolated_db()
    try:
        db.add(
            InstagramIntegration(
                company_id=comp_id,
                agent_id=agent_id,
                ig_user_id=ig_uid,
                access_token=encrypt_secret("EAA_SECRET_TOK"),
                status="active",
            )
        )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    valid_sr = _make_signed_request({"algorithm": "HMAC-SHA256", "user_id": ig_uid}, secret)
    bad_sr = _make_signed_request({"algorithm": "HMAC-SHA256", "user_id": ig_uid}, "wrong_secret")

    with (
        patch.object(settings, "META_APP_SECRET", secret),
        patch.object(settings, "FRONTEND_URL", "https://app.ragentric.com"),
    ):
        assert client.post("/api/v1/integrations/instagram/deauthorize", data={"signed_request": bad_sr}).status_code == 403
        deauth = client.post("/api/v1/integrations/instagram/deauthorize", data={"signed_request": valid_sr})
        assert deauth.status_code == 200
        assert deauth.json()["updated"] == 1

        db = isolated_db()
        try:
            row = db.query(InstagramIntegration).filter(InstagramIntegration.ig_user_id == ig_uid).first()
            assert row is not None
            assert row.status == "expired"
            assert row.access_token is None
        finally:
            db.close()

        assert client.post("/api/v1/integrations/instagram/data-deletion", data={"signed_request": bad_sr}).status_code == 403
        del_resp = client.post("/api/v1/integrations/instagram/data-deletion", data={"signed_request": valid_sr})
        assert del_resp.status_code == 200
        body = del_resp.json()
        assert body["confirmation_code"].startswith("rg_del_")
        assert body["url"] == f"https://app.ragentric.com/data-deletion?code={body['confirmation_code']}"

        db = isolated_db()
        try:
            assert db.query(InstagramIntegration).filter(InstagramIntegration.ig_user_id == ig_uid).first() is None
        finally:
            db.close()


def test_instagram_token_refresh_and_expiry(isolated_db):
    comp1, agent1 = _seed_agent(isolated_db, plan="pro")
    comp2, agent2 = _seed_agent(isolated_db, plan="pro")
    now = datetime.now(timezone.utc)

    db = isolated_db()
    try:
        db.add(
            InstagramIntegration(
                company_id=comp1,
                agent_id=agent1,
                ig_user_id="1784_refresh_ok",
                access_token=encrypt_secret("OLD_TOKEN"),
                token_expires_at=now + timedelta(days=2),
                status="active",
            )
        )
        db.add(
            InstagramIntegration(
                company_id=comp2,
                agent_id=agent2,
                ig_user_id="1784_refresh_expired",
                access_token=encrypt_secret("DEAD_TOKEN"),
                token_expires_at=now - timedelta(days=1),
                status="active",
            )
        )
        db.commit()

        def _fake_get(url, params=None):
            mock_r = MagicMock()
            mock_r.headers = {"content-type": "application/json"}
            if params.get("fb_exchange_token") == "OLD_TOKEN":
                mock_r.status_code = 200
                mock_r.json.return_value = {"access_token": "NEW_LONG_TOKEN", "expires_in": 5184000}
            else:
                mock_r.status_code = 400
                mock_r.json.return_value = {"error": {"message": "Token expired"}}
            return mock_r

        mock_client = MagicMock()
        mock_client.__enter__.return_value = mock_client
        mock_client.get.side_effect = _fake_get

        with (
            patch.object(settings, "META_APP_ID", "123"),
            patch.object(settings, "META_APP_SECRET", "sec"),
            patch("app.api.instagram.httpx.Client", return_value=mock_client),
        ):
            changed = ig_api.refresh_expiring_instagram_tokens(db)
            assert changed == 2

        ok_row = db.query(InstagramIntegration).filter(InstagramIntegration.ig_user_id == "1784_refresh_ok").first()
        dead_row = db.query(InstagramIntegration).filter(InstagramIntegration.ig_user_id == "1784_refresh_expired").first()
        assert decrypt_secret(ok_row.access_token) == "NEW_LONG_TOKEN"
        assert ok_row.status == "active"
        assert dead_row.status == "expired"
    finally:
        db.close()


def _mock_json_response(status_code: int, body: dict) -> MagicMock:
    r = MagicMock()
    r.status_code = status_code
    r.json.return_value = body
    r.text = json.dumps(body)
    return r


def test_discover_instagram_account_unified_login_paths(caplog):
    # 1. Primary Unified Login edge: /me/assigned_instagram_accounts (with 400 fallback to id,username)
    def _assigned_get(url, params=None, headers=None):
        assert headers == {"Authorization": "Bearer EAA_TEST_TOK"}
        if url.endswith("/me/assigned_instagram_accounts"):
            if "profile_picture_url" in (params or {}).get("fields", ""):
                return _mock_json_response(400, {"error": {"code": 100, "message": "Nonexisting field"}})
            return _mock_json_response(200, {"data": [{"id": "1784111", "username": "unified_shop"}]})
        return _mock_json_response(404, {})

    c1 = MagicMock()
    c1.get.side_effect = _assigned_get
    res1 = ig_api._discover_instagram_account(c1, "EAA_TEST_TOK")
    assert res1 is not None
    assert res1["ig_user_id"] == "1784111"
    assert res1["ig_username"] == "unified_shop"
    assert res1["token"] == "EAA_TEST_TOK"

    # 2. Fallback to /me/businesses -> /{biz_id}/instagram_business_accounts
    def _biz_get(url, params=None, headers=None):
        if url.endswith("/me/assigned_instagram_accounts") or url.endswith("/me/accounts"):
            return _mock_json_response(200, {"data": []})
        if url.endswith("/me/businesses"):
            return _mock_json_response(200, {"data": [{"id": "999888", "name": "My Biz"}]})
        if url.endswith("/999888/instagram_business_accounts"):
            return _mock_json_response(
                200,
                {"data": [{"id": "1784222", "username": "biz_ig", "name": "Biz IG"}]},
            )
        return _mock_json_response(200, {"data": []})

    c2 = MagicMock()
    c2.get.side_effect = _biz_get
    res2 = ig_api._discover_instagram_account(c2, "EAA_TEST_TOK")
    assert res2 is not None
    assert res2["ig_user_id"] == "1784222"
    assert res2["ig_username"] == "biz_ig"

    # 3. debug_token granular_scopes where target_id is a Business Portfolio ID (no username on direct node)
    def _dbg_get(url, params=None, headers=None):
        if url.endswith("/debug_token"):
            assert headers == {"Authorization": "Bearer 123|sec"}
            return _mock_json_response(
                200,
                {
                    "data": {
                        "type": "SYSTEM_USER",
                        "granular_scopes": [
                            {"scope": "instagram_business_basic", "target_ids": ["777666"]},
                        ],
                    }
                },
            )
        if url.endswith("/777666"):
            return _mock_json_response(200, {"id": "777666", "name": "Portfolio Name"})
        if url.endswith("/777666/owned_instagram_accounts"):
            return _mock_json_response(200, {"data": [{"id": "1784333", "username": "portfolio_ig"}]})
        return _mock_json_response(200, {"data": []})

    c3 = MagicMock()
    c3.get.side_effect = _dbg_get
    with patch.object(settings, "META_APP_ID", "123"), patch.object(settings, "META_APP_SECRET", "sec"):
        res3 = ig_api._discover_instagram_account(c3, "EAA_TEST_TOK")
    assert res3 is not None
    assert res3["ig_user_id"] == "1784333"
    assert res3["ig_username"] == "portfolio_ig"

    # 4. All paths empty logs sanitized diagnostic without leaking the token
    def _empty_get(url, params=None, headers=None):
        if url.endswith("/debug_token"):
            return _mock_json_response(
                400,
                {"error": {"code": 190, "type": "OAuthException", "message": "Invalid token EAA_SUPER_SECRET_123"}},
            )
        return _mock_json_response(200, {"data": []})

    c4 = MagicMock()
    c4.get.side_effect = _empty_get
    caplog.clear()
    with (
        caplog.at_level("WARNING"),
        patch.object(settings, "META_APP_ID", "123"),
        patch.object(settings, "META_APP_SECRET", "sec"),
    ):
        assert ig_api._discover_instagram_account(c4, "EAA_SUPER_SECRET_123") is None
    joined = " ".join(rec.getMessage() for rec in caplog.records)
    assert "assigned_ig" in joined
    assert "EAA_SUPER_SECRET_123" not in joined
    assert "[REDACTED]" in joined
