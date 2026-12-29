"""
AgenticForge Web Search & Browser Research Service.
Performs autonomous external research when knowledge base documents do not contain sufficient evidence.
"""

import time
import urllib.parse
import logging
from collections import OrderedDict
from typing import List, Dict, Any, Tuple
import httpx
from bs4 import BeautifulSoup

logger = logging.getLogger("agentforge.web_search")

# Bounded TTL in-memory search cache (15-min TTL, max 256 entries)
_SEARCH_CACHE_TTL_SEC = 15 * 60
_SEARCH_CACHE_MAX_ENTRIES = 256
_SEARCH_CACHE: OrderedDict[str, Tuple[List[Dict[str, Any]], float]] = OrderedDict()

class WebSearchService:
    HEADERS = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
    }

    @classmethod
    def search_web(cls, query: str, max_results: int = 4, timeout_sec: float = 1.5) -> List[Dict[str, Any]]:
        """
        Executes a real web search and returns extracted titles, snippets, and clean destination URLs.
        Enforces a shared total wall-clock budget (default 1.5s) across primary and fallback attempts.
        Caches results in memory for sub-millisecond retrieval on repeated queries.
        """
        cache_key = (query or "").strip().lower()
        now_ts = time.monotonic()
        if cache_key in _SEARCH_CACHE:
            cached_res, expires_at = _SEARCH_CACHE[cache_key]
            if expires_at > now_ts:
                _SEARCH_CACHE.move_to_end(cache_key)
                logger.info(f"[WebSearch] Cache hit for '{query}'")
                return cached_res
            _SEARCH_CACHE.pop(cache_key, None)

        results: List[Dict[str, Any]] = []
        deadline = time.monotonic() + max(0.2, float(timeout_sec))

        # Attempt 1: DuckDuckGo HTML Search (bounded by shared timeout budget)
        remaining = deadline - time.monotonic()
        if remaining > 0.05:
            try:
                with httpx.Client(timeout=remaining, follow_redirects=True) as client:
                    resp = client.post(
                        "https://html.duckduckgo.com/html/",
                        data={"q": query},
                        headers=cls.HEADERS
                    )
                    if resp.status_code == 200:
                        soup = BeautifulSoup(resp.text, "html.parser")
                        for item in soup.select(".result"):
                            title_el = item.select_one(".result__title a")
                            snippet_el = item.select_one(".result__snippet")
                            if title_el and snippet_el:
                                raw_href = title_el.get("href", "")
                                # Unwrap redirect URL from uddg param
                                target_url = raw_href
                                if "uddg=" in raw_href:
                                    parsed = urllib.parse.urlparse(raw_href)
                                    qs = urllib.parse.parse_qs(parsed.query)
                                    if "uddg" in qs:
                                        target_url = qs["uddg"][0]

                                title_text = title_el.get_text(strip=True)
                                snippet_text = snippet_el.get_text(strip=True)

                                if title_text and snippet_text:
                                    results.append({
                                        "title": title_text,
                                        "snippet": snippet_text,
                                        "url": target_url,
                                        "source_type": "web_research",
                                        "engine": "DuckDuckGo Web Browser"
                                    })
                                    if len(results) >= max_results:
                                        break
            except Exception as e:
                logger.warning(f"DuckDuckGo search attempt encountered an error: {e}")

        # Attempt 2: If no results found, fallback to DuckDuckGo Instant API (remaining budget only)
        remaining = deadline - time.monotonic()
        if not results and remaining > 0.05:
            try:
                with httpx.Client(timeout=remaining) as client:
                    api_resp = client.get(
                        f"https://api.duckduckgo.com/?q={urllib.parse.quote(query)}&format=json",
                        headers=cls.HEADERS
                    )
                    if api_resp.status_code == 200:
                        data = api_resp.json()
                        abstract = data.get("AbstractText")
                        url = data.get("AbstractURL")
                        heading = data.get("Heading") or query
                        if abstract:
                            results.append({
                                "title": heading,
                                "snippet": abstract,
                                "url": url or f"https://duckduckgo.com/?q={urllib.parse.quote(query)}",
                                "source_type": "web_research",
                                "engine": "Knowledge Graph"
                            })
                        for topic in data.get("RelatedTopics", [])[:max_results]:
                            if isinstance(topic, dict) and topic.get("Text"):
                                results.append({
                                    "title": topic.get("FirstURL", "").split("/")[-1].replace("_", " ") or heading,
                                    "snippet": topic.get("Text"),
                                    "url": topic.get("FirstURL") or f"https://duckduckgo.com/?q={urllib.parse.quote(query)}",
                                    "source_type": "web_research",
                                    "engine": "Web Reference"
                                })
                                if len(results) >= max_results:
                                    break
            except Exception as e:
                logger.warning(f"Fallback search error: {e}")

        if results:
            _SEARCH_CACHE[cache_key] = (results, now_ts + _SEARCH_CACHE_TTL_SEC)
            _SEARCH_CACHE.move_to_end(cache_key)
            while len(_SEARCH_CACHE) > _SEARCH_CACHE_MAX_ENTRIES:
                _SEARCH_CACHE.popitem(last=False)

        return results
