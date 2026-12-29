"""
SoleStride Demo Storefront & Live JSON Feed Server (Port 9000).
Provides:
  - GET  /                    Interactive sneaker storefront + merchant feed editor + cart drawer
  - GET  /products.json       Live JSON feed for Ragentric's Custom JSON Feed / Auto-Pull sync
  - GET  /assets/<name>.svg   Clean local sneaker vector artwork
  - GET  /api/status          Current products + Ragentric pull telemetry
  - POST /api/products        Add a product to live catalog.json
  - PATCH /api/products/<sku> Update price, stock, inventory_quantity, or variants in real time
  - DELETE /api/products/<sku> Remove a product (to test ghost-product reconciliation)
  - POST /api/reset           Restore default seed products
"""

import copy
import html
import json
import os
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
CATALOG_FILE = BASE_DIR / "catalog.json"
INDEX_FILE = BASE_DIR / "index.html"
PORT = int(os.environ.get("DEMO_STORE_PORT", "9000"))

_LOCK = threading.Lock()
_PULL_STATS: Dict[str, Any] = {
    "count": 0,
    "last_pulled_at": None,
    "last_user_agent": None,
}

DEFAULT_PRODUCTS: List[Dict[str, Any]] = [
    {
        "external_id": "prod-hypermax-01",
        "sku": "SHOE-HYP-BLK",
        "handle": "hypermax-chunky-sneaker",
        "title": "HYPERMAX",
        "category": "Chunky Sneakers",
        "brand": "SoleStride",
        "tags": ["chunky", "sneakers", "streetwear", "bestseller"],
        "price": 3699,
        "compare_at_price": 4999,
        "currency": "₹",
        "in_stock": True,
        "inventory_quantity": 18,
        "image_url": "http://127.0.0.1:9000/assets/shoe-hypermax.svg",
        "product_url": "http://127.0.0.1:9000/#SHOE-HYP-BLK",
        "description": "Bold chunky street sneaker with breathable mesh upper, dual-density EVA midsole cushion, and high-grip carbon rubber outsole.",
        "variants": [
            {"id": "100101", "sku": "SHOE-HYP-BLK-7", "label": "UK 7", "price": 3699, "compare_at_price": 4999, "in_stock": True, "inventory_quantity": 6},
            {"id": "100102", "sku": "SHOE-HYP-BLK-8", "label": "UK 8", "price": 3699, "compare_at_price": 4999, "in_stock": True, "inventory_quantity": 8},
            {"id": "100103", "sku": "SHOE-HYP-BLK-9", "label": "UK 9", "price": 3699, "compare_at_price": 4999, "in_stock": False, "inventory_quantity": 0},
            {"id": "100104", "sku": "SHOE-HYP-BLK-10", "label": "UK 10", "price": 3899, "compare_at_price": 4999, "in_stock": True, "inventory_quantity": 4},
        ],
    },
    {
        "external_id": "prod-bubbles-02",
        "sku": "SHOE-BUB-BLU",
        "handle": "bubbles-platform-sneaker",
        "title": "BUBBLES",
        "category": "Platform",
        "brand": "SoleStride",
        "tags": ["platform", "casual", "chunky", "lightweight"],
        "price": 1299,
        "compare_at_price": 2999,
        "currency": "₹",
        "in_stock": True,
        "inventory_quantity": 24,
        "image_url": "http://127.0.0.1:9000/assets/shoe-bubbles.svg",
        "product_url": "http://127.0.0.1:9000/#SHOE-BUB-BLU",
        "description": "Featherlight everyday platform sneaker built with memory-cloud insole and sculpted 42mm heel lift.",
        "variants": [
            {"id": "100201", "sku": "SHOE-BUB-BLU-6", "label": "UK 6", "price": 1299, "compare_at_price": 2999, "in_stock": True, "inventory_quantity": 10},
            {"id": "100202", "sku": "SHOE-BUB-BLU-7", "label": "UK 7", "price": 1299, "compare_at_price": 2999, "in_stock": True, "inventory_quantity": 9},
            {"id": "100203", "sku": "SHOE-BUB-BLU-8", "label": "UK 8", "price": 1499, "compare_at_price": 2999, "in_stock": True, "inventory_quantity": 5},
        ],
    },
    {
        "external_id": "prod-trail-03",
        "sku": "SHOE-TRL-GRN",
        "handle": "trail-pro-grip",
        "title": "TRAIL PRO GRIP",
        "category": "Trail Running",
        "brand": "SoleStride",
        "tags": ["trail", "running", "waterproof", "outdoor"],
        "price": 2499,
        "compare_at_price": 3999,
        "currency": "₹",
        "in_stock": True,
        "inventory_quantity": 12,
        "image_url": "http://127.0.0.1:9000/assets/shoe-trail.svg",
        "product_url": "http://127.0.0.1:9000/#SHOE-TRL-GRN",
        "description": "All-weather trail runner featuring water-repellent ripstop weave, protective toe bumper, and 5mm Vibram-style lugs.",
        "variants": [
            {"id": "100301", "sku": "SHOE-TRL-GRN-7", "label": "UK 7", "price": 2499, "compare_at_price": 3999, "in_stock": True, "inventory_quantity": 5},
            {"id": "100302", "sku": "SHOE-TRL-GRN-8", "label": "UK 8", "price": 2499, "compare_at_price": 3999, "in_stock": True, "inventory_quantity": 7},
            {"id": "100303", "sku": "SHOE-TRL-GRN-9", "label": "UK 9", "price": 3299, "compare_at_price": 3999, "in_stock": False, "inventory_quantity": 0},
        ],
    },
    {
        "external_id": "prod-aero-04",
        "sku": "SHOE-AER-COR",
        "handle": "aero-boost-tempo",
        "title": "AERO BOOST",
        "category": "Road Running",
        "brand": "SoleStride",
        "tags": ["running", "marathon", "tempo", "breathable"],
        "price": 4199,
        "compare_at_price": 5499,
        "currency": "₹",
        "in_stock": True,
        "inventory_quantity": 15,
        "image_url": "http://127.0.0.1:9000/assets/shoe-aero.svg",
        "product_url": "http://127.0.0.1:9000/#SHOE-AER-COR",
        "description": "Responsive nitrogen-infused road racer engineered for 10K to half-marathon training with locked-in knit collar.",
        "variants": [
            {"id": "100401", "sku": "SHOE-AER-COR-7", "label": "UK 7", "price": 4199, "compare_at_price": 5499, "in_stock": True, "inventory_quantity": 5},
            {"id": "100402", "sku": "SHOE-AER-COR-8", "label": "UK 8", "price": 4199, "compare_at_price": 5499, "in_stock": True, "inventory_quantity": 6},
            {"id": "100403", "sku": "SHOE-AER-COR-9", "label": "UK 9", "price": 4199, "compare_at_price": 5499, "in_stock": True, "inventory_quantity": 4},
        ],
    },
    {
        "external_id": "prod-slide-05",
        "sku": "SHOE-SLD-SND",
        "handle": "cloud-recovery-slide",
        "title": "CLOUD SLIDE",
        "category": "Slides",
        "brand": "SoleStride",
        "tags": ["slides", "recovery", "comfort", "unisex"],
        "price": 899,
        "compare_at_price": 1499,
        "currency": "₹",
        "in_stock": True,
        "inventory_quantity": 30,
        "image_url": "http://127.0.0.1:9000/assets/shoe-slide.svg",
        "product_url": "http://127.0.0.1:9000/#SHOE-SLD-SND",
        "description": "One-piece molded recovery slide with contoured arch footbed designed for post-run decompression.",
        "variants": [
            {"id": "100501", "sku": "SHOE-SLD-SND-7", "label": "UK 7", "price": 899, "compare_at_price": 1499, "in_stock": True, "inventory_quantity": 12},
            {"id": "100502", "sku": "SHOE-SLD-SND-8", "label": "UK 8", "price": 899, "compare_at_price": 1499, "in_stock": True, "inventory_quantity": 18},
        ],
    },
    {
        "external_id": "prod-court-06",
        "sku": "SHOE-CRT-WHT",
        "handle": "court-classic-leather",
        "title": "COURT CLASSIC 88",
        "category": "Court",
        "brand": "SoleStride",
        "tags": ["court", "minimal", "leather", "sneakers"],
        "price": 2899,
        "compare_at_price": 3499,
        "currency": "₹",
        "in_stock": False,
        "inventory_quantity": 0,
        "image_url": "http://127.0.0.1:9000/assets/shoe-court.svg",
        "product_url": "http://127.0.0.1:9000/#SHOE-CRT-WHT",
        "description": "Clean full-grain tumbled leather low-top court sneaker with stitched cupsole and suede heel tab.",
        "variants": [
            {"id": "100601", "sku": "SHOE-CRT-WHT-7", "label": "UK 7", "price": 2899, "compare_at_price": 3499, "in_stock": False, "inventory_quantity": 0},
            {"id": "100602", "sku": "SHOE-CRT-WHT-8", "label": "UK 8", "price": 2899, "compare_at_price": 3499, "in_stock": False, "inventory_quantity": 0},
        ],
    },
]

_SHOE_PALETTES = {
    "shoe-hypermax.svg": ("#15112B", "#FF6B4A", "#2D2750", "HYPERMAX"),
    "shoe-bubbles.svg": ("#EFF6FF", "#2563EB", "#93C5FD", "BUBBLES"),
    "shoe-trail.svg": ("#ECFDF5", "#059669", "#064E3B", "TRAIL PRO"),
    "shoe-aero.svg": ("#FFF7ED", "#EA580C", "#15112B", "AERO BOOST"),
    "shoe-slide.svg": ("#F5F5F8", "#64748B", "#CBD5E1", "CLOUD SLIDE"),
    "shoe-court.svg": ("#F8FAFC", "#0F172A", "#E2E8F0", "COURT 88"),
}


def _render_shoe_svg(filename: str) -> bytes:
    bg, accent, secondary, label = _SHOE_PALETTES.get(filename, ("#F5F5F8", "#FF6B4A", "#15112B", "SOLESTRIDE"))
    safe_label = html.escape(label)
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" width="480" height="320">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="{bg}"/>
      <stop offset="100%" stop-color="#ffffff"/>
    </linearGradient>
    <filter id="sh" x="-10%" y="-10%" width="120%" height="130%">
      <feDropShadow dx="0" dy="14" stdDeviation="12" flood-color="#15112B" flood-opacity="0.18"/>
    </filter>
  </defs>
  <rect width="480" height="320" rx="24" fill="url(#g)"/>
  <circle cx="380" cy="70" r="90" fill="{accent}" opacity="0.08"/>
  <ellipse cx="242" cy="242" rx="145" ry="18" fill="#15112B" opacity="0.12"/>
  <g filter="url(#sh)">
    <path d="M92 198 C92 155, 118 118, 152 104 L188 134 C215 154, 245 142, 266 112 L310 154 C350 174, 386 184, 388 212 C389 224, 376 232, 355 232 L108 232 C95 232, 92 216, 92 198 Z" fill="{secondary}"/>
    <path d="M88 212 L388 212 C392 226, 378 236, 354 236 L108 236 C92 236, 86 226, 88 212 Z" fill="#ffffff" stroke="{secondary}" stroke-width="3"/>
    <path d="M180 155 C215 182, 275 180, 326 170" fill="none" stroke="{accent}" stroke-width="10" stroke-linecap="round"/>
    <circle cx="244" cy="144" r="7" fill="{accent}"/>
    <circle cx="262" cy="134" r="7" fill="{accent}"/>
    <circle cx="280" cy="124" r="7" fill="{accent}"/>
  </g>
  <text x="28" y="44" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="800" letter-spacing="2" fill="{accent}">SOLESTRIDE // {safe_label}</text>
</svg>"""
    return svg.encode("utf-8")


def _load_products() -> List[Dict[str, Any]]:
    if not CATALOG_FILE.exists():
        _save_products(DEFAULT_PRODUCTS)
        return copy.deepcopy(DEFAULT_PRODUCTS)
    with CATALOG_FILE.open("r", encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, dict) and isinstance(data.get("products"), list):
        return data["products"]
    if isinstance(data, list):
        return data
    return copy.deepcopy(DEFAULT_PRODUCTS)


def _save_products(products: List[Dict[str, Any]]) -> None:
    payload = {
        "store": "SoleStride Demo Store",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "products": products,
    }
    CATALOG_FILE.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")


class DemoStoreHandler(BaseHTTPRequestHandler):
    server_version = "SoleStrideDemo/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Cache-Control", "no-store")

    def _send_json(self, status_code: int, obj: Any) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self) -> None:
        path = urlparse(self.path).path

        if path in {"/", "/index.html"}:
            if not INDEX_FILE.exists():
                self._send_json(404, {"detail": "index.html not found"})
                return
            body = INDEX_FILE.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(body)
            return

        if path in {"/roi-test", "/roi-test.html"}:
            roi_file = BASE_DIR / "roi-test.html"
            if not roi_file.exists():
                self._send_json(404, {"detail": "roi-test.html not found"})
                return
            body = roi_file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(body)
            return

        if path in {"/products.json", "/catalog.json"}:
            with _LOCK:
                prods = _load_products()
                ua = self.headers.get("User-Agent") or ""
                if "ragentric" in ua.lower() or "httpx" in ua.lower() or "python" in ua.lower():
                    _PULL_STATS["count"] += 1
                    _PULL_STATS["last_pulled_at"] = datetime.now(timezone.utc).isoformat()
                    _PULL_STATS["last_user_agent"] = ua[:80]
                payload = {
                    "store": "SoleStride Demo Store",
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                    "products": prods,
                }
            self._send_json(200, payload)
            return

        if path == "/api/status":
            with _LOCK:
                prods = _load_products()
                stats = dict(_PULL_STATS)
            self._send_json(200, {"products": prods, "pull_stats": stats})
            return

        if path.startswith("/assets/") and path.endswith(".svg"):
            fname = os.path.basename(path)
            svg_bytes = _render_shoe_svg(fname)
            self.send_response(200)
            self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
            self.send_header("Content-Length", str(len(svg_bytes)))
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(svg_bytes)
            return

        self._send_json(404, {"detail": "Not found"})

    def do_POST(self) -> None:
        path = urlparse(self.path).path

        if path == "/api/reset":
            with _LOCK:
                prods = copy.deepcopy(DEFAULT_PRODUCTS)
                _save_products(prods)
            self._send_json(200, {"products": prods, "message": "Catalog reset to defaults."})
            return

        if path == "/api/products":
            try:
                data = self._read_json_body()
            except Exception as exc:
                self._send_json(400, {"detail": f"Invalid JSON: {exc}"})
                return

            title = str(data.get("title") or "").strip()
            if not title:
                self._send_json(400, {"detail": "Product title is required."})
                return

            sku = str(data.get("sku") or f"SKU-{abs(hash(title)) % 90000 + 10000}").strip()
            price = float(data.get("price") or 0)
            cmp_raw = data.get("compare_at_price")
            cmp_price = float(cmp_raw) if cmp_raw not in (None, "") else None
            qty = int(data.get("inventory_quantity") if data.get("inventory_quantity") is not None else 10)
            in_stock = bool(data.get("in_stock", qty > 0))

            new_prod = {
                "external_id": f"prod-{sku.lower()}",
                "sku": sku,
                "handle": title.lower().replace(" ", "-"),
                "title": title,
                "category": str(data.get("category") or "Sneakers").strip(),
                "brand": "SoleStride",
                "tags": ["new", str(data.get("category") or "sneakers").lower()],
                "price": price,
                "compare_at_price": cmp_price,
                "currency": "₹",
                "in_stock": in_stock,
                "inventory_quantity": qty if in_stock else 0,
                "image_url": str(data.get("image_url") or "http://127.0.0.1:9000/assets/shoe-hypermax.svg").strip(),
                "product_url": f"http://127.0.0.1:9000/#{sku}",
                "description": str(data.get("description") or "Newly launched sneaker added from SoleStride live catalog editor.").strip(),
                "variants": [
                    {
                        "id": str(abs(hash(sku + "-7")) % 899999 + 100000),
                        "sku": f"{sku}-7",
                        "label": "UK 7",
                        "price": price,
                        "compare_at_price": cmp_price,
                        "in_stock": in_stock,
                        "inventory_quantity": qty if in_stock else 0,
                    },
                    {
                        "id": str(abs(hash(sku + "-8")) % 899999 + 100000),
                        "sku": f"{sku}-8",
                        "label": "UK 8",
                        "price": price,
                        "compare_at_price": cmp_price,
                        "in_stock": in_stock,
                        "inventory_quantity": qty if in_stock else 0,
                    },
                ],
            }

            with _LOCK:
                prods = _load_products()
                prods = [p for p in prods if p.get("sku") != sku]
                prods.insert(0, new_prod)
                _save_products(prods)
            self._send_json(200, {"product": new_prod, "products": prods})
            return

        self._send_json(404, {"detail": "Not found"})

    def do_PATCH(self) -> None:
        path = urlparse(self.path).path
        if not path.startswith("/api/products/"):
            self._send_json(404, {"detail": "Not found"})
            return

        sku = unquote(path[len("/api/products/"):]).strip()
        try:
            patch_data = self._read_json_body()
        except Exception as exc:
            self._send_json(400, {"detail": f"Invalid JSON: {exc}"})
            return

        with _LOCK:
            prods = _load_products()
            target = next((p for p in prods if p.get("sku") == sku), None)
            if not target:
                self._send_json(404, {"detail": f"Product {sku} not found"})
                return

            if "price" in patch_data and patch_data["price"] is not None:
                new_p = float(patch_data["price"])
                target["price"] = new_p
                for v in (target.get("variants") or []):
                    v["price"] = new_p
            if "compare_at_price" in patch_data:
                target["compare_at_price"] = (
                    float(patch_data["compare_at_price"]) if patch_data["compare_at_price"] not in (None, "") else None
                )
            if "inventory_quantity" in patch_data and patch_data["inventory_quantity"] is not None:
                qty = max(0, int(patch_data["inventory_quantity"]))
                target["inventory_quantity"] = qty
                if "in_stock" not in patch_data:
                    target["in_stock"] = qty > 0
            if "in_stock" in patch_data and patch_data["in_stock"] is not None:
                in_stock = bool(patch_data["in_stock"])
                target["in_stock"] = in_stock
                if not in_stock:
                    target["inventory_quantity"] = 0
                elif (target.get("inventory_quantity") or 0) == 0:
                    target["inventory_quantity"] = 10
                for v in (target.get("variants") or []):
                    v["in_stock"] = in_stock
                    v["inventory_quantity"] = 0 if not in_stock else max(1, int(v.get("inventory_quantity") or 5))

            _save_products(prods)
        self._send_json(200, {"product": target, "products": prods})

    def do_DELETE(self) -> None:
        path = urlparse(self.path).path
        if not path.startswith("/api/products/"):
            self._send_json(404, {"detail": "Not found"})
            return
        sku = unquote(path[len("/api/products/"):]).strip()
        with _LOCK:
            prods = _load_products()
            next_prods = [p for p in prods if p.get("sku") != sku]
            if len(next_prods) == len(prods):
                self._send_json(404, {"detail": f"Product {sku} not found"})
                return
            _save_products(next_prods)
        self._send_json(200, {"deleted": sku, "products": next_prods})


def main() -> None:
    if not CATALOG_FILE.exists():
        _save_products(DEFAULT_PRODUCTS)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), DemoStoreHandler)
    print(f"SoleStride Demo Storefront running at http://127.0.0.1:{PORT}/ (feed: http://127.0.0.1:{PORT}/products.json)")
    server.serve_forever()


if __name__ == "__main__":
    main()
