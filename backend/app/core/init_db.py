import logging
from sqlalchemy import text, inspect
from sqlalchemy.orm import Session
from app.core.database import engine, Base, SessionLocal, ensure_pg_schema_upgrades
from app.models.entities import AgentTemplate

logger = logging.getLogger("agentforge.init_db")


def _ensure_schema_columns():
    """Idempotently add newly introduced columns to existing tables on Postgres & SQLite."""
    dialect_name = engine.dialect.name
    column_specs = [
        ("companies", "messages_used", "INTEGER NOT NULL DEFAULT 0"),
        ("companies", "quota_period", "VARCHAR(7)"),
        ("companies", "logo_url", "TEXT"),
        ("companies", "subscription_id", "VARCHAR(120)"),
        ("companies", "subscription_status", "VARCHAR(40) NOT NULL DEFAULT 'active'"),
        ("companies", "current_period_end", "TIMESTAMP WITH TIME ZONE"),
        ("companies", "billing_email", "VARCHAR(255)"),
        ("companies", "gst_number", "VARCHAR(40)"),
        ("documents", "storage_key", "VARCHAR(512)"),
        ("agents", "knowledge_version", "INTEGER NOT NULL DEFAULT 1"),
        ("document_chunks", "faq_id", "VARCHAR(36)"),
        ("usage_events", "retrieval_ms", "INTEGER"),
        ("usage_events", "ttft_ms", "INTEGER"),
        ("usage_events", "cache_hit", "BOOLEAN NOT NULL DEFAULT FALSE"),
        ("usage_events", "request_id", "VARCHAR(64)"),
        ("audit_events", "request_id", "VARCHAR(64)"),
        ("response_cache", "knowledge_version", "INTEGER NOT NULL DEFAULT 1"),
        ("catalog_integrations", "auto_sync_interval_minutes", "INTEGER NOT NULL DEFAULT 0"),
        ("products", "stock_accuracy", "VARCHAR(30) NOT NULL DEFAULT 'exact'"),
        ("products", "is_active", "BOOLEAN NOT NULL DEFAULT TRUE"),
        ("products", "sync_generation_id", "VARCHAR(64)"),
        ("conversations", "human_takeover", "BOOLEAN NOT NULL DEFAULT FALSE"),
        ("conversations", "handoff_status", "VARCHAR(30) NOT NULL DEFAULT 'none'"),
        ("conversations", "handoff_reason", "VARCHAR(255)"),
        ("conversations", "handoff_requested_at", "TIMESTAMP WITH TIME ZONE"),
        ("conversations", "lead_name", "VARCHAR(255)"),
        ("conversations", "lead_email", "VARCHAR(255)"),
        ("conversations", "lead_phone", "VARCHAR(64)"),
        ("messages", "feedback", "INTEGER"),
        ("messages", "feedback_comment", "TEXT"),
        ("messages", "is_fallback", "BOOLEAN NOT NULL DEFAULT FALSE"),
    ]
    with engine.begin() as conn:
        if dialect_name == "postgresql":
            stmts = [
                f"ALTER TABLE {tbl} ADD COLUMN IF NOT EXISTS {col} {ddl};"
                for tbl, col, ddl in column_specs
            ]
            for stmt in stmts:
                conn.execute(text(stmt))
            conn.execute(text("""
                DO $$
                BEGIN
                    IF to_regclass('public.semantic_cache') IS NOT NULL THEN
                        ALTER TABLE semantic_cache ADD COLUMN IF NOT EXISTS knowledge_version INTEGER NOT NULL DEFAULT 1;
                    END IF;
                END $$;
            """))
        else:
            insp = inspect(conn)
            for tbl, col, ddl in column_specs:
                if not insp.has_table(tbl):
                    continue
                existing = {c["name"] for c in insp.get_columns(tbl)}
                if col not in existing:
                    sqlite_ddl = (
                        ddl.replace("BOOLEAN NOT NULL DEFAULT FALSE", "INTEGER NOT NULL DEFAULT 0")
                        .replace("BOOLEAN NOT NULL DEFAULT TRUE", "INTEGER NOT NULL DEFAULT 1")
                    )
                    conn.execute(text(f"ALTER TABLE {tbl} ADD COLUMN {col} {sqlite_ddl};"))


def init_db():
    from app.core.config import settings
    if getattr(settings, "USE_ALEMBIC", False):
        return
    Base.metadata.create_all(bind=engine)
    try:
        _ensure_schema_columns()
        ensure_pg_schema_upgrades()
    except Exception:
        pass
    db: Session = SessionLocal()
    try:
        support_features = [
            "Grounded answers strictly from your approved company documents and FAQs",
            "Built-in live Shopify, WooCommerce & API catalog sync with interactive product cards and real-time stock/price",
            "Polite, honest fallback when an answer is not in your knowledge base",
            "Customizable business hours and customer support email instructions",
            "Deployable in seconds via website chat widget, WhatsApp, or secure REST API",
            "Full conversation history, knowledge gaps, CSAT, and ROI analytics",
        ]
        support_capabilities = ["knowledge_search", "catalog_search", "live_inventory_sync", "human_escalation"]
        support_sources = [
            "Upload documents (PDF, TXT, MD) or enter FAQs",
            "Optional: Connect Shopify/WooCommerce, push via webhook/API, or upload a product CSV/JSON",
        ]

        # Check if Ragentric Support Specialist exists
        support_forge = db.query(AgentTemplate).filter(AgentTemplate.slug.in_(["ragentric-support-specialist", "support-forge"])).first()
        if not support_forge:
            support_forge = AgentTemplate(
                name="Ragentric Support Specialist",
                slug="ragentric-support-specialist",
                category="Customer Support",
                short_description="An AI customer support agent backed by your approved docs, FAQs, and built-in live Shopify/WooCommerce product catalog sync—rendering real-time pricing, stock, and interactive product cards.",
                detailed_description="Ragentric Support Specialist is a ready-made AI customer support and shopping assistant for businesses, online stores, coaching centres, and service providers. It ingests your company documents and FAQs and optionally connects directly to Shopify, WooCommerce, webhooks, or CSV/JSON catalogs so policies, prices, variants, and stock availability are always accurate 24/7.",
                icon="Headphones",
                features=support_features,
                example_use_cases=[
                    "E-commerce store answering policy, shipping, sizing, and live product questions with interactive variant cards",
                    "Dental clinic or coaching studio providing opening hours, service descriptions and fee structures",
                    "SaaS company providing 24/7 onboarding answers to customers"
                ],
                required_setup_fields=[
                    {"name": "tone", "label": "Tone of voice", "type": "select", "options": ["Friendly and professional", "Warm and empathetic", "Concise and direct"]},
                    {"name": "business_hours", "label": "Business Hours", "type": "text", "placeholder": "e.g. Mon-Fri 9am - 6pm EST"},
                    {"name": "escalation_contact", "label": "Customer Support Email", "type": "email", "placeholder": "e.g. help@yourcompany.com"}
                ],
                required_knowledge_sources=support_sources,
                default_instructions="You are a Ragentric Support Specialist, the dedicated AI Customer Support Agent for this business. Provide warm, accurate, and structured assistance strictly based on approved company knowledge and live synced product catalog data (when connected). Always format responses in clean Markdown with direct answers, bullet points for details, and bold highlights. Never invent answers, prices, discounts, or stock counts. When uncertain, politely guide the customer to human support.",
                default_fallback_message="I couldn't verify that information from our verified company knowledge. Please contact our team directly for confirmation.",
                allowed_capabilities=support_capabilities,
                runtime_type="support_forge",
                version="1.1.0",
                publication_status="published"
            )
            db.add(support_forge)
            db.flush()
        else:
            existing_caps = list(support_forge.allowed_capabilities or [])
            for cap in support_capabilities:
                if cap not in existing_caps:
                    existing_caps.append(cap)
            if set(existing_caps) != set(support_forge.allowed_capabilities or []):
                support_forge.allowed_capabilities = existing_caps
                support_forge.features = support_features
                support_forge.required_knowledge_sources = support_sources
                support_forge.short_description = "An AI customer support agent backed by your approved docs, FAQs, and built-in live Shopify/WooCommerce product catalog sync—rendering real-time pricing, stock, and interactive product cards."
                support_forge.detailed_description = "Ragentric Support Specialist is a ready-made AI customer support and shopping assistant for businesses, online stores, coaching centres, and service providers. It ingests your company documents and FAQs and optionally connects directly to Shopify, WooCommerce, webhooks, or CSV/JSON catalogs so policies, prices, variants, and stock availability are always accurate 24/7."
                support_forge.version = "1.1.0"

        agentic_features = [
            "Semantic & keyword retrieval across uploaded documents",
            "Built-in live Shopify, WooCommerce & API catalog sync with interactive product cards and real-time stock/price",
            "Automated passage reranking and confidence evaluation",
            "Autonomous browser search fallback when documents lack sufficient evidence",
            "Direct web citation & external source attribution with URLs",
            "Instant response optimization for fast lookups",
        ]
        agentic_capabilities = ["knowledge_search", "catalog_search", "live_inventory_sync", "web_browser_research", "human_escalation"]
        agentic_sources = [
            "Upload documents (PDF, TXT, MD) or enter FAQs",
            "Optional: Connect Shopify/WooCommerce, push via webhook/API, or upload a product CSV/JSON",
        ]

        # Check if Ragentric Agentic template exists (slug retained for DB backwards compatibility)
        agentic_forge = db.query(AgentTemplate).filter(AgentTemplate.slug == "agentic-forge").first()
        if not agentic_forge:
            agentic_forge = AgentTemplate(
                name="Ragentric Agentic",
                slug="agentic-forge",
                category="Web Research & Knowledge",
                short_description="An AI research agent that retrieves answers from uploaded documents and your live Shopify/WooCommerce product catalog, automatically falling back to browser search when needed.",
                detailed_description="Ragentric Agentic is an AI research assistant that intelligently combines uploaded documents, optional live store catalog sync (Shopify, WooCommerce, webhooks, CSV/JSON with real-time price/stock product cards), and autonomous browser search fallback whenever internal sources lack sufficient evidence.",
                icon="Sparkles",
                features=agentic_features,
                example_use_cases=[
                    "E-commerce brand combining live product catalog cards, policy docs, and real-time web research",
                    "Technical customer support needing both private product documentation and latest web release notes",
                    "Market research and competitive intelligence answering company queries plus external market data",
                    "Consulting firm answering client queries grounded in internal files with live web research fallback"
                ],
                required_setup_fields=[
                    {"name": "tone", "label": "Tone of voice", "type": "select", "options": ["Analytical and concise", "Friendly and professional", "Executive and direct"]},
                    {"name": "search_depth", "label": "Web Search Depth", "type": "select", "options": ["Comprehensive (Top 4 results)", "Fast (Top 2 results)"]},
                    {"name": "escalation_contact", "label": "Customer Support Email", "type": "email", "placeholder": "e.g. agentic@yourcompany.com"}
                ],
                required_knowledge_sources=agentic_sources,
                default_instructions="You are Ragentric Agentic, an intelligent AI research assistant. First evaluate internal company knowledge and live synced product catalog data (when connected). If internal sources have sufficient evidence, provide a grounded answer formatted with clear structured Markdown (summary lead-in, bullet points, bold key terms) and exact live prices/stock. If internal sources lack evidence, utilize external browser research to answer accurately, formatting findings into structured bullet points with URL citations.",
                default_fallback_message="I searched our company knowledge base, product catalog, and external web research, but could not verify sufficient information for this inquiry.",
                allowed_capabilities=agentic_capabilities,
                runtime_type="agentic_forge",
                version="1.1.0",
                publication_status="published"
            )
            db.add(agentic_forge)
            db.flush()
        else:
            existing_acaps = list(agentic_forge.allowed_capabilities or [])
            for cap in agentic_capabilities:
                if cap not in existing_acaps:
                    existing_acaps.append(cap)
            if (
                set(existing_acaps) != set(agentic_forge.allowed_capabilities or [])
                or agentic_forge.name == "AgenticForge"
                or agentic_forge.category == "Agentic RAG & Web Research"
                or "RAG" in (agentic_forge.short_description or "")
                or "RAG" in (agentic_forge.detailed_description or "")
                or "RAG" in (agentic_forge.default_instructions or "")
                or "AgenticForge" in (agentic_forge.detailed_description or "")
                or "AgenticForge" in (agentic_forge.default_instructions or "")
            ):
                agentic_forge.name = "Ragentric Agentic"
                agentic_forge.allowed_capabilities = existing_acaps
                agentic_forge.category = "Web Research & Knowledge"
                agentic_forge.features = agentic_features
                agentic_forge.required_knowledge_sources = agentic_sources
                agentic_forge.short_description = "An AI research agent that retrieves answers from uploaded documents and your live Shopify/WooCommerce product catalog, automatically falling back to browser search when needed."
                agentic_forge.detailed_description = "Ragentric Agentic is an AI research assistant that intelligently combines uploaded documents, optional live store catalog sync (Shopify, WooCommerce, webhooks, CSV/JSON with real-time price/stock product cards), and autonomous browser search fallback whenever internal sources lack sufficient evidence."
                agentic_forge.default_instructions = "You are Ragentric Agentic, an intelligent AI research assistant. First evaluate internal company knowledge and live synced product catalog data (when connected). If internal sources have sufficient evidence, provide a grounded answer formatted with clear structured Markdown (summary lead-in, bullet points, bold key terms) and exact live prices/stock. If internal sources lack evidence, utilize external browser research to answer accurately, formatting findings into structured bullet points with URL citations."
                agentic_forge.version = "1.1.0"

        # Retire the standalone Commerce / Catalog Specialist template (catalog & store sync now live in both remaining agents)
        commerce_tpl = db.query(AgentTemplate).filter(
            (AgentTemplate.slug == "commerce-catalog-specialist") | (AgentTemplate.runtime_type == "commerce_forge")
        ).first()
        if commerce_tpl:
            from app.models.entities import Agent
            legacy_agents = db.query(Agent).filter(Agent.template_id == commerce_tpl.id).all()
            for ag in legacy_agents:
                ag.template_id = support_forge.id
                cfg = dict(ag.configuration or {}) if isinstance(ag.configuration, dict) else {}
                cfg["has_catalog"] = True
                ag.configuration = cfg
            db.flush()
            db.delete(commerce_tpl)
            db.flush()
            try:
                from app.api.templates import invalidate_template_caches
                invalidate_template_caches()
            except Exception:
                pass
            try:
                from app.services import agent_runtime
                agent_runtime._RUNTIME_TEMPLATE_CACHE.clear()
                agent_runtime._RUNTIME_AGENT_CACHE.clear()
            except Exception:
                pass

        # Seed Coming Soon templates in Agent Catalog
        coming_soon_templates = [
            {
                "name": "Sales & Lead Specialist",
                "slug": "sales-lead-specialist",
                "category": "Sales & Leads",
                "short_description": "Qualify inbound leads, answer pricing inquiries, and capture contact details automatically.",
                "detailed_description": "Engages website visitors, identifies their budget and buying timeline, answers high-level sales questions, and books demos directly into your CRM.",
                "icon": "TrendingUp",
                "features": ["Lead qualification questions", "CRM contact capture", "Pricing calculator", "Calendar booking"],
                "runtime_type": "sales_forge",
                "publication_status": "coming_soon"
            },
            {
                "name": "Booking & Scheduling Assistant",
                "slug": "booking-scheduling-assistant",
                "category": "Scheduling",
                "short_description": "Automate appointment bookings, rescheduling, and calendar management with real-time availability.",
                "detailed_description": "Connects to Google Calendar and Outlook to guide customers through booking appointments without double bookings.",
                "icon": "Calendar",
                "features": ["Calendar synchronization", "Automated reminders", "Timezone adjustment"],
                "runtime_type": "booking_forge",
                "publication_status": "coming_soon"
            },
            {
                "name": "Customer Feedback & NPS Collector",
                "slug": "feedback-nps-collector",
                "category": "Feedback",
                "short_description": "Collect customer sentiment, NPS scores, and qualitative feedback through conversational interviews.",
                "detailed_description": "Interviews customers after checkout or service delivery to capture actionable insights and customer sentiment.",
                "icon": "Smile",
                "features": ["Conversational surveys", "Sentiment analysis", "NPS calculation"],
                "runtime_type": "survey_forge",
                "publication_status": "coming_soon"
            }
        ]

        for item in coming_soon_templates:
            existing = db.query(AgentTemplate).filter(AgentTemplate.slug == item["slug"]).first()
            if not existing:
                t = AgentTemplate(
                    name=item["name"],
                    slug=item["slug"],
                    category=item["category"],
                    short_description=item["short_description"],
                    detailed_description=item["detailed_description"],
                    icon=item["icon"],
                    features=item["features"],
                    example_use_cases=["Available upon release."],
                    required_setup_fields=[],
                    required_knowledge_sources=[],
                    default_instructions="Template runtime under active development.",
                    default_fallback_message="Under development.",
                    allowed_capabilities=[],
                    runtime_type=item["runtime_type"],
                    version="0.9.0",
                    publication_status=item["publication_status"]
                )
                db.add(t)

        db.commit()
    finally:
        db.close()

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    init_db()
    logger.info("Database initialized and templates seeded.")
