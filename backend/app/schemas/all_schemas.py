import re
from pydantic import BaseModel, EmailStr, Field, ConfigDict, field_validator
from typing import Optional, List, Dict, Any, Union, Literal
from datetime import datetime

EMAIL_FORMAT_RE = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")
HEX_COLOR_3_RE = re.compile(r"^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$")
HEX_COLOR_6_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
WIDGET_LOGO_URL_RE = re.compile(
    r"^(https?://[^\s<>\"']+|data:image/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+)$",
    re.IGNORECASE,
)
COVER_PHOTO_URL_RE = re.compile(
    r"^(https?://[^\s<>\"']+|data:image/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+)$",
    re.IGNORECASE,
)

DEFAULT_WIDGET_THEME: Dict[str, Any] = {
    "preset": "midnight_coral",
    "layout_style": "classic",
    "primary_color": "#15112B",
    "accent_color": "#FF6B4A",
    "surface_mode": "light",
    "corner_style": "rounded",
    "font_style": "modern",
    "header_style": "gradient",
    "launcher_style": "pill",
    "launcher_label": "Chat with us",
    "position": "bottom-right",
    "nudge_message": "Hi! Have a question? Ask us anything.",
    "tagline": "",
    "starter_prompts": [],
    "qr_cta": "Scan to chat with us",
    "show_ai_disclaimer": False,
    "require_terms": False,
    "terms_url": "",
    "terms_label": "",
}

_ALLOWED_PRESETS = {"midnight_coral", "minimal_light", "obsidian_dark", "ocean_glass", "warm_sand", "botanical", "custom"}
_ALLOWED_LAYOUTS = {"classic", "concierge"}
_ALLOWED_SURFACES = {"light", "dark"}
_ALLOWED_CORNERS = {"sharp", "rounded", "pill"}
_ALLOWED_FONTS = {"modern", "inter", "jakarta", "editorial", "playful", "tech"}
_ALLOWED_HEADERS = {"gradient", "solid", "minimal"}
_ALLOWED_LAUNCHERS = {"circle", "pill"}
_ALLOWED_POSITIONS = {"bottom-right", "bottom-left"}
_SAFE_HTTP_URL_RE = re.compile(r"^https?://[^\s<>\"']+$", re.IGNORECASE)


def _clean_http_url(value: Any, max_len: int = 300) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = value.strip()
    if not cleaned or len(cleaned) > max_len:
        return ""
    return cleaned if _SAFE_HTTP_URL_RE.match(cleaned) else ""


def _normalize_hex_color(value: Any, fallback: str) -> str:
    if not isinstance(value, str):
        return fallback
    cleaned = value.strip()
    m3 = HEX_COLOR_3_RE.match(cleaned)
    if m3:
        return f"#{m3.group(1)*2}{m3.group(2)*2}{m3.group(3)*2}".upper()
    if HEX_COLOR_6_RE.match(cleaned):
        return cleaned.upper()
    return fallback


def _clean_text(value: Any, max_len: int, fallback: str = "") -> str:
    if not isinstance(value, str):
        return fallback
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", value).strip()[:max_len]


def sanitize_widget_theme(raw: Any) -> Dict[str, Any]:
    src = raw if isinstance(raw, dict) else {}
    preset = src.get("preset") if isinstance(src.get("preset"), str) else DEFAULT_WIDGET_THEME["preset"]
    if preset not in _ALLOWED_PRESETS:
        preset = DEFAULT_WIDGET_THEME["preset"]

    layout_style = src.get("layout_style") if src.get("layout_style") in _ALLOWED_LAYOUTS else DEFAULT_WIDGET_THEME["layout_style"]
    surface_mode = src.get("surface_mode") if src.get("surface_mode") in _ALLOWED_SURFACES else DEFAULT_WIDGET_THEME["surface_mode"]
    corner_style = src.get("corner_style") if src.get("corner_style") in _ALLOWED_CORNERS else DEFAULT_WIDGET_THEME["corner_style"]
    font_style = src.get("font_style") if src.get("font_style") in _ALLOWED_FONTS else DEFAULT_WIDGET_THEME["font_style"]
    header_style = src.get("header_style") if src.get("header_style") in _ALLOWED_HEADERS else DEFAULT_WIDGET_THEME["header_style"]
    launcher_style = src.get("launcher_style") if src.get("launcher_style") in _ALLOWED_LAUNCHERS else DEFAULT_WIDGET_THEME["launcher_style"]
    position = src.get("position") if src.get("position") in _ALLOWED_POSITIONS else DEFAULT_WIDGET_THEME["position"]

    raw_prompts = src.get("starter_prompts")
    prompts: List[str] = []
    if isinstance(raw_prompts, list):
        for item in raw_prompts:
            cleaned = _clean_text(item, 60)
            if cleaned and cleaned not in prompts:
                prompts.append(cleaned)
            if len(prompts) >= 4:
                break

    launcher_label = _clean_text(src.get("launcher_label"), 24, DEFAULT_WIDGET_THEME["launcher_label"]) or DEFAULT_WIDGET_THEME["launcher_label"]
    qr_cta = _clean_text(src.get("qr_cta"), 40, DEFAULT_WIDGET_THEME["qr_cta"]) or DEFAULT_WIDGET_THEME["qr_cta"]

    return {
        "preset": preset,
        "layout_style": layout_style,
        "primary_color": _normalize_hex_color(src.get("primary_color"), DEFAULT_WIDGET_THEME["primary_color"]),
        "accent_color": _normalize_hex_color(src.get("accent_color"), DEFAULT_WIDGET_THEME["accent_color"]),
        "surface_mode": surface_mode,
        "corner_style": corner_style,
        "font_style": font_style,
        "header_style": header_style,
        "launcher_style": launcher_style,
        "launcher_label": launcher_label,
        "position": position,
        "nudge_message": _clean_text(src.get("nudge_message"), 90, ""),
        "tagline": _clean_text(src.get("tagline"), 120, ""),
        "starter_prompts": prompts,
        "qr_cta": qr_cta,
        "show_ai_disclaimer": bool(src.get("show_ai_disclaimer", False)),
        "require_terms": bool(src.get("require_terms", False)),
        "terms_url": _clean_http_url(src.get("terms_url"), 300),
        "terms_label": _clean_text(src.get("terms_label"), 160, ""),
    }


def sanitize_widget_logo_safe(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned or len(cleaned) > 512_000:
        return None
    if WIDGET_LOGO_URL_RE.match(cleaned):
        return cleaned
    return None


def sanitize_cover_photo_safe(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned or len(cleaned) > 1_200_000:
        return None
    if COVER_PHOTO_URL_RE.match(cleaned):
        return cleaned
    return None


def _validate_widget_configuration(v: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(v)
    if "escalation_contact" in out:
        out["escalation_contact"] = _validate_optional_support_email(out.get("escalation_contact")) or ""
    if "widget_theme" in out:
        out["widget_theme"] = sanitize_widget_theme(out.get("widget_theme"))
    if "welcome_message" in out and out.get("welcome_message") is not None:
        out["welcome_message"] = _clean_text(out.get("welcome_message"), 300, "")
    if "widget_logo" in out:
        raw_logo = out.get("widget_logo")
        if raw_logo is None or (isinstance(raw_logo, str) and not raw_logo.strip()):
            out["widget_logo"] = None
        else:
            safe_logo = sanitize_widget_logo_safe(raw_logo)
            if not safe_logo:
                raise ValueError("Widget logo must be a valid https:// URL or image upload under 500 KB.")
            out["widget_logo"] = safe_logo
    if "cover_photo" in out:
        raw_cover = out.get("cover_photo")
        if raw_cover is None or (isinstance(raw_cover, str) and not raw_cover.strip()):
            out["cover_photo"] = None
        else:
            safe_cover = sanitize_cover_photo_safe(raw_cover)
            if not safe_cover:
                raise ValueError("Cover photo must be a valid https:// URL or raster image upload under 900 KB.")
            out["cover_photo"] = safe_cover
    return out


def _validate_optional_support_email(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Customer Support Email must be a valid email address (e.g. support@yourcompany.com).")
    cleaned = value.strip()
    if not cleaned:
        return None
    if not EMAIL_FORMAT_RE.match(cleaned):
        raise ValueError("Customer Support Email must be a valid email address (e.g. support@yourcompany.com).")
    return cleaned

# --- Auth ---
class UserRegister(BaseModel):
    email: EmailStr
    full_name: str
    password: str = Field(..., min_length=6)
    bootstrap_key: Optional[str] = None  # Optional: only needed to grant platform admin status

class AdminBootstrapRequest(BaseModel):
    email: EmailStr
    full_name: str
    password: str = Field(..., min_length=6)
    bootstrap_key: str

class UserLogin(BaseModel):
    email: EmailStr
    password: str

class UserProfileResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    email: str
    full_name: str
    is_platform_admin: bool
    created_at: datetime

class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserProfileResponse
    company: Optional[Union['CompanyResponse', Dict[str, Any]]] = None

class ForgotPasswordRequest(BaseModel):
    email: EmailStr

class ResetPasswordRequest(BaseModel):
    email: EmailStr
    reset_token: str
    new_password: str = Field(..., min_length=6)

# --- Company / Workspace ---
class CompanyCreate(BaseModel):
    name: str
    industry: Optional[str] = None
    website: Optional[str] = None
    description: Optional[str] = None
    primary_goal: Optional[str] = None
    preferred_language: str = "English"
    escalation_contact: Optional[str] = None
    logo_url: Optional[str] = None

    @field_validator("escalation_contact")
    @classmethod
    def validate_escalation_contact(cls, v: Optional[str]) -> Optional[str]:
        return _validate_optional_support_email(v)

class CompanyUpdate(BaseModel):
    name: Optional[str] = None
    industry: Optional[str] = None
    website: Optional[str] = None
    description: Optional[str] = None
    primary_goal: Optional[str] = None
    preferred_language: Optional[str] = None
    escalation_contact: Optional[str] = None
    logo_url: Optional[str] = None
    billing_email: Optional[str] = None
    gst_number: Optional[str] = None

    @field_validator("escalation_contact")
    @classmethod
    def validate_escalation_contact(cls, v: Optional[str]) -> Optional[str]:
        return _validate_optional_support_email(v)

class CompanyResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    slug: str
    industry: Optional[str] = None
    website: Optional[str] = None
    description: Optional[str] = None
    primary_goal: Optional[str] = None
    preferred_language: str
    escalation_contact: Optional[str] = None
    logo_url: Optional[str] = None
    billing_email: Optional[str] = None
    gst_number: Optional[str] = None
    subscription_status: str = "active"
    current_period_end: Optional[datetime] = None
    monthly_quota: int
    plan: str = "free"
    role: str = "owner"
    created_at: datetime

# --- Agent Templates ---
class AgentTemplateBase(BaseModel):
    name: str
    slug: str
    category: str
    short_description: str
    detailed_description: str
    icon: str = "Bot"
    features: List[str] = []
    example_use_cases: List[str] = []
    required_setup_fields: List[Dict[str, Any]] = []
    required_knowledge_sources: List[str] = []
    default_instructions: str
    default_fallback_message: str
    allowed_capabilities: List[str] = []
    runtime_type: str = "support_forge"
    version: str = "1.0.0"
    publication_status: str = "draft"

class AgentTemplateCreate(AgentTemplateBase):
    pass

class AgentTemplateUpdate(BaseModel):
    name: Optional[str] = None
    slug: Optional[str] = None
    category: Optional[str] = None
    short_description: Optional[str] = None
    detailed_description: Optional[str] = None
    icon: Optional[str] = None
    features: Optional[List[str]] = None
    example_use_cases: Optional[List[str]] = None
    required_setup_fields: Optional[List[Dict[str, Any]]] = None
    required_knowledge_sources: Optional[List[str]] = None
    default_instructions: Optional[str] = None
    default_fallback_message: Optional[str] = None
    allowed_capabilities: Optional[List[str]] = None
    runtime_type: Optional[str] = None
    version: Optional[str] = None
    publication_status: Optional[str] = None

class AgentTemplateResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    slug: str
    category: str
    short_description: str
    detailed_description: str
    icon: str
    features: List[Any]
    example_use_cases: List[Any]
    required_setup_fields: List[Any]
    required_knowledge_sources: List[Any]
    default_instructions: Optional[str] = None
    default_fallback_message: str
    allowed_capabilities: List[Any]
    runtime_type: str
    version: str
    publication_status: str
    created_at: datetime

# --- Agent Instances ---
class AgentCreate(BaseModel):
    template_id: str
    name: Optional[str] = None  # Defaults to template name if not provided
    configuration: Dict[str, Any] = {}

    @field_validator("configuration")
    @classmethod
    def validate_configuration_email(cls, v: Dict[str, Any]) -> Dict[str, Any]:
        if isinstance(v, dict):
            return _validate_widget_configuration(v)
        return v

class AgentUpdate(BaseModel):
    name: Optional[str] = None
    configuration: Optional[Dict[str, Any]] = None
    status: Optional[Literal["draft", "ready_to_test", "ready_to_publish", "published", "paused"]] = None

    @field_validator("configuration")
    @classmethod
    def validate_configuration_email(cls, v: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        if isinstance(v, dict):
            return _validate_widget_configuration(v)
        return v

class AgentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    company_id: str
    template_id: str
    template_name: Optional[str] = None
    template_slug: Optional[str] = None
    template_icon: Optional[str] = None
    template_version: str
    name: str
    configuration: Dict[str, Any]
    knowledge_status: str
    knowledge_version: int = 1
    status: str
    created_at: datetime
    updated_at: datetime

# --- Knowledge: Documents & FAQs ---
class FAQCreate(BaseModel):
    question: str
    answer: str

class FAQUpdate(BaseModel):
    question: Optional[str] = None
    answer: Optional[str] = None

class FAQResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    question: str
    answer: str
    created_at: datetime
    updated_at: datetime

class DocumentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    filename: str
    content_type: str
    size_bytes: int
    processing_status: str
    error_message: Optional[str] = None
    created_at: datetime

# --- Chat & Testing ---
class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=8000)
    session_id: Optional[str] = None

class ChatSource(BaseModel):
    title: str
    snippet: str
    source_type: str  # "document" or "faq"
    url: Optional[str] = None

class ChatResponse(BaseModel):
    message: str
    session_id: str
    sources: List[ChatSource] = []
    products: List[Dict[str, Any]] = []
    latency_ms: int = 0
    channel: str = "test"
    cached: Optional[bool] = False
    message_id: Optional[str] = None
    is_fallback: Optional[bool] = False
    offer_handoff: Optional[bool] = False
    handoff_reason: Optional[str] = None
    human_takeover: Optional[bool] = False

# --- Deployments & API Credentials ---
class DeploymentCreate(BaseModel):
    deployment_type: Literal["api", "widget"]
    allowed_domains: List[str] = ["*"]

class DeploymentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    agent_id: str
    deployment_type: str
    public_id: str
    allowed_domains: List[str]
    status: str
    created_at: datetime

class ApiKeyCreate(BaseModel):
    name: str
    agent_id: Optional[str] = None
    scopes: List[str] = ["chat:invoke"]

class ApiKeyResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    agent_id: Optional[str] = None
    credential_prefix: str
    scopes: List[str]
    is_active: bool
    created_at: datetime

class ApiKeyCreatedResponse(ApiKeyResponse):
    raw_key: str

class WidgetSessionRequest(BaseModel):
    public_agent_id: str
    origin: Optional[str] = None

class WidgetThemeResponse(BaseModel):
    preset: str = "midnight_coral"
    layout_style: str = "classic"
    primary_color: str = "#15112B"
    accent_color: str = "#FF6B4A"
    surface_mode: str = "light"
    corner_style: str = "rounded"
    font_style: str = "modern"
    header_style: str = "gradient"
    launcher_style: str = "pill"
    launcher_label: str = "Chat with us"
    position: str = "bottom-right"
    nudge_message: str = "Hi! Have a question? Ask us anything."
    tagline: str = ""
    starter_prompts: List[str] = []
    qr_cta: str = "Scan to chat with us"
    show_ai_disclaimer: bool = False
    require_terms: bool = False
    terms_url: str = ""
    terms_label: str = ""

class WidgetConfigResponse(BaseModel):
    agent_name: str
    company_name: Optional[str] = None
    company_logo: Optional[str] = None
    widget_logo: Optional[str] = None
    cover_photo: Optional[str] = None
    welcome_message: Optional[str] = None
    add_to_cart_mode: Optional[str] = "event"
    show_branding: bool = True
    theme: WidgetThemeResponse = Field(default_factory=WidgetThemeResponse)

class WidgetSessionResponse(BaseModel):
    session_token: str
    session_id: str
    agent_name: str
    company_name: Optional[str] = None
    company_logo: Optional[str] = None
    welcome_message: str
    widget_logo: Optional[str] = None
    cover_photo: Optional[str] = None
    add_to_cart_mode: Optional[str] = "event"
    show_branding: bool = True
    theme: WidgetThemeResponse = Field(default_factory=WidgetThemeResponse)

# --- Usage & Conversations ---
class MessageResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    role: str
    content: str
    sources: List[Any] = []
    latency_ms: Optional[int] = None
    status: str
    feedback: Optional[int] = None
    feedback_comment: Optional[str] = None
    is_fallback: bool = False
    created_at: datetime

class ConversationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    session_id: str
    channel: str
    title: Optional[str] = None
    human_takeover: bool = False
    handoff_status: str = "none"
    handoff_reason: Optional[str] = None
    handoff_requested_at: Optional[datetime] = None
    lead_name: Optional[str] = None
    lead_email: Optional[str] = None
    lead_phone: Optional[str] = None
    message_count: int = 0
    created_at: datetime
    updated_at: datetime
    messages: Optional[List[MessageResponse]] = None

class UsageSummaryResponse(BaseModel):
    total_messages: int
    total_input_tokens: int
    total_output_tokens: int
    estimated_total_cost: float
    monthly_quota: int
    quota_remaining: int
    quota_percentage: float
    plan: Optional[str] = "free"
    plan_name: Optional[str] = "Free"
    recent_events: List[Dict[str, Any]] = []


# --- Commerce & Live Catalog Sync ---
class ProductVariantSchema(BaseModel):
    id: str
    sku: Optional[str] = None
    label: str
    price: Optional[float] = None
    compare_at_price: Optional[float] = None
    in_stock: bool = True
    inventory_quantity: Optional[int] = None


class ProductCreate(BaseModel):
    external_id: Optional[str] = None
    sku: Optional[str] = None
    handle: Optional[str] = None
    title: str = Field(..., min_length=1, max_length=500)
    description: Optional[str] = None
    category: Optional[str] = None
    brand: Optional[str] = None
    tags: List[str] = []
    price: float = Field(0.0, ge=0.0)
    compare_at_price: Optional[float] = Field(None, ge=0.0)
    currency: str = "₹"
    in_stock: bool = True
    inventory_quantity: Optional[int] = None
    image_url: Optional[str] = None
    product_url: Optional[str] = None
    variants: List[ProductVariantSchema] = []


class ProductUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    category: Optional[str] = None
    brand: Optional[str] = None
    tags: Optional[List[str]] = None
    price: Optional[float] = Field(None, ge=0.0)
    compare_at_price: Optional[float] = Field(None, ge=0.0)
    currency: Optional[str] = None
    in_stock: Optional[bool] = None
    inventory_quantity: Optional[int] = None
    image_url: Optional[str] = None
    product_url: Optional[str] = None
    variants: Optional[List[ProductVariantSchema]] = None


class ProductResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    external_id: Optional[str] = None
    sku: Optional[str] = None
    handle: Optional[str] = None
    title: str
    description: Optional[str] = None
    category: Optional[str] = None
    brand: Optional[str] = None
    tags: List[Any] = []
    price: float
    compare_at_price: Optional[float] = None
    currency: str
    in_stock: bool
    inventory_quantity: Optional[int] = None
    image_url: Optional[str] = None
    product_url: Optional[str] = None
    variants: List[Any] = []
    source_platform: str
    stock_accuracy: str = "exact"
    is_active: bool = True
    last_synced_at: datetime
    created_at: datetime
    updated_at: datetime


class PaginatedProductsResponse(BaseModel):
    items: List[ProductResponse]
    total: int
    page: int
    page_size: int
    total_pages: int
    pending_embeddings: int = 0


class CatalogIntegrationSave(BaseModel):
    provider: Literal["shopify", "woocommerce", "custom_api"] = "shopify"
    store_url: Optional[str] = None
    access_token: Optional[str] = None
    api_secret: Optional[str] = None
    webhook_secret: Optional[str] = None
    currency: str = "₹"
    add_to_cart_mode: Literal["event", "shopify_ajax", "product_link"] = "event"
    auto_sync_interval_minutes: int = Field(0, ge=0, le=1440)


class CatalogIntegrationResponse(BaseModel):
    agent_id: str
    provider: str
    store_url: Optional[str] = None
    has_access_token: bool = False
    has_api_secret: bool = False
    webhook_secret: str
    shopify_webhook_url: str
    woocommerce_webhook_url: str
    custom_sync_webhook_url: str
    pull_webhook_url: str
    currency: str
    add_to_cart_mode: str
    auto_sync_interval_minutes: int = 0
    status: str
    last_synced_at: Optional[datetime] = None
    last_sync_count: int = 0
    last_error: Optional[str] = None


class CatalogSyncResponse(BaseModel):
    synced_count: int
    deleted_count: int = 0
    provider: str
    message: str
