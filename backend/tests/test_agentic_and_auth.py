"""
Tests for AgenticForge auth flows and web search service.
Uses module-scoped fixtures to isolate the in-memory DB from other test modules.
"""
from unittest.mock import MagicMock, patch
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.config import settings
from app.main import app
from app.models.entities import Profile
from app.core.security import create_access_token, decrypt_secret, encrypt_secret


# ── Module-scoped engine so tests in this file share state ──────────────────
@pytest.fixture(scope="module")
def auth_engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool
    )
    Base.metadata.create_all(bind=engine)
    yield engine
    engine.dispose()


@pytest.fixture(scope="module")
def auth_client(auth_engine):
    """Return a TestClient backed by the module-scoped in-memory SQLite DB."""
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=auth_engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    yield client, TestingSessionLocal
    app.dependency_overrides.pop(get_db, None)


def test_supabase_jwt_me_and_bootstrap_admin(auth_client):
    client, _ = auth_client

    # 1. Missing token rejected
    unauth = client.get("/api/v1/auth/me")
    assert unauth.status_code == 401

    # 2. Invalid token rejected
    bad_tok = client.get("/api/v1/auth/me", headers={"Authorization": "Bearer invalid.jwt.token"})
    assert bad_tok.status_code == 401

    # 3. Valid Supabase-compatible HS256 JWT auto-provisions Profile
    token = create_access_token({
        "sub": "44444444-4444-4444-4444-444444444444",
        "email": "testuser@example.com",
        "user_metadata": {"full_name": "Test User"},
    })
    me_resp = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me_resp.status_code == 200
    assert me_resp.json()["user"]["email"] == "testuser@example.com"
    assert me_resp.json()["user"]["is_platform_admin"] is False

    # 4. Bootstrap admin rejects wrong key and accepts valid key
    bad_boot = client.post(
        "/api/v1/auth/bootstrap-admin",
        json={"bootstrap_key": "wrong-key"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert bad_boot.status_code == 403

    good_boot = client.post(
        "/api/v1/auth/bootstrap-admin",
        json={"bootstrap_key": settings.ADMIN_BOOTSTRAP_KEY},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert good_boot.status_code == 200
    assert client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"}).json()["user"]["is_platform_admin"] is True


def test_whatsapp_token_encryption_roundtrip():
    raw_token = "EAAGm0PX4ZCpsBA-secret-meta-token"
    encrypted = encrypt_secret(raw_token)
    assert encrypted is not None
    assert encrypted.startswith("enc:")
    assert raw_token not in encrypted
    assert decrypt_secret(encrypted) == raw_token
    # Legacy plaintext values decrypt cleanly for backward compatibility
    assert decrypt_secret("legacy-plain-token") == "legacy-plain-token"


def test_web_search_service_direct():
    from app.services.web_search_service import WebSearchService, _SEARCH_CACHE
    _SEARCH_CACHE.clear()

    mock_html = """
    <html><body>
      <div class="result">
        <h2 class="result__title">
          <a href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Ffastapi.tiangolo.com%2F">FastAPI Framework</a>
        </h2>
        <a class="result__snippet">FastAPI is a modern, fast web framework for building APIs with Python.</a>
      </div>
    </body></html>
    """
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.text = mock_html

    mock_client_instance = MagicMock()
    mock_client_instance.post.return_value = mock_resp
    mock_client_ctx = MagicMock()
    mock_client_ctx.__enter__.return_value = mock_client_instance
    mock_client_ctx.__exit__.return_value = False

    with patch("app.services.web_search_service.httpx.Client", return_value=mock_client_ctx):
        results = WebSearchService.search_web("FastAPI Python framework", max_results=2)

    assert len(results) == 1
    assert results[0]["title"] == "FastAPI Framework"
    assert results[0]["url"] == "https://fastapi.tiangolo.com/"
    assert "modern, fast web framework" in results[0]["snippet"]
    _SEARCH_CACHE.clear()
