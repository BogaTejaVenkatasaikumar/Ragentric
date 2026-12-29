import uuid
from datetime import datetime, timezone
from sqlalchemy import (
    Column, String, Boolean, DateTime, Integer, Float, Text, ForeignKey, JSON, Index
)
from sqlalchemy.types import TypeDecorator
from sqlalchemy.orm import backref, relationship
from app.core.database import Base

try:
    from pgvector.sqlalchemy import Vector as _PgVector
except ImportError:
    _PgVector = None


class EmbeddingVectorType(TypeDecorator):
    """Dialect-aware embedding column: pgvector on PostgreSQL, TEXT JSON on SQLite."""
    impl = Text
    cache_ok = True

    def __init__(self, dim: int = 384):
        super().__init__()
        self.dim = dim

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql" and _PgVector is not None:
            return dialect.type_descriptor(_PgVector(self.dim))
        return dialect.type_descriptor(Text())

def generate_uuid() -> str:
    return str(uuid.uuid4())

def utc_now() -> datetime:
    return datetime.now(timezone.utc)

class Profile(Base):
    __tablename__ = "profiles"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    email = Column(String(255), unique=True, nullable=False, index=True)
    full_name = Column(String(255), nullable=False)
    password_hash = Column(String(255), nullable=True)  # Nullable: Supabase manages passwords
    is_platform_admin = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    memberships = relationship("CompanyMember", back_populates="user", cascade="all, delete-orphan")


class Company(Base):
    __tablename__ = "companies"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(255), nullable=False)
    slug = Column(String(255), unique=True, nullable=False, index=True)
    industry = Column(String(255), nullable=True)
    website = Column(String(255), nullable=True)
    description = Column(Text, nullable=True)
    primary_goal = Column(String(255), nullable=True)
    preferred_language = Column(String(50), default="English", nullable=False)
    escalation_contact = Column(String(255), nullable=True)
    logo_url = Column(Text, nullable=True)
    monthly_quota = Column(Integer, default=70, nullable=False)
    messages_used = Column(Integer, default=0, nullable=False)
    quota_period = Column(String(7), nullable=True)  # YYYY-MM for monthly rollover reset
    plan = Column(String(50), default="free", nullable=False)  # free | pro | growth
    plan_quota = Column(Integer, nullable=True)  # None = use PLAN_QUOTAS default
    subscription_id = Column(String(120), nullable=True, index=True)
    subscription_status = Column(String(40), default="active", nullable=False)  # active | past_due | cancelled | expired
    current_period_end = Column(DateTime(timezone=True), nullable=True)
    billing_email = Column(String(255), nullable=True)
    gst_number = Column(String(40), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    members = relationship("CompanyMember", back_populates="company", cascade="all, delete-orphan")
    agents = relationship("Agent", back_populates="company", cascade="all, delete-orphan")
    credentials = relationship("ApiCredential", back_populates="company", cascade="all, delete-orphan")


class CompanyMember(Base):
    __tablename__ = "company_members"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(String(36), ForeignKey("profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    role = Column(String(50), default="owner", nullable=False)  # owner, admin, member
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)

    company = relationship("Company", back_populates="members")
    user = relationship("Profile", back_populates="memberships")


class WorkspaceInvite(Base):
    __tablename__ = "workspace_invites"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    email = Column(String(255), nullable=False, index=True)
    role = Column(String(50), default="member", nullable=False)  # admin | member
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    invited_by = Column(String(36), ForeignKey("profiles.id", ondelete="SET NULL"), nullable=True)
    status = Column(String(30), default="pending", nullable=False)  # pending | accepted | revoked
    expires_at = Column(DateTime(timezone=True), nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)


class AgentTemplate(Base):
    __tablename__ = "agent_templates"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(255), nullable=False)
    slug = Column(String(255), unique=True, nullable=False, index=True)
    category = Column(String(100), nullable=False)
    short_description = Column(String(500), nullable=False)
    detailed_description = Column(Text, nullable=False)
    icon = Column(String(100), default="Bot", nullable=False)
    features = Column(JSON, default=list, nullable=False)
    example_use_cases = Column(JSON, default=list, nullable=False)
    required_setup_fields = Column(JSON, default=list, nullable=False)
    required_knowledge_sources = Column(JSON, default=list, nullable=False)
    default_instructions = Column(Text, nullable=False)
    default_fallback_message = Column(Text, nullable=False)
    allowed_capabilities = Column(JSON, default=list, nullable=False)
    runtime_type = Column(String(100), default="support_forge", nullable=False)
    version = Column(String(50), default="1.0.0", nullable=False)
    publication_status = Column(String(50), default="draft", nullable=False)  # draft, published, unpublished, archived, coming_soon
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    agents = relationship("Agent", back_populates="template")


class Agent(Base):
    __tablename__ = "agents"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    template_id = Column(String(36), ForeignKey("agent_templates.id"), nullable=False, index=True)
    template_version = Column(String(50), default="1.0.0", nullable=False)
    name = Column(String(255), nullable=False)
    configuration = Column(JSON, default=dict, nullable=False)
    knowledge_status = Column(String(50), default="draft", nullable=False)  # draft, processing, ready, failed
    knowledge_version = Column(Integer, default=1, nullable=False)
    status = Column(String(50), default="draft", nullable=False)  # draft, ready_to_test, ready_to_publish, published, paused
    created_by = Column(String(36), ForeignKey("profiles.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    company = relationship("Company", back_populates="agents")
    template = relationship("AgentTemplate", back_populates="agents")
    documents = relationship("Document", back_populates="agent", cascade="all, delete-orphan")
    faqs = relationship("FAQ", back_populates="agent", cascade="all, delete-orphan")
    products = relationship("Product", back_populates="agent", cascade="all, delete-orphan")
    deployments = relationship("Deployment", back_populates="agent", cascade="all, delete-orphan")


class Document(Base):
    __tablename__ = "documents"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    filename = Column(String(255), nullable=False)
    content_type = Column(String(100), nullable=False)
    size_bytes = Column(Integer, nullable=False)
    processing_status = Column(String(50), default="pending", nullable=False)  # pending, processing, ready, failed
    extracted_text = Column(Text, nullable=True)
    provider_file_id = Column(String(255), nullable=True)
    storage_key = Column(String(512), nullable=True)
    error_message = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    agent = relationship("Agent", back_populates="documents")
    chunks = relationship("DocumentChunk", back_populates="document", cascade="all, delete-orphan")


class DocumentChunk(Base):
    """
    Persistent Document Chunk with Vector Embedding Cache.
    Pre-chunks text and caches embeddings at ingestion time.
    At query time, only the single incoming query is embedded.
    """
    __tablename__ = "document_chunks"
    __table_args__ = (
        Index("idx_chunks_tenant", "company_id", "agent_id"),
    )

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    document_id = Column(String(36), ForeignKey("documents.id", ondelete="CASCADE"), nullable=True, index=True)
    faq_id = Column(String(36), ForeignKey("faqs.id", ondelete="CASCADE"), nullable=True, index=True)
    document_title = Column(Text, nullable=True)
    section_title = Column(Text, nullable=True)
    page_number = Column(Integer, default=1)
    chunk_index = Column(Integer, nullable=False, default=0)
    breadcrumb = Column(Text, nullable=True)
    title = Column(Text, nullable=True)
    content = Column(Text, nullable=False)
    embedding = Column(EmbeddingVectorType(384), nullable=True)  # Native pgvector on Postgres, TEXT on SQLite
    embedding_model = Column(String(100), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)

    document = relationship("Document", back_populates="chunks")
    faq = relationship("FAQ")


class FAQ(Base):
    __tablename__ = "faqs"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    question = Column(String(500), nullable=False)
    answer = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    agent = relationship("Agent", back_populates="faqs")


class Deployment(Base):
    __tablename__ = "deployments"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    deployment_type = Column(String(50), nullable=False)  # api, widget
    public_id = Column(String(64), unique=True, nullable=False, index=True)
    allowed_domains = Column(JSON, default=lambda: ["*"], nullable=False)
    status = Column(String(50), default="active", nullable=False)  # active, revoked
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    agent = relationship("Agent", back_populates="deployments")


class ApiCredential(Base):
    __tablename__ = "api_credentials"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=True, index=True)
    name = Column(String(255), nullable=False)
    credential_prefix = Column(String(20), nullable=False)
    key_hash = Column(String(64), nullable=False, index=True)
    scopes = Column(JSON, default=lambda: ["chat:invoke"], nullable=False)
    is_active = Column(Boolean, default=True, nullable=False)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)

    company = relationship("Company", back_populates="credentials")


class Conversation(Base):
    __tablename__ = "conversations"
    __table_args__ = (
        Index("ix_conversations_lookup", "company_id", "agent_id", "session_id"),
    )

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    session_id = Column(String(100), nullable=False, index=True)
    channel = Column(String(50), default="test", nullable=False)  # test, api, widget
    title = Column(String(255), nullable=True)
    human_takeover = Column(Boolean, default=False, nullable=False)
    handoff_status = Column(String(30), default="none", nullable=False)  # none | requested | escalated | resolved
    handoff_reason = Column(String(255), nullable=True)
    handoff_requested_at = Column(DateTime(timezone=True), nullable=True)
    lead_name = Column(String(255), nullable=True)
    lead_email = Column(String(255), nullable=True)
    lead_phone = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    messages = relationship("Message", back_populates="conversation", cascade="all, delete-orphan")


class Message(Base):
    __tablename__ = "messages"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    conversation_id = Column(String(36), ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False, index=True)
    role = Column(String(50), nullable=False)  # user, assistant, system
    content = Column(Text, nullable=False)
    sources = Column(JSON, default=list, nullable=False)
    latency_ms = Column(Integer, nullable=True)
    status = Column(String(50), default="success", nullable=False)  # success | human | error
    feedback = Column(Integer, nullable=True)  # 1 = thumbs up, -1 = thumbs down
    feedback_comment = Column(Text, nullable=True)
    is_fallback = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)

    conversation = relationship("Conversation", back_populates="messages")


class UsageEvent(Base):
    __tablename__ = "usage_events"
    __table_args__ = (
        Index("ix_usage_events_company_created", "company_id", "created_at"),
    )

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    model = Column(String(100), nullable=False)
    input_tokens = Column(Integer, default=0, nullable=False)
    output_tokens = Column(Integer, default=0, nullable=False)
    retrieval_count = Column(Integer, default=0, nullable=False)
    estimated_cost = Column(Float, default=0.0, nullable=False)
    latency_ms = Column(Integer, default=0, nullable=False)
    retrieval_ms = Column(Integer, nullable=True)
    ttft_ms = Column(Integer, nullable=True)
    cache_hit = Column(Boolean, default=False, nullable=False)
    request_id = Column(String(64), nullable=True, index=True)
    request_status = Column(String(50), default="success", nullable=False)  # success, error, quota_exceeded
    channel = Column(String(50), default="test", nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)


class AuditEvent(Base):
    __tablename__ = "audit_events"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="SET NULL"), nullable=True, index=True)
    actor_id = Column(String(36), ForeignKey("profiles.id", ondelete="SET NULL"), nullable=True)
    action = Column(String(100), nullable=False)
    resource_type = Column(String(100), nullable=False)
    resource_id = Column(String(100), nullable=False)
    request_id = Column(String(64), nullable=True, index=True)
    metadata_json = Column(JSON, default=dict, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)


class ResponseCache(Base):
    """
    Caches AI responses for repeated/semantically-similar questions per agent.
    Avoids redundant Gemini API calls — returns cached answer instantly.
    Cache key: SHA-256 of (company_id + agent_id + knowledge_version + normalized_question).
    TTL: 24 hours by default (configurable via CACHE_TTL_HOURS in .env).
    """
    __tablename__ = "response_cache"
    __table_args__ = (
        Index("ix_response_cache_lookup", "company_id", "agent_id", "knowledge_version", "cache_key"),
    )

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    knowledge_version = Column(Integer, default=1, nullable=False)
    cache_key = Column(String(64), nullable=False, index=True)  # SHA-256 hex
    question_normalized = Column(Text, nullable=False)          # lowercased, stripped question
    answer = Column(Text, nullable=False)                       # cached AI response text
    sources_json = Column(JSON, default=list, nullable=True)    # cached source citations
    hit_count = Column(Integer, default=0, nullable=False)      # how many times served from cache
    input_tokens_saved = Column(Integer, default=0, nullable=False)
    output_tokens_saved = Column(Integer, default=0, nullable=False)
    cost_saved = Column(Float, default=0.0, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)


class ProcessedWebhook(Base):
    """Tracks processed billing webhook events for idempotent upgrades."""
    __tablename__ = "processed_webhooks"

    event_id = Column(String(128), primary_key=True)
    provider = Column(String(50), default="razorpay", nullable=False)
    company_id = Column(String(36), nullable=True, index=True)
    payload_hash = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)


class WhatsAppIntegration(Base):
    """
    Stores per-agent WhatsApp Business Cloud API credentials and webhook settings.
    One row per agent. Credentials are stored encrypted (AES-256-GCM) in production.
    """
    __tablename__ = "whatsapp_integrations"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, unique=True, index=True)

    # Meta WhatsApp Cloud API credentials (provided by user from Meta Developer Console)
    phone_number_id = Column(String(64), nullable=True)       # Meta Phone Number ID
    business_phone = Column(String(30), nullable=True)        # e.g. +919876543210
    access_token = Column(Text, nullable=True)                # Long-lived Meta System User Token
    waba_id = Column(String(64), nullable=True)               # WhatsApp Business Account ID (optional)

    # Webhook handshake: a unique secure token per agent to verify Meta webhook calls
    verify_token = Column(String(64), nullable=False)

    # Status: pending_verification | active | paused | error
    status = Column(String(30), default="pending_verification", nullable=False)
    last_error = Column(Text, nullable=True)

    # Stats
    messages_received = Column(Integer, default=0, nullable=False)
    messages_sent = Column(Integer, default=0, nullable=False)
    last_message_at = Column(DateTime(timezone=True), nullable=True)

    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    agent = relationship("Agent", backref=backref("whatsapp_integration", uselist=False, cascade="all, delete-orphan"))


class InstagramIntegration(Base):
    """
    Stores per-agent Instagram DM integration connected via Meta Unified Login (OAuth).
    One global webhook routes incoming DMs to the matching agent by ig_user_id.
    Access tokens are encrypted at rest with Fernet (encrypt_secret).
    """
    __tablename__ = "instagram_integrations"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, unique=True, index=True)

    # Instagram Professional account identity (routes incoming webhooks)
    ig_user_id = Column(String(64), nullable=False, unique=True, index=True)
    page_id = Column(String(64), nullable=True)
    ig_username = Column(String(120), nullable=True)
    account_name = Column(String(255), nullable=True)
    profile_pic_url = Column(Text, nullable=True)

    # Encrypted Meta access token (SUAT / long-lived token)
    access_token = Column(Text, nullable=True)
    token_expires_at = Column(DateTime(timezone=True), nullable=True)

    # Status: active | paused | error | expired
    status = Column(String(30), default="active", nullable=False)
    last_error = Column(Text, nullable=True)

    # Stats
    messages_received = Column(Integer, default=0, nullable=False)
    messages_sent = Column(Integer, default=0, nullable=False)
    last_message_at = Column(DateTime(timezone=True), nullable=True)

    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    agent = relationship("Agent", backref=backref("instagram_integration", uselist=False, cascade="all, delete-orphan"))


class Product(Base):
    """
    Structured e-commerce / catalog item with live inventory, variant pricing,
    media URLs, and 384-d semantic embedding for hybrid search.
    """
    __tablename__ = "products"
    __table_args__ = (
        Index("ix_products_tenant_agent", "company_id", "agent_id"),
        Index("ix_products_ext", "company_id", "agent_id", "external_id"),
    )

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    external_id = Column(String(128), nullable=True, index=True)
    sku = Column(String(128), nullable=True, index=True)
    handle = Column(String(255), nullable=True)
    title = Column(String(500), nullable=False)
    description = Column(Text, nullable=True)
    category = Column(String(255), nullable=True)
    brand = Column(String(255), nullable=True)
    tags = Column(JSON, default=list, nullable=False)
    price = Column(Float, default=0.0, nullable=False)
    compare_at_price = Column(Float, nullable=True)
    currency = Column(String(16), default="₹", nullable=False)
    in_stock = Column(Boolean, default=True, nullable=False)
    inventory_quantity = Column(Integer, nullable=True)
    image_url = Column(Text, nullable=True)
    product_url = Column(Text, nullable=True)
    variants = Column(JSON, default=list, nullable=False)
    source_platform = Column(String(50), default="manual", nullable=False)  # shopify | woocommerce | api | csv | manual
    stock_accuracy = Column(String(30), default="exact", nullable=False)  # exact | boolean_only
    is_active = Column(Boolean, default=True, nullable=False)
    sync_generation_id = Column(String(64), nullable=True)
    embedding = Column(EmbeddingVectorType(384), nullable=True)
    last_synced_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    agent = relationship("Agent", back_populates="products")
    variant_rows = relationship("ProductVariant", back_populates="product", cascade="all, delete-orphan")


class ProductVariant(Base):
    """
    Normalized per-SKU / per-size variant table for fast SQL price/stock filtering
    and O(1) warehouse inventory_levels/update lookups at 10k-500k+ SKU scale.
    Mirrored into Product.variants JSON for fast zero-join widget rendering.
    """
    __tablename__ = "product_variants"
    __table_args__ = (
        Index("ix_product_variants_inv_lookup", "company_id", "agent_id", "inventory_item_id"),
        Index("ix_product_variants_sku_lookup", "company_id", "agent_id", "sku"),
        Index("ix_product_variants_filter", "product_id", "in_stock", "price"),
    )

    id = Column(String(36), primary_key=True, default=generate_uuid)
    product_id = Column(String(36), ForeignKey("products.id", ondelete="CASCADE"), nullable=False, index=True)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    external_variant_id = Column(String(128), nullable=False)
    inventory_item_id = Column(String(128), nullable=True)
    sku = Column(String(128), nullable=True)
    label = Column(String(255), nullable=False, default="Default")
    price = Column(Float, default=0.0, nullable=False)
    compare_at_price = Column(Float, nullable=True)
    in_stock = Column(Boolean, default=True, nullable=False)
    inventory_quantity = Column(Integer, nullable=True)
    locations = Column(JSON, default=dict, nullable=False)
    location_updated_at = Column(JSON, default=dict, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    product = relationship("Product", back_populates="variant_rows")


class WebhookDelivery(Base):
    """Stores processed webhook IDs & resource timestamps for idempotency and ordering."""
    __tablename__ = "webhook_deliveries"
    __table_args__ = (
        Index("ix_webhook_deliveries_agent_topic", "agent_id", "topic", "resource_key"),
    )

    id = Column(String(128), primary_key=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    topic = Column(String(100), nullable=False)
    resource_key = Column(String(160), nullable=True)
    triggered_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)


class CatalogIntegration(Base):
    """
    Stores per-agent Shopify / WooCommerce / Custom Webhook catalog sync settings.
    API tokens and webhook signing secrets are encrypted at rest with Fernet.
    """
    __tablename__ = "catalog_integrations"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, unique=True, index=True)
    provider = Column(String(50), default="custom_api", nullable=False)  # shopify | woocommerce | custom_api
    store_url = Column(String(500), nullable=True)
    access_token_enc = Column(Text, nullable=True)
    api_secret_enc = Column(Text, nullable=True)
    webhook_secret_enc = Column(Text, nullable=False)
    currency = Column(String(16), default="₹", nullable=False)
    add_to_cart_mode = Column(String(50), default="event", nullable=False)  # event | shopify_ajax | product_link
    auto_sync_interval_minutes = Column(Integer, default=0, nullable=False)  # 0 = manual/webhook-only, >0 = periodic auto-pull
    status = Column(String(30), default="active", nullable=False)  # active | paused | error
    last_synced_at = Column(DateTime(timezone=True), nullable=True)
    last_sync_count = Column(Integer, default=0, nullable=False)
    last_error = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    agent = relationship("Agent", backref=backref("catalog_integration", uselist=False, cascade="all, delete-orphan"))


class KnowledgeGap(Base):
    """
    Clustered unanswered / fallback / negative-feedback questions per agent
    so merchants can turn top recurring gaps into verified FAQs in 1 click.
    """
    __tablename__ = "knowledge_gaps"
    __table_args__ = (
        Index("ix_knowledge_gaps_lookup", "company_id", "agent_id", "cluster_key"),
        Index("ix_knowledge_gaps_status_hits", "company_id", "agent_id", "status", "hit_count"),
    )

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    cluster_key = Column(String(64), nullable=False, index=True)
    canonical_question = Column(Text, nullable=False)
    sample_questions = Column(JSON, default=list, nullable=False)
    reason = Column(String(40), default="no_knowledge", nullable=False)  # no_knowledge | numerical_guardrail | fallback_reply | negative_csat
    hit_count = Column(Integer, default=1, nullable=False)
    status = Column(String(30), default="open", nullable=False)  # open | resolved_faq | dismissed
    resolved_faq_id = Column(String(36), ForeignKey("faqs.id", ondelete="SET NULL"), nullable=True)
    last_seen_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)


class AnalyticsEvent(Base):
    """
    Outcome & Commerce ROI events: product card views, variant clicks,
    Add-to-Cart clicks, chat-assisted revenue conversions, CSAT, leads, and handoffs.
    """
    __tablename__ = "analytics_events"
    __table_args__ = (
        Index("ix_analytics_events_company_type_created", "company_id", "event_type", "created_at"),
        Index("ix_analytics_events_agent_created", "agent_id", "created_at"),
    )

    id = Column(String(36), primary_key=True, default=generate_uuid)
    company_id = Column(String(36), ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id = Column(String(36), ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    session_id = Column(String(100), nullable=True, index=True)
    conversation_id = Column(String(36), ForeignKey("conversations.id", ondelete="SET NULL"), nullable=True)
    event_type = Column(String(50), nullable=False, index=True)
    product_id = Column(String(64), nullable=True)
    variant_id = Column(String(128), nullable=True)
    revenue_amount = Column(Float, default=0.0, nullable=False)
    currency = Column(String(16), default="₹", nullable=False)
    metadata_json = Column(JSON, default=dict, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now, nullable=False)

