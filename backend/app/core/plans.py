"""
Single source of truth for Ragentric subscription plans and workspace quotas.
"""
from typing import Dict, Any

PLAN_CONFIG: Dict[str, Dict[str, Any]] = {
    "free": {
        "name": "Free",
        "slug": "free",
        "monthly_quota": 70,
        "messages_per_month": 70,
        "max_agents": 3,
        "max_upload_mb": 10,
        "max_seats": 1,
        "powered_by_badge": True,
        "api_keys_enabled": False,
        "whatsapp_enabled": False,
        "instagram_enabled": False,
        "price_usd": 0.0,
        "price_inr": 0,
        "features": [
            "70 AI messages / month",
            "Up to 3 AI agents",
            "Document knowledge base (PDF / TXT / MD up to 10MB)",
            "Web chat widget (with Ragentric badge)",
            "High-speed semantic retrieval",
            "Community support",
        ],
        "highlight": False,
    },
    "pro": {
        "name": "Pro",
        "slug": "pro",
        "monthly_quota": 2000,
        "messages_per_month": 2000,
        "max_agents": 25,
        "max_upload_mb": 100,
        "max_seats": 5,
        "powered_by_badge": False,
        "api_keys_enabled": True,
        "whatsapp_enabled": True,
        "instagram_enabled": True,
        "price_usd": 8.5,
        "price_inr": 699,
        "features": [
            "2,000 AI messages / month — shared across ALL your agents",
            "Up to 25 AI agents & 5 team seats",
            "Instagram DM Automation (1-click Connect)",
            "REST API key deployments",
            "Remove 'Powered by Ragentric' badge & custom logo",
            "Live Shopify / WooCommerce catalog sync",
            "Full ROI, CSAT & cache analytics",
            "Priority email support",
        ],
        "highlight": True,
    },
    "growth": {
        "name": "Growth",
        "slug": "growth",
        "monthly_quota": 10000,
        "messages_per_month": 10000,
        "max_agents": 100,
        "max_upload_mb": 100,
        "max_seats": 15,
        "powered_by_badge": False,
        "api_keys_enabled": True,
        "whatsapp_enabled": True,
        "instagram_enabled": True,
        "price_usd": 39.0,
        "price_inr": 2999,
        "features": [
            "10,000 AI messages / month — shared across ALL your agents",
            "Up to 100 AI agents & 15 team seats",
            "Instagram DM Automation & WhatsApp ready",
            "White-label widget & REST streaming API",
            "Dedicated catalog auto-sync & Slack/email handoff",
            "GST invoicing & priority SLA support",
        ],
        "highlight": False,
    },
}

PLAN_QUOTAS: Dict[str, int] = {
    slug: cfg["monthly_quota"] for slug, cfg in PLAN_CONFIG.items()
}


def get_plan_config(plan: str | None) -> Dict[str, Any]:
    return PLAN_CONFIG.get((plan or "free").lower(), PLAN_CONFIG["free"])


def get_plan_quota_value(plan: str | None) -> int:
    return get_plan_config(plan)["monthly_quota"]
