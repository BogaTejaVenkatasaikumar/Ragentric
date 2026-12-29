import base64
import hashlib
import hmac
import io
import json
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.security import create_access_token
from app.main import app
from app.models.entities import AgentTemplate


def _mint_jwt(sub: str, email: str, full_name: str) -> str:
    return create_access_token({
        "sub": sub,
        "email": email,
        "user_metadata": {"full_name": full_name},
    })


def _shopify_hmac(secret: str, raw_body: bytes) -> str:
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).digest()
    return base64.b64encode(digest).decode("utf-8")


def _stream_sse(client: TestClient, url: str, payload: dict, headers: dict):
    with client.stream("POST", url, json=payload, headers=headers) as resp:
        assert resp.status_code == 200
        events = []
        for line in resp.iter_lines():
            if line and line.startswith("data: "):
                events.append(json.loads(line[len("data: "):]))
    text = "".join(ev["text"] for ev in events if ev.get("type") == "delta")
    products = []
    for ev in events:
        if ev.get("type") == "products":
            products = ev.get("items") or []
    return text, products, events


OWNER_A = "aaaa1111-1111-1111-1111-111111111111"
OWNER_B = "bbbb2222-2222-2222-2222-222222222222"


@pytest.fixture(scope="module")
def commerce_engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = SessionLocal()
    support_tpl = AgentTemplate(
        name="Ragentric Support Specialist",
        slug="ragentric-support-specialist",
        category="Customer Support",
        short_description="Support agent with built-in live catalog & store sync.",
        detailed_description="Grounded docs/FAQs plus Shopify/WooCommerce sync.",
        icon="Headphones",
        features=["Grounded RAG", "Live sync", "Product cards"],
        example_use_cases=["Sneaker store"],
        required_setup_fields=[],
        required_knowledge_sources=["Documents, FAQs, or product catalog"],
        default_instructions="You are Ragentric Support Specialist.",
        default_fallback_message="I couldn't find a matching product in our store catalog.",
        allowed_capabilities=["knowledge_search", "catalog_search", "live_inventory_sync", "human_escalation"],
        runtime_type="support_forge",
        version="1.1.0",
        publication_status="published",
    )
    agentic_tpl = AgentTemplate(
        name="AgenticForge",
        slug="agentic-forge",
        category="Agentic RAG & Web Research",
        short_description="Agentic RAG agent with built-in live catalog & store sync.",
        detailed_description="Internal RAG, live Shopify/WooCommerce sync, and web research fallback.",
        icon="Sparkles",
        features=["Hybrid RAG", "Live sync", "Web research fallback"],
        example_use_cases=["E-commerce & market intelligence"],
        required_setup_fields=[],
        required_knowledge_sources=["Documents, FAQs, or product catalog"],
        default_instructions="You are AgenticForge.",
        default_fallback_message="I couldn't verify that from our catalog, docs, or web research.",
        allowed_capabilities=["knowledge_search", "catalog_search", "live_inventory_sync", "web_browser_research", "human_escalation"],
        runtime_type="agentic_forge",
        version="1.1.0",
        publication_status="published",
    )
    db.add_all([support_tpl, agentic_tpl])
    db.commit()
    db.close()
    yield engine
    engine.dispose()


@pytest.fixture(scope="module")
def commerce_client(commerce_engine):
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=commerce_engine)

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


def test_commerce_catalog_end_to_end_live_sync_and_streaming(commerce_client: TestClient, commerce_engine):
    tok_a = _mint_jwt(OWNER_A, "shop@store-a.com", "Store A Owner")
    tok_b = _mint_jwt(OWNER_B, "shop@store-b.com", "Store B Owner")

    # 1. Onboard Store A & Store B
    assert commerce_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {tok_a}"}).status_code == 200
    assert commerce_client.post(
        "/api/v1/companies",
        json={"name": "Baca Sneakers", "industry": "E-Commerce & Retail"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    assert commerce_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {tok_b}"}).status_code == 200
    assert commerce_client.post(
        "/api/v1/companies",
        json={"name": "Other Store", "industry": "E-Commerce & Retail"},
        headers={"Authorization": f"Bearer {tok_b}"},
    ).status_code == 200

    # 2. Fetch templates and verify catalog & store sync works on Support Specialist (and AgenticForge exists)
    tpls = commerce_client.get("/api/v1/templates").json()
    assert not any(t["slug"] == "commerce-catalog-specialist" for t in tpls)
    comm_tpl = next(t for t in tpls if t["slug"] == "ragentric-support-specialist")
    assert "catalog_search" in comm_tpl["allowed_capabilities"]
    agentic_tpl = next(t for t in tpls if t["slug"] == "agentic-forge")
    assert "live_inventory_sync" in agentic_tpl["allowed_capabilities"]

    agent_resp = commerce_client.post(
        "/api/v1/agents",
        json={"template_id": comm_tpl["id"], "name": "BB Buddy"},
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert agent_resp.status_code == 200
    agent_id = agent_resp.json()["id"]

    # 3. Upload CSV catalog (HYPERMAX ₹3699 + BUBBLES ₹1299)
    csv_content = (
        "sku,title,category,tags,price,compare_at_price,currency,in_stock,inventory_quantity,image_url,description,variants\n"
        'SHOE-HYP,HYPERMAX,Chunky Sneakers,"chunky,sneakers",3699,4999,₹,true,15,https://img.example/hypermax.png,"Bold chunky men sneaker with breathable mesh upper and cushioned EVA midsole.","[{""id"":""101"",""label"":""UK 8"",""price"":3699,""in_stock"":true,""inventory_quantity"":15}]"\n'
        'SHOE-BUB,BUBBLES,Platform Sneakers,"chunky,platform",1299,2999,₹,true,20,https://img.example/bubbles.png,"Platform chunky street sneaker for daily comfort.","[{""id"":""201"",""label"":""UK 7"",""price"":1299,""in_stock"":true,""inventory_quantity"":20}]"\n'
    )
    up_resp = commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/upload",
        files={"file": ("catalog.csv", io.BytesIO(csv_content.encode("utf-8")), "text/csv")},
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert up_resp.status_code == 200
    assert up_resp.json()["synced_count"] == 2

    # Tenant B isolation check
    assert commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/products",
        headers={"Authorization": f"Bearer {tok_b}"},
    ).status_code == 404

    # 4. Query in Test Playground stream -> returns HYPERMAX card + concise text (no [[PRODUCTS:]] leak)
    text, products, _ = _stream_sse(
        commerce_client,
        f"/api/v1/agents/{agent_id}/test/stream",
        {"message": "What are hypermax"},
        {"Authorization": f"Bearer {tok_a}"},
    )
    assert "HYPERMAX" in text
    assert "[[PRODUCTS" not in text
    assert len(products) >= 1
    assert products[0]["title"] == "HYPERMAX"
    assert products[0]["price"] == 3699.0
    assert products[0]["in_stock"] is True

    # 5. Price-filtered query: chunky shoes under 2000 -> only BUBBLES
    _, filtered_prods, _ = _stream_sse(
        commerce_client,
        f"/api/v1/agents/{agent_id}/test/stream",
        {"message": "Show me chunky shoes under 2000"},
        {"Authorization": f"Bearer {tok_a}"},
    )
    assert [p["title"] for p in filtered_prods] == ["BUBBLES"]

    # 6. Configure Shopify integration & verify HMAC-protected webhook updates stock/price & busts cache
    integ = commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    wh_secret = integ["webhook_secret"]
    assert wh_secret

    shopify_payload = {
        "id": 99001,
        "title": "HYPERMAX",
        "handle": "hypermax",
        "product_type": "Chunky Sneakers",
        "body_html": "<p>Updated chunky sneaker.</p>",
        "variants": [
            {
                "id": 55501,
                "inventory_item_id": 77701,
                "sku": "SHOE-HYP",
                "title": "UK 8",
                "price": "4199.00",
                "compare_at_price": "4999.00",
                "inventory_quantity": 0,
                "inventory_management": "shopify",
                "inventory_policy": "deny",
            }
        ],
    }
    raw_wh = json.dumps(shopify_payload).encode("utf-8")

    # Reject bad HMAC
    bad_wh = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/shopify",
        content=raw_wh,
        headers={"X-Shopify-Hmac-Sha256": "invalid-sig", "X-Shopify-Topic": "products/update"},
    )
    assert bad_wh.status_code == 401

    # Valid HMAC updates live price (4199) and in_stock (False), invalidating prior 3699 cached reply
    ok_wh = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/shopify",
        content=raw_wh,
        headers={
            "X-Shopify-Hmac-Sha256": _shopify_hmac(wh_secret, raw_wh),
            "X-Shopify-Topic": "products/update",
        },
    )
    assert ok_wh.status_code == 200
    assert ok_wh.json()["synced"] == 1

    # Ask immediately again -> MUST reflect live price ₹4,199 and OUT OF STOCK (never cached ₹3,699!)
    text_after, prods_after, _ = _stream_sse(
        commerce_client,
        f"/api/v1/agents/{agent_id}/test/stream",
        {"message": "What are hypermax"},
        {"Authorization": f"Bearer {tok_a}"},
    )
    assert "4,199" in text_after or "4199" in text_after
    assert "out of stock" in text_after.lower()
    assert prods_after[0]["price"] == 4199.0
    assert prods_after[0]["in_stock"] is False

    # 7. Shopify inventory_levels/update webhook restores stock to 9
    inv_body = json.dumps({"inventory_item_id": 77701, "available": 9}).encode("utf-8")
    inv_resp = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/shopify",
        content=inv_body,
        headers={
            "X-Shopify-Hmac-Sha256": _shopify_hmac(wh_secret, inv_body),
            "X-Shopify-Topic": "inventory_levels/update",
        },
    )
    assert inv_resp.status_code == 200
    assert inv_resp.json()["updated"] == 1

    # 8. Publish agent & test widget /sessions + /messages/stream emits products SSE
    pub_resp = commerce_client.post(
        f"/api/v1/agents/{agent_id}/publish",
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert pub_resp.status_code == 200
    deps = commerce_client.get(
        f"/api/v1/agents/{agent_id}/deployments",
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    widget_dep = next(d for d in deps if d["deployment_type"] == "widget")

    sess_resp = commerce_client.post(
        "/api/v1/widget/sessions",
        json={"public_agent_id": widget_dep["public_id"], "origin": "https://bacabucci.example"},
    )
    assert sess_resp.status_code == 200
    w_token = sess_resp.json()["session_token"]

    w_text, w_prods, _ = _stream_sse(
        commerce_client,
        "/api/v1/widget/messages/stream",
        {"message": "What are hypermax", "session_token": w_token},
        {},
    )
    assert "HYPERMAX" in w_text
    assert w_prods[0]["in_stock"] is True
    assert w_prods[0]["inventory_quantity"] == 9

    # 9. WooCommerce webhook HMAC check
    wc_body = json.dumps({
        "id": 88001,
        "name": "STRIDE PRO",
        "sku": "WC-STRIDE",
        "price": "2499",
        "regular_price": "3499",
        "sale_price": "2499",
        "stock_status": "instock",
        "stock_quantity": 5,
        "categories": [{"name": "Running Shoes"}],
        "short_description": "<p>Lightweight marathon trainer.</p>",
    }).encode("utf-8")
    wc_resp = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/woocommerce",
        content=wc_body,
        headers={
            "X-WC-Webhook-Signature": _shopify_hmac(wh_secret, wc_body),
            "X-WC-Webhook-Topic": "product.updated",
        },
    )
    assert wc_resp.status_code == 200
    assert wc_resp.json()["synced"] == 1

    # 10. Custom sync webhook targeted patch via X-API-Key
    api_key_resp = commerce_client.post(
        "/api/v1/credentials",
        json={"name": "ERP Sync Key", "agent_id": agent_id},
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert api_key_resp.status_code == 200
    raw_key = api_key_resp.json()["raw_key"]

    patch_sync = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/sync",
        json={"updates": [{"sku": "WC-STRIDE", "price": 2199, "in_stock": False, "inventory_quantity": 0}]},
        headers={"X-API-Key": raw_key},
    )
    assert patch_sync.status_code == 200
    assert patch_sync.json()["updated"] == 1

    # 11. Live Shopify GraphQL 2026-07 pull sync (mocked httpx)
    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={"provider": "shopify", "store_url": "https://demo-sneakers.myshopify.com", "access_token": "shpat_test"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    mock_http_resp = MagicMock()
    mock_http_resp.status_code = 200
    mock_http_resp.headers = {}
    mock_http_resp.content = b"{}"
    mock_http_resp.json.return_value = {
        "data": {
            "products": {
                "pageInfo": {"hasNextPage": False, "endCursor": None},
                "edges": [
                    {
                        "node": {
                            "id": "gid://shopify/Product/771122",
                            "legacyResourceId": "771122",
                            "title": "AERO BOOST",
                            "handle": "aero-boost",
                            "productType": "Running",
                            "variants": {
                                "edges": [
                                    {
                                        "node": {
                                            "id": "gid://shopify/ProductVariant/1",
                                            "legacyResourceId": "1",
                                            "sku": "AERO-1",
                                            "title": "UK 9",
                                            "price": "2999",
                                            "inventoryQuantity": 4,
                                            "inventoryItem": {"id": "gid://shopify/InventoryItem/9901", "tracked": True},
                                        }
                                    }
                                ]
                            },
                        }
                    }
                ],
            }
        }
    }
    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_ctx = mock_client_cls.return_value.__enter__.return_value
        mock_ctx.post.return_value = mock_http_resp
        pull_resp = commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/sync",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert "/admin/api/2026-07/graphql.json" in str(mock_ctx.post.call_args[0][0])
    assert pull_resp.status_code == 200
    assert pull_resp.json()["synced_count"] == 1

    # 12. Custom API JSON feed pull sync (mocked httpx)
    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={"provider": "custom_api", "store_url": "https://api.customstore.test/products.json", "access_token": "tok_123"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    mock_custom_resp = MagicMock()
    mock_custom_resp.status_code = 200
    mock_custom_resp.json.return_value = {
        "products": [
            {"sku": "CUST-01", "title": "CUSTOM RUNNER", "price": 1999, "in_stock": True, "inventory_quantity": 6}
        ]
    }
    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_ctx = mock_client_cls.return_value.__enter__.return_value
        mock_ctx.get.return_value = mock_custom_resp
        custom_pull = commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/sync",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
    assert custom_pull.status_code == 200
    assert custom_pull.json()["synced_count"] == 1

    # 13. Configure auto_sync_interval_minutes & test Automatic Pull Trigger Webhook
    from datetime import datetime, timedelta, timezone
    from sqlalchemy.orm import sessionmaker
    from app.models.entities import Agent as AgentModel, Product as ProductModel
    from app.services.catalog_service import CatalogService

    integ_save = commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={
            "provider": "custom_api",
            "store_url": "https://api.customstore.test/products.json",
            "access_token": "tok_123",
            "auto_sync_interval_minutes": 5,
        },
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert integ_save.status_code == 200
    integ_data = integ_save.json()
    assert integ_data["auto_sync_interval_minutes"] == 5
    assert integ_data["pull_webhook_url"].endswith(f"/api/v1/catalog/webhook/{agent_id}/pull")
    webhook_secret = integ_data["webhook_secret"]
    assert webhook_secret

    # Unauthorized pull webhook attempts must be rejected
    assert commerce_client.post(f"/api/v1/catalog/webhook/{agent_id}/pull").status_code == 401
    assert (
        commerce_client.post(
            f"/api/v1/catalog/webhook/{agent_id}/pull",
            headers={"X-Webhook-Secret": "wrong-secret"},
        ).status_code
        == 401
    )
    assert (
        commerce_client.post(
            f"/api/v1/catalog/webhook/{agent_id}/pull",
            headers={"X-API-Key": "invalid-api-key"},
        ).status_code
        == 401
    )

    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=commerce_engine)
    with SessionLocal() as db:
        kv_before = db.query(AgentModel).filter(AgentModel.id == agent_id).first().knowledge_version

    # Authorized pull webhook with X-Webhook-Secret fetches updated feed & bumps knowledge_version
    updated_feed = {
        "products": [
            {"sku": "CUST-01", "title": "CUSTOM RUNNER", "price": 1499, "in_stock": False, "inventory_quantity": 0}
        ]
    }
    mock_updated_resp = MagicMock()
    mock_updated_resp.status_code = 200
    mock_updated_resp.json.return_value = updated_feed
    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_ctx = mock_client_cls.return_value.__enter__.return_value
        mock_ctx.get.return_value = mock_updated_resp
        pull_hook_resp = commerce_client.post(
            f"/api/v1/catalog/webhook/{agent_id}/pull",
            headers={"X-Webhook-Secret": webhook_secret},
        )
    assert pull_hook_resp.status_code == 200
    assert pull_hook_resp.json()["synced_count"] == 1

    with SessionLocal() as db:
        prod = (
            db.query(ProductModel)
            .filter(ProductModel.agent_id == agent_id, ProductModel.sku == "CUST-01")
            .first()
        )
        assert prod is not None
        assert float(prod.price) == 1499.0
        assert prod.in_stock is False
        kv_after_change = db.query(AgentModel).filter(AgentModel.id == agent_id).first().knowledge_version
        assert kv_after_change > kv_before

    # Calling pull webhook via X-API-Key (raw_key) when feed is unchanged preserves cache (knowledge_version unchanged)
    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_ctx = mock_client_cls.return_value.__enter__.return_value
        mock_ctx.get.return_value = mock_updated_resp
        unchanged_hook_resp = commerce_client.post(
            f"/api/v1/catalog/webhook/{agent_id}/pull",
            headers={"X-API-Key": raw_key},
        )
    assert unchanged_hook_resp.status_code == 200
    assert unchanged_hook_resp.json()["synced_count"] == 1

    with SessionLocal() as db:
        kv_after_unchanged = db.query(AgentModel).filter(AgentModel.id == agent_id).first().knowledge_version
        assert kv_after_unchanged == kv_after_change

    # 14. Background interval scheduler skips before 5m and syncs once >= 5m elapsed
    with SessionLocal() as db:
        with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
            synced_early = CatalogService.sync_due_integrations(
                db, now=datetime.now(timezone.utc) + timedelta(minutes=1)
            )
            assert synced_early == 0
            mock_client_cls.return_value.__enter__.return_value.get.assert_not_called()

        sched_resp = MagicMock()
        sched_resp.status_code = 200
        sched_resp.json.return_value = {
            "products": [
                {"sku": "CUST-01", "title": "CUSTOM RUNNER", "price": 1299, "in_stock": True, "inventory_quantity": 12}
            ]
        }
        with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
            mock_client_cls.return_value.__enter__.return_value.get.return_value = sched_resp
            synced_due = CatalogService.sync_due_integrations(
                db, now=datetime.now(timezone.utc) + timedelta(minutes=10)
            )
            assert synced_due == 1

        prod_sched = (
            db.query(ProductModel)
            .filter(ProductModel.agent_id == agent_id, ProductModel.sku == "CUST-01")
            .first()
        )
        assert float(prod_sched.price) == 1299.0
        assert prod_sched.in_stock is True
        assert db.query(AgentModel).filter(AgentModel.id == agent_id).first().knowledge_version > kv_after_unchanged


def test_commerce_p0_p1_hardening(commerce_client: TestClient, commerce_engine):
    import socket
    from datetime import datetime, timedelta, timezone
    from sqlalchemy.orm import sessionmaker
    from app.core.config import settings
    from app.models.entities import Product as ProductModel
    from app.services.catalog_service import CatalogService, validate_safe_external_url
    from app.services.agent_runtime import _check_numeric_grounding

    tok_a = _mint_jwt(OWNER_A, "shop@store-a.com", "Store A Owner")
    tpls = commerce_client.get("/api/v1/templates").json()
    comm_tpl = next(t for t in tpls if t["slug"] == "agentic-forge")

    agent_resp = commerce_client.post(
        "/api/v1/agents",
        json={"template_id": comm_tpl["id"], "name": "Hardened Store Bot"},
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert agent_resp.status_code == 200
    agent_id = agent_resp.json()["id"]

    # A. SSRF egress validation (always blocks metadata/private IPs; localhost only in development)
    for bad_url in [
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/products.json",
        "http://metadata.google.internal/computeMetadata/v1/",
    ]:
        r = commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/integration",
            json={"provider": "custom_api", "store_url": bad_url},
            headers={"Authorization": f"Bearer {tok_a}"},
        )
        assert r.status_code == 400

    import jwt as pyjwt
    orig_env = settings.APP_ENV
    orig_supa = settings.SUPABASE_JWT_SECRET
    try:
        settings.APP_ENV = "production"
        if not settings.SUPABASE_JWT_SECRET:
            settings.SUPABASE_JWT_SECRET = "test-prod-supabase-secret-at-least-32-chars"
        tok_prod = pyjwt.encode(
            {"sub": OWNER_A, "email": "shop@store-a.com", "user_metadata": {"full_name": "Store A Owner"}},
            settings.SUPABASE_JWT_SECRET,
            algorithm="HS256",
        )
        # Widget JWT_SECRET token must be rejected in production
        assert commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/integration",
            json={"provider": "custom_api", "store_url": "http://127.0.0.1:9000/feed.json"},
            headers={"Authorization": f"Bearer {tok_a}"},
        ).status_code == 401
        # Valid Supabase JWT still hits SSRF validator (400)
        assert commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/integration",
            json={"provider": "custom_api", "store_url": "http://127.0.0.1:9000/feed.json"},
            headers={"Authorization": f"Bearer {tok_prod}"},
        ).status_code == 400

        settings.APP_ENV = "development"
        assert commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/integration",
            json={"provider": "custom_api", "store_url": "http://127.0.0.1:9000/feed.json"},
            headers={"Authorization": f"Bearer {tok_a}"},
        ).status_code == 200
    finally:
        settings.APP_ENV = orig_env
        settings.SUPABASE_JWT_SECRET = orig_supa

    # DNS resolving to private/metadata IP must be rejected before request
    with patch("app.services.catalog_service.socket.getaddrinfo") as mock_dns:
        mock_dns.return_value = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", 443))]
        try:
            validate_safe_external_url("https://rebind.attacker.example/feed.json")
            assert False, "Expected ValueError on metadata DNS resolution"
        except ValueError:
            pass

    # HTTP 302 redirect to metadata IP must be blocked
    redir_resp = MagicMock()
    redir_resp.status_code = 302
    redir_resp.headers = {"location": "http://169.254.169.254/latest/meta-data/"}
    redir_resp.content = b""
    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={"provider": "custom_api", "store_url": "https://safe-store.example/products.json"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200
    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_client_cls.return_value.__enter__.return_value.get.return_value = redir_resp
        sync_redir = commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/sync",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
    assert sync_redir.status_code == 400
    assert "Blocked" in sync_redir.json()["detail"]

    # B. Public /products.json fallback sets stock_accuracy='boolean_only' and omits numeric inventory counts
    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={"provider": "shopify", "store_url": "https://public-store.myshopify.com"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    pub_resp = MagicMock()
    pub_resp.status_code = 200
    pub_resp.headers = {}
    pub_resp.content = b"{}"
    pub_resp.json.return_value = {
        "products": [
            {
                "id": 9101,
                "title": "PUBLIC SNEAKER",
                "handle": "public-sneaker",
                "variants": [
                    {
                        "id": 55001,
                        "sku": "PUB-1",
                        "title": "UK 8",
                        "price": "1999",
                        "inventory_item_id": 88101,
                        "available": True,
                    }
                ],
            }
        ]
    }
    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_client_cls.return_value.__enter__.return_value.get.return_value = pub_resp
        r_pub = commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/sync",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
    assert r_pub.status_code == 200
    assert "Available/Unavailable" in r_pub.json()["message"]

    prods = commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/products",
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    pub_prod = next(p for p in prods if p["sku"] == "PUB-1")
    assert pub_prod["stock_accuracy"] == "boolean_only"
    assert pub_prod["inventory_quantity"] is None

    # C. Full GraphQL pull reconciliation deactivates removed Shopify items (without touching manual/CSV items)
    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/products",
        json={"sku": "MAN-1", "title": "Manual Insoles", "price": 499, "in_stock": True},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={"provider": "shopify", "store_url": "https://public-store.myshopify.com", "access_token": "shpat_live"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200
    integ_info = commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    wh_secret = integ_info["webhook_secret"]

    gql_second = MagicMock()
    gql_second.status_code = 200
    gql_second.headers = {}
    gql_second.content = b"{}"
    gql_second.json.return_value = {
        "data": {
            "products": {
                "pageInfo": {"hasNextPage": False, "endCursor": None},
                "edges": [
                    {
                        "node": {
                            "id": "gid://shopify/Product/9102",
                            "legacyResourceId": "9102",
                            "title": "TRAIL PRO",
                            "handle": "trail-pro",
                            "variants": {
                                "edges": [
                                    {
                                        "node": {
                                            "id": "gid://shopify/ProductVariant/6001",
                                            "legacyResourceId": "6001",
                                            "sku": "TP-S6",
                                            "title": "Size 6",
                                            "price": "2200",
                                            "compareAtPrice": "3000",
                                            "inventoryQuantity": 5,
                                            "inventoryItem": {"id": "gid://shopify/InventoryItem/77701", "tracked": True},
                                        }
                                    },
                                    {
                                        "node": {
                                            "id": "gid://shopify/ProductVariant/6002",
                                            "legacyResourceId": "6002",
                                            "sku": "TP-S9",
                                            "title": "Size 9",
                                            "price": "4500",
                                            "inventoryQuantity": 0,
                                            "inventoryItem": {"id": "gid://shopify/InventoryItem/77702", "tracked": True},
                                        }
                                    },
                                ]
                            },
                        }
                    }
                ],
            }
        }
    }
    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_client_cls.return_value.__enter__.return_value.post.return_value = gql_second
        assert commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/sync",
            headers={"Authorization": f"Bearer {tok_a}"},
        ).status_code == 200

    active_prods = commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/products",
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    active_skus = {p["sku"] for p in active_prods}
    assert "TP-S6" in active_skus
    assert "MAN-1" in active_skus
    assert "PUB-1" not in active_skus

    # D. Shopify Webhook dedup + multi-location stock aggregation + out-of-order rejection
    wh_body_1 = json.dumps({"inventory_item_id": 77702, "location_id": 101, "available": 7}).encode("utf-8")
    r_wh1 = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/shopify",
        content=wh_body_1,
        headers={
            "X-Shopify-Hmac-Sha256": _shopify_hmac(wh_secret, wh_body_1),
            "X-Shopify-Topic": "inventory_levels/update",
            "X-Shopify-Webhook-Id": "wh-loc-1",
            "X-Shopify-Triggered-At": "2026-12-19T12:00:00Z",
        },
    )
    assert r_wh1.status_code == 200
    assert r_wh1.json()["updated"] == 1

    # Duplicate webhook ID ignored
    r_dup = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/shopify",
        content=wh_body_1,
        headers={
            "X-Shopify-Hmac-Sha256": _shopify_hmac(wh_secret, wh_body_1),
            "X-Shopify-Topic": "inventory_levels/update",
            "X-Shopify-Webhook-Id": "wh-loc-1",
        },
    )
    assert r_dup.status_code == 200
    assert r_dup.json().get("duplicate") is True

    # Location 102 goes to 0 -> Location 101's 7 units must remain in_stock
    wh_body_2 = json.dumps({"inventory_item_id": 77702, "location_id": 102, "available": 0}).encode("utf-8")
    r_wh2 = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/shopify",
        content=wh_body_2,
        headers={
            "X-Shopify-Hmac-Sha256": _shopify_hmac(wh_secret, wh_body_2),
            "X-Shopify-Topic": "inventory_levels/update",
            "X-Shopify-Webhook-Id": "wh-loc-2",
            "X-Shopify-Triggered-At": "2026-12-19T12:01:00Z",
        },
    )
    assert r_wh2.status_code == 200
    prods_after_loc = commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/products",
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    tp = next(p for p in prods_after_loc if p["sku"] == "TP-S6")
    s9_var = next(v for v in tp["variants"] if v["label"] == "Size 9")
    assert s9_var["inventory_quantity"] == 7
    assert s9_var["in_stock"] is True

    # Stale timestamp for location 101 rejected without overwriting 7 -> 0
    wh_stale = json.dumps({"inventory_item_id": 77702, "location_id": 101, "available": 0}).encode("utf-8")
    r_stale = commerce_client.post(
        f"/api/v1/catalog/webhook/{agent_id}/shopify",
        content=wh_stale,
        headers={
            "X-Shopify-Hmac-Sha256": _shopify_hmac(wh_secret, wh_stale),
            "X-Shopify-Topic": "inventory_levels/update",
            "X-Shopify-Webhook-Id": "wh-loc-stale",
            "X-Shopify-Triggered-At": "2026-12-19T11:50:00Z",
        },
    )
    assert r_stale.status_code == 200
    assert r_stale.json().get("stale") is True

    # E. WooCommerce incremental sync on short interval (modified_after)
    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={
            "provider": "woocommerce",
            "store_url": "https://woo-shop.example.com",
            "access_token": "ck_1",
            "api_secret": "cs_1",
            "auto_sync_interval_minutes": 5,
        },
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=commerce_engine)
    with SessionLocal() as db:
        wc_empty = MagicMock()
        wc_empty.status_code = 200
        wc_empty.headers = {}
        wc_empty.content = b"[]"
        wc_empty.json.return_value = []
        with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
            mock_ctx = mock_client_cls.return_value.__enter__.return_value
            mock_ctx.get.return_value = wc_empty
            synced = CatalogService.sync_due_integrations(db, now=datetime.now(timezone.utc) + timedelta(minutes=10))
            assert synced >= 1
            wc_calls = [c for c in mock_ctx.get.call_args_list if "wc/v3/products" in str(c)]
            assert wc_calls
            called_params = wc_calls[0].kwargs.get("params") or {}
            assert "modified_after" in called_params

        # F. Variant-level price/stock filtering & soft relaxation
        company_id = db.query(ProductModel).filter(ProductModel.agent_id == agent_id).first().company_id
        # Size 9 costs 4500, Size 6 costs 2200 -> strict query for Size 9 under 3k must relax (not strict-match via Size 6)
        res_s9 = CatalogService.search_products(db, company_id, agent_id, "Trail Pro Size 9 under 3k in stock")
        assert res_s9 and res_s9[0].get("constraint_relaxed") is True

        res_s6 = CatalogService.search_products(db, company_id, agent_id, "Trail Pro Size 6 between 2000 and 2500 in stock")
        assert res_s6 and res_s6[0].get("constraint_relaxed") is None

    # G. Derived MRP discount tolerance in _check_numeric_grounding + widget.js security
    src_ctx = [{"snippet": "Title: TRAIL PRO | Price: ₹2,200 (MRP: ₹3,000) | Stock: IN STOCK"}]
    prods_ctx = [{"price": 2200, "compare_at_price": 3000, "currency": "₹", "variants": []}]
    assert _check_numeric_grounding("Trail Pro is ₹2,200 — you save ₹800 (27% off).", src_ctx, prods_ctx) == []
    assert len(_check_numeric_grounding("Trail Pro is ₹999 — 90% off!", src_ctx, prods_ctx)) == 2

    w_res = commerce_client.get("/widget.js")
    assert w_res.status_code == 200
    w_js = w_res.text
    assert "data:image/" not in w_js
    assert "isSafeMediaUrl" in w_js
    assert "cart:refresh" in w_js
    assert "ragentric:add-to-cart-error" in w_js


def test_commerce_thousands_scale_architecture(commerce_client: TestClient, commerce_engine):
    from sqlalchemy.orm import sessionmaker
    from app.models.entities import Product as ProductModel, ProductVariant as ProductVariantModel
    from app.services.catalog_service import CatalogService, normalize_generic_product
    from app.workers import catalog_worker

    assert hasattr(catalog_worker, "run_worker_tick")

    tok_a = _mint_jwt(OWNER_A, "shop@store-a.com", "Store A Owner")
    tpls = commerce_client.get("/api/v1/templates").json()
    comm_tpl = next(t for t in tpls if t["slug"] == "ragentric-support-specialist")

    agent_resp = commerce_client.post(
        "/api/v1/agents",
        json={"template_id": comm_tpl["id"], "name": "Enterprise Scale Store"},
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert agent_resp.status_code == 200
    agent_id = agent_resp.json()["id"]

    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=commerce_engine)
    with SessionLocal() as db:
        from app.models.entities import Agent as AgentModel
        company_id = db.query(AgentModel).filter(AgentModel.id == agent_id).first().company_id

        # 1. Batch upsert 600 products (across 3 batches of 250) + normalized product_variants rows
        bulk_items = [
            normalize_generic_product(
                {
                    "external_id": f"bulk-{i:04d}",
                    "sku": f"SKU-{i:04d}",
                    "title": f"Scale Runner {i:04d}",
                    "category": "Running",
                    "price": 1000 + (i % 50) * 100,
                    "in_stock": True,
                    "inventory_quantity": 10,
                    "variants": [
                        {
                            "id": f"v-{i:04d}-7",
                            "sku": f"SKU-{i:04d}-7",
                            "inventory_item_id": f"inv-{i:04d}-7",
                            "label": "UK 7",
                            "price": 1000 + (i % 50) * 100,
                            "in_stock": True,
                            "inventory_quantity": 5,
                        },
                        {
                            "id": f"v-{i:04d}-8",
                            "sku": f"SKU-{i:04d}-8",
                            "inventory_item_id": f"inv-{i:04d}-8",
                            "label": "UK 8",
                            "price": 1200 + (i % 50) * 100,
                            "in_stock": True,
                            "inventory_quantity": 5,
                        },
                    ],
                },
                source_platform="shopify",
            )
            for i in range(600)
        ]
        # Attach inventory_item_id directly onto normalized dict (normalize_generic_product preserves core fields)
        for idx, it in enumerate(bulk_items):
            it["variants"][0]["inventory_item_id"] = f"inv-{idx:04d}-7"
            it["variants"][1]["inventory_item_id"] = f"inv-{idx:04d}-8"

        inserted = CatalogService.upsert_products(
            db, company_id, agent_id, bulk_items, source_platform="shopify", sync_generation_id="gen-1"
        )
        assert inserted == 600
        assert db.query(ProductVariantModel).filter(ProductVariantModel.agent_id == agent_id).count() == 1200

    # 2. Paginated API returns exact totals, page slicing, and server-side search
    p1 = commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/products/paginated?page=1&page_size=50",
        headers={"Authorization": f"Bearer {tok_a}"},
    )
    assert p1.status_code == 200
    d1 = p1.json()
    assert d1["total"] == 600
    assert d1["total_pages"] == 12
    assert len(d1["items"]) == 50

    p12 = commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/products/paginated?page=12&page_size=50",
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    assert p12["page"] == 12
    assert len(p12["items"]) == 50

    p_search = commerce_client.get(
        f"/api/v1/agents/{agent_id}/catalog/products/paginated?q=SKU-0555",
        headers={"Authorization": f"Bearer {tok_a}"},
    ).json()
    assert p_search["total"] == 1
    assert p_search["items"][0]["sku"] == "SKU-0555"

    # 3. O(1) indexed ProductVariant inventory update across multiple locations
    with SessionLocal() as db:
        assert CatalogService.apply_shopify_inventory_level(
            db, company_id, agent_id, "inv-0001-7", 4, location_id="LOC-A"
        ) == 1
        assert CatalogService.apply_shopify_inventory_level(
            db, company_id, agent_id, "inv-0001-7", 6, location_id="LOC-B"
        ) == 1
        vr = db.query(ProductVariantModel).filter(
            ProductVariantModel.agent_id == agent_id,
            ProductVariantModel.inventory_item_id == "inv-0001-7",
        ).first()
        assert vr is not None
        assert vr.inventory_quantity == 10
        assert vr.in_stock is True
        parent = db.query(ProductModel).filter(ProductModel.id == vr.product_id).first()
        mirrored_v7 = next(v for v in parent.variants if v["inventory_item_id"] == "inv-0001-7")
        assert mirrored_v7["inventory_quantity"] == 10

        # 4. Single-SQL ghost-product reconciliation deactivates absent products + their variants
        kept_items = bulk_items[:2]
        CatalogService.upsert_products(
            db, company_id, agent_id, kept_items, source_platform="shopify",
            sync_generation_id="gen-2", reconcile_missing=True,
        )
        active_cnt = db.query(ProductModel).filter(
            ProductModel.agent_id == agent_id, ProductModel.is_active.is_(True)
        ).count()
        active_var_cnt = db.query(ProductVariantModel).filter(
            ProductVariantModel.agent_id == agent_id, ProductVariantModel.in_stock.is_(True)
        ).count()
        assert active_cnt == 2
        assert active_var_cnt == 4

    # 5. Streamed custom API cursor pagination (2 pages -> 2 synced products)
    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={"provider": "custom_api", "store_url": "https://paged.example.test/products"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    pg1_resp = MagicMock()
    pg1_resp.status_code = 200
    pg1_resp.headers = {}
    pg1_resp.content = b"{}"
    pg1_resp.json.return_value = {
        "products": [{"sku": "CUR-1", "title": "Cursor Shoe 1", "price": 1599, "in_stock": True}],
        "next_cursor": "page2",
    }
    pg2_resp = MagicMock()
    pg2_resp.status_code = 200
    pg2_resp.headers = {}
    pg2_resp.content = b"{}"
    pg2_resp.json.return_value = {
        "products": [{"sku": "CUR-2", "title": "Cursor Shoe 2", "price": 1899, "in_stock": True}],
    }
    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_ctx = mock_client_cls.return_value.__enter__.return_value
        mock_ctx.get.side_effect = [pg1_resp, pg2_resp]
        cur_sync = commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/sync",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
    assert cur_sync.status_code == 200
    assert cur_sync.json()["synced_count"] == 2

    # 6. Shopify GraphQL Bulk Operations JSONL streaming endpoint
    assert commerce_client.post(
        f"/api/v1/agents/{agent_id}/catalog/integration",
        json={"provider": "shopify", "store_url": "https://mega.myshopify.com", "access_token": "shpat_mega"},
        headers={"Authorization": f"Bearer {tok_a}"},
    ).status_code == 200

    bulk_start = MagicMock()
    bulk_start.status_code = 200
    bulk_start.headers = {}
    bulk_start.content = b"{}"
    bulk_start.json.return_value = {
        "data": {"bulkOperationRunQuery": {"bulkOperation": {"id": "gid://shopify/BulkOperation/42", "status": "CREATED"}, "userErrors": []}}
    }
    bulk_poll = MagicMock()
    bulk_poll.status_code = 200
    bulk_poll.headers = {}
    bulk_poll.content = b"{}"
    bulk_poll.json.return_value = {
        "data": {"node": {"id": "gid://shopify/BulkOperation/42", "status": "COMPLETED", "url": "https://storage.googleapis.com/shopify-bulk/export.jsonl"}}
    }
    jsonl_lines = [
        json.dumps({"id": "gid://shopify/Product/99001", "legacyResourceId": "99001", "title": "MEGA RUNNER", "handle": "mega-runner"}),
        json.dumps({"id": "gid://shopify/ProductVariant/88001", "legacyResourceId": "88001", "sku": "MEGA-8", "title": "UK 8", "price": "3499", "inventoryQuantity": 15, "inventoryItem": {"id": "gid://shopify/InventoryItem/55001", "tracked": True}, "__parentId": "gid://shopify/Product/99001"}),
    ]
    stream_ctx = MagicMock()
    stream_ctx.__enter__.return_value.status_code = 200
    stream_ctx.__enter__.return_value.iter_lines.return_value = jsonl_lines

    with patch("app.services.catalog_service.httpx.Client") as mock_client_cls:
        mock_ctx = mock_client_cls.return_value.__enter__.return_value
        mock_ctx.post.side_effect = [bulk_start, bulk_poll]
        mock_ctx.stream.return_value = stream_ctx
        bulk_resp = commerce_client.post(
            f"/api/v1/agents/{agent_id}/catalog/sync/bulk",
            headers={"Authorization": f"Bearer {tok_a}"},
        )
    assert bulk_resp.status_code == 200
    assert bulk_resp.json()["synced_count"] == 1

    # 7. PostgreSQL GIN + HNSW SQL query generation verification
    captured_sqls = []
    mock_pg_db = MagicMock()
    def _fake_exec(stmt, params=None):
        captured_sqls.append(str(stmt))
        r = MagicMock()
        r.fetchall.return_value = [("pid-1",)]
        return r
    mock_pg_db.execute.side_effect = _fake_exec
    cands = CatalogService._pg_hybrid_candidate_ids(
        mock_pg_db, company_id, agent_id, "runner", ["runner"], [0.1] * 384, 3000.0, None, True
    )
    assert cands == ["pid-1"]
    assert any("product_variants" in s and "websearch_to_tsquery" in s for s in captured_sqls)
    assert any("<=> CAST(:qvec AS vector)" in s for s in captured_sqls)
