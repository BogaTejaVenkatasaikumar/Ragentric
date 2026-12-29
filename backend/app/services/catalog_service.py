"""
Commerce & Live Catalog Service for Ragentric.

Provides:
  - Shopify GraphQL Admin API (2026-07) + Storefront JSON fallback + HMAC webhooks
  - WooCommerce REST v3 (full & modified_after incremental) + HMAC webhooks
  - Custom JSON Feed / CSV / JSON catalog upsert with SSRF egress protection
  - Sync generation reconciliation (auto-deactivates deleted/archived store items)
  - Multi-location Shopify inventory_levels/update stock aggregation
  - Real-time cache invalidation (bumps agent.knowledge_version + clears Redis/DB/mem cache)
  - Variant-aware hybrid SQL + RRF semantic + price/stock filtered product search
  - Live product hydration by ID so cached replies never serve stale price/stock
"""

import base64
import copy
import csv
import hashlib
import hmac
import html
import io
import ipaddress
import json
import logging
import re
import socket
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlencode, urljoin, urlparse, parse_qs, urlunparse

import httpx
from sqlalchemy import or_, text
from sqlalchemy.orm import Session, defer
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import settings
from app.models.entities import Agent, CatalogIntegration, Product, ProductVariant
from app.services.knowledge_service import invalidate_knowledge_cache

logger = logging.getLogger("agentforge.catalog")

_MAX_FEED_BYTES = 15 * 1024 * 1024  # 15 MB safety limit per response
_UPSERT_BATCH_SIZE = 250
_EMBED_BATCH_SIZE = max(16, int(getattr(settings, "CATALOG_EMBED_BATCH_SIZE", 64)))
_EMBED_THREAD_LOCK = threading.Lock()
_EMBED_THREAD_ACTIVE = False
_FORBIDDEN_METADATA_HOSTS = {
    "metadata.google.internal",
    "metadata.goog",
    "instance-data",
    "169.254.169.254",
}

_CATALOG_STOPWORDS = {
    "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for", "with",
    "of", "by", "from", "is", "are", "was", "were", "do", "does", "did", "can",
    "could", "should", "would", "what", "which", "who", "when", "where", "why",
    "how", "some", "more", "show", "me", "find", "get", "give", "have", "has",
    "available", "stock", "price", "cost", "under", "below", "above", "over",
    "less", "than", "buy", "want", "looking", "need", "tell", "about", "any",
    "products", "product", "items", "item", "options", "please",
}


def _strip_html(raw: Optional[str]) -> str:
    if not raw:
        return ""
    cleaned = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", str(raw), flags=re.IGNORECASE | re.DOTALL)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = html.unescape(cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if re.match(r"^(?:=cmd\|?|=[a-z_]+\(|@sum\()", cleaned, re.IGNORECASE):
        cleaned = "'" + cleaned
    return cleaned


def _to_float(val: Any, default: Optional[float] = None) -> Optional[float]:
    if val is None or val == "":
        return default
    if isinstance(val, (int, float)):
        return float(val)
    s = re.sub(r"[^\d.\-]", "", str(val))
    if not s:
        return default
    try:
        return float(s)
    except ValueError:
        return default


def _to_int(val: Any, default: Optional[int] = None) -> Optional[int]:
    if val is None or val == "":
        return default
    try:
        return int(float(str(val).strip()))
    except (ValueError, TypeError):
        return default


def _to_bool(val: Any, default: bool = True) -> bool:
    if isinstance(val, bool):
        return val
    if val is None or val == "":
        return default
    s = str(val).strip().lower()
    if s in {"1", "true", "yes", "y", "instock", "in_stock", "in stock", "available"}:
        return True
    if s in {"0", "false", "no", "n", "outofstock", "out_of_stock", "out of stock", "sold_out", "sold out"}:
        return False
    return default


def _normalize_store_url(raw_url: Optional[str]) -> str:
    if not raw_url:
        return ""
    u = raw_url.strip().rstrip("/")
    if not u:
        return ""
    if not u.startswith(("http://", "https://")):
        u = f"https://{u}"
    return u


def _is_dev_environment() -> bool:
    return (getattr(settings, "APP_ENV", "development") or "development").strip().lower() == "development"


def _validate_ip_address(ip_str: str, allow_loopback: bool) -> None:
    ip = ipaddress.ip_address(ip_str.split("%", 1)[0])
    if getattr(ip, "ipv4_mapped", None) is not None:
        ip = ip.ipv4_mapped
    if ip.is_link_local or ip.is_multicast or ip.is_unspecified:
        raise ValueError(f"Blocked unsafe internal/metadata IP destination ({ip}).")
    if ip.is_loopback:
        if not allow_loopback:
            raise ValueError("Blocked loopback destination in non-development environment.")
        return
    if ip.is_private or ip.is_reserved:
        raise ValueError(f"Blocked private network IP destination ({ip}).")


def validate_safe_external_url(raw_url: str, *, resolve_dns: bool = True) -> str:
    """
    SSRF egress guard for merchant store/feed URLs.
    Always blocks cloud metadata/link-local/private RFC1918/multicast IPs.
    Allows localhost/loopback URLs only when APP_ENV=development.
    """
    cleaned = (raw_url or "").strip()
    if not cleaned:
        raise ValueError("External URL cannot be empty.")

    parsed = urlparse(cleaned)
    scheme = (parsed.scheme or "").lower()
    if scheme not in {"http", "https"}:
        raise ValueError("Only http/https external URLs are allowed.")
    if parsed.username or parsed.password:
        raise ValueError("Credentials inside store/feed URLs are not permitted.")

    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise ValueError("Invalid URL hostname.")

    is_dev = _is_dev_environment()
    if host in _FORBIDDEN_METADATA_HOSTS or host.endswith((".internal", ".local")):
        raise ValueError(f"Blocked internal/metadata hostname: {host}")

    is_localhost_name = host in {"localhost", "localhost.localdomain"}
    ip_obj = None
    try:
        ip_obj = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        ip_obj = None

    is_loopback_ip = False
    if ip_obj is not None:
        _validate_ip_address(str(ip_obj), allow_loopback=is_dev)
        is_loopback_ip = ip_obj.is_loopback

    if is_localhost_name and not is_dev:
        raise ValueError("Blocked localhost destination in non-development environment.")

    if scheme != "https" and not (is_dev and (is_localhost_name or is_loopback_ip)):
        raise ValueError("External store and feed URLs must use HTTPS.")

    if resolve_dns and not is_localhost_name:
        port = parsed.port or (443 if scheme == "https" else 80)
        try:
            infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
            for info in infos:
                addr = info[4][0]
                _validate_ip_address(addr, allow_loopback=is_dev)
        except socket.gaierror:
            # Let caller HTTP client report network/DNS error cleanly (also preserves mocked tests)
            pass

    return cleaned


def _safe_http_request(
    client: httpx.Client,
    method: str,
    url: str,
    max_redirects: int = 3,
    **kwargs: Any,
) -> httpx.Response:
    """Executes an SSRF-validated HTTP request checking each redirect hop and response size."""
    cur_url = validate_safe_external_url(url)
    for _ in range(max_redirects + 1):
        resp = client.request(method, cur_url, **kwargs) if hasattr(client, "request") and not isinstance(getattr(client, method.lower(), None), type(None)) and method.upper() not in {"GET", "POST"} else (
            client.get(cur_url, **kwargs) if method.upper() == "GET" else client.post(cur_url, **kwargs)
        )
        status_code = getattr(resp, "status_code", 200)
        if status_code in {301, 302, 303, 307, 308}:
            headers_obj = getattr(resp, "headers", None) or {}
            loc = headers_obj.get("location") or headers_obj.get("Location")
            if not loc:
                raise ValueError("Redirect response missing Location header.")
            cur_url = validate_safe_external_url(urljoin(cur_url, str(loc)))
            continue
        headers_obj = getattr(resp, "headers", None) or {}
        raw_len = headers_obj.get("content-length") or headers_obj.get("Content-Length")
        if raw_len and str(raw_len).isdigit() and int(raw_len) > _MAX_FEED_BYTES:
            raise ValueError("External catalog response exceeds maximum 15MB limit.")
        raw_content = getattr(resp, "content", None)
        if isinstance(raw_content, (bytes, bytearray)) and len(raw_content) > _MAX_FEED_BYTES:
            raise ValueError("External catalog response exceeds maximum 15MB limit.")
        return resp
    raise ValueError("Too many HTTP redirects while fetching external catalog.")


def sanitize_image_url(raw_url: Optional[str]) -> Optional[str]:
    val = (raw_url or "").strip()
    if not val:
        return None
    if val.startswith("/"):
        return val
    parsed = urlparse(val)
    scheme = (parsed.scheme or "").lower()
    if scheme == "https":
        return val
    if scheme == "http" and _is_dev_environment() and (parsed.hostname or "").lower() in {"localhost", "127.0.0.1"}:
        return val
    return None


def _bump_and_invalidate(db: Session, company_id: str, agent_id: str) -> None:
    agent = db.query(Agent).filter(
        Agent.id == str(agent_id),
        Agent.company_id == str(company_id),
    ).first()
    if agent:
        agent.knowledge_status = "ready"
        agent.knowledge_version = (getattr(agent, "knowledge_version", 1) or 1) + 1
        cfg = dict(agent.configuration or {}) if isinstance(agent.configuration, dict) else {}
        if not cfg.get("has_catalog"):
            cfg["has_catalog"] = True
            agent.configuration = cfg
        if agent.status == "draft":
            agent.status = "ready_to_test"
    db.commit()
    try:
        invalidate_knowledge_cache(str(company_id), str(agent_id))
    except Exception as exc:
        logger.warning(f"[Catalog] Cache invalidation note for agent {agent_id}: {exc}")


# ── Webhook HMAC Verification ─────────────────────────────────────────────────

def verify_shopify_hmac(raw_body: bytes, header_hmac: Optional[str], secret: str) -> bool:
    if not header_hmac or not secret:
        return False
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).digest()
    expected = base64.b64encode(digest).decode("utf-8")
    return hmac.compare_digest(expected, header_hmac.strip())


def verify_woocommerce_hmac(raw_body: bytes, header_sig: Optional[str], secret: str) -> bool:
    if not header_sig or not secret:
        return False
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).digest()
    expected = base64.b64encode(digest).decode("utf-8")
    return hmac.compare_digest(expected, header_sig.strip())


def verify_custom_signature(raw_body: bytes, header_sig: Optional[str], secret: str) -> bool:
    if not header_sig or not secret:
        return False
    sig = header_sig.strip()
    if sig.lower().startswith("sha256="):
        sig = sig[7:].strip()
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).digest()
    expected_hex = digest.hex()
    expected_b64 = base64.b64encode(digest).decode("utf-8")
    return hmac.compare_digest(expected_hex, sig.lower()) or hmac.compare_digest(expected_b64, sig)


# ── Product Normalizers ───────────────────────────────────────────────────────

_SHOPIFY_GRAPHQL_VERSION = "2026-07"

_SHOPIFY_PRODUCTS_QUERY = """
query FetchProducts($first: Int!, $after: String, $query: String) {
  products(first: $first, after: $after, query: $query) {
    pageInfo {
      hasNextPage
      endCursor
    }
    edges {
      node {
        id
        legacyResourceId
        title
        handle
        descriptionHtml
        productType
        vendor
        tags
        onlineStoreUrl
        featuredMedia {
          preview {
            image {
              url
            }
          }
        }
        variants(first: 50) {
          edges {
            node {
              id
              legacyResourceId
              sku
              title
              price
              compareAtPrice
              availableForSale
              inventoryPolicy
              inventoryQuantity
              inventoryItem {
                id
                tracked
              }
            }
          }
        }
      }
    }
  }
}
"""


_SHOPIFY_BULK_QUERY = """
{
  products(query: "status:active") {
    edges {
      node {
        id
        legacyResourceId
        title
        handle
        descriptionHtml
        productType
        vendor
        tags
        onlineStoreUrl
        featuredMedia {
          preview {
            image {
              url
            }
          }
        }
        variants {
          edges {
            node {
              id
              legacyResourceId
              sku
              title
              price
              compareAtPrice
              availableForSale
              inventoryPolicy
              inventoryQuantity
              inventoryItem {
                id
                tracked
              }
            }
          }
        }
      }
    }
  }
}
"""

_SHOPIFY_BULK_RUN_MUTATION = """
mutation RunCatalogBulkExport($query: String!) {
  bulkOperationRunQuery(query: $query) {
    bulkOperation {
      id
      status
    }
    userErrors {
      field
      message
    }
  }
}
"""

_SHOPIFY_BULK_STATUS_QUERY = """
query CheckBulkOp($id: ID!) {
  node(id: $id) {
    ... on BulkOperation {
      id
      status
      errorCode
      objectCount
      url
    }
  }
}
"""


def _sync_product_variant_rows(db: Session, product: Product, variants: List[Dict[str, Any]]) -> None:
    """Keeps normalized product_variants table mirrored with Product.variants JSON."""
    existing_rows = db.query(ProductVariant).filter(ProductVariant.product_id == product.id).all()
    by_ext_vid = {str(r.external_variant_id): r for r in existing_rows}
    seen_ext_vids: set[str] = set()

    for idx, v in enumerate(variants or []):
        if not isinstance(v, dict):
            continue
        ext_vid = str(v.get("id") or v.get("sku") or f"v-{idx}").strip()[:128]
        seen_ext_vids.add(ext_vid)
        v_price = _to_float(v.get("price"), float(product.price or 0.0))
        if v_price is None:
            v_price = float(product.price or 0.0)
        v_cmp = _to_float(v.get("compare_at_price"))
        v_qty = _to_int(v.get("inventory_quantity"))
        v_stock = bool(v.get("in_stock", product.in_stock))
        v_inv_item = str(v["inventory_item_id"])[:128] if v.get("inventory_item_id") else None
        v_sku = str(v["sku"])[:128] if v.get("sku") else None
        v_label = str(v.get("label") or "Default")[:255]
        v_locs = dict(v.get("locations") or {}) if isinstance(v.get("locations"), dict) else {}
        v_loc_ts = dict(v.get("location_updated_at") or {}) if isinstance(v.get("location_updated_at"), dict) else {}

        row = by_ext_vid.get(ext_vid)
        if row is not None:
            row.inventory_item_id = v_inv_item
            row.sku = v_sku
            row.label = v_label
            row.price = float(v_price)
            row.compare_at_price = v_cmp
            row.in_stock = v_stock
            row.inventory_quantity = v_qty
            row.locations = v_locs
            row.location_updated_at = v_loc_ts
        else:
            db.add(ProductVariant(
                id=str(uuid.uuid4()),
                product_id=product.id,
                company_id=product.company_id,
                agent_id=product.agent_id,
                external_variant_id=ext_vid,
                inventory_item_id=v_inv_item,
                sku=v_sku,
                label=v_label,
                price=float(v_price),
                compare_at_price=v_cmp,
                in_stock=v_stock,
                inventory_quantity=v_qty,
                locations=v_locs,
                location_updated_at=v_loc_ts,
            ))

    for ext_vid, row in by_ext_vid.items():
        if ext_vid not in seen_ext_vids:
            db.delete(row)


def _shopify_gid_tail(gid: Optional[str]) -> Optional[str]:
    if not gid:
        return None
    s = str(gid).strip()
    if "/" in s:
        return s.rsplit("/", 1)[-1].split("?")[0]
    return s


def _shopify_graphql_node_to_rest_dict(node: Dict[str, Any]) -> Dict[str, Any]:
    """Converts a Shopify Admin GraphQL Product node into normalize_shopify_product shape."""
    img_url = (
        (((node.get("featuredMedia") or {}).get("preview") or {}).get("image") or {}).get("url")
        or ((node.get("featuredImage") or {}).get("url"))
    )
    variants_edges = ((node.get("variants") or {}).get("edges") or [])
    variants = []
    for edge in variants_edges:
        vn = edge.get("node") if isinstance(edge, dict) else None
        if not isinstance(vn, dict):
            continue
        inv_item = vn.get("inventoryItem") or {}
        inv_qty = vn.get("inventoryQuantity")
        tracked = bool(inv_item.get("tracked", inv_qty is not None))
        v_dict: Dict[str, Any] = {
            "id": vn.get("legacyResourceId") or _shopify_gid_tail(vn.get("id")),
            "inventory_item_id": _shopify_gid_tail(inv_item.get("id")),
            "sku": vn.get("sku"),
            "title": vn.get("title"),
            "price": vn.get("price"),
            "compare_at_price": vn.get("compareAtPrice"),
            "inventory_quantity": inv_qty,
            "inventory_management": "shopify" if tracked else None,
            "inventory_policy": str(vn.get("inventoryPolicy") or "DENY").lower(),
        }
        if inv_qty is None and isinstance(vn.get("availableForSale"), bool):
            v_dict["available"] = vn["availableForSale"]
        variants.append(v_dict)

    return {
        "id": node.get("legacyResourceId") or _shopify_gid_tail(node.get("id")),
        "title": node.get("title"),
        "handle": node.get("handle"),
        "body_html": node.get("descriptionHtml"),
        "product_type": node.get("productType"),
        "vendor": node.get("vendor"),
        "tags": node.get("tags") or [],
        "product_url": node.get("onlineStoreUrl"),
        "image": {"src": img_url} if img_url else None,
        "variants": variants,
    }


def normalize_shopify_product(
    raw: Dict[str, Any],
    store_url: str = "",
    currency: str = "₹",
    stock_accuracy: str = "exact",
) -> Dict[str, Any]:
    ext_id = str(raw.get("id") or "").strip() or None
    handle = (raw.get("handle") or "").strip() or None
    title = (raw.get("title") or "Untitled Product").strip()
    description = _strip_html(raw.get("body_html") or raw.get("description"))
    category = (raw.get("product_type") or raw.get("category") or "").strip() or None
    brand = (raw.get("vendor") or "").strip() or None

    raw_tags = raw.get("tags") or []
    if isinstance(raw_tags, str):
        tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
    elif isinstance(raw_tags, list):
        tags = [str(t).strip() for t in raw_tags if str(t).strip()]
    else:
        tags = []

    images = raw.get("images") or []
    image_url = None
    if isinstance(raw.get("image"), dict) and raw["image"].get("src"):
        image_url = sanitize_image_url(raw["image"]["src"])
    elif isinstance(images, list) and images:
        first_img = images[0]
        raw_src = first_img.get("src") if isinstance(first_img, dict) else str(first_img)
        image_url = sanitize_image_url(raw_src)

    store_base = _normalize_store_url(store_url)
    product_url = raw.get("product_url") or (f"{store_base}/products/{handle}" if store_base and handle else None)

    variants_out: List[Dict[str, Any]] = []
    any_in_stock = False
    tracked_qty_total: Optional[int] = None
    min_price: Optional[float] = None
    matching_compare_at: Optional[float] = None
    primary_sku: Optional[str] = None

    for v in (raw.get("variants") or []):
        if not isinstance(v, dict):
            continue
        v_id = str(v.get("id") or uuid.uuid4())
        v_sku = (v.get("sku") or "").strip() or None
        if not primary_sku and v_sku:
            primary_sku = v_sku
        v_label = (v.get("title") or v.get("option1") or "Default").strip()
        v_price = _to_float(v.get("price"), 0.0) or 0.0
        v_compare = _to_float(v.get("compare_at_price"))
        inv_qty = _to_int(v.get("inventory_quantity")) if stock_accuracy == "exact" else None
        inv_mgmt = v.get("inventory_management")
        inv_policy = (v.get("inventory_policy") or "deny").lower()

        if "available" in v and isinstance(v["available"], bool):
            v_in_stock = v["available"]
        elif inv_mgmt is None or inv_policy == "continue":
            v_in_stock = True
        elif inv_qty is not None:
            v_in_stock = inv_qty > 0
        else:
            v_in_stock = True

        if v_in_stock:
            any_in_stock = True
        if inv_qty is not None:
            tracked_qty_total = (tracked_qty_total or 0) + max(0, inv_qty)

        if min_price is None or (v_price > 0 and v_price < min_price):
            min_price = v_price
            matching_compare_at = v_compare

        variants_out.append({
            "id": v_id,
            "inventory_item_id": str(v.get("inventory_item_id")) if v.get("inventory_item_id") is not None else None,
            "sku": v_sku,
            "label": v_label,
            "price": v_price,
            "compare_at_price": v_compare,
            "in_stock": v_in_stock,
            "inventory_quantity": inv_qty,
        })

    if not variants_out:
        any_in_stock = _to_bool(raw.get("in_stock"), True)
        min_price = _to_float(raw.get("price"), 0.0) or 0.0
        matching_compare_at = _to_float(raw.get("compare_at_price"))

    return {
        "external_id": ext_id,
        "sku": primary_sku or ext_id,
        "handle": handle,
        "title": title,
        "description": description,
        "category": category,
        "brand": brand,
        "tags": tags,
        "price": float(min_price or 0.0),
        "compare_at_price": matching_compare_at,
        "currency": currency or "₹",
        "in_stock": any_in_stock,
        "inventory_quantity": tracked_qty_total if stock_accuracy == "exact" else None,
        "image_url": image_url,
        "product_url": product_url,
        "variants": variants_out,
        "source_platform": "shopify",
        "stock_accuracy": stock_accuracy,
    }


def normalize_woocommerce_product(
    raw: Dict[str, Any],
    store_url: str = "",
    currency: str = "₹",
) -> Dict[str, Any]:
    ext_id = str(raw.get("id") or "").strip() or None
    handle = (raw.get("slug") or "").strip() or None
    title = (raw.get("name") or raw.get("title") or "Untitled Product").strip()
    description = _strip_html(raw.get("short_description") or raw.get("description"))

    cats = raw.get("categories") or []
    category = None
    if isinstance(cats, list) and cats:
        first_cat = cats[0]
        category = first_cat.get("name") if isinstance(first_cat, dict) else str(first_cat)

    raw_tags = raw.get("tags") or []
    tags = [
        (t.get("name") if isinstance(t, dict) else str(t)).strip()
        for t in raw_tags
        if (t.get("name") if isinstance(t, dict) else str(t)).strip()
    ] if isinstance(raw_tags, list) else []

    images = raw.get("images") or []
    image_url = None
    if isinstance(images, list) and images:
        first_img = images[0]
        raw_src = first_img.get("src") if isinstance(first_img, dict) else str(first_img)
        image_url = sanitize_image_url(raw_src)

    sale_price = _to_float(raw.get("sale_price"))
    reg_price = _to_float(raw.get("regular_price"))
    cur_price = _to_float(raw.get("price"), 0.0) or 0.0
    price = sale_price if (sale_price is not None and sale_price > 0) else cur_price
    compare_at_price = reg_price if (reg_price is not None and reg_price > price) else None

    stock_status = str(raw.get("stock_status") or "instock").lower()
    stock_qty = _to_int(raw.get("stock_quantity"))
    in_stock = stock_status == "instock" and (stock_qty is None or stock_qty > 0 or bool(raw.get("backorders_allowed")))

    product_url = raw.get("permalink") or (
        f"{_normalize_store_url(store_url)}/product/{handle}" if store_url and handle else None
    )

    variants_out: List[Dict[str, Any]] = []
    for attr in (raw.get("attributes") or []):
        if isinstance(attr, dict) and attr.get("variation"):
            for opt in (attr.get("options") or []):
                variants_out.append({
                    "id": f"{ext_id or title}-{opt}".lower().replace(" ", "-"),
                    "sku": raw.get("sku") or None,
                    "label": str(opt),
                    "price": price,
                    "compare_at_price": compare_at_price,
                    "in_stock": in_stock,
                    "inventory_quantity": stock_qty,
                })

    return {
        "external_id": ext_id,
        "sku": (raw.get("sku") or "").strip() or ext_id,
        "handle": handle,
        "title": title,
        "description": description,
        "category": category,
        "brand": raw.get("brand") or None,
        "tags": tags,
        "price": float(price),
        "compare_at_price": compare_at_price,
        "currency": currency or "₹",
        "in_stock": in_stock,
        "inventory_quantity": stock_qty,
        "image_url": image_url,
        "product_url": product_url,
        "variants": variants_out,
        "source_platform": "woocommerce",
    }


def normalize_generic_product(
    raw: Dict[str, Any],
    default_currency: str = "₹",
    source_platform: str = "api",
) -> Dict[str, Any]:
    raw_tags = raw.get("tags") or []
    if isinstance(raw_tags, str):
        tags = [t.strip() for t in re.split(r"[,|]", raw_tags) if t.strip()]
    elif isinstance(raw_tags, list):
        tags = [str(t).strip() for t in raw_tags if str(t).strip()]
    else:
        tags = []

    raw_variants = raw.get("variants") or []
    if isinstance(raw_variants, str) and raw_variants.strip():
        try:
            parsed = json.loads(raw_variants)
            raw_variants = parsed if isinstance(parsed, list) else []
        except Exception:
            raw_variants = [
                {"id": f"v-{idx}", "label": v.strip(), "in_stock": True}
                for idx, v in enumerate(raw_variants.split("|"))
                if v.strip()
            ]

    price = _to_float(raw.get("price"), 0.0) or 0.0
    compare_at = _to_float(raw.get("compare_at_price"))
    inv_qty = _to_int(raw.get("inventory_quantity"))
    if "in_stock" in raw and raw.get("in_stock") not in (None, ""):
        in_stock = _to_bool(raw.get("in_stock"), True)
    elif inv_qty is not None:
        in_stock = inv_qty > 0
    else:
        in_stock = True

    variants_out: List[Dict[str, Any]] = []
    if isinstance(raw_variants, list):
        for idx, v in enumerate(raw_variants):
            if isinstance(v, dict):
                v_qty = _to_int(v.get("inventory_quantity"))
                v_stock = _to_bool(v.get("in_stock"), (v_qty > 0 if v_qty is not None else in_stock))
                variants_out.append({
                    "id": str(v.get("id") or f"v-{idx}"),
                    "sku": v.get("sku"),
                    "label": str(v.get("label") or v.get("title") or f"Option {idx+1}"),
                    "price": _to_float(v.get("price"), price),
                    "compare_at_price": _to_float(v.get("compare_at_price"), compare_at),
                    "in_stock": v_stock,
                    "inventory_quantity": v_qty,
                })

    return {
        "external_id": str(raw.get("external_id") or raw.get("id") or "").strip() or None,
        "sku": (str(raw.get("sku") or "").strip() or None),
        "handle": (str(raw.get("handle") or "").strip() or None),
        "title": str(raw.get("title") or raw.get("name") or "Untitled Product").strip(),
        "description": _strip_html(raw.get("description")),
        "category": (str(raw.get("category") or raw.get("product_type") or "").strip() or None),
        "brand": (str(raw.get("brand") or raw.get("vendor") or "").strip() or None),
        "tags": tags,
        "price": float(price),
        "compare_at_price": compare_at,
        "currency": str(raw.get("currency") or default_currency or "₹").strip() or "₹",
        "in_stock": in_stock,
        "inventory_quantity": inv_qty,
        "image_url": sanitize_image_url(str(raw.get("image_url") or raw.get("image") or "").strip() or None),
        "product_url": (str(raw.get("product_url") or raw.get("url") or "").strip() or None),
        "variants": variants_out,
        "source_platform": source_platform,
        "stock_accuracy": str(raw.get("stock_accuracy") or "exact"),
    }


def _product_search_text(p: Dict[str, Any]) -> str:
    parts = [
        p.get("title") or "",
        f"SKU: {p['sku']}" if p.get("sku") else "",
        f"Brand: {p['brand']}" if p.get("brand") else "",
        f"Category: {p['category']}" if p.get("category") else "",
        f"Tags: {', '.join(p.get('tags') or [])}" if p.get("tags") else "",
        f"Price: {p.get('currency', '₹')}{p.get('price', 0)}",
        "In Stock" if p.get("in_stock", True) else "Out of Stock",
        p.get("description") or "",
    ]
    return ". ".join(x for x in parts if x).strip()


def serialize_product(p: Product) -> Dict[str, Any]:
    return {
        "id": str(p.id),
        "external_id": p.external_id,
        "sku": p.sku,
        "handle": p.handle,
        "title": p.title,
        "description": p.description,
        "category": p.category,
        "brand": p.brand,
        "tags": list(p.tags or []),
        "price": float(p.price or 0.0),
        "compare_at_price": float(p.compare_at_price) if p.compare_at_price is not None else None,
        "currency": p.currency or "₹",
        "in_stock": bool(p.in_stock),
        "inventory_quantity": p.inventory_quantity if getattr(p, "stock_accuracy", "exact") == "exact" else None,
        "image_url": p.image_url,
        "product_url": p.product_url,
        "variants": list(p.variants or []),
        "source_platform": p.source_platform or "manual",
        "stock_accuracy": getattr(p, "stock_accuracy", "exact") or "exact",
        "is_active": bool(getattr(p, "is_active", True)),
    }


# ── Main Catalog Service ──────────────────────────────────────────────────────

class CatalogService:
    @staticmethod
    def _embed_product_dicts(db: Session, items: List[Dict[str, Any]]) -> List[Optional[List[float]]]:
        dialect_name = db.bind.dialect.name if db.bind is not None else "postgresql"
        if dialect_name == "sqlite" or not items:
            return [None] * len(items)
        try:
            from app.enterprise_rag.search_service import embed_texts_unified
            texts = [_product_search_text(item) for item in items]
            vecs, _ = embed_texts_unified(texts, task_type="RETRIEVAL_DOCUMENT", title="Product Catalog")
            if vecs and len(vecs) == len(items):
                return [v.tolist() if hasattr(v, "tolist") else list(v) for v in vecs]
        except Exception as exc:
            logger.warning(f"[Catalog] Embedding generation skipped: {exc}")
        return [None] * len(items)

    @classmethod
    def backfill_pending_embeddings(
        cls,
        db: Session,
        company_id: Optional[str] = None,
        agent_id: Optional[str] = None,
        max_items: int = 512,
    ) -> int:
        """
        Asynchronously embeds active products whose embedding is NULL in bounded chunks of _EMBED_BATCH_SIZE (64).
        Price/stock mutations never wait on embeddings and never trigger re-embeds.
        """
        if db.bind is not None and db.bind.dialect.name == "sqlite":
            return 0
        from app.enterprise_rag.search_service import embed_texts_unified

        total_embedded = 0
        remaining = max(1, int(max_items))
        while remaining > 0:
            chunk_lim = min(_EMBED_BATCH_SIZE, remaining)
            q = db.query(Product).filter(
                Product.is_active.is_(True),
                Product.embedding.is_(None),
            )
            if company_id:
                q = q.filter(Product.company_id == str(company_id))
            if agent_id:
                q = q.filter(Product.agent_id == str(agent_id))
            rows = q.order_by(Product.updated_at.desc()).limit(chunk_lim).all()
            if not rows:
                break

            texts = [_product_search_text(serialize_product(r)) for r in rows]
            vecs = None
            for attempt in range(2):
                try:
                    computed, _ = embed_texts_unified(texts, task_type="RETRIEVAL_DOCUMENT", title="Product Catalog")
                    if computed and len(computed) == len(rows):
                        vecs = [v.tolist() if hasattr(v, "tolist") else list(v) for v in computed]
                        break
                except Exception as exc:
                    logger.warning(f"[CatalogEmbed] Chunk attempt {attempt + 1} failed: {exc}")
                    time.sleep(0.6 * (attempt + 1))

            if not vecs:
                break

            for row, vec in zip(rows, vecs):
                row.embedding = vec
            db.commit()
            total_embedded += len(rows)
            remaining -= len(rows)
            if len(rows) < chunk_lim:
                break
        return total_embedded

    @classmethod
    def enqueue_product_embeddings(cls, company_id: Optional[str] = None, agent_id: Optional[str] = None) -> None:
        """Triggers non-blocking chunked embedding backfill on a single background worker thread."""
        global _EMBED_THREAD_ACTIVE
        if "pytest" in sys.modules:
            return
        with _EMBED_THREAD_LOCK:
            if _EMBED_THREAD_ACTIVE:
                return
            _EMBED_THREAD_ACTIVE = True

        def _bg_embed() -> None:
            global _EMBED_THREAD_ACTIVE
            from app.core.database import SessionLocal
            bg_db = None
            try:
                bg_db = SessionLocal()
                cls.backfill_pending_embeddings(bg_db, company_id=company_id, agent_id=agent_id, max_items=1024)
            except Exception as exc:
                logger.warning(f"[CatalogEmbed] Background backfill error: {exc}")
            finally:
                if bg_db is not None:
                    try:
                        bg_db.close()
                    except Exception:
                        pass
                with _EMBED_THREAD_LOCK:
                    _EMBED_THREAD_ACTIVE = False

        threading.Thread(target=_bg_embed, daemon=True).start()

    @classmethod
    def reconcile_missing_products(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        source_platform: str,
        sync_generation_id: str,
    ) -> int:
        """
        Single-SQL ghost-product reconciliation after a COMPLETE, un-truncated full pull.
        Marks absent active items for that platform inactive (without loading the catalog into RAM).
        """
        now = datetime.now(timezone.utc)
        cid = str(company_id)
        aid = str(agent_id)
        stale_ids = [
            str(r[0]) for r in db.query(Product.id).filter(
                Product.company_id == cid,
                Product.agent_id == aid,
                Product.source_platform == source_platform,
                Product.is_active.is_(True),
                or_(Product.sync_generation_id.is_(None), Product.sync_generation_id != sync_generation_id),
            ).all()
        ]
        if not stale_ids:
            return 0

        for start in range(0, len(stale_ids), _UPSERT_BATCH_SIZE):
            chunk_ids = stale_ids[start:start + _UPSERT_BATCH_SIZE]
            db.query(Product).filter(Product.id.in_(chunk_ids)).update(
                {
                    "is_active": False,
                    "in_stock": False,
                    "inventory_quantity": 0,
                    "sync_generation_id": sync_generation_id,
                    "last_synced_at": now,
                },
                synchronize_session=False,
            )
            db.query(ProductVariant).filter(ProductVariant.product_id.in_(chunk_ids)).update(
                {"in_stock": False, "inventory_quantity": 0},
                synchronize_session=False,
            )

        _bump_and_invalidate(db, cid, aid)
        return len(stale_ids)

    @classmethod
    def _upsert_batch(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        batch: List[Dict[str, Any]],
        source_platform: str,
        gen_id: str,
        now: datetime,
        defer_embeddings: bool,
    ) -> Tuple[int, bool, bool]:
        cid = str(company_id)
        aid = str(agent_id)
        ext_ids = list({str(it["external_id"]) for it in batch if it.get("external_id")})
        skus = list({str(it["sku"]) for it in batch if it.get("sku")})

        existing_rows: List[Product] = []
        filters = []
        if ext_ids:
            filters.append(Product.external_id.in_(ext_ids))
        if skus:
            filters.append(Product.sku.in_(skus))
        if filters:
            existing_rows = db.query(Product).filter(
                Product.company_id == cid,
                Product.agent_id == aid,
                or_(*filters),
            ).all()

        by_ext = {str(r.external_id): r for r in existing_rows if r.external_id}
        by_sku = {str(r.sku): r for r in existing_rows if r.sku}

        resolved: List[Tuple[Dict[str, Any], Optional[Product], bool, bool]] = []
        embed_targets: List[Tuple[int, Dict[str, Any]]] = []
        unchanged_ids: List[str] = []

        for idx, item in enumerate(batch):
            ext_id = item.get("external_id")
            sku = item.get("sku")
            existing = by_ext.get(str(ext_id)) if ext_id else None
            if not existing and sku:
                existing = by_sku.get(str(sku))

            if existing is None:
                is_changed = True
                needs_embed = True
            else:
                new_title = item.get("title") or existing.title
                new_desc = item.get("description") if item.get("description") is not None else existing.description
                new_cat = item.get("category") if item.get("category") is not None else existing.category
                new_brand = item.get("brand") if item.get("brand") is not None else existing.brand
                new_tags = item.get("tags") or []
                new_price = float(item.get("price", 0.0))
                new_cmp = item.get("compare_at_price")
                new_cur = item.get("currency") or existing.currency or "₹"
                new_stock = bool(item.get("in_stock", True))
                new_qty = item.get("inventory_quantity")
                new_img = item.get("image_url") or existing.image_url
                new_url = item.get("product_url") or existing.product_url
                new_vars = item.get("variants") or []
                new_acc = str(item.get("stock_accuracy") or getattr(existing, "stock_accuracy", "exact") or "exact")

                text_changed = (
                    new_title != existing.title
                    or new_desc != existing.description
                    or new_cat != existing.category
                    or new_brand != existing.brand
                    or list(new_tags) != list(existing.tags or [])
                )
                is_changed = (
                    text_changed
                    or not getattr(existing, "is_active", True)
                    or float(existing.price or 0.0) != new_price
                    or existing.compare_at_price != new_cmp
                    or existing.currency != new_cur
                    or bool(existing.in_stock) != new_stock
                    or existing.inventory_quantity != new_qty
                    or existing.image_url != new_img
                    or existing.product_url != new_url
                    or getattr(existing, "stock_accuracy", "exact") != new_acc
                    or list(existing.variants or []) != list(new_vars)
                )
                needs_embed = text_changed or (existing.embedding is None)

            if needs_embed and not defer_embeddings:
                embed_targets.append((idx, item))
            resolved.append((item, existing, is_changed, needs_embed))

        emb_by_idx: Dict[int, Optional[List[float]]] = {}
        if embed_targets:
            computed = cls._embed_product_dicts(db, [t[1] for t in embed_targets])
            for (orig_idx, _), vec in zip(embed_targets, computed):
                emb_by_idx[orig_idx] = vec

        upserted = 0
        any_changed = False
        any_needs_embed = False
        changed_products: List[Tuple[Product, List[Dict[str, Any]]]] = []

        for idx, (item, existing, is_changed, needs_embed) in enumerate(resolved):
            ext_id = item.get("external_id")
            sku = item.get("sku")
            emb_val = emb_by_idx.get(idx)
            vars_payload = item.get("variants") or []

            if existing is not None:
                if is_changed:
                    existing.external_id = ext_id or existing.external_id
                    existing.sku = sku or existing.sku
                    existing.handle = item.get("handle") or existing.handle
                    existing.title = item.get("title") or existing.title
                    existing.description = item.get("description") if item.get("description") is not None else existing.description
                    existing.category = item.get("category") if item.get("category") is not None else existing.category
                    existing.brand = item.get("brand") if item.get("brand") is not None else existing.brand
                    existing.tags = item.get("tags") or []
                    existing.price = float(item.get("price", 0.0))
                    existing.compare_at_price = item.get("compare_at_price")
                    existing.currency = item.get("currency") or existing.currency or "₹"
                    existing.in_stock = bool(item.get("in_stock", True))
                    existing.inventory_quantity = item.get("inventory_quantity")
                    existing.image_url = item.get("image_url") or existing.image_url
                    existing.product_url = item.get("product_url") or existing.product_url
                    existing.variants = copy.deepcopy(vars_payload)
                    flag_modified(existing, "variants")
                    existing.source_platform = item.get("source_platform") or source_platform
                    existing.stock_accuracy = str(item.get("stock_accuracy") or "exact")
                    existing.is_active = True
                    existing.sync_generation_id = gen_id
                    existing.last_synced_at = now
                    if needs_embed:
                        if defer_embeddings:
                            existing.embedding = None
                            any_needs_embed = True
                        elif emb_val is not None:
                            existing.embedding = emb_val
                    changed_products.append((existing, vars_payload))
                    any_changed = True
                else:
                    unchanged_ids.append(str(existing.id))
                    if needs_embed:
                        if defer_embeddings:
                            any_needs_embed = True
                        elif emb_val is not None:
                            existing.embedding = emb_val
            else:
                new_id = str(uuid.uuid4())
                if defer_embeddings:
                    any_needs_embed = True
                prod = Product(
                    id=new_id,
                    company_id=cid,
                    agent_id=aid,
                    external_id=ext_id,
                    sku=sku,
                    handle=item.get("handle"),
                    title=item.get("title") or "Untitled Product",
                    description=item.get("description"),
                    category=item.get("category"),
                    brand=item.get("brand"),
                    tags=item.get("tags") or [],
                    price=float(item.get("price", 0.0)),
                    compare_at_price=item.get("compare_at_price"),
                    currency=item.get("currency") or "₹",
                    in_stock=bool(item.get("in_stock", True)),
                    inventory_quantity=item.get("inventory_quantity"),
                    image_url=item.get("image_url"),
                    product_url=item.get("product_url"),
                    variants=copy.deepcopy(vars_payload),
                    source_platform=item.get("source_platform") or source_platform,
                    stock_accuracy=str(item.get("stock_accuracy") or "exact"),
                    is_active=True,
                    sync_generation_id=gen_id,
                    embedding=(None if defer_embeddings else emb_val),
                    last_synced_at=now,
                )
                db.add(prod)
                if ext_id:
                    by_ext[str(ext_id)] = prod
                if sku:
                    by_sku[str(sku)] = prod
                changed_products.append((prod, vars_payload))
                any_changed = True
            upserted += 1

        if unchanged_ids:
            db.query(Product).filter(Product.id.in_(unchanged_ids)).update(
                {"sync_generation_id": gen_id, "last_synced_at": now},
                synchronize_session=False,
            )

        if changed_products:
            db.flush()
            for prod, vars_payload in changed_products:
                _sync_product_variant_rows(db, prod, vars_payload)

        db.commit()
        return upserted, any_changed, any_needs_embed

    @classmethod
    def upsert_products(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        normalized_items: List[Dict[str, Any]],
        source_platform: str = "manual",
        sync_generation_id: Optional[str] = None,
        reconcile_missing: bool = False,
        defer_embeddings: Optional[bool] = None,
    ) -> int:
        if not normalized_items and not reconcile_missing:
            return 0

        is_pg = db.bind is not None and db.bind.dialect.name != "sqlite"
        if defer_embeddings is None:
            defer_embeddings = is_pg and (len(normalized_items) >= 10)

        now = datetime.now(timezone.utc)
        gen_id = sync_generation_id or str(uuid.uuid4())
        upserted = 0
        any_changed = False
        any_needs_embed = False

        for start in range(0, len(normalized_items), _UPSERT_BATCH_SIZE):
            batch = normalized_items[start:start + _UPSERT_BATCH_SIZE]
            b_cnt, b_changed, b_embed = cls._upsert_batch(
                db=db,
                company_id=company_id,
                agent_id=agent_id,
                batch=batch,
                source_platform=source_platform,
                gen_id=gen_id,
                now=now,
                defer_embeddings=bool(defer_embeddings),
            )
            upserted += b_cnt
            any_changed = any_changed or b_changed
            any_needs_embed = any_needs_embed or b_embed

        deactivated = 0
        if reconcile_missing:
            deactivated = cls.reconcile_missing_products(db, company_id, agent_id, source_platform, gen_id)

        if any_changed and deactivated == 0:
            _bump_and_invalidate(db, company_id, agent_id)
        if any_needs_embed and is_pg:
            cls.enqueue_product_embeddings(company_id, agent_id)
        return upserted

    @classmethod
    def delete_by_external_id(
        cls, db: Session, company_id: str, agent_id: str, external_id: str
    ) -> int:
        deleted = db.query(Product).filter(
            Product.company_id == str(company_id),
            Product.agent_id == str(agent_id),
            Product.external_id == str(external_id),
        ).delete()
        if deleted:
            _bump_and_invalidate(db, company_id, agent_id)
        return deleted

    @classmethod
    def apply_shopify_inventory_level(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        inventory_item_id: str,
        available: Optional[int],
        location_id: Optional[str] = None,
        updated_at: Optional[datetime] = None,
    ) -> int:
        """
        O(1) indexed lookup on `product_variants.inventory_item_id` (with JSON fallback
        for legacy un-migrated rows) aggregating stock across warehouse locations.
        """
        cid = str(company_id)
        aid = str(agent_id)
        now = datetime.now(timezone.utc)
        target_id = str(inventory_item_id)
        loc_key = str(location_id) if location_id is not None and str(location_id).strip() else None

        # Fast indexed path via normalized product_variants table
        var_rows = db.query(ProductVariant).filter(
            ProductVariant.company_id == cid,
            ProductVariant.agent_id == aid,
            ProductVariant.inventory_item_id == target_id,
        ).all()

        if var_rows:
            touched_product_ids: set[str] = set()
            for vr in var_rows:
                if loc_key:
                    loc_ts_map = copy.deepcopy(dict(vr.location_updated_at or {}))
                    prev_iso = loc_ts_map.get(loc_key)
                    if prev_iso and updated_at is not None:
                        try:
                            prev_dt = datetime.fromisoformat(str(prev_iso).replace("Z", "+00:00"))
                            if prev_dt.tzinfo is None:
                                prev_dt = prev_dt.replace(tzinfo=timezone.utc)
                            cmp_dt = updated_at if updated_at.tzinfo is not None else updated_at.replace(tzinfo=timezone.utc)
                            if cmp_dt < prev_dt:
                                continue
                        except Exception:
                            pass
                    locs = copy.deepcopy(dict(vr.locations or {}))
                    locs[loc_key] = max(0, int(available)) if available is not None else 0
                    vr.locations = locs
                    flag_modified(vr, "locations")
                    if updated_at is not None:
                        loc_ts_map[loc_key] = updated_at.isoformat()
                        vr.location_updated_at = loc_ts_map
                        flag_modified(vr, "location_updated_at")
                    total_v_qty = sum(max(0, int(q)) for q in locs.values())
                    vr.inventory_quantity = total_v_qty
                    vr.in_stock = total_v_qty > 0
                else:
                    vr.inventory_quantity = available
                    vr.in_stock = (available is None or int(available) > 0)
                touched_product_ids.add(str(vr.product_id))

            updated = 0
            for pid in touched_product_ids:
                prod = db.query(Product).filter(Product.id == pid).first()
                if not prod:
                    continue
                all_vars = db.query(ProductVariant).filter(ProductVariant.product_id == pid).all()
                prod.variants = [
                    {
                        "id": str(v.external_variant_id),
                        "inventory_item_id": v.inventory_item_id,
                        "sku": v.sku,
                        "label": v.label,
                        "price": float(v.price or 0.0),
                        "compare_at_price": float(v.compare_at_price) if v.compare_at_price is not None else None,
                        "in_stock": bool(v.in_stock),
                        "inventory_quantity": v.inventory_quantity,
                        "locations": dict(v.locations or {}),
                        "location_updated_at": dict(v.location_updated_at or {}),
                    }
                    for v in all_vars
                ]
                flag_modified(prod, "variants")
                prod.in_stock = any(bool(v.in_stock) for v in all_vars)
                qtys = [int(v.inventory_quantity) for v in all_vars if v.inventory_quantity is not None]
                prod.inventory_quantity = sum(max(0, q) for q in qtys) if qtys else prod.inventory_quantity
                prod.stock_accuracy = "exact"
                prod.last_synced_at = now
                updated += 1

            if updated:
                _bump_and_invalidate(db, cid, aid)
            return updated

        # Legacy fallback for products saved before product_variants existed
        products = db.query(Product).filter(
            Product.company_id == cid,
            Product.agent_id == aid,
            Product.is_active.is_(True),
        ).all()
        updated = 0
        for prod in products:
            variants = copy.deepcopy(list(prod.variants or []))
            matched = False
            for v in variants:
                if str(v.get("inventory_item_id") or "") == target_id:
                    if loc_key:
                        loc_ts_map = dict(v.get("location_updated_at") or {})
                        prev_iso = loc_ts_map.get(loc_key)
                        if prev_iso and updated_at is not None:
                            try:
                                prev_dt = datetime.fromisoformat(str(prev_iso).replace("Z", "+00:00"))
                                if prev_dt.tzinfo is None:
                                    prev_dt = prev_dt.replace(tzinfo=timezone.utc)
                                cmp_dt = updated_at if updated_at.tzinfo is not None else updated_at.replace(tzinfo=timezone.utc)
                                if cmp_dt < prev_dt:
                                    continue
                            except Exception:
                                pass
                        locs = dict(v.get("locations") or {})
                        locs[loc_key] = max(0, int(available)) if available is not None else 0
                        v["locations"] = locs
                        if updated_at is not None:
                            loc_ts_map[loc_key] = updated_at.isoformat()
                            v["location_updated_at"] = loc_ts_map
                        total_v_qty = sum(max(0, int(q)) for q in locs.values())
                        v["inventory_quantity"] = total_v_qty
                        v["in_stock"] = total_v_qty > 0
                    else:
                        v["inventory_quantity"] = available
                        v["in_stock"] = (available is None or int(available) > 0)
                    matched = True
            if matched:
                prod.variants = variants
                flag_modified(prod, "variants")
                prod.in_stock = any(bool(v.get("in_stock", True)) for v in variants)
                qtys = [int(v["inventory_quantity"]) for v in variants if v.get("inventory_quantity") is not None]
                prod.inventory_quantity = sum(max(0, q) for q in qtys) if qtys else prod.inventory_quantity
                prod.stock_accuracy = "exact"
                prod.last_synced_at = now
                _sync_product_variant_rows(db, prod, variants)
                updated += 1

        if updated:
            _bump_and_invalidate(db, cid, aid)
        return updated

    @classmethod
    def apply_targeted_updates(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        updates: List[Dict[str, Any]],
    ) -> int:
        """Fast SKU/external_id patch for live price and in_stock webhook pushes."""
        now = datetime.now(timezone.utc)
        updated = 0
        for upd in updates:
            ext_id = upd.get("external_id")
            sku = upd.get("sku")
            prod = None
            if ext_id:
                prod = db.query(Product).filter(
                    Product.company_id == str(company_id),
                    Product.agent_id == str(agent_id),
                    Product.external_id == str(ext_id),
                ).first()
            if not prod and sku:
                prod = db.query(Product).filter(
                    Product.company_id == str(company_id),
                    Product.agent_id == str(agent_id),
                    Product.sku == str(sku),
                ).first()
            if not prod:
                continue

            if "price" in upd and upd["price"] is not None:
                prod.price = float(upd["price"])
            if "compare_at_price" in upd:
                prod.compare_at_price = _to_float(upd["compare_at_price"])
            if "inventory_quantity" in upd:
                qty = _to_int(upd["inventory_quantity"])
                prod.inventory_quantity = qty
                if "in_stock" not in upd and qty is not None:
                    prod.in_stock = qty > 0
            if "in_stock" in upd and upd["in_stock"] is not None:
                prod.in_stock = _to_bool(upd["in_stock"], prod.in_stock)
            if "variants" in upd and isinstance(upd["variants"], list):
                prod.variants = copy.deepcopy(upd["variants"])
                flag_modified(prod, "variants")
                db.flush()
                _sync_product_variant_rows(db, prod, prod.variants)
            prod.last_synced_at = now
            updated += 1

        if updated:
            _bump_and_invalidate(db, company_id, agent_id)
        return updated

    @classmethod
    def parse_uploaded_catalog(
        cls,
        filename: str,
        raw_bytes: bytes,
        default_currency: str = "₹",
    ) -> List[Dict[str, Any]]:
        fname = (filename or "").lower()
        text_data = raw_bytes.decode("utf-8-sig", errors="replace")

        if fname.endswith(".json"):
            payload = json.loads(text_data)
            rows = payload.get("products", payload) if isinstance(payload, dict) else payload
            if not isinstance(rows, list):
                raise ValueError("JSON catalog must be a list of products or {\"products\": [...]}.")
            items = []
            for r in rows:
                if isinstance(r, dict):
                    if "variants" in r and "body_html" in r:
                        items.append(normalize_shopify_product(r, currency=default_currency))
                    else:
                        items.append(normalize_generic_product(r, default_currency=default_currency, source_platform="csv"))
            return items

        # CSV parser (handles both Shopify export CSV and flat Ragentric CSV)
        reader = csv.DictReader(io.StringIO(text_data))
        if not reader.fieldnames:
            raise ValueError("CSV file has no header row.")

        lower_cols = {c.strip().lower(): c for c in reader.fieldnames if c}
        is_shopify_csv = "handle" in lower_cols and ("variant price" in lower_cols or "body (html)" in lower_cols)

        if is_shopify_csv:
            grouped: Dict[str, Dict[str, Any]] = {}
            for row in reader:
                norm_row = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
                handle = norm_row.get("handle") or norm_row.get("title") or str(uuid.uuid4())
                if handle not in grouped:
                    grouped[handle] = {
                        "external_id": handle,
                        "handle": handle,
                        "title": norm_row.get("title") or handle.replace("-", " ").title(),
                        "body_html": norm_row.get("body (html)") or "",
                        "product_type": norm_row.get("type") or norm_row.get("product category") or "",
                        "vendor": norm_row.get("vendor") or "",
                        "tags": norm_row.get("tags") or "",
                        "image": {"src": norm_row.get("image src")} if norm_row.get("image src") else None,
                        "variants": [],
                    }
                v_price = _to_float(norm_row.get("variant price"))
                if v_price is not None or norm_row.get("option1 value") or norm_row.get("variant sku"):
                    v_qty = _to_int(norm_row.get("variant inventory qty"))
                    v_policy = norm_row.get("variant inventory policy") or "deny"
                    grouped[handle]["variants"].append({
                        "id": norm_row.get("variant sku") or f"{handle}-{len(grouped[handle]['variants'])}",
                        "sku": norm_row.get("variant sku") or None,
                        "title": norm_row.get("option1 value") or "Default",
                        "price": v_price or 0.0,
                        "compare_at_price": _to_float(norm_row.get("variant compare at price")),
                        "inventory_quantity": v_qty,
                        "inventory_management": norm_row.get("variant inventory tracker") or ("shopify" if v_qty is not None else None),
                        "inventory_policy": v_policy,
                    })
            return [normalize_shopify_product(g, currency=default_currency) for g in grouped.values()]

        items: List[Dict[str, Any]] = []
        for row in reader:
            norm_row = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
            if not (norm_row.get("title") or norm_row.get("name")):
                continue
            items.append(normalize_generic_product(norm_row, default_currency=default_currency, source_platform="csv"))
        return items

    @classmethod
    def sync_shopify_catalog(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        store_url: str,
        access_token: Optional[str] = None,
        currency: str = "₹",
        updated_since: Optional[datetime] = None,
        max_pages: int = 250,
    ) -> Tuple[int, str]:
        base = _normalize_store_url(store_url)
        if not base:
            raise ValueError("Shopify store URL is required (e.g. https://yourstore.myshopify.com).")
        validate_safe_external_url(base)

        headers: Dict[str, str] = {"Accept": "application/json"}
        gen_id = str(uuid.uuid4())
        total_synced = 0
        truncated = False
        degraded_stock = False

        with httpx.Client(timeout=httpx.Timeout(20.0, connect=5.0), follow_redirects=False) as client:
            if access_token:
                headers["X-Shopify-Access-Token"] = access_token.strip()
                headers["Content-Type"] = "application/json"
                gql_url = f"{base}/admin/api/{_SHOPIFY_GRAPHQL_VERSION}/graphql.json"
                query_filter = "status:active"
                if updated_since is not None:
                    ts_iso = updated_since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                    query_filter = f"status:active updated_at:>='{ts_iso}'"

                after_cursor: Optional[str] = None
                has_next = True
                pages = 0
                while has_next and pages < max_pages:
                    resp = _safe_http_request(
                        client,
                        "POST",
                        gql_url,
                        headers=headers,
                        json={
                            "query": _SHOPIFY_PRODUCTS_QUERY,
                            "variables": {"first": 100, "after": after_cursor, "query": query_filter},
                        },
                    )
                    if resp.status_code >= 400:
                        raise ValueError(f"Shopify GraphQL Admin API returned {resp.status_code}: {resp.text[:200]}")
                    gql_payload = resp.json()
                    if gql_payload.get("errors"):
                        raise ValueError(f"Shopify GraphQL error: {str(gql_payload['errors'])[:200]}")
                    products_conn = ((gql_payload.get("data") or {}).get("products") or {})
                    page_items: List[Dict[str, Any]] = []
                    for edge in (products_conn.get("edges") or []):
                        node = edge.get("node") if isinstance(edge, dict) else None
                        if isinstance(node, dict):
                            rest_shaped = _shopify_graphql_node_to_rest_dict(node)
                            page_items.append(
                                normalize_shopify_product(
                                    rest_shaped, store_url=base, currency=currency, stock_accuracy="exact"
                                )
                            )
                    if page_items:
                        total_synced += cls.upsert_products(
                            db,
                            company_id,
                            agent_id,
                            page_items,
                            source_platform="shopify",
                            sync_generation_id=gen_id,
                            reconcile_missing=False,
                            defer_embeddings=(db.bind is not None and db.bind.dialect.name != "sqlite"),
                        )
                    page_info = products_conn.get("pageInfo") or {}
                    has_next = bool(page_info.get("hasNextPage"))
                    after_cursor = page_info.get("endCursor")
                    pages += 1
                truncated = has_next
            else:
                # Public storefront JSON fallback (binary availability only; capped at 250/page)
                degraded_stock = True
                resp = _safe_http_request(client, "GET", f"{base}/products.json?limit=250", headers=headers)
                if resp.status_code >= 400:
                    raise ValueError(
                        f"Shopify storefront /products.json returned {resp.status_code}. "
                        "Provide an Admin API Access Token for GraphQL sync and exact inventory."
                    )
                raw_batch = resp.json().get("products") or []
                truncated = len(raw_batch) >= 250
                page_items = [
                    normalize_shopify_product(p, store_url=base, currency=currency, stock_accuracy="boolean_only")
                    for p in raw_batch
                    if isinstance(p, dict)
                ]
                total_synced = cls.upsert_products(
                    db,
                    company_id,
                    agent_id,
                    page_items,
                    source_platform="shopify",
                    sync_generation_id=gen_id,
                    reconcile_missing=False,
                    defer_embeddings=(db.bind is not None and db.bind.dialect.name != "sqlite"),
                )

        if (updated_since is None) and (not truncated):
            cls.reconcile_missing_products(db, company_id, agent_id, "shopify", gen_id)

        msg = f"Synced {total_synced} Shopify product(s) from {urlparse(base).netloc}."
        if truncated:
            msg += " (Reached page limit — use Bulk Sync for full catalog reconciliation.)"
        if degraded_stock:
            msg += " (Public /products.json fallback: Available/Unavailable only — add an Admin API token for exact variant counts.)"
        return total_synced, msg

    @classmethod
    def sync_shopify_bulk_operation(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        store_url: str,
        access_token: str,
        currency: str = "₹",
        poll_interval_sec: float = 2.0,
        max_wait_sec: float = 180.0,
    ) -> Tuple[int, str]:
        """
        Shopify GraphQL Bulk Operations import for 10k-500k+ SKU catalogs.
        Starts bulkOperationRunQuery, polls status until COMPLETED, streams JSONL
        line-by-line (SSRF-checked), commits 250-item chunks, and reconciles missing rows.
        """
        base = _normalize_store_url(store_url)
        if not base or not access_token:
            raise ValueError("Shopify Store URL and Admin API Access Token are required for Bulk Sync.")
        validate_safe_external_url(base)

        gql_url = f"{base}/admin/api/{_SHOPIFY_GRAPHQL_VERSION}/graphql.json"
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "X-Shopify-Access-Token": access_token.strip(),
        }
        gen_id = str(uuid.uuid4())

        with httpx.Client(timeout=httpx.Timeout(30.0, connect=5.0), follow_redirects=False) as client:
            start_resp = _safe_http_request(
                client,
                "POST",
                gql_url,
                headers=headers,
                json={"query": _SHOPIFY_BULK_RUN_MUTATION, "variables": {"query": _SHOPIFY_BULK_QUERY}},
            )
            if start_resp.status_code >= 400:
                raise ValueError(f"Shopify Bulk Op start returned {start_resp.status_code}: {start_resp.text[:200]}")
            start_json = start_resp.json()
            run_data = ((start_json.get("data") or {}).get("bulkOperationRunQuery") or {})
            user_errors = run_data.get("userErrors") or []
            if user_errors:
                raise ValueError(f"Shopify Bulk Op error: {str(user_errors)[:200]}")
            op_id = (run_data.get("bulkOperation") or {}).get("id")
            if not op_id:
                raise ValueError("Shopify Bulk Op did not return an operation ID.")

            bulk_url: Optional[str] = None
            deadline = time.monotonic() + max_wait_sec
            while time.monotonic() < deadline:
                poll_resp = _safe_http_request(
                    client,
                    "POST",
                    gql_url,
                    headers=headers,
                    json={"query": _SHOPIFY_BULK_STATUS_QUERY, "variables": {"id": op_id}},
                )
                if poll_resp.status_code >= 400:
                    raise ValueError(f"Shopify Bulk Op poll returned {poll_resp.status_code}: {poll_resp.text[:200]}")
                node = ((poll_resp.json().get("data") or {}).get("node") or {})
                status_str = str(node.get("status") or "").upper()
                if status_str == "COMPLETED":
                    bulk_url = node.get("url")
                    break
                if status_str in {"FAILED", "CANCELED", "EXPIRED"}:
                    raise ValueError(f"Shopify Bulk Op {status_str}: {node.get('errorCode') or 'unknown'}")
                time.sleep(max(0.05, poll_interval_sec))

            if not bulk_url:
                raise ValueError("Shopify Bulk Op timed out or returned no JSONL URL.")
            validate_safe_external_url(bulk_url)

            # Group parent Product nodes & child ProductVariant lines from streamed JSONL
            grouped_products: Dict[str, Dict[str, Any]] = {}
            total_synced = 0

            def _flush_grouped(flush_all: bool = False) -> None:
                nonlocal total_synced
                if not flush_all and len(grouped_products) < _UPSERT_BATCH_SIZE:
                    return
                items_batch = [
                    normalize_shopify_product(
                        _shopify_graphql_node_to_rest_dict(pnode),
                        store_url=base,
                        currency=currency,
                        stock_accuracy="exact",
                    )
                    for pnode in grouped_products.values()
                ]
                grouped_products.clear()
                if items_batch:
                    total_synced += cls.upsert_products(
                        db,
                        company_id,
                        agent_id,
                        items_batch,
                        source_platform="shopify",
                        sync_generation_id=gen_id,
                        reconcile_missing=False,
                        defer_embeddings=(db.bind is not None and db.bind.dialect.name != "sqlite"),
                    )

            with client.stream("GET", bulk_url) as stream_resp:
                if stream_resp.status_code >= 400:
                    raise ValueError(f"Shopify Bulk JSONL download returned {stream_resp.status_code}")
                for line in stream_resp.iter_lines():
                    if not line:
                        continue
                    obj = json.loads(line)
                    parent_id = obj.get("__parentId")
                    if parent_id:
                        parent = grouped_products.get(str(parent_id))
                        if parent is not None:
                            parent.setdefault("variants", {}).setdefault("edges", []).append({"node": obj})
                    else:
                        pid = str(obj.get("id") or "")
                        if pid:
                            obj.setdefault("variants", {"edges": []})
                            grouped_products[pid] = obj
                            # Keep bounded memory: only flush once > 1000 parents accumulated if ordering interleaved
                            if len(grouped_products) >= 1000:
                                _flush_grouped(flush_all=True)

            _flush_grouped(flush_all=True)

        cls.reconcile_missing_products(db, company_id, agent_id, "shopify", gen_id)
        return total_synced, f"Bulk-synced {total_synced} Shopify product(s) from {urlparse(base).netloc}."

    @classmethod
    def sync_woocommerce_catalog(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        store_url: str,
        consumer_key: str,
        consumer_secret: str,
        currency: str = "₹",
        updated_since: Optional[datetime] = None,
        max_pages: int = 200,
    ) -> Tuple[int, str]:
        base = _normalize_store_url(store_url)
        if not base:
            raise ValueError("WooCommerce store URL is required.")
        if not consumer_key or not consumer_secret:
            raise ValueError("WooCommerce Consumer Key and Consumer Secret are required.")
        validate_safe_external_url(base)

        gen_id = str(uuid.uuid4())
        total_synced = 0
        truncated = False
        is_pg = db.bind is not None and db.bind.dialect.name != "sqlite"

        with httpx.Client(timeout=httpx.Timeout(20.0, connect=5.0), follow_redirects=False) as client:
            for page in range(1, max_pages + 1):
                params: Dict[str, Any] = {"per_page": 100, "page": page, "status": "publish"}
                if updated_since is not None:
                    params["modified_after"] = updated_since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
                resp = _safe_http_request(
                    client,
                    "GET",
                    f"{base}/wp-json/wc/v3/products",
                    params=params,
                    auth=(consumer_key.strip(), consumer_secret.strip()),
                )
                if resp.status_code >= 400:
                    raise ValueError(f"WooCommerce API returned {resp.status_code}: {resp.text[:200]}")
                batch = resp.json()
                if not isinstance(batch, list) or not batch:
                    break
                page_items = [normalize_woocommerce_product(p, store_url=base, currency=currency) for p in batch]
                total_synced += cls.upsert_products(
                    db,
                    company_id,
                    agent_id,
                    page_items,
                    source_platform="woocommerce",
                    sync_generation_id=gen_id,
                    reconcile_missing=False,
                    defer_embeddings=is_pg,
                )
                if len(batch) < 100:
                    break
                if page == max_pages:
                    truncated = True

        if (updated_since is None) and (not truncated):
            cls.reconcile_missing_products(db, company_id, agent_id, "woocommerce", gen_id)
        return total_synced, f"Synced {total_synced} WooCommerce product(s) from {urlparse(base).netloc}."

    @staticmethod
    def _extract_next_feed_url(current_url: str, payload: Any, headers: Any) -> Optional[str]:
        link_hdr = ""
        if headers and hasattr(headers, "get"):
            link_hdr = headers.get("link") or headers.get("Link") or ""
        if link_hdr:
            for part in str(link_hdr).split(","):
                if 'rel="next"' in part:
                    m = re.search(r"<([^>]+)>", part)
                    if m:
                        return urljoin(current_url, m.group(1).strip())
        if isinstance(payload, dict):
            for key in ("next_url", "next_page_url", "next"):
                val = payload.get(key)
                if isinstance(val, str) and val.strip():
                    return urljoin(current_url, val.strip())
            next_cursor = payload.get("next_cursor") or payload.get("cursor")
            if isinstance(next_cursor, str) and next_cursor.strip():
                parsed = urlparse(current_url)
                qs = parse_qs(parsed.query, keep_blank_values=True)
                qs["cursor"] = [next_cursor.strip()]
                return urlunparse(parsed._replace(query=urlencode(qs, doseq=True)))
        return None

    @classmethod
    def sync_custom_api_catalog(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        feed_url: str,
        api_token: Optional[str] = None,
        currency: str = "₹",
        max_pages: int = 200,
    ) -> Tuple[int, str]:
        start_url = _normalize_store_url(feed_url)
        if not start_url:
            raise ValueError("Custom Catalog API / JSON Feed URL is required.")
        validate_safe_external_url(start_url)

        headers: Dict[str, str] = {"Accept": "application/json"}
        if api_token and api_token.strip():
            tok = api_token.strip()
            if ":" in tok and not tok.lower().startswith("bearer "):
                h_name, h_val = tok.split(":", 1)
                headers[h_name.strip()] = h_val.strip()
            else:
                headers["Authorization"] = tok if tok.lower().startswith("bearer ") else f"Bearer {tok}"

        gen_id = str(uuid.uuid4())
        total_synced = 0
        next_url: Optional[str] = start_url
        visited_urls: set[str] = set()
        pages = 0
        truncated = False
        is_pg = db.bind is not None and db.bind.dialect.name != "sqlite"

        with httpx.Client(timeout=httpx.Timeout(20.0, connect=5.0), follow_redirects=False) as client:
            while next_url and pages < max_pages:
                if next_url in visited_urls:
                    break
                visited_urls.add(next_url)
                validate_safe_external_url(next_url)
                resp = _safe_http_request(client, "GET", next_url, headers=headers)
                if resp.status_code >= 400:
                    raise ValueError(f"Custom Catalog API returned {resp.status_code}: {resp.text[:200]}")
                payload = resp.json()

                if isinstance(payload, list):
                    raw_items = payload
                elif isinstance(payload, dict):
                    raw_items = (
                        payload.get("products")
                        or payload.get("items")
                        or payload.get("data")
                        or []
                    )
                else:
                    raw_items = []

                if not isinstance(raw_items, list):
                    raise ValueError("Custom Catalog API response must be a JSON array or contain a 'products' / 'items' / 'data' list.")

                page_items = []
                for raw in raw_items:
                    if not isinstance(raw, dict):
                        continue
                    if "variants" in raw and "body_html" in raw:
                        page_items.append(normalize_shopify_product(raw, store_url=next_url, currency=currency))
                    else:
                        page_items.append(normalize_generic_product(raw, default_currency=currency, source_platform="api"))

                if page_items:
                    total_synced += cls.upsert_products(
                        db,
                        company_id,
                        agent_id,
                        page_items,
                        source_platform="api",
                        sync_generation_id=gen_id,
                        reconcile_missing=False,
                        defer_embeddings=is_pg,
                    )

                pages += 1
                candidate_next = cls._extract_next_feed_url(next_url, payload, getattr(resp, "headers", None))
                if candidate_next and candidate_next not in visited_urls and pages >= max_pages:
                    truncated = True
                    break
                next_url = candidate_next if (candidate_next and candidate_next not in visited_urls) else None

        if not truncated:
            cls.reconcile_missing_products(db, company_id, agent_id, "api", gen_id)
        return total_synced, f"Synced {total_synced} product(s) from custom feed {urlparse(start_url).netloc}."

    @classmethod
    def run_integration_sync(
        cls,
        db: Session,
        integ: CatalogIntegration,
        incremental: bool = False,
    ) -> Tuple[int, str]:
        """Executes a live pull sync (full or incremental) for any configured integration."""
        from app.core.security import decrypt_secret

        if not integ.store_url:
            raise ValueError("Configure your Store URL or Custom JSON Feed URL first before running sync.")

        updated_since: Optional[datetime] = None
        if incremental and integ.last_synced_at is not None:
            last_dt = integ.last_synced_at
            if last_dt.tzinfo is None:
                last_dt = last_dt.replace(tzinfo=timezone.utc)
            updated_since = last_dt - timedelta(minutes=2)

        try:
            if integ.provider == "shopify":
                token = decrypt_secret(integ.access_token_enc) if integ.access_token_enc else None
                count, msg = cls.sync_shopify_catalog(
                    db=db,
                    company_id=integ.company_id,
                    agent_id=integ.agent_id,
                    store_url=integ.store_url,
                    access_token=token,
                    currency=integ.currency or "₹",
                    updated_since=updated_since if token else None,
                )
            elif integ.provider == "woocommerce":
                ck = decrypt_secret(integ.access_token_enc) or ""
                cs = decrypt_secret(integ.api_secret_enc) or ""
                count, msg = cls.sync_woocommerce_catalog(
                    db=db,
                    company_id=integ.company_id,
                    agent_id=integ.agent_id,
                    store_url=integ.store_url,
                    consumer_key=ck,
                    consumer_secret=cs,
                    currency=integ.currency or "₹",
                    updated_since=updated_since,
                )
            else:
                token = decrypt_secret(integ.access_token_enc) if integ.access_token_enc else None
                count, msg = cls.sync_custom_api_catalog(
                    db=db,
                    company_id=integ.company_id,
                    agent_id=integ.agent_id,
                    feed_url=integ.store_url,
                    api_token=token,
                    currency=integ.currency or "₹",
                )

            integ.last_synced_at = datetime.now(timezone.utc)
            integ.last_sync_count = count
            integ.last_error = None
            integ.status = "active"
            db.commit()
            return count, msg
        except Exception as exc:
            integ.last_error = str(exc)[:500]
            integ.status = "error"
            db.commit()
            raise

    @classmethod
    def sync_due_integrations(cls, db: Session, now: Optional[datetime] = None) -> int:
        """
        Runs scheduled automatic pulls for due integrations.
        Uses a PostgreSQL session advisory lock so multi-worker deployments never double-poll.
        Short intervals (<= 15m) run incremental syncs; longer intervals run full reconciliation pulls.
        """
        is_pg = db.bind is not None and db.bind.dialect.name == "postgresql"
        lock_acquired = True
        if is_pg:
            try:
                lock_acquired = bool(db.execute(text("SELECT pg_try_advisory_lock(72839104)")).scalar())
            except Exception as exc:
                logger.warning(f"[CatalogAutoPull] Advisory lock probe failed (rolling back and retrying next tick): {exc}")
                try:
                    db.rollback()
                except Exception:
                    pass
                return 0
            if not lock_acquired:
                return 0

        try:
            now_utc = now or datetime.now(timezone.utc)
            rows = db.query(CatalogIntegration).filter(
                CatalogIntegration.auto_sync_interval_minutes > 0,
                CatalogIntegration.store_url.isnot(None),
                CatalogIntegration.status.in_(["active", "error"]),
            ).all()

            synced_agents = 0
            for integ in rows:
                interval = int(getattr(integ, "auto_sync_interval_minutes", 0) or 0)
                if interval <= 0 or not (integ.store_url or "").strip():
                    continue
                last_dt = integ.last_synced_at
                if last_dt is not None:
                    if last_dt.tzinfo is None:
                        last_dt = last_dt.replace(tzinfo=timezone.utc)
                    elapsed_min = (now_utc - last_dt).total_seconds() / 60.0
                    if elapsed_min < interval:
                        continue
                use_incremental = (1 <= interval <= 15) and (integ.last_synced_at is not None)
                try:
                    cls.run_integration_sync(db, integ, incremental=use_incremental)
                    synced_agents += 1
                except Exception as exc:
                    logger.warning(f"[CatalogAutoPull] Auto-sync failed for agent={integ.agent_id}: {exc}")
            return synced_agents
        finally:
            if is_pg and lock_acquired:
                try:
                    db.execute(text("SELECT pg_advisory_unlock(72839104)"))
                except Exception:
                    pass

    @staticmethod
    def _parse_amount_token(raw_num: str, suffix_k: Optional[str] = None) -> Optional[float]:
        val = _to_float(raw_num)
        if val is None:
            return None
        if suffix_k and suffix_k.lower() == "k":
            val *= 1000.0
        return val

    @classmethod
    def _extract_query_constraints(cls, query: str) -> Tuple[Optional[float], Optional[float], bool]:
        q_lower = query.lower()
        max_price: Optional[float] = None
        min_price: Optional[float] = None

        m_between = re.search(
            r"(?:between|from)\s*[\$₹€£]?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:and|to|-)\s*[\$₹€£]?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?",
            q_lower,
        )
        if m_between:
            v1 = cls._parse_amount_token(m_between.group(1), m_between.group(2))
            v2 = cls._parse_amount_token(m_between.group(3), m_between.group(4))
            if v1 is not None and v2 is not None:
                min_price, max_price = min(v1, v2), max(v1, v2)

        if max_price is None:
            m_max = re.search(
                r"(?:under|below|less\s+than|max|upto|up\s+to)\s*[\$₹€£]?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?",
                q_lower,
            )
            if m_max:
                max_price = cls._parse_amount_token(m_max.group(1), m_max.group(2))

        if min_price is None:
            m_min = re.search(
                r"(?:above|over|more\s+than|min|starting\s+from)\s*[\$₹€£]?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?",
                q_lower,
            )
            if m_min:
                min_price = cls._parse_amount_token(m_min.group(1), m_min.group(2))

        if min_price is None and max_price is None:
            m_around = re.search(
                r"(?:around|approx|about)\s*[\$₹€£]\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?",
                q_lower,
            )
            if m_around:
                mid = cls._parse_amount_token(m_around.group(1), m_around.group(2))
                if mid is not None and mid > 0:
                    min_price = round(mid * 0.75, 2)
                    max_price = round(mid * 1.25, 2)

        only_in_stock = bool(re.search(r"\b(in\s+stock|available\s+now|ready\s+to\s+ship)\b", q_lower))
        return max_price, min_price, only_in_stock

    @staticmethod
    def _variant_satisfies_constraints(
        p: Product,
        q_lower: str,
        max_price: Optional[float],
        min_price: Optional[float],
        only_in_stock: bool,
    ) -> bool:
        """
        Checks variant-level price & stock eligibility so multi-variant products don't falsely match
        e.g. 'size 9 under 3000 in stock' when only size 6 is cheap/in stock.
        """
        variants = [v for v in (p.variants or []) if isinstance(v, dict)]
        if not variants:
            price = float(p.price or 0.0)
            if max_price is not None and price > max_price:
                return False
            if min_price is not None and price < min_price:
                return False
            if only_in_stock and not p.in_stock:
                return False
            return True

        mentioned_variants = [
            v for v in variants
            if (v.get("label") and str(v["label"]).lower() in q_lower)
            or (v.get("sku") and str(v["sku"]).lower() in q_lower)
        ]
        pool = mentioned_variants if mentioned_variants else variants

        for v in pool:
            v_price = _to_float(v.get("price"), float(p.price or 0.0))
            if v_price is None:
                v_price = float(p.price or 0.0)
            v_stock = bool(v.get("in_stock", p.in_stock))
            if max_price is not None and v_price > max_price:
                continue
            if min_price is not None and v_price < min_price:
                continue
            if only_in_stock and not v_stock:
                continue
            return True
        return False

    @classmethod
    def _rank_products(
        cls,
        products: List[Product],
        q_lower: str,
        tokens: List[str],
        q_vec: Any,
        max_price: Optional[float],
        min_price: Optional[float],
        only_in_stock: bool,
        top_k: int,
        relaxed: bool = False,
        precomputed_cos: Optional[Dict[str, float]] = None,
    ) -> List[Dict[str, Any]]:
        candidates: List[Tuple[Product, float, bool, float]] = []
        raw_cos_by_id: Dict[str, float] = {}

        for p in products:
            if not cls._variant_satisfies_constraints(p, q_lower, max_price, min_price, only_in_stock):
                continue

            title_l = (p.title or "").lower()
            sku_l = (p.sku or "").lower()
            ext_l = (p.external_id or "").lower()
            cat_l = (p.category or "").lower()
            brand_l = (p.brand or "").lower()
            tags_l = " ".join(str(t).lower() for t in (p.tags or []))
            desc_l = (p.description or "").lower()
            variants_l = " ".join(str(v.get("label", "")).lower() for v in (p.variants or []) if isinstance(v, dict))

            score = 0.0
            exact_match = False

            if sku_l and sku_l in q_lower:
                score += 5.0
                exact_match = True
            if ext_l and len(ext_l) >= 3 and ext_l in q_lower:
                score += 4.5
                exact_match = True
            if title_l and title_l in q_lower:
                score += 4.5
                exact_match = True

            matched_tokens = 0
            for tok in tokens:
                tok_hit = False
                if tok in title_l:
                    score += 1.8
                    tok_hit = True
                    if any(w == tok for w in re.findall(r"[a-z0-9]+", title_l)):
                        score += 0.6
                if tok in cat_l:
                    score += 1.3
                    tok_hit = True
                if tok in tags_l:
                    score += 1.2
                    tok_hit = True
                if tok in brand_l:
                    score += 1.0
                    tok_hit = True
                if tok in variants_l:
                    score += 1.1
                    tok_hit = True
                if tok in desc_l:
                    score += 0.5
                    tok_hit = True
                if tok_hit:
                    matched_tokens += 1

            if tokens and matched_tokens == len(tokens):
                score += 1.0

            cos_sim = 0.0
            if precomputed_cos is not None:
                cos_sim = max(0.0, float(precomputed_cos.get(str(p.id), 0.0)))
                if cos_sim > 0.0:
                    raw_cos_by_id[str(p.id)] = cos_sim
            elif q_vec is not None and p.embedding is not None:
                try:
                    import numpy as np
                    raw_emb = json.loads(p.embedding) if isinstance(p.embedding, str) else list(p.embedding)
                    p_arr = np.array(raw_emb, dtype=np.float32)
                    p_norm = float(np.linalg.norm(p_arr))
                    if p_norm > 0:
                        cos_sim = max(0.0, float(np.dot(q_vec, p_arr / p_norm)))
                        raw_cos_by_id[str(p.id)] = cos_sim
                except Exception:
                    cos_sim = 0.0

            candidates.append((p, score, exact_match, cos_sim))

        # Relative vector RRF boost against top semantic match across candidates
        top_cos = max(raw_cos_by_id.values()) if raw_cos_by_id else 0.0
        dense_ranked = sorted(
            [pid for pid, sc in raw_cos_by_id.items() if sc > 0.25 and (top_cos <= 0.35 or sc >= top_cos * 0.72)],
            key=lambda pid: raw_cos_by_id[pid],
            reverse=True,
        )
        dense_rrf_rank = {pid: 1.0 / (20 + rank) for rank, pid in enumerate(dense_ranked, 1)}

        non_num_tokens = [t for t in tokens if not re.match(r"^\d+k?$", t)]
        is_generic_browse = (not non_num_tokens) or any(
            kw in q_lower for kw in ("all product", "entire catalog", "full catalog", "collection", "best seller")
        )

        scored: List[Tuple[float, bool, Dict[str, Any]]] = []
        for p, lex_score, exact_match, cos_sim in candidates:
            rrf_boost = dense_rrf_rank.get(str(p.id), 0.0) * 40.0
            if lex_score == 0.0 and rrf_boost == 0.0 and is_generic_browse and (
                max_price is not None or min_price is not None or only_in_stock
                or any(kw in q_lower for kw in ("all product", "catalog", "recommend", "suggest", "show me", "collection", "best seller"))
            ):
                lex_score = 0.5
            total_score = lex_score + rrf_boost
            if total_score <= 0.0:
                continue
            if p.in_stock:
                total_score += 0.15

            item = serialize_product(p)
            item["score"] = round(total_score, 3)
            item["exact_match"] = exact_match
            if relaxed:
                item["constraint_relaxed"] = True
            scored.append((total_score, exact_match, item))

        scored.sort(key=lambda x: (x[1], x[0]), reverse=True)
        return [x[2] for x in scored[:top_k]]

    @classmethod
    def _pg_hybrid_candidates(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        q_clean: str,
        tokens: List[str],
        query_embedding: Optional[List[float]],
        max_price: Optional[float],
        min_price: Optional[float],
        only_in_stock: bool,
    ) -> Tuple[List[str], Dict[str, float]]:
        """
        Single-CTE PostgreSQL hybrid search combining:
          - Indexed SKU / external_id exact match + GIN FTS (ix_products_fts_gin)
          - Filtered pgvector HNSW cosine search (ix_products_embedding_hnsw)
          - Server-side cosine similarity projection (avoids transferring Product.embedding blobs)
        Returns (candidate_ids, dense_cos_by_id).
        """
        cid = str(company_id)
        aid = str(agent_id)
        candidate_ids: List[str] = []
        cos_by_id: Dict[str, float] = {}
        seen: set[str] = set()

        def _add_rows(rows: Any) -> None:
            for r in rows:
                pid = str(r[0])
                if pid not in seen:
                    seen.add(pid)
                    candidate_ids.append(pid)
                if len(r) > 1 and r[1] is not None:
                    val = float(r[1])
                    if val > cos_by_id.get(pid, 0.0):
                        cos_by_id[pid] = val

        params: Dict[str, Any] = {"cid": cid, "aid": aid, "q_exact": q_clean.lower()}
        conds = ["p.company_id = :cid", "p.agent_id = :aid", "p.is_active = TRUE"]

        if max_price is not None or min_price is not None or only_in_stock:
            v_conds = []
            p_conds = []
            if max_price is not None:
                v_conds.append("pv.price <= :max_p")
                p_conds.append("p.price <= :max_p")
                params["max_p"] = float(max_price)
            if min_price is not None:
                v_conds.append("pv.price >= :min_p")
                p_conds.append("p.price >= :min_p")
                params["min_p"] = float(min_price)
            if only_in_stock:
                v_conds.append("pv.in_stock = TRUE")
                p_conds.append("p.in_stock = TRUE")
            conds.append(
                f"(EXISTS (SELECT 1 FROM product_variants pv WHERE pv.product_id = p.id AND {' AND '.join(v_conds)}) "
                f"OR (NOT EXISTS (SELECT 1 FROM product_variants pv2 WHERE pv2.product_id = p.id) AND {' AND '.join(p_conds)}))"
            )

        where_sql = " AND ".join(conds)
        non_num_tokens = [t for t in tokens if not re.match(r"^\d+k?$", t)]
        exact_or_clauses = ["LOWER(COALESCE(p.sku, '')) = :q_exact", "LOWER(COALESCE(p.external_id, '')) = :q_exact"]
        if non_num_tokens:
            exact_or_clauses.append(
                "to_tsvector('english', coalesce(p.title,'') || ' ' || coalesce(p.category,'') || ' ' || coalesce(p.brand,'') || ' ' || coalesce(p.description,'')) "
                "@@ websearch_to_tsquery('english', :q_ts)"
            )
            params["q_ts"] = " OR ".join(non_num_tokens[:8])
            for idx, tok in enumerate(non_num_tokens[:4]):
                pk = f"tok_{idx}"
                params[pk] = f"%{tok}%"
                exact_or_clauses.append(f"p.title ILIKE :{pk}")
        exact_or_sql = " OR ".join(exact_or_clauses)

        if query_embedding:
            params["qvec"] = "[" + ",".join(f"{float(x):.6f}" for x in query_embedding) + "]"
            cte_sql = f"""
                SET LOCAL hnsw.ef_search = 40;
                SET LOCAL hnsw.iterative_scan = relaxed_order;
                WITH lex_candidates AS (
                    SELECT p.id
                    FROM products p
                    WHERE {where_sql}
                      AND ({exact_or_sql})
                    ORDER BY (LOWER(COALESCE(p.sku, '')) = :q_exact) DESC, p.in_stock DESC, p.updated_at DESC
                    LIMIT 25
                ),
                vec_candidates AS (
                    SELECT
                        p.id,
                        GREATEST(0.0, 1.0 - (p.embedding <=> CAST(:qvec AS vector))) AS dense_sim
                    FROM products p
                    WHERE {where_sql}
                      AND p.embedding IS NOT NULL
                    ORDER BY p.embedding <=> CAST(:qvec AS vector)
                    LIMIT 25
                ),
                merged AS (
                    SELECT id FROM lex_candidates
                    UNION
                    SELECT id FROM vec_candidates
                )
                SELECT
                    m.id,
                    COALESCE(
                        v.dense_sim,
                        CASE
                            WHEN p.embedding IS NOT NULL
                            THEN GREATEST(0.0, 1.0 - (p.embedding <=> CAST(:qvec AS vector)))
                            ELSE 0.0
                        END
                    ) AS dense_sim
                FROM merged m
                JOIN products p ON p.id = m.id
                LEFT JOIN vec_candidates v ON v.id = m.id
            """
            try:
                _add_rows(db.execute(text(cte_sql), params).fetchall())
            except Exception as cte_exc:
                logger.debug(f"[CatalogSearch] Single-CTE hybrid fallback (without iterative_scan): {cte_exc}")
                try:
                    fallback_sql = cte_sql.replace("SET LOCAL hnsw.iterative_scan = relaxed_order;", "")
                    _add_rows(db.execute(text(fallback_sql), params).fetchall())
                except Exception as lex_exc:
                    logger.debug(f"[CatalogSearch] Single-CTE hybrid lexical fallback: {lex_exc}")
                    lex_only_sql = f"""
                        SELECT p.id, 0.0::float AS dense_sim
                        FROM products p
                        WHERE {where_sql}
                          AND ({exact_or_sql})
                        ORDER BY (LOWER(COALESCE(p.sku, '')) = :q_exact) DESC, p.in_stock DESC, p.updated_at DESC
                        LIMIT 25
                    """
                    try:
                        _add_rows(db.execute(text(lex_only_sql), params).fetchall())
                    except Exception:
                        pass
        else:
            lex_sql = f"""
                SELECT p.id, 0.0::float AS dense_sim
                FROM products p
                WHERE {where_sql}
                  AND ({exact_or_sql})
                ORDER BY (LOWER(COALESCE(p.sku, '')) = :q_exact) DESC, p.in_stock DESC, p.updated_at DESC
                LIMIT 25
            """
            try:
                _add_rows(db.execute(text(lex_sql), params).fetchall())
            except Exception as lex_exc:
                logger.debug(f"[CatalogSearch] PG lexical search skipped: {lex_exc}")

        # Generic browse fallback when query has no specific lexical/vector hits (bounded to 40)
        if not candidate_ids and (not non_num_tokens or any(
            kw in q_clean.lower() for kw in ("all product", "catalog", "recommend", "suggest", "show me", "collection", "best seller")
        )):
            browse_sql = f"""
                SELECT p.id, 0.0::float AS dense_sim FROM products p
                WHERE {where_sql}
                ORDER BY p.in_stock DESC, p.updated_at DESC
                LIMIT 40
            """
            try:
                _add_rows(db.execute(text(browse_sql), params).fetchall())
            except Exception:
                pass

        return candidate_ids, cos_by_id

    @classmethod
    def _pg_hybrid_candidate_ids(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        q_clean: str,
        tokens: List[str],
        query_embedding: Optional[List[float]],
        max_price: Optional[float],
        min_price: Optional[float],
        only_in_stock: bool,
    ) -> List[str]:
        """Backwards-compatible wrapper returning candidate IDs only."""
        ids, _ = cls._pg_hybrid_candidates(
            db, company_id, agent_id, q_clean, tokens, query_embedding, max_price, min_price, only_in_stock
        )
        return ids

    @classmethod
    def search_products(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        query: str,
        top_k: int = 5,
        query_embedding: Optional[List[float]] = None,
    ) -> List[Dict[str, Any]]:
        """
        Scalable hybrid product search:
        - PostgreSQL: uses GIN FTS + SKU + product_variants EXISTS + pgvector HNSW CTEs (<=50 candidates loaded)
        - SQLite: bounded candidate scan (<=500 rows) for dev/unit tests
        Checks variant-level constraints, applies RRF ranking, and softens constraints on 0 strict hits.
        """
        q_clean = (query or "").strip()
        if not q_clean:
            return []

        max_price, min_price, only_in_stock = cls._extract_query_constraints(q_clean)
        q_lower = q_clean.lower()
        tokens = [
            t for t in re.findall(r"[a-z0-9]+", q_lower)
            if t not in _CATALOG_STOPWORDS and len(t) >= 2
        ]

        is_pg = db.bind is not None and db.bind.dialect.name == "postgresql"
        products: List[Product] = []
        precomputed_cos: Optional[Dict[str, float]] = None

        if is_pg:
            cand_ids, precomputed_cos = cls._pg_hybrid_candidates(
                db, company_id, agent_id, q_clean, tokens, query_embedding, max_price, min_price, only_in_stock
            )
            if not cand_ids and (max_price is not None or min_price is not None or only_in_stock):
                # Re-query without strict SQL price/stock filter so soft relaxation can surface closest matches
                cand_ids, precomputed_cos = cls._pg_hybrid_candidates(
                    db, company_id, agent_id, q_clean, tokens, query_embedding, None, None, False
                )
            if cand_ids:
                products = db.query(Product).options(defer(Product.embedding)).filter(
                    Product.id.in_(cand_ids),
                    Product.company_id == str(company_id),
                    Product.agent_id == str(agent_id),
                    Product.is_active.is_(True),
                ).all()
        else:
            products = db.query(Product).filter(
                Product.company_id == str(company_id),
                Product.agent_id == str(agent_id),
                Product.is_active.is_(True),
            ).order_by(Product.in_stock.desc(), Product.updated_at.desc()).limit(500).all()

        if not products:
            return []

        q_vec = None
        if not is_pg and query_embedding:
            try:
                import numpy as np
                arr = np.array(query_embedding, dtype=np.float32)
                norm = float(np.linalg.norm(arr))
                if norm > 0:
                    q_vec = arr / norm
            except Exception:
                q_vec = None

        strict_hits = cls._rank_products(
            products=products,
            q_lower=q_lower,
            tokens=tokens,
            q_vec=q_vec,
            max_price=max_price,
            min_price=min_price,
            only_in_stock=only_in_stock,
            top_k=top_k,
            relaxed=False,
            precomputed_cos=precomputed_cos,
        )
        if strict_hits or (max_price is None and min_price is None and not only_in_stock):
            return strict_hits

        # Soft relaxation fallback when hard price/stock filter matches 0 items
        if is_pg:
            relaxed_ids, precomputed_cos = cls._pg_hybrid_candidates(
                db, company_id, agent_id, q_clean, tokens, query_embedding, None, None, False
            )
            if relaxed_ids:
                products = db.query(Product).options(defer(Product.embedding)).filter(
                    Product.id.in_(relaxed_ids),
                    Product.company_id == str(company_id),
                    Product.agent_id == str(agent_id),
                    Product.is_active.is_(True),
                ).all()

        return cls._rank_products(
            products=products,
            q_lower=q_lower,
            tokens=tokens,
            q_vec=q_vec,
            max_price=None,
            min_price=None,
            only_in_stock=False,
            top_k=min(3, top_k),
            relaxed=True,
            precomputed_cos=precomputed_cos,
        )

    @staticmethod
    def hydrate_live_products(
        db: Session,
        company_id: str,
        agent_id: str,
        product_ids: List[str],
    ) -> List[Dict[str, Any]]:
        """Re-reads live active Product rows by ID so cached turns always serve real-time price/stock."""
        clean_ids = [str(pid) for pid in product_ids if pid]
        if not clean_ids:
            return []
        rows = db.query(Product).options(defer(Product.embedding)).filter(
            Product.company_id == str(company_id),
            Product.agent_id == str(agent_id),
            Product.id.in_(clean_ids),
            Product.is_active.is_(True),
        ).all()
        by_id = {str(r.id): serialize_product(r) for r in rows}
        return [by_id[pid] for pid in clean_ids if pid in by_id]
