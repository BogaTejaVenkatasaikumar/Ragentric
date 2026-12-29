import io
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db, check_db_connection
from app.core.config import settings
from app.core.security import create_access_token
from app.main import app
from app.models.entities import AgentTemplate, Company, Agent, Document, Profile
from app.services.knowledge_service import KnowledgeService
from app.providers.fallback_provider import LocalDeterministicProvider


@pytest.fixture(scope="module")
def rag_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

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
    engine.dispose()


def test_readiness_probe(rag_client):
    resp = rag_client.get("/api/readiness")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ready"
    assert data["database"] == "connected"


def test_admin_bootstrap_security(rag_client):
    token = create_access_token({
        "sub": "33333333-3333-3333-3333-333333333333",
        "email": "regular_sec_test@company.com",
        "user_metadata": {"full_name": "Regular User"},
    })
    # Attempting to bootstrap admin with invalid key must return 403 Forbidden
    resp = rag_client.post(
        "/api/v1/auth/bootstrap-admin",
        json={"bootstrap_key": "wrong-key-12345"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 403
    assert "Invalid or unconfigured admin bootstrap key" in resp.json()["detail"]

    # Regular authenticated user remains non-admin
    me_resp = rag_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me_resp.status_code == 200
    assert me_resp.json()["user"]["is_platform_admin"] is False


def test_bm25_plus_hybrid_retrieval_and_rrf():
    candidates = [
        {
            "title": "Pricing & Warranty",
            "snippet": "Model AF-900 costs $499. Includes 2-year warranty.",
            "source_type": "document",
            "search_text": "Model AF-900 costs $499. Includes 2-year warranty."
        },
        {
            "title": "Return Policy",
            "snippet": "Returns accepted within 30 days of purchase.",
            "source_type": "document",
            "search_text": "Returns accepted within 30 days of purchase."
        }
    ]

    # Test exact product model lookup (BM25 excels here)
    bm25_scores = KnowledgeService._compute_bm25_scores("AF-900 warranty", candidates)
    assert len(bm25_scores) == 2
    assert bm25_scores[0] > bm25_scores[1]

    # Test RRF ranking
    dense_scores = [0.85, 0.40]
    rrf = KnowledgeService._reciprocal_rank_fusion(dense_scores, bm25_scores)
    assert len(rrf) == 2
    assert rrf[0] > rrf[1]


def test_scanned_pdf_detection():
    # Construct a dummy PDF with zero text (simulating image-only scanned document)
    import pypdf
    writer = pypdf.PdfWriter()
    writer.add_blank_page(width=612, height=792)
    writer.add_blank_page(width=612, height=792)
    pdf_bytes = io.BytesIO()
    writer.write(pdf_bytes)
    pdf_bytes.seek(0)

    with pytest.raises(ValueError) as excinfo:
        KnowledgeService.extract_text_from_file("scanned.pdf", pdf_bytes.getvalue())
    assert "scanned or image-only PDF" in str(excinfo.value)


def test_local_deterministic_grounded_fallback():
    provider = LocalDeterministicProvider()
    sources = [
        {"title": "Pricing Doc", "snippet": "Enterprise tier costs $299 per month with unlimited agents."}
    ]

    # Supported question
    resp = provider.generate_chat_response(
        system_prompt="You are SupportForge.",
        messages=[{"role": "user", "content": "How much is the Enterprise tier?"}],
        context_sources=sources,
        fallback_message="Information not available.",
        escalation_contact="support@agentforge.com"
    )
    assert resp.model == "agentforge-local-grounded"
    assert "$299" in resp.content
    assert "Information not available" not in resp.content

    # Unsupported question with empty sources
    fallback_resp = provider.generate_chat_response(
        system_prompt="You are SupportForge.",
        messages=[{"role": "user", "content": "What is the capital of Mars?"}],
        context_sources=[],
        fallback_message="Information not available in company knowledge.",
        escalation_contact="support@agentforge.com"
    )
    assert fallback_resp.content.startswith("Information not available in company knowledge.")
    assert "support@agentforge.com" in fallback_resp.content


def test_clean_math_and_markdown_unicode():
    from app.providers.gemini_provider import clean_math_and_markdown

    raw = (
        "[Document: Notes > Section: Clustering (Page 1)]\n"
        "Points lie in $\\mathbb{R}^d$, where each sample $x^{(i)}$ has index $a_{ij}$ "
        "and satisfies $\\sum \\alpha_i \\le 1$. [Source 2]"
    )
    cleaned = clean_math_and_markdown(raw)
    assert "$" not in cleaned
    assert "[Document:" not in cleaned
    assert "[Source 2]" not in cleaned
    assert "ℝᵈ" in cleaned
    assert "x⁽ⁱ⁾" in cleaned
    assert "aᵢⱼ" in cleaned
    assert "∑ αᵢ ≤ 1" in cleaned
