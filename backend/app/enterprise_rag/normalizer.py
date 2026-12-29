"""
Ragentric Enterprise RAG Platform: Ingestion-Time LLM Document Normalizer
Transforms raw multi-format extracted document pages into canonical, retrieval-optimized Markdown
with keyword-rich hierarchical headings, self-contained noun paragraphs, GFM tables, and synthetic Q&A.
Features concurrent multi-batch LLM restructuring (ThreadPoolExecutor) and zero-cost smart bypass.
"""

import os
import re
import time
import logging
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import List, Dict, Any, Optional, Tuple
from google import genai
from google.genai import types

from app.core.config import settings
from app.enterprise_rag.config import enterprise_settings

logger = logging.getLogger("ragentric.enterprise.normalizer")

# ── Singleton Gemini Client for Ingestion Workers ──────────────────────────────
_GENAI_CLIENT: Optional[genai.Client] = None


def get_genai_client() -> Optional[genai.Client]:
    """Returns singleton Google GenAI client instance using configured API key."""
    global _GENAI_CLIENT
    if _GENAI_CLIENT is None:
        api_key = enterprise_settings.GOOGLE_API_KEY or settings.GOOGLE_API_KEY
        if api_key:
            _GENAI_CLIENT = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(
                    timeout=45000,
                    retry_options=types.HttpRetryOptions(attempts=2)
                )
            )
        else:
            logger.warning("[Normalizer] GOOGLE_API_KEY is not configured. Normalizer will bypass.")
    return _GENAI_CLIENT


# ── Smart Bypass Detection (0ms Cost) ───────────────────────────────────────────
def should_bypass_normalization(raw_pages: List[Dict[str, Any]], filename: Optional[str] = None) -> bool:
    """
    Determines whether a document is already well-structured Markdown/text,
    saving LLM latency and token costs during asynchronous ingestion.
    """
    if not raw_pages:
        return True

    total_chars = sum(len(p.get("text", "").strip()) for p in raw_pages)
    if total_chars < 120:
        logger.info(f"[Normalizer] Document is nearly empty ({total_chars} chars). Bypassing normalization.")
        return True

    # Check if uploaded file is markdown/txt with existing structured headings and Q&A
    is_markdown_file = filename and filename.lower().endswith((".md", ".markdown", ".txt"))
    combined_sample = "\n".join(p.get("text", "")[:1500] for p in raw_pages[:5])

    heading_count = len(re.findall(r"^#{1,3}\s+\S+", combined_sample, re.MULTILINE))
    has_qa = bool(re.search(r"(?:^|\n)\s*(?:Q:|Question:|FAQ:)", combined_sample, re.IGNORECASE))

    # If it is a Markdown/text file that already has both clear hierarchical headings and Q&A distillation
    if is_markdown_file and heading_count >= 3 and has_qa:
        logger.info(
            f"[Normalizer] Smart bypass triggered: '{filename}' already contains {heading_count} headings and Q&A markers."
        )
        return True

    return False


# ── Document Restructuring Prompt ──────────────────────────────────────────────
_NORMALIZER_SYSTEM_PROMPT = """You are an enterprise document restructuring specialist for high-accuracy RAG (Retrieval-Augmented Generation) search engines.

Your task is to transform raw OCR/document pages into clean, canonical, retrieval-optimized Markdown for "{document_title}".

STRICT RESTRUCTURING DIRECTIVES:
1. DESCRIPTIVE HIERARCHICAL HEADINGS:
   - Replace generic headings (e.g. "Overview", "Part 1", "Section A", "Details") with descriptive, keyword-rich headings containing specific subject terms (e.g., "## {document_title} - Annual Leave Entitlement & Carry-Forward Policy").
   - Use standard markdown heading hierarchy (`##` for major sections, `###` for sub-clauses).
2. SELF-CONTAINED NOUN PARAGRAPHS (150–300 words):
   - Eliminate vague ambiguous pronouns ("it", "they", "this policy", "the former", "the aforementioned").
   - Substitute explicit policy names, company entities, roles, and technical concepts so every single paragraph can be understood in isolation.
3. HEADER-PRESERVING GFM TABLES:
   - Convert all tabular data, schedules, matrices, and allowance lists into standard GitHub-Flavored Markdown tables with explicit header rows.
4. SYNTHETIC Q&A DISTILLATION:
   - At the conclusion of each major section or topic, append 2–3 high-value Q&A pairs capturing exact questions users would ask:
     **Q: [Natural user question]?**
     **A: [Direct, unambiguous answer grounded strictly in this section].**
5. STRICT FACTUAL FIDELITY:
   - Do NOT invent, assume, or hallucinate facts, numbers, dates, contacts, or rules not present in the source text.
   - Preserve all numerical thresholds, dates, monetary amounts, and formal codes exactly as written.
6. PDF SPACING & FUSED-WORD REPAIR:
   - Fix and separate fused words caused by PDF extraction (e.g., "Leastsquaresrevisited" -> "Least squares revisited", "matrixderivatives" -> "matrix derivatives").
   - Preserve programming identifiers, formulas, mathematical notation (e.g., \theta, J(\theta)), technical acronyms (e.g., GDA, LWR, LMS, HNSW), and URLs intact.
7. STRICT ENGLISH LOCK:
   - Output strictly and exclusively in clear, professional English unless the original source document is written in another language. Never translate English source text into another language.

OUTPUT FORMAT INSTRUCTIONS:
- You will receive a batch of consecutive document pages separated by '--- PAGE X ---'.
- You MUST preserve every page number delimiter exactly:
--- PAGE X ---
[Restructured markdown for page X]
--- PAGE Y ---
[Restructured markdown for page Y]
- Do NOT output any conversational preamble, commentary, greetings, or meta-explanations.
- Do NOT wrap the entire response in outer markdown code fences (` ``` `).
"""


def repair_fused_pdf_words(text: str) -> str:
    """
    Lightweight cleaner to repair fused/concatenated words resulting from PDF extraction.
    Separates CamelCase boundaries and common fused technical terms without altering
    URLs, math formulas, or all-caps technical acronyms (e.g., GDA, LWR, LMS, HNSW, SQL).
    """
    if not text:
        return ""

    # Protect URLs
    url_pattern = re.compile(r"https?://\S+|www\.\S+")
    urls = url_pattern.findall(text)
    tokenized_text = text
    for i, u in enumerate(urls):
        tokenized_text = tokenized_text.replace(u, f"__URL_TOKEN_{i}__")

    # Step 1: Split camelCase: lowercase followed by UPPERCASE
    # e.g. "leastSquares" -> "least Squares", "LeastSquares" -> "Least Squares"
    tokenized_text = re.sub(r"([a-z])([A-Z])", r"\1 \2", tokenized_text)

    # Step 2: Split acronym followed by Capitalized word: e.g. "GLMModel" -> "GLM Model"
    tokenized_text = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", tokenized_text)

    # Restore URLs
    for i, u in enumerate(urls):
        tokenized_text = tokenized_text.replace(f"__URL_TOKEN_{i}__", u)

    return tokenized_text


def _build_batch_prompt(pages_batch: List[Dict[str, Any]], document_title: str) -> str:
    """Builds the multi-page batch input string with explicit page delimiters."""
    parts = [f"Document Title: {document_title}\n"]
    for page in pages_batch:
        p_num = page.get("page_number", 1)
        p_text = page.get("text", "").strip()
        parts.append(f"--- PAGE {p_num} ---\n{p_text}\n")
    return "\n".join(parts)


def _parse_normalized_response(
    response_text: str,
    original_batch: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    """
    Parses the LLM output containing '--- PAGE X ---' delimiters
    and maps restructured markdown back to the corresponding page numbers.
    Falls back to original text if a page delimiter is missing.
    """
    page_map: Dict[int, str] = {}
    pattern = re.compile(r"---\s*PAGE\s+(\d+)\s*---", re.IGNORECASE)
    splits = pattern.split(response_text)

    # splits format: [preamble, page_num_str, page_content, page_num_str, page_content, ...]
    if len(splits) >= 3:
        for i in range(1, len(splits), 2):
            try:
                p_num = int(splits[i].strip())
                p_content = splits[i + 1].strip()
                page_map[p_num] = p_content
            except (ValueError, IndexError):
                continue

    results: List[Dict[str, Any]] = []
    for orig in original_batch:
        p_num = orig.get("page_number", 1)
        normalized_text = page_map.get(p_num)

        if normalized_text and len(normalized_text) >= 40:
            results.append({"page_number": p_num, "text": normalized_text})
        else:
            # Fallback to original page text if missing from model output
            results.append({"page_number": p_num, "text": orig.get("text", "")})

    return results


def _normalize_single_batch(
    client: genai.Client,
    batch: List[Dict[str, Any]],
    document_title: str,
    system_instruction: str,
    model_name: str,
    batch_idx: int
) -> Tuple[int, List[Dict[str, Any]]]:
    """
    Normalizes a single sliding batch of pages using Gemini.
    Returns (batch_idx, list_of_normalized_pages).
    """
    batch_text = "\n".join(p.get("text", "") for p in batch).strip()
    if not batch_text or len(batch_text) < 40:
        return batch_idx, batch

    prompt_content = _build_batch_prompt(batch, document_title)
    try:
        t0 = time.perf_counter()
        response = client.models.generate_content(
            model=model_name,
            contents=prompt_content,
            config=types.GenerateContentConfig(
                system_instruction=system_instruction,
                temperature=0.1,
                max_output_tokens=4096,
            )
        )
        latency_ms = int((time.perf_counter() - t0) * 1000)
        res_text = response.text if response and response.text else ""
        if res_text:
            parsed = _parse_normalized_response(res_text, batch)
            logger.info(f"[Normalizer] Batch {batch_idx} ({len(batch)} pages) restructured in {latency_ms}ms")
            return batch_idx, parsed
        else:
            logger.warning(f"[Normalizer] Batch {batch_idx} returned empty response. Falling back to raw text.")
            return batch_idx, batch
    except Exception as exc:
        logger.warning(f"[Normalizer] Batch {batch_idx} restructuring failed ({exc}). Falling back to raw page text.")
        return batch_idx, batch


# ── Public API: normalize_document_pages ───────────────────────────────────────
def normalize_document_pages(
    raw_pages: List[Dict[str, Any]],
    document_title: str,
    filename: Optional[str] = None,
    batch_size: int = 4,
    max_workers: int = 3,
    timeout_sec: float = 45.0
) -> List[Dict[str, Any]]:
    """
    Normalizes extracted document pages into canonical retrieval-optimized Markdown.
    Executes concurrent 4-page batch restructuring across ThreadPoolExecutor(max_workers=3).

    Args:
        raw_pages: List of dictionaries with 'page_number' and 'text'.
        document_title: Name/title of the document for contextual headings.
        filename: Original uploaded filename for bypass detection.
        batch_size: Number of consecutive pages per LLM call (default: 4).
        max_workers: Concurrent LLM batch calls (default: 3).
        timeout_sec: Overall timeout for normalization.

    Returns:
        List of dictionaries with 'page_number' and restructured 'text'.
    """
    t_start = time.perf_counter()
    if not raw_pages:
        return []

    # 1. Smart Bypass Check (0ms)
    if should_bypass_normalization(raw_pages, filename=filename):
        return raw_pages

    client = get_genai_client()
    if client is None:
        logger.warning("[Normalizer] GenAI client unavailable. Returning raw extracted pages.")
        return raw_pages

    clean_title = (document_title or "Company Document").strip()
    system_instruction = _NORMALIZER_SYSTEM_PROMPT.format(document_title=clean_title)
    model_name = "gemini-3.5-flash-lite"

    total_pages = len(raw_pages)
    logger.info(
        f"[Normalizer] Starting parallel LLM normalization for '{clean_title}' "
        f"({total_pages} pages, batch_size={batch_size}, workers={max_workers})"
    )

    # 2. Partition into 4-page windows
    batches: List[List[Dict[str, Any]]] = []
    for i in range(0, total_pages, batch_size):
        batches.append(raw_pages[i: i + batch_size])

    # 3. Concurrent Dispatch via ThreadPoolExecutor
    batch_results: Dict[int, List[Dict[str, Any]]] = {}
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        futures = {
            executor.submit(
                _normalize_single_batch,
                client,
                b,
                clean_title,
                system_instruction,
                model_name,
                idx
            ): idx
            for idx, b in enumerate(batches)
        }
        for future in as_completed(futures):
            b_idx = futures[future]
            try:
                ret_idx, norm_pages = future.result()
                batch_results[ret_idx] = norm_pages
            except Exception as err:
                logger.error(f"[Normalizer] Batch {b_idx} worker error: {err}")
                batch_results[b_idx] = batches[b_idx]

    # 4. Reassemble strictly in original batch order
    normalized_pages: List[Dict[str, Any]] = []
    for idx in range(len(batches)):
        normalized_pages.extend(batch_results.get(idx, batches[idx]))

    total_elapsed_ms = int((time.perf_counter() - t_start) * 1000)
    logger.info(
        f"[Normalizer] Normalization complete: {len(normalized_pages)} pages restructured in {total_elapsed_ms}ms"
    )
    return normalized_pages
