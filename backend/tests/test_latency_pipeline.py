"""
Focused tests for the reduced-latency RAG chat pipeline:
  1. "thanks" (and "bye") mid-chat never calls the LLM
  2. "talk to a human" mid-chat triggers handoff without calling the LLM
  3. "how much is it?" is not served from cache and searches only once
  4. a repeated standalone question in an existing session hits the cache
     (and answers generated WITH prior history are NOT cached)
  5. an active human takeover pauses the reply on existing sessions
  6. an answer containing "$49" streams immediately without stalling
Plus focused checks for:
  - "Rs. 499" is not split as a sentence end
  - WebSearchService enforces a shared 1.5s budget across attempts
  - Cache hits emit text (delta) BEFORE live product data (products)
  - Stage timing logs include session_type=new|existing
  - Gemini timeout returns fallback_message with timed_out=True
"""

import asyncio
import json
import logging
import time
from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
from app.enterprise_rag.cache_service import production_cache
from app.models.entities import Agent, AgentTemplate, Company, Conversation, Message, Product, ResponseCache
from app.providers.base import AIResponse
from app.providers.gemini_provider import GeminiProvider
from app.services import agent_runtime
from app.services.agent_runtime import (
    AgentRuntime,
    _has_incomplete_real_delimiter,
    _has_real_sentence_end,
    _needs_conversation_context,
    _resolve_retrieval_query,
)
from app.services.web_search_service import WebSearchService


def _parse_sse(events):
    parsed = []
    for raw in events:
        line = raw.strip()
        if line.startswith("data: "):
            parsed.append(json.loads(line[6:]))
    return parsed


@pytest.fixture()
def pipeline_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = TestingSession()

    # Clear shared caches so tests are 100% isolated
    agent_runtime._RUNTIME_COMPANY_CACHE.clear()
    agent_runtime._RUNTIME_AGENT_CACHE.clear()
    agent_runtime._RUNTIME_TEMPLATE_CACHE.clear()
    production_cache.invalidate_agent_cache("comp-lat-1", "agent-lat-1", clear_pg=False)
    from app.services.cache_service import _IN_MEMORY_CACHE, _SEMANTIC_CACHE
    _IN_MEMORY_CACHE.clear()
    _SEMANTIC_CACHE.clear()

    company = Company(
        id="comp-lat-1",
        name="StrideLab",
        slug="stridelab",
        industry="E-Commerce",
        escalation_contact="support@stridelab.example",
        plan="pro",
        monthly_quota=2000,
    )
    tpl = AgentTemplate(
        id="tpl-sup-1",
        name="Support Specialist",
        slug="support-forge",
        category="Customer Support",
        short_description="Support agent",
        detailed_description="Support agent",
        runtime_type="support_forge",
        default_instructions="Answer strictly from approved company knowledge.",
        default_fallback_message="I couldn't verify that from our approved knowledge.",
        publication_status="published",
    )
    agent = Agent(
        id="agent-lat-1",
        company_id=company.id,
        template_id=tpl.id,
        name="StrideLab Assistant",
        status="published",
        knowledge_version=1,
        created_by="user-test-1",
        configuration={
            "has_catalog": True,
            "escalation_contact": "support@stridelab.example",
            "operating_hours": "9 AM - 6 PM IST",
            "fallback_message": "I couldn't verify that from our approved knowledge.",
        },
    )
    db.add_all([company, tpl, agent])
    db.commit()

    def _seed_existing_session(session_id: str, user_text: str, assistant_text: str, human_takeover: bool = False):
        conv = Conversation(
            id=f"conv-{session_id}",
            company_id=company.id,
            agent_id=agent.id,
            session_id=session_id,
            channel="widget",
            title=user_text[:40],
            human_takeover=human_takeover,
        )
        db.add(conv)
        db.flush()
        db.add(Message(conversation_id=conv.id, role="user", content=user_text, sources=[]))
        db.add(Message(conversation_id=conv.id, role="assistant", content=assistant_text, sources=[]))
        db.commit()
        return conv

    try:
        yield db, company, agent, _seed_existing_session
    finally:
        db.close()
        engine.dispose()
        agent_runtime._RUNTIME_COMPANY_CACHE.clear()
        agent_runtime._RUNTIME_AGENT_CACHE.clear()
        agent_runtime._RUNTIME_TEMPLATE_CACHE.clear()
        _IN_MEMORY_CACHE.clear()
        _SEMANTIC_CACHE.clear()
        production_cache.invalidate_agent_cache("comp-lat-1", "agent-lat-1", clear_pg=False)


def _make_fake_provider(chunks, last_meta=None):
    provider = MagicMock()
    provider.model_name = "fake-llm"
    provider.last_stream_meta = last_meta or {
        "model": "fake-llm",
        "input_tokens": 10,
        "output_tokens": 10,
        "estimated_cost": 0.0,
    }

    def _stream(**kwargs):
        for ch in chunks:
            yield ch

    provider.generate_chat_response_stream = MagicMock(side_effect=_stream)
    provider.generate_chat_response = MagicMock(
        return_value=AIResponse(
            content="".join(chunks),
            input_tokens=10,
            output_tokens=10,
            model="fake-llm",
            latency_ms=5,
            estimated_cost=0.0,
        )
    )
    return provider


def _make_runtime(db, provider):
    runtime = AgentRuntime(db)
    runtime.provider = provider
    return runtime


def test_thanks_and_bye_mid_chat_never_call_llm(pipeline_env, caplog):
    db, company, agent, seed_session = pipeline_env
    seed_session("sess-greet-1", "What is your return policy?", "30-day free returns.")

    fake_provider = _make_fake_provider(["SHOULD NOT BE CALLED"])
    runtime = _make_runtime(db, fake_provider)

    with caplog.at_level(logging.INFO, logger="agentforge.runtime"):
        with patch("app.services.knowledge_service.KnowledgeService.search_knowledge") as mock_search, \
             patch("app.services.knowledge_service.encode_query_cached") as mock_embed:
            for msg, expected_word in [("thanks", "welcome"), ("bye!", "goodbye")]:
                events = _parse_sse(
                    list(runtime.execute_chat_stream(company.id, agent.id, msg, channel="widget", session_id="sess-greet-1"))
                )
                delta_text = "".join(e.get("text", "") for e in events if e.get("type") == "delta")
                done = next(e for e in events if e.get("type") == "done")
                assert expected_word in delta_text.lower()
                assert done["tier"] == "tier1_greeting"
                assert fake_provider.generate_chat_response_stream.call_count == 0
                assert mock_search.call_count == 0
                assert mock_embed.call_count == 0

    assert "session_type=existing" in caplog.text


def test_talk_to_human_mid_chat_triggers_handoff(pipeline_env):
    db, company, agent, seed_session = pipeline_env
    seed_session("sess-ho-1", "Tell me about HyperMax shoes", "HyperMax is a lightweight running shoe.")

    fake_provider = _make_fake_provider(["SHOULD NOT BE CALLED"])
    runtime = _make_runtime(db, fake_provider)

    with patch("app.services.knowledge_service.KnowledgeService.search_knowledge") as mock_search:
        events = _parse_sse(
            list(runtime.execute_chat_stream(company.id, agent.id, "talk to a human", channel="widget", session_id="sess-ho-1"))
        )
    done = next(e for e in events if e.get("type") == "done")
    assert done["tier"] == "handoff_intent"
    assert done["offer_handoff"] is True
    assert done["handoff_reason"] == "user_requested"
    assert fake_provider.generate_chat_response_stream.call_count == 0
    assert mock_search.call_count == 0


def test_followup_how_much_is_it_bypasses_cache_and_searches_once(pipeline_env):
    db, company, agent, seed_session = pipeline_env
    seed_session("sess-fu-1", "Tell me about HyperMax running shoes", "HyperMax is our flagship shoe.")

    # Seed cache for the EXACT string "how much is it?" to prove it is NOT served from cache
    production_cache.set_l1_exact(
        company.id,
        agent.id,
        "how much is it?",
        {"response": "WRONG CACHED ANSWER", "sources": [{"title": "Stale", "snippet": "stale"}]},
        knowledge_version=1,
    )

    search_calls = []

    def _fake_search(db, company_id, agent_id, query, top_k=3, query_embedding=None):
        search_calls.append(query)
        return [{"title": "HyperMax Doc", "snippet": "HyperMax running shoes cost $49.", "score": 0.82, "source_type": "document"}]

    fake_provider = _make_fake_provider(["The HyperMax running shoes cost $49."])
    runtime = _make_runtime(db, fake_provider)

    with patch("app.services.knowledge_service.KnowledgeService.search_knowledge", side_effect=_fake_search), \
         patch("app.services.catalog_service.CatalogService.search_products", return_value=[]), \
         patch("app.services.knowledge_service.encode_query_cached", return_value=[0.0] * 384):
        events = _parse_sse(
            list(runtime.execute_chat_stream(company.id, agent.id, "how much is it?", channel="widget", session_id="sess-fu-1"))
        )

    delta_text = "".join(e.get("text", "") for e in events if e.get("type") == "delta")
    done = next(e for e in events if e.get("type") == "done")
    assert "WRONG CACHED ANSWER" not in delta_text
    assert "$49" in delta_text
    assert done["cached"] is False
    # Must resolve pronouns BEFORE the first search and search EXACTLY ONCE
    assert len(search_calls) == 1
    assert "HyperMax running shoes" in search_calls[0]
    assert "how much is it?" in search_calls[0]
    # Because this answer was generated WITH prior chat history, it must NOT be cached
    assert db.query(ResponseCache).filter(ResponseCache.agent_id == agent.id).count() == 0


def test_repeated_standalone_question_in_existing_session_hits_cache_text_before_products(pipeline_env):
    db, company, agent, seed_session = pipeline_env
    # Seed a live product referenced by the cached answer
    prod = Product(
        id="prod-1",
        company_id=company.id,
        agent_id=agent.id,
        external_id="sku-hm-1",
        title="HyperMax Shoe",
        price=49.0,
        currency="$",
        in_stock=True,
        inventory_quantity=12,
        is_active=True,
    )
    db.add(prod)
    db.commit()

    doc_and_prod_sources = [
        {"title": "Return Policy", "snippet": "You can return items within 30 days.", "score": 0.9, "source_type": "document"},
        {"title": "[P1] HyperMax Shoe", "snippet": "Title: HyperMax Shoe | Price: $49 | Stock: IN STOCK (12 units)", "source_type": "product", "product_id": "prod-1"},
    ]

    # Turn 1: standalone question in a brand-new session populates cache (no prior history!)
    fake_provider = _make_fake_provider(["You can return items within 30 days."])
    runtime = _make_runtime(db, fake_provider)
    with patch("app.services.knowledge_service.KnowledgeService.search_knowledge", return_value=[doc_and_prod_sources[0]]), \
         patch("app.services.catalog_service.CatalogService.search_products", return_value=[{"id": "prod-1", "title": "HyperMax Shoe", "price": 49.0, "currency": "$", "in_stock": True, "inventory_quantity": 12}]), \
         patch("app.services.knowledge_service.encode_query_cached", return_value=[0.0] * 384):
        list(runtime.execute_chat_stream(company.id, agent.id, "What is the return policy?", channel="widget", session_id=None))

    assert fake_provider.generate_chat_response_stream.call_count == 1

    # Turn 2: repeat standalone question in an EXISTING session with prior messages
    seed_session("sess-stand-1", "Hello there", "Hi! How can I help?")
    events = _parse_sse(
        list(runtime.execute_chat_stream(company.id, agent.id, "What is the return policy?", channel="widget", session_id="sess-stand-1"))
    )
    done = next(e for e in events if e.get("type") == "done")
    assert done["cached"] is True
    assert fake_provider.generate_chat_response_stream.call_count == 1

    # Verify cache hits emit text (delta) BEFORE live product data (products)
    types_order = [e["type"] for e in events]
    assert "delta" in types_order and "products" in types_order
    assert types_order.index("delta") < types_order.index("products")


def test_active_human_takeover_pauses_reply(pipeline_env):
    db, company, agent, seed_session = pipeline_env
    seed_session("sess-to-1", "Help with order", "Sure, checking.", human_takeover=True)

    fake_provider = _make_fake_provider(["SHOULD NOT BE CALLED"])
    runtime = _make_runtime(db, fake_provider)

    with patch("app.services.knowledge_service.KnowledgeService.search_knowledge") as mock_search:
        for msg in ["What is the return policy?", "thanks", "talk to a human"]:
            events = _parse_sse(
                list(runtime.execute_chat_stream(company.id, agent.id, msg, channel="test", session_id="sess-to-1"))
            )
            done = next(e for e in events if e.get("type") == "done")
            delta_text = "".join(e.get("text", "") for e in events if e.get("type") == "delta")
            assert done["human_takeover"] is True
            assert "team has joined" in delta_text.lower()
            assert fake_provider.generate_chat_response_stream.call_count == 0
            assert mock_search.call_count == 0


def test_answer_with_dollar_49_streams_without_stalling(pipeline_env):
    db, company, agent, _ = pipeline_env

    # Split deliberately right after "$49" with a delayed follow-up chunk to prove "$49" is NOT buffered
    chunk_times = []

    def _delayed_stream(**kwargs):
        yield "The plan costs $49"
        time.sleep(0.35)
        yield " per month."

    fake_provider = _make_fake_provider([])
    fake_provider.generate_chat_response_stream = MagicMock(side_effect=_delayed_stream)
    runtime = _make_runtime(db, fake_provider)

    t0 = time.perf_counter()
    with patch("app.services.knowledge_service.KnowledgeService.search_knowledge", return_value=[{"title": "Pricing", "snippet": "The plan costs $49 per month.", "score": 0.9, "source_type": "document"}]), \
         patch("app.services.catalog_service.CatalogService.search_products", return_value=[]), \
         patch("app.services.knowledge_service.encode_query_cached", return_value=[0.0] * 384):
        for raw in runtime.execute_chat_stream(company.id, agent.id, "How much is the starter plan?", channel="test", session_id=None):
            line = raw.strip()
            if line.startswith("data: "):
                evt = json.loads(line[6:])
                if evt.get("type") == "delta":
                    chunk_times.append((time.perf_counter() - t0, evt["text"]))

    assert len(chunk_times) >= 2
    first_elapsed, first_text = chunk_times[0]
    assert "$49" in first_text
    # Must arrive well BEFORE the 0.35s delay completes
    assert first_elapsed < 0.25, f"Expected '$49' to stream immediately, got {first_elapsed:.3f}s"


def test_math_buffer_and_rs_499_sentence_boundary_helpers():
    # Single '$' never stalls
    assert _has_incomplete_real_delimiter("Costs $49") is False
    assert _has_incomplete_real_delimiter("$") is False
    # Genuine incomplete math delimiters DO hold
    assert _has_incomplete_real_delimiter("Equation $$x^2") is True
    assert _has_incomplete_real_delimiter(r"Value \[x + 1") is True
    assert _has_incomplete_real_delimiter(r"Inline \(a+b") is True
    assert _has_incomplete_real_delimiter("Result [[PRODUCTS:P1") is True
    # "Rs. 499" must NOT split as a sentence boundary
    assert _has_real_sentence_end("The shoe costs Rs. 499") is False
    assert _has_real_sentence_end("The shoe costs Rs. 499 in stock. ") is True
    assert _has_real_sentence_end("Try e.g. HyperMax") is False
    # Context-dependency detection
    assert _needs_conversation_context("how much is it?") is True
    assert _needs_conversation_context("what about size 9?") is True
    assert _needs_conversation_context("What is the return policy?") is False
    assert _needs_conversation_context("Does this store offer COD?") is False
    resolved, changed = _resolve_retrieval_query(
        "how much is it?",
        [{"role": "user", "content": "Tell me about HyperMax shoes"}],
    )
    assert changed is True
    assert "HyperMax shoes" in resolved


def test_web_search_enforces_shared_timeout_budget():
    seen_timeouts = []

    class _TimeoutClient:
        def __init__(self, timeout=None, follow_redirects=False):
            seen_timeouts.append(timeout)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, *args, **kwargs):
            time.sleep(0.9)
            raise TimeoutError("simulated timeout")

        def get(self, *args, **kwargs):
            raise TimeoutError("simulated timeout")

    WebSearchService._SEARCH_CACHE_MAX_ENTRIES = 256
    with patch("app.services.web_search_service.httpx.Client", _TimeoutClient):
        t0 = time.perf_counter()
        res = WebSearchService.search_web("unique-timeout-probe-xyz-99", timeout_sec=1.5)
        elapsed = time.perf_counter() - t0

    assert res == []
    assert elapsed < 1.8
    assert seen_timeouts and seen_timeouts[0] <= 1.5
    if len(seen_timeouts) == 2:
        assert seen_timeouts[1] < 1.0


def test_gemini_timeout_yields_fallback_message():
    provider = GeminiProvider.__new__(GeminiProvider)
    provider.model_name = "gemini-3.5-flash-lite"
    provider.last_stream_meta = None
    provider._model_cooldown_until = {}

    async def _hang(*args, **kwargs):
        raise asyncio.TimeoutError("simulated 4s watchdog timeout")

    mock_aio = MagicMock()
    mock_aio.models.generate_content_stream = _hang
    provider.client = MagicMock(aio=mock_aio)

    async def _collect():
        out = []
        async for piece in provider.generate_chat_response_stream_async(
            system_prompt="sys",
            messages=[{"role": "user", "content": "hi"}],
            context_sources=[{"title": "Doc", "snippet": "raw snippet"}],
            fallback_message="Custom timeout fallback.",
            route_mode="fast",
        ):
            out.append(piece)
        return out

    with patch("app.core.config.settings.OPENAI_API_KEY", None):
        pieces = asyncio.run(_collect())

    assert pieces == ["Custom timeout fallback."]
    assert provider.last_stream_meta["timed_out"] is True
    assert "gemini-3.5-flash-lite" in provider._model_cooldown_until
