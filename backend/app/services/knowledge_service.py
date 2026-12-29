"""
AgentForge Knowledge Service — Two-Stage Hybrid RAG Pipeline.

Stage 1: Hybrid Retrieval
  - Dense semantic retrieval via Google Gemini embeddings (gemini-embedding-001, 3072-dim)
  - BM25 keyword retrieval via rank-bm25 for exact-term matching (product codes, prices, IDs)
  - Reciprocal Rank Fusion (RRF) to merge both ranked lists
  - Fallback: TF-IDF if Gemini embeddings are unavailable

Stage 2: Generative Relevance Ranking (NOT a cross-encoder)
  - A Gemini generative model scores each candidate on a 0-10 answerability scale
  - Passages below the configured threshold (default 5.0) are filtered out
  - This is a Generative Relevance Judge strategy, distinct from a neural cross-encoder

Document Processing:
  - PDF: pypdf layout extraction (text PDFs only)
  - Scanned PDF detection with actionable error message
  - Document SHA-256 hash to prevent duplicate processing
  - Configurable chunk size and overlap
  - Page attribution preserved per chunk
"""

import io
import os
import re
import uuid
import time
import json
import hashlib
import logging
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from typing import List, Dict, Optional, Tuple, Any
from sqlalchemy import text
from sqlalchemy.orm import Session
from fastapi import UploadFile, HTTPException, status
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity
import numpy as np
from app.models.entities import Document, DocumentChunk, FAQ, Agent
from app.core.config import settings

logger = logging.getLogger("agentforge.knowledge")

# ── Local disk cache for embedding matrices ────────────────────────────────────
# Saves 20s of Neon DB transfer on every server restart.
# Location: backend/.embeddings_cache/<company_id>_<agent_id>.npz
_EMBED_CACHE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", ".embeddings_cache")
os.makedirs(_EMBED_CACHE_DIR, exist_ok=True)


def _embed_cache_path(company_id: str, agent_id: str) -> str:
    return os.path.join(_EMBED_CACHE_DIR, f"{company_id}_{agent_id}.npy")


def _embed_meta_path(company_id: str, agent_id: str) -> str:
    return os.path.join(_EMBED_CACHE_DIR, f"{company_id}_{agent_id}_meta.json")


def _save_embed_cache(company_id: str, agent_id: str, matrix: np.ndarray, chunk_ids: List[str]) -> None:
    """Persist embedding matrix + chunk IDs to disk so restart skips 20s DB fetch."""
    try:
        npz_path = _embed_cache_path(company_id, agent_id)
        meta_path = _embed_meta_path(company_id, agent_id)
        np.save(npz_path, matrix)
        with open(meta_path, "w") as f:
            json.dump({"chunk_ids": chunk_ids, "saved_at": time.time()}, f)
        logger.info(f"[EmbedCache] Saved {len(chunk_ids)} embeddings ({matrix.nbytes//1024}KB) to disk for agent {agent_id[:8]}")
    except Exception as e:
        logger.warning(f"[EmbedCache] Failed to save disk cache: {e}")


def _load_embed_cache(company_id: str, agent_id: str) -> Optional[Tuple[np.ndarray, List[str]]]:
    """Load cached embedding matrix from disk. Returns (matrix, chunk_ids) or None."""
    try:
        npz_path = _embed_cache_path(company_id, agent_id)
        meta_path = _embed_meta_path(company_id, agent_id)
        if not os.path.exists(npz_path) or not os.path.exists(meta_path):
            return None
        matrix = np.load(npz_path)
        with open(meta_path, "r") as f:
            meta = json.load(f)
        logger.info(f"[EmbedCache] Loaded {len(meta['chunk_ids'])} embeddings from disk for agent {agent_id[:8]}")
        return matrix, meta["chunk_ids"]
    except Exception as e:
        logger.warning(f"[EmbedCache] Failed to load disk cache: {e}")
        return None


def _invalidate_embed_cache(company_id: str, agent_id: str) -> None:
    """Remove disk embedding cache (call this after re-indexing/uploading new docs)."""
    for path in [
        _embed_cache_path(company_id, agent_id),
        _embed_meta_path(company_id, agent_id),
        # Also clean up legacy .npz.npy files if present
        _embed_cache_path(company_id, agent_id).replace(".npy", ".npz.npy"),
    ]:
        try:
            if os.path.exists(path):
                os.remove(path)
        except Exception:
            pass

# ── Config for Table Extraction & OCR Fallback ────────────────────────────────
MIN_CHARS_PER_PAGE = 40      # below this, a page is treated as scanned
MAX_OCR_PAGES = 50           # cost / rate-limit guard per document
OCR_WORKERS = 4
OCR_DPI = 150
TABLE_CHUNK_CHARS = 1100     # header repeats in every chunk, so allow more room
OCR_MODEL_NAME = "gemini-2.5-flash"

OCR_PROMPT = (
    "Extract all text from this document page exactly as written.\n"
    "Format tables as GitHub-Flavored Markdown tables with a header row.\n"
    "Preserve lists and headings. Do not correct, translate, or invent text.\n"
    "If a value is unreadable write [illegible].\n"
    "Return only the extracted text, with no preamble."
)

_PAGE_RE = re.compile(r"^--- Page (\d+)(?: \((OCR)\))? ---[ \t]*$", re.MULTILINE)
_SEP_RE = re.compile(r"^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$")

def _is_row(line: str) -> bool:
    return line.count("|") >= 2

def _is_sep(line: str) -> bool:
    return bool(_SEP_RE.match(line.strip()))

def _split_text_and_tables(text: str) -> List[Tuple[str, str]]:
    """Split text into ordered [("text", ...), ("table", ...)] blocks."""
    lines = text.splitlines()
    out: List[Tuple[str, str]] = []
    buf: List[str] = []
    i = 0
    while i < len(lines):
        if _is_row(lines[i]) and i + 1 < len(lines) and _is_sep(lines[i + 1]):
            if buf:
                out.append(("text", "\n".join(buf)))
                buf = []
            j = i + 2
            while j < len(lines) and _is_row(lines[j]):
                j += 1
            out.append(("table", "\n".join(l.strip() for l in lines[i:j])))
            i = j
        else:
            buf.append(lines[i])
            i += 1
    if buf:
        out.append(("text", "\n".join(buf)))
    return out

def _chunk_table(table_md: str, caption: str = "", max_chars: int = TABLE_CHUNK_CHARS) -> List[str]:
    """Chunk a markdown table by rows, repeating the header in every chunk."""
    lines = [l.strip() for l in table_md.splitlines() if l.strip()]
    prefix = f"Table: {caption}\n" if caption else ""
    if len(lines) < 3:
        return [prefix + "\n".join(lines)]

    header = f"{lines[0]}\n{lines[1]}"
    base = len(prefix) + len(header) + 1
    chunks: List[str] = []
    rows: List[str] = []
    size = base
    for row in lines[2:]:
        if rows and size + len(row) + 1 > max_chars:
            chunks.append(prefix + header + "\n" + "\n".join(rows))
            rows, size = [], base
        rows.append(row)
        size += len(row) + 1
    if rows:
        chunks.append(prefix + header + "\n" + "\n".join(rows))
    return chunks

def _clean_cell(c) -> str:
    if c is None:
        return ""
    cell = " ".join(str(c).split()).replace("|", "\\|")
    return re.sub(r"(\d)\s*\.\s*(\d)", r"\1.\2", cell)


def normalize_extracted_text(raw_text: str) -> str:
    """
    Rejoin decimal numbers split by PDF layout spacing (e.g. '86 . 21' -> '86.21')
    and preserve table column separation while collapsing horizontal whitespace.
    """
    if not raw_text:
        return ""
    text = re.sub(r"(\d)\s*\.\s*(\d)", r"\1.\2", raw_text)
    text = re.sub(r"[ \t]{2,}", " | ", text)
    return text.strip()

def _rows_to_markdown(rows) -> str:
    """Convert table rows to markdown table."""
    rows = [[_clean_cell(c) for c in r] for r in rows if r and any(c and str(c).strip() for c in r)]
    if len(rows) < 2:
        return ""
    n = max(len(r) for r in rows)
    if n < 2:
        return ""
    rows = [r + [""] * (n - len(r)) for r in rows]
    header = [h or f"Col {i + 1}" for i, h in enumerate(rows[0])]
    md = ["| " + " | ".join(header) + " |", "| " + " | ".join(["---"] * n) + " |"]
    md += ["| " + " | ".join(r) + " |" for r in rows[1:]]
    return "\n".join(md)

def _mostly_inside(block, bbox, threshold: float = 0.5) -> bool:
    x0, y0, x1, y1 = block
    bx0, by0, bx1, by1 = bbox
    ix = max(0.0, min(x1, bx1) - max(x0, bx0))
    iy = max(0.0, min(y1, by1) - max(y0, by0))
    area = max((x1 - x0) * (y1 - y0), 1e-6)
    return (ix * iy) / area >= threshold

def _strip_fences(t: str) -> str:
    t = re.sub(r"^```(?:markdown|md)?\s*\n", "", t.strip())
    return re.sub(r"\n```\s*$", "", t).strip()

def _ocr_one(client, img, retries: int = 2) -> str:
    from google.genai import types
    for attempt in range(retries + 1):
        try:
            resp = client.models.generate_content(
                model=OCR_MODEL_NAME,
                contents=[OCR_PROMPT, img],
                config=types.GenerateContentConfig(temperature=0),
            )
            return _strip_fences(resp.text or "")
        except Exception as e:
            if attempt == retries:
                logger.warning("OCR failed: %s", e)
                return ""
            time.sleep(2 ** attempt)
    return ""

_NEURAL_EMBED_MODEL = None
_FLASHRANK_RERANKER = None
_FLASHRANK_LOCK = threading.Lock()
_FLASHRANK_CACHE_DIR = os.path.join(os.path.dirname(__file__), "..", "..", ".flashrank_cache")
_STAGE1_EXECUTOR = ThreadPoolExecutor(max_workers=4)

# In-memory Query Embedding LRU Cache (1024 entries, < 0.05ms on hit)
_QUERY_EMBED_CACHE: OrderedDict[str, List[float]] = OrderedDict()
_QUERY_EMBED_LOCK = threading.Lock()
_QUERY_EMBED_CACHE_MAX = 1024


def encode_query_cached(query: str) -> Optional[List[float]]:
    """Thread-safe model-aware LRU-cached wrapper around normalized HybridSearchEngine.encode_query()."""
    raw = (query or "").strip()
    if not raw:
        return None
    try:
        from app.enterprise_rag.search_service import get_search_engine, canonical_embedding_model
        engine = get_search_engine()
        norm_emb, _ = engine._normalize_query_terms(raw)
        active_model = canonical_embedding_model(getattr(engine, "_active_embedding_model", None))
    except Exception:
        norm_emb = raw
        active_model = "default"
    key = f"{active_model}::{norm_emb.lower()}"
    with _QUERY_EMBED_LOCK:
        if key in _QUERY_EMBED_CACHE:
            _QUERY_EMBED_CACHE.move_to_end(key)
            return _QUERY_EMBED_CACHE[key]
    try:
        vec = engine.encode_query(norm_emb)
        if vec:
            with _QUERY_EMBED_LOCK:
                _QUERY_EMBED_CACHE[key] = vec
                _QUERY_EMBED_CACHE.move_to_end(key)
                while len(_QUERY_EMBED_CACHE) > _QUERY_EMBED_CACHE_MAX:
                    _QUERY_EMBED_CACHE.popitem(last=False)
            return vec
    except Exception as e:
        logger.debug(f"[QueryEmbedCache] encode_query failed: {e}")
    return None


def _truncate_snippet(text: str, max_chars: int = 700) -> str:
    """Truncate snippet at a word boundary to keep LLM prompt prefill fast."""
    if not text or len(text) <= max_chars:
        return text
    cut = text[:max_chars].rsplit(" ", 1)[0].strip()
    return (cut or text[:max_chars].strip()) + "..."


def _get_flashrank_reranker():
    """Lazily initialize and cache the local FlashRank ONNX cross-encoder."""
    global _FLASHRANK_RERANKER
    if _FLASHRANK_RERANKER is not None:
        return _FLASHRANK_RERANKER
    with _FLASHRANK_LOCK:
        if _FLASHRANK_RERANKER is not None:
            return _FLASHRANK_RERANKER
        try:
            from flashrank import Ranker
            os.makedirs(_FLASHRANK_CACHE_DIR, exist_ok=True)
            _FLASHRANK_RERANKER = Ranker(
                model_name="ms-marco-MiniLM-L-12-v2",
                cache_dir=_FLASHRANK_CACHE_DIR,
            )
            logger.info("[FlashRank] Initialized ONNX cross-encoder (ms-marco-MiniLM-L-12-v2)")
        except Exception as e:
            logger.warning(f"[FlashRank] Failed to initialize ONNX reranker: {e}")
            _FLASHRANK_RERANKER = False
    return _FLASHRANK_RERANKER if _FLASHRANK_RERANKER is not False else None

def _get_neural_embed_model():
    global _NEURAL_EMBED_MODEL
    if _NEURAL_EMBED_MODEL is None:
        try:
            from app.enterprise_rag.search_service import get_search_engine, _LOCAL_TORCH_ENABLED
            if not _LOCAL_TORCH_ENABLED:
                return None
            engine = get_search_engine()
            _NEURAL_EMBED_MODEL = engine._model
            if _NEURAL_EMBED_MODEL is not None:
                logger.info("[SemanticSearch] Reusing pre-warmed model from HybridSearchEngine")
        except Exception as e:
            logger.warning(f"[SemanticSearch] Could not reuse engine model: {e}")
    return _NEURAL_EMBED_MODEL

# High-speed in-memory cache for agent knowledge indices: (company_id, agent_id) -> AgentKnowledgeIndex
class AgentKnowledgeIndex:
    def __init__(
        self,
        candidates: List[Dict[str, Any]],
        embedding_matrix: Optional[np.ndarray],
        bm25_model: Any,
        expires_at: float
    ):
        self.candidates = candidates
        self.embedding_matrix = embedding_matrix
        self.bm25_model = bm25_model
        self.expires_at = expires_at

_MAX_KNOWLEDGE_CACHE = 128
_KNOWLEDGE_INDEX_CACHE: "OrderedDict[Tuple[str, str], AgentKnowledgeIndex]" = OrderedDict()
_KNOWLEDGE_CANDIDATES_CACHE: "OrderedDict[Tuple[str, str], Tuple[List[Dict[str, Any]], float]]" = OrderedDict()


def _put_knowledge_index(cache_key: Tuple[str, str], index: AgentKnowledgeIndex) -> None:
    _KNOWLEDGE_INDEX_CACHE[cache_key] = index
    _KNOWLEDGE_INDEX_CACHE.move_to_end(cache_key)
    while len(_KNOWLEDGE_INDEX_CACHE) > _MAX_KNOWLEDGE_CACHE:
        _KNOWLEDGE_INDEX_CACHE.popitem(last=False)


_SYNONYM_GROUPS = [
    {"working hours", "work hours", "business hours", "operating hours", "office hours", "timings", "shift timings", "schedule"},
    {"leave", "leaves", "vacation", "holiday", "pto", "time off", "absence", "sick leave"},
    {"contact", "support", "helpline", "escalation", "phone", "email", "customer care"},
    {"pricing", "price", "cost", "charges", "rates", "fees", "subscription", "plans"},
    {"refund", "cancellation", "return", "reimbursement", "money back"},
    {"rules", "policies", "code of conduct", "guidelines", "regulations"},
    {"salary", "payroll", "compensation", "wages", "pay", "bonus"},
]


def _expand_query_synonyms(query: str) -> List[str]:
    """Expand query terms with relevant business synonyms for keyword matching."""
    q_lower = query.lower()
    expanded_terms = []
    for group in _SYNONYM_GROUPS:
        if any(term in q_lower for term in group):
            expanded_terms.extend(list(group))
    return list(set(expanded_terms))


def _stem_word(word: str) -> set:
    """Return common morphological variants of an English word (plural, tense, etc.)."""
    w = word.lower().strip()
    variants = {w}
    if w.endswith("ies") and len(w) > 4:
        variants.add(w[:-3] + "y")
    elif w.endswith("es") and len(w) > 3:
        variants.add(w[:-2])
        variants.add(w[:-1])
    elif w.endswith("s") and len(w) > 3:
        variants.add(w[:-1])
    elif w.endswith("ing") and len(w) > 4:
        variants.add(w[:-3])
        variants.add(w[:-3] + "e")
    elif w.endswith("ed") and len(w) > 4:
        variants.add(w[:-2])
        variants.add(w[:-1])
    return variants


def _cap_per_document(chunks: List[Dict[str, Any]], max_per_doc: int = 2) -> List[Dict[str, Any]]:
    """Ensure diversity across documents so that one dense document does not crowd out others."""
    seen: Dict[str, int] = {}
    capped: List[Dict[str, Any]] = []
    for c in chunks:
        title = str(c.get("title") or c.get("document_title") or "Document")
        base_doc = title.split(" (Page")[0].strip() if " (Page" in title else title
        count = seen.get(base_doc, 0)
        if count < max_per_doc:
            seen[base_doc] = count + 1
            capped.append(c)
    return capped


def invalidate_knowledge_cache(company_id: str, agent_id: str, clear_db_cache: bool = True):
    _KNOWLEDGE_INDEX_CACHE.pop((str(company_id), str(agent_id)), None)
    _KNOWLEDGE_CANDIDATES_CACHE.pop((str(company_id), str(agent_id)), None)
    # Invalidate disk embedding cache so next index rebuild fetches fresh embeddings
    _invalidate_embed_cache(str(company_id), str(agent_id))

    # Evict runtime agent cache and API route caches so bumped knowledge_version is picked up immediately
    try:
        from app.api.agents import invalidate_agent_caches
        invalidate_agent_caches(company_id=str(company_id), agent_id=str(agent_id))
    except Exception:
        try:
            from app.services.agent_runtime import _RUNTIME_AGENT_CACHE
            _RUNTIME_AGENT_CACHE.pop((str(company_id), str(agent_id)), None)
        except Exception:
            pass
    
    # 1. Clear in-memory (and optionally PostgreSQL) ResponseCache entries
    try:
        from app.services.cache_service import clear_agent_cache
        if clear_db_cache:
            from app.core.database import SessionLocal
            db = SessionLocal()
            try:
                clear_agent_cache(db, str(agent_id))
            finally:
                db.close()
        else:
            clear_agent_cache(None, str(agent_id))
    except Exception as e:
        logger.warning(f"Failed to clear response cache for agent {agent_id}: {e}")

    # 2. Dynamic Redis L1/L2 cache key eviction (rag:cache:{agent_id}:* and ragentric:cache:{agent_id}:*)
    try:
        from app.enterprise_rag.cache_service import cache_manager, production_cache
        evicted = cache_manager.clear_agent_cache(str(agent_id))
        logger.info(f"[invalidate_knowledge_cache] Evicted {evicted} Redis response cache keys for agent {agent_id}")
        production_cache.invalidate_agent_cache(str(company_id), str(agent_id), clear_pg=clear_db_cache)
    except Exception as re_err:
        logger.warning(f"[invalidate_knowledge_cache] Redis cache eviction non-fatal: {re_err}")


# ── Structure-Aware / STAIR Document Hierarchy Helpers ───────────────────────
_STRUCTURE_HEADING_KEYWORDS = {
    "objective", "objectives", "purpose", "scope", "guiding principles",
    "guiding principle", "key definitions", "definitions", "policy statement",
    "policy statements", "core values", "core values and code of ethics",
    "responsibilities", "reporting of violations", "reporting violations",
    "disciplinary consequences", "disciplinary actions", "disciplinary action",
    "version history", "policy control information", "related policies and processes",
    "compliance requirements", "practising good corporate citizenship",
    "safekeeping of company assets", "anti-corruption", "human rights",
    "health and safety", "environmental, health and safety policy",
    "whom should i contact with questions?", "frequently asked questions",
    "table of contents", "code of ethics", "supplier standards of conduct"
}

_STRUCTURE_HEADING_REGEX = [
    re.compile(r"^#{1,6}\s+(.+)$"),
    re.compile(r"^(?:(?:\d+\.)+\d*|\d+\))\s+([A-Z].+)$"),
    re.compile(r"^(?:Section|Article|Chapter|Part)\s+\d+[:.]?\s*(.*)$", re.IGNORECASE),
]

def _clean_doc_title(filename: str, text: str = "") -> str:
    """Extract or format a clean, human-readable document title for breadcrumbs."""
    if text:
        m = re.search(r"=== DOCUMENT METADATA ===\s*(?:[^\n]+\n)*?Title:\s*([^\n]+)", text, re.IGNORECASE)
        if m:
            t = m.group(1).strip()
            t = re.sub(r"^[^\w]+", "", t)
            t = re.sub(r"Cognizant[\s\-\u2013\u2014]*", "", t, flags=re.IGNORECASE).strip()
            if len(t) >= 4:
                return t
    name = re.sub(r"\.(pdf|txt|md|csv|xlsx|xls)$", "", filename, flags=re.IGNORECASE)
    cleaned = re.sub(r"[-_]+", " ", name).strip()
    return " ".join(w.capitalize() for w in cleaned.split() if w)

def _detect_heading(line: str) -> Optional[str]:
    """Detect if a text line is a section heading or structural boundary."""
    clean = line.strip()
    if not clean or len(clean) > 80:
        return None
    # Skip noise / markdown table / metadata lines / page headers
    if clean.startswith(("---", "===", "|", "\u2022", "•", "- ", "* ", "http://", "https://", "Title:", "Author:", "Subject:", "Keywords:")):
        return None
    
    bare = clean.strip(" :.-")
    if bare.lower() in _STRUCTURE_HEADING_KEYWORDS:
        return bare

    for regex in _STRUCTURE_HEADING_REGEX:
        m = regex.match(clean)
        if m:
            h = m.group(1).strip()
            if len(h) >= 3:
                return h

    # Check for question-style headings (e.g. "Whom should I contact with questions?")
    if clean.endswith("?") and 10 <= len(clean) <= 75:
        return clean

    # Short Title Cased line that is not a sentence
    words = clean.split()
    if 2 <= len(words) <= 7:
        # Don't treat dangling conjunctions as headings
        if words[-1].lower() in {"and", "or", "of", "for", "the", "in", "to", "&"}:
            return None
        cap_words = [w for w in words if w[0].isupper() or w.lower() in {"and", "of", "for", "the", "&", "in", "on", "to", "with"}]
        if len(cap_words) == len(words) and not clean.endswith((".", ",")):
            if not any(c in clean for c in ("|", "@", "/", "\\", "Page ", "Copyright", "All Rights")):
                return clean

    return None


class KnowledgeService:

    # ──────────────────────────────────────────────────────────────────────────
    # Text Extraction
    # ──────────────────────────────────────────────────────────────────────────

    @classmethod
    def extract_text_from_file(cls, filename: str, content: bytes) -> str:
        """
        Pure programmatic text extractor — no AI models used during upload.
        Extracts all selectable text, metadata, tables, and page layouts.

        Limitations:
        - Scanned / image-only PDFs cannot be extracted and return a clear error.
        - Complex multi-column layouts may lose some formatting.
        - Table extraction is best-effort, not pixel-perfect.
        """
        ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""

        if ext == "pdf":
            return cls._extract_pdf(filename, content)
        elif ext in ["txt", "md"]:
            try:
                return content.decode("utf-8").strip()
            except UnicodeDecodeError:
                return content.decode("latin-1", errors="ignore").strip()
        elif ext == "csv":
            return cls._extract_csv(filename, content)
        elif ext in ["xlsx", "xls"]:
            return cls._extract_excel(filename, content)
        else:
            raise ValueError(
                f"Unsupported file format '.{ext}'. "
                "Supported formats: PDF (.pdf), plain text (.txt), Markdown (.md), CSV (.csv), Excel spreadsheets (.xlsx, .xls)."
            )

    @classmethod
    def _extract_csv(cls, filename: str, content: bytes) -> str:
        """Extract CSV tabular data as markdown formatted rows."""
        import csv
        try:
            text = content.decode("utf-8")
        except UnicodeDecodeError:
            text = content.decode("latin-1", errors="ignore")

        reader = csv.reader(io.StringIO(text))
        rows = list(reader)
        if not rows:
            return ""

        header = rows[0]
        md_lines = ["| " + " | ".join(str(c).strip() for c in header) + " |"]
        md_lines.append("| " + " | ".join(["---"] * len(header)) + " |")
        for row in rows[1:]:
            if any(str(c).strip() for c in row):
                md_lines.append("| " + " | ".join(str(c).strip() for c in row) + " |")

        return f"=== SPREADSHEET: {filename} ===\n" + "\n".join(md_lines)

    @classmethod
    def _extract_excel(cls, filename: str, content: bytes) -> str:
        """Extract multi-sheet Excel spreadsheet data as readable markdown tables."""
        import openpyxl
        try:
            wb = openpyxl.load_workbook(io.BytesIO(content), data_only=True)
        except Exception as e:
            raise ValueError(f"Could not open Excel file: {e}")

        parts = [f"=== EXCEL SPREADSHEET: {filename} ==="]
        for sheet_name in wb.sheetnames:
            sheet = wb[sheet_name]
            rows = list(sheet.iter_rows(values_only=True))
            if not rows:
                continue

            parts.append(f"\n--- Sheet: {sheet_name} ---")
            header = [str(c) if c is not None else "" for c in rows[0]]
            if any(header):
                parts.append("| " + " | ".join(header) + " |")
                parts.append("| " + " | ".join(["---"] * len(header)) + " |")
                for row in rows[1:]:
                    vals = [str(c) if c is not None else "" for c in row]
                    if any(v.strip() for v in vals):
                        parts.append("| " + " | ".join(vals) + " |")

        return "\n".join(parts)

    # ── Optional dependencies for PDF table & OCR extraction ────────────────
    @staticmethod
    def _open_fitz(content: bytes):
        try:
            try:
                import pymupdf as fitz
            except ImportError:
                import fitz
            return fitz.open(stream=content, filetype="pdf")
        except Exception as e:
            logger.info("PyMuPDF unavailable or could not open PDF: %s", e)
            return None

    @staticmethod
    def _get_ocr_model():
        key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or getattr(settings, "GOOGLE_API_KEY", None)
        if not key:
            return None
        try:
            from google import genai
            return genai.Client(api_key=key)
        except Exception as e:
            logger.warning("Could not initialise Gemini OCR: %s", e)
            return None

    @staticmethod
    def _page_with_tables(fitz_doc, idx: int) -> Optional[str]:
        """If the page has real tables, return its text in reading order with each
        table as markdown (table region removed from the plain text so nothing is
        duplicated). Returns None if the page has no tables."""
        try:
            page = fitz_doc[idx]
            tables = []
            for t in page.find_tables().tables:
                md = _rows_to_markdown(t.extract())
                if md:
                    tables.append((t.bbox, md))
            if not tables:
                return None
            items = []
            for b in page.get_text("blocks"):
                x0, y0, x1, y1, txt, _no, btype = b[:7]
                if btype != 0 or not txt.strip():
                    continue
                if any(_mostly_inside((x0, y0, x1, y1), bb) for bb, _ in tables):
                    continue
                items.append((y0, txt.strip()))
            items += [(bb[1], md) for bb, md in tables]
            items.sort(key=lambda i: i[0])
            # Blank lines around tables so _split_text_and_tables sees them cleanly
            return "\n\n".join(t for _, t in items)
        except Exception as e:
            logger.info("Table extraction failed on page %s: %s", idx + 1, e)
            return None

    # ── PDF extraction (with PyMuPDF tables & Gemini OCR fallback) ───────────
    @classmethod
    def _extract_pdf(cls, filename: str, content: bytes) -> str:
        try:
            import pypdf
            reader = pypdf.PdfReader(io.BytesIO(content))
        except Exception as e:
            raise ValueError(f"Could not open PDF file: {e}")

        text_parts = []

        # Document metadata
        if reader.metadata:
            meta = []
            for key in ["/Title", "/Subject", "/Author", "/Keywords"]:
                val = reader.metadata.get(key)
                if val and str(val).strip():
                    clean_k = key.lstrip("/")
                    meta.append(f"{clean_k}: {str(val).strip()}")
            if meta:
                text_parts.append("=== DOCUMENT METADATA ===\n" + "\n".join(meta))

        total_pages = len(reader.pages)
        fitz_doc = cls._open_fitz(content)
        pages: Dict[int, Tuple[str, str]] = {}   # page_no -> (text, "text" | "ocr")
        needs_ocr: List[int] = []

        try:
            # 1) Per-page extraction: tables first, then plain text, else queue for OCR
            for page_num, page in enumerate(reader.pages, 1):
                page_text = ""
                try:
                    page_text = page.extract_text() or ""
                except Exception:
                    try:
                        page_text = page.extract_text(extraction_mode="layout") or ""
                    except Exception:
                        pass
                clean_page = normalize_extracted_text(page_text)

                table_text = (
                    cls._page_with_tables(fitz_doc, page_num - 1) if fitz_doc is not None else None
                )
                if table_text:
                    table_text = re.sub(r"(\d)\s*\.\s*(\d)", r"\1.\2", table_text)
                    pages[page_num] = (table_text, "text")
                elif len(clean_page) >= MIN_CHARS_PER_PAGE:
                    pages[page_num] = (clean_page, "text")
                else:
                    if clean_page:                      # keep short real text as fallback
                        pages[page_num] = (clean_page, "text")
                    needs_ocr.append(page_num)

            # 2) OCR only the pages that need it
            ocr_attempted = False
            if needs_ocr and fitz_doc is not None:
                model = cls._get_ocr_model()
                if model is not None:
                    ocr_attempted = True
                    targets = needs_ocr[:MAX_OCR_PAGES]
                    if len(needs_ocr) > MAX_OCR_PAGES:
                        logger.warning("OCR capped at %d of %d pages", MAX_OCR_PAGES, len(needs_ocr))
                    from PIL import Image
                    images = []
                    for pn in targets:   # PyMuPDF is not thread-safe: render sequentially
                        pix = fitz_doc[pn - 1].get_pixmap(dpi=OCR_DPI)
                        images.append((pn, Image.open(io.BytesIO(pix.tobytes("png")))))
                    with ThreadPoolExecutor(max_workers=OCR_WORKERS) as pool:
                        results = list(pool.map(lambda p: (p[0], _ocr_one(model, p[1])), images))
                    for pn, ocr_text in results:
                        ocr_text = re.sub(r"(\d)\s*\.\s*(\d)", r"\1.\2", ocr_text or "")
                        existing = pages.get(pn, ("", "text"))[0]
                        if len(ocr_text) >= MIN_CHARS_PER_PAGE and len(ocr_text) > len(existing):
                            pages[pn] = (ocr_text, "ocr")
        finally:
            if fitz_doc is not None:
                fitz_doc.close()

        skipped = [pn for pn in needs_ocr if pn not in pages or (pages[pn][1] == "text" and len(pages[pn][0]) < MIN_CHARS_PER_PAGE)]
        if skipped:
            logger.warning("%s: %d page(s) had no readable text and were not OCR'd: %s",
                           filename, len(skipped), skipped[:20])

        for pn in sorted(pages):
            body, src = pages[pn]
            tag = " (OCR)" if src == "ocr" else ""
            text_parts.append(f"--- Page {pn}{tag} ---\n{body}")

        body_len = sum(len(t) for t, _ in pages.values())

        # Errors now fire only if OCR was unavailable or also found nothing
        if total_pages > 0 and not pages:
            if ocr_attempted:
                raise ValueError(
                    "No readable text found in this PDF, even after OCR. "
                    "The scan may be too blurry or empty. Try a higher-quality file."
                )
            raise ValueError(
                "This appears to be a scanned or image-only PDF and OCR is not available. "
                "Set GEMINI_API_KEY and install PyMuPDF (pip install pymupdf), "
                "or upload a text-based version."
            )
        if total_pages >= 2 and body_len < 100 and not ocr_attempted:
            raise ValueError(
                f"Very little text was extracted from this {total_pages}-page PDF "
                f"({body_len} characters). It may be scanned. Enable OCR "
                "(GEMINI_API_KEY + PyMuPDF) or upload a text-based version."
            )
        extracted = "\n\n".join(text_parts).strip()
        if not extracted:
            raise ValueError(
                "Could not extract text from this PDF. "
                "Ensure the PDF contains selectable text content."
            )
        return extracted

    @classmethod
    def _compute_document_hash(cls, content: bytes) -> str:
        """SHA-256 hash of document content for deduplication."""
        return hashlib.sha256(content).hexdigest()

    # ──────────────────────────────────────────────────────────────────────────
    # Document Processing (Upload Ingestion)
    # ──────────────────────────────────────────────────────────────────────────

    @classmethod
    def process_document(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        file: UploadFile,
        max_upload_mb: Optional[int] = None,
    ) -> Document:
        limit_mb = max_upload_mb if max_upload_mb is not None else settings.MAX_UPLOAD_SIZE_MB
        max_bytes = limit_mb * 1024 * 1024

        # Read in bounded 1MB chunks so oversized uploads never exhaust worker RAM.
        chunks: List[bytes] = []
        total_bytes = 0
        while True:
            chunk = file.file.read(1024 * 1024)
            if not chunk:
                break
            total_bytes += len(chunk)
            if total_bytes > max_bytes:
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail=f"File exceeds the maximum allowed size of {limit_mb}MB."
                )
            chunks.append(chunk)
        content = b"".join(chunks)

        filename = file.filename or "uploaded_document"
        ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
        allowed_exts = ["pdf", "txt", "md", "csv", "xlsx", "xls"]
        if ext not in allowed_exts:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Supported formats: PDF (.pdf), text (.txt), Markdown (.md), CSV (.csv), and Excel (.xlsx, .xls)."
            )

        # Duplicate detection via content hash (verify chunks actually exist before skipping)
        doc_hash = cls._compute_document_hash(content)
        existing = db.query(Document).filter(
            Document.agent_id == agent_id,
            Document.provider_file_id == doc_hash,
            Document.processing_status == "ready"
        ).first()
        if existing:
            chunk_cnt = db.query(DocumentChunk.id).filter(
                DocumentChunk.agent_id == str(agent_id),
                DocumentChunk.document_id == str(existing.id),
            ).count()
            if chunk_cnt > 0:
                logger.info(f"Duplicate document detected for agent {agent_id}: {filename} (hash: {doc_hash[:8]}..., {chunk_cnt} chunks)")
                return existing
            # Repair orphaned 'ready' document that has 0 chunks
            logger.warning(f"Found ready document with 0 chunks for agent {agent_id}: {filename}; re-indexing chunks...")
            if not (existing.extracted_text and existing.extracted_text.strip()):
                existing.extracted_text = cls.extract_text_from_file(filename, content)
                db.commit()
            cls._index_document_chunks(db, company_id, agent_id, existing, file_bytes=content)
            agent = db.query(Agent).filter(Agent.id == agent_id).first()
            if agent:
                agent.knowledge_status = "ready"
                agent.knowledge_version = (getattr(agent, "knowledge_version", 1) or 1) + 1
                if agent.status == "draft":
                    agent.status = "ready_to_test"
            db.commit()
            invalidate_knowledge_cache(company_id, agent_id)
            return existing

        doc_id = str(uuid.uuid4())
        doc = None
        try:
            # 1. Fast text extraction
            extracted = cls.extract_text_from_file(filename, content)

            # Ensure the SQLAlchemy session is alive after potentially long extraction
            try:
                db.execute(text("SELECT 1"))
            except Exception:
                db.rollback()

            storage_key = None
            try:
                from app.services.storage_service import StorageService
                storage_key = StorageService.put_bytes(
                    f"{company_id}/{agent_id}/{doc_id}/{filename}",
                    content,
                    content_type=file.content_type or "application/octet-stream",
                )
            except Exception as st_exc:
                logger.warning(f"[Storage] Failed to persist raw upload {filename} (non-fatal): {st_exc}")

            doc = Document(
                id=doc_id,
                company_id=company_id,
                agent_id=agent_id,
                filename=filename,
                content_type=file.content_type or "application/octet-stream",
                size_bytes=len(content),
                extracted_text=extracted,
                processing_status="processing",
                provider_file_id=doc_hash,
                storage_key=storage_key,
            )
            db.add(doc)
            db.commit()

            # 2. Pre-chunk and index chunks directly via pgvector BEFORE marking ready
            cls._index_document_chunks(db, company_id, agent_id, doc, file_bytes=content)

            # 3. Mark document ready & update agent status + knowledge_version
            doc.processing_status = "ready"
            agent = db.query(Agent).filter(Agent.id == agent_id).first()
            if agent:
                agent.knowledge_status = "ready"
                agent.knowledge_version = (getattr(agent, "knowledge_version", 1) or 1) + 1
                if agent.status == "draft":
                    agent.status = "ready_to_test"
            db.commit()
            invalidate_knowledge_cache(company_id, agent_id)
            logger.info(f"Document processed and indexed atomically: {filename} ({len(extracted)} chars) for agent {agent_id}")
            return doc

        except Exception as e:
            db.rollback()
            if doc is not None:
                try:
                    failed_doc = db.query(Document).filter(Document.id == doc_id).first()
                    if failed_doc:
                        failed_doc.processing_status = "failed"
                        failed_doc.error_message = str(e)[:500]
                        db.commit()
                except Exception:
                    db.rollback()
            logger.error(f"Failed to process document {filename}: {e}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Could not process this file: {str(e)}"
            )

    # ──────────────────────────────────────────────────────────────────────────
    # Document Chunk & Embedding Indexing (Upload Ingestion Cache)
    # ──────────────────────────────────────────────────────────────────────────

    @classmethod
    def _index_document_chunks(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        doc: Document,
        file_bytes: Optional[bytes] = None,
    ):
        """
        Chunks the document text and persists chunks with dense neural vector embeddings
        directly into the Enterprise PostgreSQL pgvector store.
        """
        if not doc.extracted_text or not doc.extracted_text.strip():
            return

        ext = doc.filename.rsplit(".", 1)[-1].lower() if "." in (doc.filename or "") else ""
        chunks = None
        # Only run STAIR LLM-normalized re-chunking on small documents (<= 25K chars);
        # larger PDFs (e.g. 100+ page notes) use instant programmatic chunk_text.
        if file_bytes and ext in ("pdf", "txt", "md") and len(doc.extracted_text) <= 25_000:
            try:
                from app.enterprise_rag.tasks import parse_and_chunk_document_stair
                stair_chunks = parse_and_chunk_document_stair(file_bytes, doc.filename)
                if stair_chunks:
                    chunks = [
                        {
                            "title": sc.get("title") or f"{doc.filename} > {sc.get('section_title', 'Overview')}",
                            "snippet": sc.get("content") or sc.get("snippet") or "",
                            "source_type": "document",
                        }
                        for sc in stair_chunks
                        if (sc.get("content") or sc.get("snippet") or "").strip()
                    ]
            except Exception as stair_err:
                logger.warning(f"[STAIR] Falling back to standard chunk_text for {doc.filename}: {stair_err}")
        if not chunks:
            chunks = cls.chunk_text(doc.extracted_text, doc.filename)
        if not chunks:
            return

        # When running on SQLite (e.g., local unit tests), insert ORM DocumentChunk rows cleanly
        dialect_name = db.bind.dialect.name if db.bind is not None else "postgresql"
        doc_title = _clean_doc_title(doc.filename, doc.extracted_text)
        updated_dt = getattr(doc, "updated_at", None) or getattr(doc, "created_at", None)
        updated_str = updated_dt.strftime("%Y-%m-%d") if updated_dt else time.strftime("%Y-%m-%d")

        def _extract_section_and_page(raw_title: str) -> Tuple[str, int]:
            sec = "Overview"
            page_no = 1
            if " > " in raw_title:
                sec_part = raw_title.split(" > ", 1)[1]
                if ", Page " in sec_part:
                    sec, p_str = sec_part.split(", Page ", 1)
                    try:
                        p_match = re.search(r"\d+", p_str)
                        if p_match:
                            page_no = int(p_match.group(0))
                    except Exception:
                        page_no = 1
                else:
                    sec = sec_part.split("(")[0].strip()
            return sec or "Overview", page_no

        def _with_contextual_header(snippet: str, sec: str) -> str:
            if snippet.startswith("[Source:"):
                return snippet
            return f"[Source: {doc.filename} | Section: {sec} | Last Updated: {updated_str}]\n{snippet}"

        if dialect_name == "sqlite":
            db.query(DocumentChunk).filter(
                DocumentChunk.agent_id == str(agent_id),
                DocumentChunk.document_id == str(doc.id),
            ).delete()
            for idx, c in enumerate(chunks):
                raw_title = c.get("title", "")
                sec, page_no = _extract_section_and_page(raw_title)
                snippet = _with_contextual_header(c.get("snippet", ""), sec)
                db.add(DocumentChunk(
                    id=str(uuid.uuid4()),
                    company_id=str(company_id),
                    agent_id=str(agent_id),
                    document_id=str(doc.id),
                    document_title=doc_title,
                    section_title=sec,
                    page_number=page_no,
                    chunk_index=idx,
                    breadcrumb=f"[Document: {doc_title}]",
                    title=raw_title,
                    content=snippet,
                    embedding=None,
                    embedding_model=None,
                ))
            db.commit()
            return

        embeddings = None
        emb_model_name = None
        contextual_snippets = [
            _with_contextual_header(c.get("snippet", ""), _extract_section_and_page(c.get("title", ""))[0])
            for c in chunks
        ]
        texts = [s[:750] for s in contextual_snippets]
        try:
            from app.enterprise_rag.search_service import embed_texts_unified, canonical_embedding_model
            embs, emb_model_name = embed_texts_unified(
                texts,
                task_type="RETRIEVAL_DOCUMENT",
                title=doc_title,
                allow_partial=True,
            )
            if embs and len(embs) == len(chunks):
                embeddings = embs
                emb_model_name = canonical_embedding_model(emb_model_name) if emb_model_name else None
        except Exception as e:
            logger.warning(f"[SemanticSearch] Unified pre-indexing embedding failed: {e}")

        # High-throughput batch write via PostgreSQL pgvector
        import psycopg2.extras
        from app.enterprise_rag.db_pool import get_db_connection

        insert_rows = []

        for idx, c in enumerate(chunks):
            vec = embeddings[idx] if embeddings is not None else None
            if vec is not None:
                emb_list = vec.tolist() if hasattr(vec, "tolist") else list(vec)
                row_emb_model = emb_model_name
            else:
                emb_list = None
                row_emb_model = None
            raw_title = c.get("title", "")
            sec, page_no = _extract_section_and_page(raw_title)

            snippet = contextual_snippets[idx]
            breadcrumb = f"[Document: {doc_title} > Section: {sec} (Page {page_no})]"

            insert_rows.append((
                str(uuid.uuid4()),
                str(company_id),
                str(agent_id),
                str(doc.id),
                doc_title,
                sec,
                int(page_no),
                int(idx),
                breadcrumb,
                raw_title,
                snippet,
                emb_list,
                row_emb_model
            ))

        insert_sql = """
        INSERT INTO document_chunks (
            id, company_id, agent_id, document_id, document_title, section_title,
            page_number, chunk_index, breadcrumb, title, content, embedding, embedding_model
        ) VALUES %s;
        """

        max_db_attempts = 3
        last_error = None
        for attempt in range(max_db_attempts):
            try:
                with get_db_connection() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "DELETE FROM document_chunks WHERE agent_id = %s AND document_id = %s;",
                            (str(agent_id), str(doc.id))
                        )
                        psycopg2.extras.execute_values(
                            cur,
                            insert_sql,
                            insert_rows,
                            template="(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::vector, %s)",
                            page_size=500
                        )
                    conn.commit()
                logger.info(f"[EnterpriseRAG] Successfully ingested {len(insert_rows)} chunks for doc {doc.filename}")
                return
            except Exception as e:
                last_error = e
                logger.warning(f"[EnterpriseRAG] DB insert attempt {attempt + 1}/{max_db_attempts} failed: {e}")
                time.sleep(0.5)

        logger.error(f"[EnterpriseRAG] Failed to insert pgvector chunks after {max_db_attempts} attempts: {last_error}", exc_info=True)
        if last_error:
            raise last_error

    # ──────────────────────────────────────────────────────────────────────────
    # Chunking
    # ──────────────────────────────────────────────────────────────────────────

    # ── Chunking (with table detection & header-repeat) ──────────────────────
    @staticmethod
    def _split_pages(text: str) -> List[Tuple[Optional[str], bool, str]]:
        """Return [(page_label | None, is_ocr, content)]. None = text before page 1
        (e.g. the metadata block), which the old code mislabelled as Page 1."""
        matches = list(_PAGE_RE.finditer(text))
        if not matches:
            return []
        out = []
        pre = text[: matches[0].start()].strip()
        if pre:
            out.append((None, False, pre))
        for i, m in enumerate(matches):
            end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
            content = text[m.end():end].strip()
            if content:
                out.append((m.group(1), bool(m.group(2)), content))
        return out

    @classmethod
    def _chunk_block(cls, content: str, chunk_size: int, overlap: int) -> List[Tuple[str, str]]:
        """Detect tables FIRST, chunk them separately, then run the normal
        sliding-window chunker on the remaining text. Returns [(kind, text)]."""
        out: List[Tuple[str, str]] = []
        last_line = ""
        for kind, block in _split_text_and_tables(content):
            if kind == "text":
                if not block.strip():
                    continue
                for c in cls._create_overlapping_chunks(block, chunk_size, overlap):
                    if c.strip():
                        out.append(("text", c))
                nonempty = [l.strip() for l in block.splitlines() if l.strip()]
                last_line = nonempty[-1] if nonempty else ""
            else:
                # nearest preceding short line is usually the table title
                caption = last_line if 0 < len(last_line) <= 80 and not last_line.endswith((".", ":")) else ""
                for c in _chunk_table(block, caption, TABLE_CHUNK_CHARS):
                    out.append(("table", c))
                last_line = ""
        return out

    @classmethod
    def chunk_text(
        cls,
        text: str,
        filename: str,
        chunk_size: int = 700,
        chunk_overlap: int = 150,
    ) -> List[Dict[str, str]]:
        """
        STAIR Structure-Aware Chunking:
        - Segments text along document sections, outlines, headings and markdown tables.
        - Enriches every chunk snippet and search text with hierarchical breadcrumbs:
          [Document: {doc_title} > Section: {section_title} (Page {page_label})]
        - Ensures chunks do not blindly cross section boundaries.
        """
        chunks: List[Dict[str, str]] = []
        if not text or not text.strip():
            return chunks

        doc_title = _clean_doc_title(filename, text)

        pages = []
        if _PAGE_RE.search(text):
            pages = cls._split_pages(text)
        else:
            pages = [(None, False, text)]

        current_section = "Overview"

        for page_label, is_ocr, content in pages:
            page_suffix = f", Page {page_label}" if page_label else ""
            ocr_suffix = ", OCR" if is_ocr else ""

            # Check text and tables
            blocks = _split_text_and_tables(content)
            for kind, block in blocks:
                if kind == "table":
                    table_title = f"{filename} > {current_section} (Table{page_suffix}{ocr_suffix})"
                    breadcrumb = f"[Document: {doc_title} > Section: {current_section} (Table{page_suffix})]"
                    for t_chunk in _chunk_table(block, caption=current_section, max_chars=TABLE_CHUNK_CHARS):
                        chunks.append({
                            "title": table_title,
                            "snippet": f"{breadcrumb}\n{t_chunk}",
                            "source_type": "document"
                        })
                else:
                    lines = block.splitlines()
                    section_lines = []
                    for line in lines:
                        h = _detect_heading(line)
                        if h:
                            if section_lines:
                                sect_text = "\n".join(section_lines).strip()
                                if sect_text:
                                    title_str = f"{filename} > {current_section}{page_suffix}{ocr_suffix}"
                                    breadcrumb = f"[Document: {doc_title} > Section: {current_section}{page_suffix}]"
                                    for sub_c in cls._create_overlapping_chunks(sect_text, chunk_size, chunk_overlap):
                                        chunks.append({
                                            "title": title_str,
                                            "snippet": f"{breadcrumb}\n{sub_c}",
                                            "source_type": "document"
                                        })
                                section_lines = []
                            current_section = h
                        else:
                            section_lines.append(line)

                    if section_lines:
                        sect_text = "\n".join(section_lines).strip()
                        if sect_text:
                            title_str = f"{filename} > {current_section}{page_suffix}{ocr_suffix}"
                            breadcrumb = f"[Document: {doc_title} > Section: {current_section}{page_suffix}]"
                            for sub_c in cls._create_overlapping_chunks(sect_text, chunk_size, chunk_overlap):
                                chunks.append({
                                    "title": title_str,
                                    "snippet": f"{breadcrumb}\n{sub_c}",
                                    "source_type": "document"
                                })

        return chunks

    @staticmethod
    def _create_overlapping_chunks(text: str, chunk_size: int = 700, overlap: int = 150) -> List[str]:
        """Creates overlapping chunks snapping cleanly to paragraph or sentence ends."""
        clean = text.strip()
        if len(clean) <= chunk_size:
            return [clean]

        chunks = []
        start = 0
        total_len = len(clean)

        while start < total_len:
            end = start + chunk_size
            if end >= total_len:
                remaining = clean[start:].strip()
                if len(remaining) > 20:
                    chunks.append(remaining)
                break

            # Snap to paragraph or sentence boundary
            boundary = -1
            p_break = clean.rfind("\n\n", start + chunk_size // 2, end)
            if p_break != -1:
                boundary = p_break + 2
            else:
                s_break = clean.rfind(". ", start + chunk_size // 2, end)
                if s_break != -1:
                    boundary = s_break + 2
                else:
                    space_break = clean.rfind(" ", start + chunk_size // 2, end)
                    if space_break != -1:
                        boundary = space_break + 1
                    else:
                        boundary = end

            chunk = clean[start:boundary].strip()
            if len(chunk) > 20:
                chunks.append(chunk)

            start = max(start + 1, boundary - overlap)

        return chunks

    # ──────────────────────────────────────────────────────────────────────────
    # Stage 1: Hybrid Retrieval (Dense Embeddings + BM25 + RRF Fusion)
    # ──────────────────────────────────────────────────────────────────────────

    @classmethod
    def _compute_dense_scores(cls, query: str, candidates: List[Dict[str, str]]) -> List[float]:
        """
        True neural dense semantic similarity ranking via sentence-transformers (all-MiniLM-L6-v2).
        Falls back to sublinear TF-IDF if the neural model is not available.
        """
        if not candidates:
            return []

        clean_q = (query or "").strip()
        if not clean_q:
            return [0.0] * len(candidates)

        model = _get_neural_embed_model()
        if model is not None:
            try:
                candidate_embs = []
                missing_idx = []
                missing_txt = []
                for idx, c in enumerate(candidates):
                    emb = c.get("embedding")
                    if emb is not None and isinstance(emb, list) and len(emb) == 384:
                        candidate_embs.append(np.array(emb, dtype=np.float32))
                    else:
                        candidate_embs.append(None)
                        missing_idx.append(idx)
                        missing_txt.append(c["search_text"][:500])

                if missing_txt:
                    computed = model.encode(missing_txt, batch_size=32, show_progress_bar=False, normalize_embeddings=True)
                    for m_i, comp in zip(missing_idx, computed):
                        candidate_embs[m_i] = comp
                        candidates[m_i]["embedding"] = comp.tolist()

                q_emb = model.encode([clean_q], normalize_embeddings=True)[0]
                mat = np.stack(candidate_embs)
                sims = np.dot(mat, q_emb)
                return [float(max(0.0, min(1.0, s))) for s in sims]
            except Exception as e:
                logger.warning(f"[DenseRetrieval] Neural semantic scoring failed: {e}, falling back to TF-IDF")

        try:
            corpus = [c["search_text"] for c in candidates]
            vectorizer = TfidfVectorizer(ngram_range=(1, 2), stop_words="english", sublinear_tf=True)
            tfidf_matrix = vectorizer.fit_transform(corpus)
            query_vec = vectorizer.transform([clean_q])
            return [float(s) for s in cosine_similarity(query_vec, tfidf_matrix)[0]]
        except Exception as e:
            logger.warning(f"[DenseRetrieval] TF-IDF scoring failed: {e}")
            return [0.0] * len(candidates)

    @classmethod
    def _compute_bm25_scores(cls, query: str, candidates: List[Dict[str, str]]) -> List[float]:
        """
        BM25 keyword retrieval for exact-term matching.
        Uses BM25Plus from rank_bm25 to prevent negative IDF in small collections.
        Returns normalized BM25 scores (0.0–1.0).
        """
        if not candidates:
            return []

        try:
            from rank_bm25 import BM25Plus

            tokenized_corpus = [
                re.findall(r"[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*", doc["search_text"].lower())
                for doc in candidates
            ]
            bm25 = BM25Plus(tokenized_corpus)
            query_tokens = [w for w in re.findall(r"[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*", query.lower()) if w not in cls.STOPWORDS and len(w) >= 2]
            if not query_tokens:
                return [0.0] * len(candidates)

            scores = bm25.get_scores(query_tokens)
            max_score = max(scores) if max(scores) > 0 else 0.0
            if max_score <= 0.05:
                return [0.0] * len(candidates)
            return [float(max(0.0, s) / max_score) for s in scores]
        except ImportError:
            logger.warning("[BM25Retrieval] rank-bm25 not installed. BM25 skipped.")
            return [0.0] * len(candidates)
        except Exception as e:
            logger.warning(f"[BM25Retrieval] BM25 scoring failed: {e}")
            return [0.0] * len(candidates)

    @classmethod
    def _reciprocal_rank_fusion(
        cls,
        dense_scores: List[float],
        bm25_scores: List[float],
        k: int = 60,
        dense_weight: float = 0.6,
        bm25_weight: float = 0.4
    ) -> List[float]:
        """
        Reciprocal Rank Fusion (RRF) combines dense and BM25 rankings.

        RRF formula: score(d) = Σ_r 1 / (k + rank_r(d))
        where rank_r is the 1-based rank of document d in ranker r.

        Dense retrieval receives 60% weight; BM25 receives 40%.
        Adjust dense_weight/bm25_weight for your dataset characteristics.
        """
        n = len(dense_scores)
        if n == 0:
            return []

        # Convert scores to ranks (1-based, lower rank = better)
        def scores_to_ranks(scores: List[float]) -> List[int]:
            indexed = sorted(enumerate(scores), key=lambda x: x[1], reverse=True)
            ranks = [0] * len(scores)
            for rank, (idx, _) in enumerate(indexed, 1):
                ranks[idx] = rank
            return ranks

        dense_ranks = scores_to_ranks(dense_scores)
        bm25_ranks = scores_to_ranks(bm25_scores)

        fused = []
        for i in range(n):
            dense_rrf = dense_weight / (k + dense_ranks[i])
            bm25_rrf = bm25_weight / (k + bm25_ranks[i])
            fused.append(dense_rrf + bm25_rrf)

        return fused

    # ──────────────────────────────────────────────────────────────────────────
    # Stage 2: Generative Relevance Ranking
    # ──────────────────────────────────────────────────────────────────────────

    @classmethod
    def _generative_relevance_rank(
        cls,
        query: str,
        candidates: List[Dict[str, str]],
        top_k: int = 3
    ) -> List[Dict[str, str]]:
        """
        Stage 2: Generative Relevance Ranking using a Gemini model as a relevance judge.

        IMPORTANT: This is NOT a neural cross-encoder. It uses a generative LLM
        with a structured prompt to score passages on a 0-10 answerability scale.
        This is a "Generative Relevance Judge" or "LLM-as-Reranker" strategy.

        Scoring scale:
          8-10: Passage directly contains the exact answer.
          5-7: Passage provides partial or relevant context.
          0-4: Passage is general, unrelated, or does not answer the question.

        Passages scoring below RAG_RERANKER_THRESHOLD (default 5.0) are discarded.
        If all passages score below threshold, an empty list is returned — this triggers
        the honest fallback message instead of a potentially hallucinated answer.

        Limitations:
          - Threshold of 5.0 is a reasonable default but was not calibrated against
            a labeled evaluation dataset. Adjust RAG_RERANKER_THRESHOLD in .env.
          - LLM scoring is not 100% reliable; occasional misclassifications may occur.
          - Reranker adds latency (~500ms-1s per call).
        """
        if not candidates:
            return []

        if not settings.GOOGLE_API_KEY:
            logger.info("[Reranker] No API key — returning top-k from Stage 1 without reranking.")
            return candidates[:top_k]

        try:
            import json
            from google import genai
            from google.genai import types

            client = genai.Client(api_key=settings.GOOGLE_API_KEY)

            to_rerank = candidates[:6]
            rerank_payload = []
            for idx, c in enumerate(to_rerank):
                rerank_payload.append({
                    "id": idx,
                    "title": c["title"],
                    "passage": c["snippet"][:400]
                })

            prompt = (
                f"You are a relevance judge for a RAG retrieval system.\n"
                f"User Question: '{query}'\n\n"
                f"Score each passage from 0 to 10:\n"
                f"- 8-10: Passage directly contains the exact answer.\n"
                f"- 5-7: Passage contains partial or relevant context.\n"
                f"- 0-4: Passage is general, irrelevant, or off-topic.\n\n"
                f"Return ONLY a JSON array: [{{\"id\": 0, \"score\": 9}}, ...]\n\n"
                f"Passages:\n{json.dumps(rerank_payload, ensure_ascii=False)}"
            )

            res = client.models.generate_content(
                model=settings.GEMINI_MODEL,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.0
                )
            )

            raw_text = (res.text or "").strip()
            # Strip markdown fences if present
            if raw_text.startswith("```"):
                raw_text = re.sub(r"^```[a-z]*\n?", "", raw_text)
                raw_text = re.sub(r"\n?```$", "", raw_text).strip()
            scores_data = json.loads(raw_text)
            threshold = settings.RAG_RERANKER_THRESHOLD
            score_map = {
                item["id"]: float(item["score"])
                for item in scores_data
                if "id" in item and "score" in item
            }

            # Filter by relevance threshold
            reranked = []
            for idx, c in enumerate(to_rerank):
                s = score_map.get(idx, 0.0)
                if s >= threshold:
                    c_copy = dict(c)
                    c_copy["reranker_score"] = s
                    reranked.append(c_copy)

            reranked.sort(key=lambda x: x["reranker_score"], reverse=True)

            if reranked:
                return reranked[:top_k]

            # If generative reranker gave low scores, but top Stage 1 candidate has
            # reasonable semantic similarity (>= 0.40), retain it
            if to_rerank and to_rerank[0].get("score", 0.0) >= 0.40:
                logger.info("[Reranker] Retaining top Stage 1 candidate due to semantic similarity.")
                return to_rerank[:top_k]

            # Truly off-topic query — return empty to trigger polite fallback
            logger.info(f"[Reranker] All {len(to_rerank)} passages scored below threshold {threshold}. Returning empty.")
            return []

        except Exception as e:
            logger.warning(f"[Reranker] Generative reranking failed, using Stage 1 results: {e}")
            return candidates[:top_k]

    @classmethod
    def _flashrank_rerank(
        cls,
        query: str,
        candidates: List[Dict[str, Any]],
        top_k: int = 3,
        min_score: float = 0.35,
    ) -> List[Dict[str, Any]]:
        """
        Stage 2 Local ONNX Cross-Encoder Reranking via FlashRank (~15-30ms on CPU).
        Rescues relevant passages ranked #4-#15 by RRF and filters low-confidence noise.
        """
        if not candidates:
            return []

        reranker = _get_flashrank_reranker()
        if reranker is None:
            return candidates[:top_k]

        try:
            from flashrank import RerankRequest
            passages = [
                {
                    "id": str(i),
                    "text": re.sub(r"^(?:\[[^\]]+\]\s*\n?)+", "", c.get("snippet", "")).strip() or c.get("snippet", ""),
                    "meta": c,
                }
                for i, c in enumerate(candidates)
            ]
            ranked = reranker.rerank(RerankRequest(query=query, passages=passages))
            filtered: List[Dict[str, Any]] = []
            for r in ranked:
                score = float(r.get("score", 0.0))
                if score >= min_score:
                    item = dict(r["meta"])
                    item["rerank_score"] = round(score, 4)
                    filtered.append(item)
                    if len(filtered) >= top_k:
                        break
            if filtered:
                return filtered
            # If all FlashRank scores were below floor, keep top Stage 1 candidate if dense or sparse signal is strong
            if candidates and (candidates[0].get("score", 0.0) >= 0.45 or candidates[0].get("sparse_score", 0.0) >= 0.10):
                return candidates[:top_k]
            return []
        except Exception as e:
            logger.warning(f"[FlashRank] Reranking failed, falling back to Stage 1 RRF: {e}")
            return candidates[:top_k]

    @staticmethod
    def _get_flashrank():
        """Startup pre-warm alias for FlashRank ONNX reranker."""
        return _get_flashrank_reranker()

    @classmethod
    def sync_faq_chunks(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        faq_id: Optional[str] = None,
    ) -> None:
        """
        Sync FAQ rows into document_chunks so FAQs participate in pgvector + BM25 hybrid retrieval.
        """
        del_q = db.query(DocumentChunk).filter(
            DocumentChunk.company_id == str(company_id),
            DocumentChunk.agent_id == str(agent_id),
        )
        if faq_id is not None:
            del_q = del_q.filter(DocumentChunk.faq_id == str(faq_id))
        else:
            del_q = del_q.filter(DocumentChunk.faq_id.isnot(None))
        del_q.delete(synchronize_session=False)

        faq_q = db.query(FAQ).filter(
            FAQ.company_id == str(company_id),
            FAQ.agent_id == str(agent_id),
        )
        if faq_id is not None:
            faq_q = faq_q.filter(FAQ.id == str(faq_id))
        faqs = faq_q.all()

        if not faqs:
            db.commit()
            return

        dialect_name = db.bind.dialect.name if db.bind is not None else "postgresql"
        texts = [f"Q: {f.question}\nA: {f.answer}" for f in faqs]
        embeddings = None
        emb_model_name = None
        if dialect_name != "sqlite":
            try:
                from app.enterprise_rag.search_service import embed_texts_unified
                embs, emb_model_name = embed_texts_unified(texts, task_type="RETRIEVAL_DOCUMENT", title="FAQ")
                if embs and len(embs) == len(faqs):
                    embeddings = embs
                else:
                    emb_model_name = None
            except Exception as e:
                logger.warning(f"[FAQSync] Embedding generation failed: {e}")

        for idx, f in enumerate(faqs):
            emb_val = None
            if embeddings is not None:
                vec = embeddings[idx]
                emb_val = vec.tolist() if hasattr(vec, "tolist") else list(vec)
            db.add(DocumentChunk(
                id=str(uuid.uuid4()),
                company_id=str(company_id),
                agent_id=str(agent_id),
                document_id=None,
                faq_id=str(f.id),
                document_title="FAQ",
                section_title=f.question,
                page_number=1,
                chunk_index=idx,
                breadcrumb=f"[FAQ: {f.question}]",
                title=f"FAQ: {f.question}",
                content=texts[idx],
                embedding=emb_val,
                embedding_model=emb_model_name,
            ))
        db.commit()

    # ──────────────────────────────────────────────────────────────────────────
    # Main Search Entry Point
    # ──────────────────────────────────────────────────────────────────────────

    @classmethod
    def search_knowledge(
        cls,
        db: Session,
        company_id: str,
        agent_id: str,
        query: str,
        top_k: int = None,
        query_embedding: Optional[List[float]] = None
    ) -> List[Dict[str, str]]:
        """
        Two-Stage Hybrid RAG Pipeline:

        Stage 1: Dense Embedding + BM25 → Reciprocal Rank Fusion
        Stage 2: Generative Relevance Ranking (LLM-as-Judge, not a cross-encoder)

        Returns a list of verified relevant passages with source attribution.
        Returns empty list when the query has no relevant evidence in the knowledge base,
        which triggers the honest fallback response from the AI provider.
        """
        if top_k is None:
            top_k = settings.RAG_TOP_K

        clean_query = (query or "").strip()
        if not clean_query:
            return []

        # ── Fast-path 1: Enterprise PostgreSQL + pgvector Hybrid Search (< 40ms) ──────────
        dialect_name = db.bind.dialect.name if db.bind is not None else "postgresql"
        now_ts = time.time()
        cache_key = (str(company_id), str(agent_id))

        # Short-circuit empty PostgreSQL agents without burning embedding API or DB round-trips
        if dialect_name != "sqlite":
            cached_idx = _KNOWLEDGE_INDEX_CACHE.get(cache_key)
            if cached_idx is not None and cached_idx.expires_at > now_ts and not cached_idx.candidates:
                return []

        if dialect_name != "sqlite":
            try:
                from app.enterprise_rag.search_service import execute_hybrid_search as enterprise_search
                if query_embedding is None:
                    query_embedding = encode_query_cached(clean_query)
                candidate_k = getattr(settings, "RAG_CANDIDATE_K", 15)
                enterprise_results = enterprise_search(
                    agent_id=str(agent_id),
                    query_text=clean_query,
                    company_id=str(company_id) if company_id else None,
                    query_embedding=query_embedding,
                    top_k=max(candidate_k, (top_k or 3) * 4),
                    rrf_k=60,
                    max_per_doc=max(top_k or 3, 3),
                    min_dense_sim=0.30
                )
                if not enterprise_results:
                    # Clean empty hit from PostgreSQL hybrid search — do NOT fall through
                    # to slow legacy AgentKnowledgeIndex full-table reloads.
                    logger.info("[search_knowledge] Enterprise pgvector hybrid search returned 0 relevant results")
                    return []
                for r in enterprise_results:
                    r["score"] = round(float(r.get("dense_similarity", 0.0)), 4)

                top1_dense = float(enterprise_results[0].get("dense_similarity", 0.0))
                top2_dense = float(enterprise_results[1].get("dense_similarity", 0.0)) if len(enterprise_results) > 1 else 0.0

                # Confidence-gated FlashRank bypass when results are small or top candidate leads cleanly
                if (
                    len(enterprise_results) <= top_k
                    or (top1_dense >= 0.68 and (top1_dense - top2_dense) >= 0.04)
                ):
                    final_results = enterprise_results[:top_k]
                elif getattr(settings, "RAG_USE_FLASHRANK", True):
                    final_results = cls._flashrank_rerank(
                        clean_query,
                        enterprise_results[:min(8, candidate_k)],
                        top_k=top_k,
                        min_score=getattr(settings, "RAG_FLASHRANK_MIN_SCORE", 0.35),
                    )
                else:
                    final_results = enterprise_results[:top_k]

                for item in final_results:
                    if item.get("snippet"):
                        item["snippet"] = _truncate_snippet(item["snippet"], 560)
                logger.info(f"[search_knowledge] Enterprise pgvector hybrid search hit: {len(final_results)} results")
                return final_results
            except Exception as e:
                logger.warning(f"[search_knowledge] Enterprise hybrid search error/fallback: {e}")

        # Check fast in-memory index cache (300s TTL)
        index = _KNOWLEDGE_INDEX_CACHE.get(cache_key)
        if index is not None and index.expires_at > now_ts:
            _KNOWLEDGE_INDEX_CACHE.move_to_end(cache_key)
        if index is None or index.expires_at <= now_ts:
            # Fetch FAQs (tenant-scoped)
            faqs = db.query(FAQ).filter(
                FAQ.company_id == company_id,
                FAQ.agent_id == agent_id
            ).all()

            faq_candidates = []
            for faq in faqs:
                faq_candidates.append({
                    "title": f"FAQ: {faq.question}",
                    "snippet": faq.answer,
                    "source_type": "faq",
                    "search_text": f"{faq.question}\n{faq.answer}",
                    "embedding": None
                })

            # Fetch chunks WITHOUT embeddings (text/title only - 10x faster than fetching 747KB of floats!)
            # Embeddings are loaded from local disk cache instead of Neon DB.
            t_db = time.time()
            chunk_rows = db.query(
                DocumentChunk.id,
                DocumentChunk.title,
                DocumentChunk.content,
                DocumentChunk.chunk_index,
            ).filter(
                DocumentChunk.company_id == company_id,
                DocumentChunk.agent_id == agent_id
            ).order_by(DocumentChunk.chunk_index).all()
            logger.info(f"[search_knowledge] DB text fetch: {int((time.time()-t_db)*1000)}ms for {len(chunk_rows)} chunks")

            doc_candidates = []
            chunk_id_order = []
            if chunk_rows:
                for c in chunk_rows:
                    doc_candidates.append({
                        "title": c.title,
                        "snippet": c.content,
                        "source_type": "document",
                        "search_text": c.content,
                        "embedding": None,  # will be filled from disk cache
                        "_chunk_id": c.id,
                    })
                    chunk_id_order.append(str(c.id))
            else:
                # Fallback for documents without chunk records
                docs = db.query(Document).filter(
                    Document.company_id == company_id,
                    Document.agent_id == agent_id,
                    Document.processing_status == "ready"
                ).all()
                for doc in docs:
                    if doc.extracted_text and doc.extracted_text.strip():
                        chunks = cls.chunk_text(doc.extracted_text, doc.filename)
                        for c in chunks:
                            c["search_text"] = c["snippet"]
                            c["embedding"] = None
                            doc_candidates.append(c)

            all_candidates = faq_candidates + doc_candidates
            if not all_candidates:
                if dialect_name != "sqlite":
                    _put_knowledge_index(cache_key, AgentKnowledgeIndex([], None, None, now_ts + 60.0))
                return []

            # Build embedding matrix — try disk cache first (avoids slow network transfer)
            all_id_order = [f"faq:{faq.id}" for faq in faqs] + chunk_id_order
            embedding_matrix = None
            disk_result = _load_embed_cache(str(company_id), str(agent_id)) if all_id_order else None
            if disk_result is not None:
                cached_matrix, cached_ids = disk_result
                if cached_ids == all_id_order and cached_matrix.shape[0] == len(all_candidates):
                    embedding_matrix = cached_matrix
                    logger.info(f"[EmbedCache] Disk cache HIT — skipped {len(chunk_rows)*384*4//1024}KB DB transfer")
                else:
                    logger.info("[EmbedCache] Disk cache stale (chunks/FAQs changed) — rebuilding")
                    _invalidate_embed_cache(str(company_id), str(agent_id))
                    disk_result = None

            if disk_result is None and all_candidates:
                emb_map: Dict[str, Any] = {}
                if chunk_rows:
                    t_emb_db = time.time()
                    emb_rows = db.query(DocumentChunk.id, DocumentChunk.embedding).filter(
                        DocumentChunk.company_id == company_id,
                        DocumentChunk.agent_id == agent_id,
                    ).order_by(DocumentChunk.chunk_index).all()
                    logger.info(f"[EmbedCache] Embedding DB fetch: {int((time.time()-t_emb_db)*1000)}ms")
                    emb_map = {str(r.id): r.embedding for r in emb_rows}

                candidate_embs: List[Optional[np.ndarray]] = []
                missing_indices: List[int] = []
                missing_texts: List[str] = []
                for idx, c in enumerate(all_candidates):
                    cid = c.get("_chunk_id")
                    emb = emb_map.get(str(cid)) if cid else None
                    if emb is not None and isinstance(emb, list) and len(emb) == 384:
                        candidate_embs.append(np.array(emb, dtype=np.float32))
                    else:
                        candidate_embs.append(None)
                        missing_indices.append(idx)
                        missing_texts.append(c["search_text"][:500])

                if missing_texts:
                    try:
                        from app.enterprise_rag.search_service import embed_texts_unified
                        computed, _ = embed_texts_unified(missing_texts, task_type="RETRIEVAL_DOCUMENT")
                        if computed and len(computed) == len(missing_texts):
                            for m_i, comp in zip(missing_indices, computed):
                                candidate_embs[m_i] = np.array(comp, dtype=np.float32)
                    except Exception as e:
                        logger.warning(f"[SemanticSearch] Unified batch encode failed: {e}")

                if candidate_embs and all(e is not None for e in candidate_embs):
                    embedding_matrix = np.stack(candidate_embs).astype(np.float32)
                    if all_id_order:
                        _save_embed_cache(str(company_id), str(agent_id), embedding_matrix, all_id_order)

            # Pre-build BM25Plus index
            bm25_model = None
            try:
                from rank_bm25 import BM25Plus
                tokenized_corpus = [
                    re.findall(r"[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*", doc["search_text"].lower())
                    for doc in all_candidates
                ]
                bm25_model = BM25Plus(tokenized_corpus)
            except Exception as e:
                logger.warning(f"[BM25] Build failed: {e}")

            index = AgentKnowledgeIndex(
                candidates=all_candidates,
                embedding_matrix=embedding_matrix,
                bm25_model=bm25_model,
                expires_at=now_ts + 86400.0  # 24 hours persistent fast cache
            )
            _put_knowledge_index(cache_key, index)

        all_candidates = index.candidates
        if not all_candidates:
            return []

        # Stage 1A & 1B: Parallel Dense Semantic + BM25 Keyword Scoring
        def _run_dense() -> List[float]:
            if index.embedding_matrix is not None:
                try:
                    q_vec = None
                    if query_embedding is not None and len(query_embedding) == index.embedding_matrix.shape[1]:
                        q_vec = np.array(query_embedding, dtype=np.float32)
                    else:
                        eng_vec = encode_query_cached(clean_query)
                        if eng_vec and len(eng_vec) == index.embedding_matrix.shape[1]:
                            q_vec = np.array(eng_vec, dtype=np.float32)
                    if q_vec is not None:
                        sims = np.dot(index.embedding_matrix, q_vec)
                        return [float(max(0.0, min(1.0, s))) for s in sims]
                except Exception as e:
                    logger.warning(f"[DenseRetrieval] Dot product failed: {e}")
            return cls._compute_dense_scores(clean_query, all_candidates)

        query_tokens = [w for w in re.findall(r"[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*", clean_query.lower()) if w not in cls.STOPWORDS and len(w) >= 2]
        for s in _expand_query_synonyms(clean_query):
            for word in s.split():
                if word not in cls.STOPWORDS and len(word) >= 2 and word not in query_tokens:
                    query_tokens.append(word)

        def _run_bm25() -> List[float]:
            if index.bm25_model is not None:
                try:
                    if query_tokens:
                        raw_bm25 = index.bm25_model.get_scores(query_tokens)
                        max_score = max(raw_bm25) if max(raw_bm25) > 0 else 0.0
                        if max_score > 0.05:
                            return [float(max(0.0, s) / max_score) for s in raw_bm25]
                    return [0.0] * len(all_candidates)
                except Exception as e:
                    logger.warning(f"[BM25] Query failed: {e}")
            return cls._compute_bm25_scores(clean_query, all_candidates)

        dense_future = _STAGE1_EXECUTOR.submit(_run_dense)
        bm25_future = _STAGE1_EXECUTOR.submit(_run_bm25)
        dense_scores = dense_future.result()
        bm25_scores = bm25_future.result()

        # Stage 1C: Reciprocal Rank Fusion
        fused_scores = cls._reciprocal_rank_fusion(dense_scores, bm25_scores)

        # Candidate filtering: candidate is kept if dense similarity >= threshold
        # OR BM25 score >= 0.25 OR exact phrase/keyword overlap is detected.
        threshold = settings.RAG_STAGE1_THRESHOLD
        
        # Build expanded query words including morphological variants
        query_words = set()
        for t in query_tokens:
            query_words.update(_stem_word(t))

        stage1_scored = []
        for idx, candidate in enumerate(all_candidates):
            dense_s = dense_scores[idx] if idx < len(dense_scores) else 0.0
            bm25_s = bm25_scores[idx] if idx < len(bm25_scores) else 0.0
            rrf_s = fused_scores[idx] if idx < len(fused_scores) else 0.0

            text_lower = candidate["search_text"].lower()
            kw_hits = sum(1 for w in query_words if w in text_lower) if query_words else 0
            exact_bonus = 0.20 if clean_query.lower() in text_lower else 0.0

            # FAQ boost
            faq_boost = 0.05 if candidate["source_type"] == "faq" and (dense_s > 0.35 or kw_hits > 0) else 0.0

            # STAIR Hierarchical Section & Document Relevance Boost:
            # Chunks matching query topics in their section or document title receive a structural boost
            title_lower = (candidate.get("title") or "").lower()
            title_hits = sum(1 for w in query_words if len(w) >= 3 and w in title_lower) if query_words else 0
            structure_boost = min(0.20, 0.08 * title_hits) if title_hits > 0 else 0.0

            combined_score = dense_s + exact_bonus + faq_boost + structure_boost

            # Candidate relevance check:
            # 1. Neural semantic match: dense_s >= 0.35 (SentenceTransformer cosine similarity)
            # 2. Keyword match: verified keyword/phrase overlap requiring >= 1 hits (or exact bonus)
            # 3. FAQ match: direct question match
            # 4. STAIR structural match: query terms match section or document title and passage has semantic signal
            content_q_words = [w for w in query_tokens if len(w) >= 3]
            min_hits = 1 if len(content_q_words) <= 2 else 2
            is_semantic_match = dense_s >= threshold
            is_keyword_match = (kw_hits >= min_hits or exact_bonus > 0) and (bm25_s >= 0.15 or exact_bonus > 0 or dense_s >= 0.30)
            is_faq_match = candidate["source_type"] == "faq" and (dense_s >= 0.30 or kw_hits >= 1)
            is_structure_match = title_hits >= 1 and (dense_s >= 0.28 or kw_hits >= 1)

            if is_semantic_match or is_keyword_match or is_faq_match or is_structure_match:
                stage1_scored.append({
                    "title": candidate["title"],
                    "snippet": candidate["snippet"],
                    "source_type": candidate["source_type"],
                    "score": round(combined_score, 4),
                    "rrf_score": rrf_s + (0.01 * structure_boost)
                })

        # Sort descending by RRF fused ranking (falls back to combined score)
        stage1_scored.sort(key=lambda x: (x.get("rrf_score", 0.0), x["score"]), reverse=True)

        if not stage1_scored:
            return []

        # Diversity guard: allow up to 2 chunks per document so complex multi-paragraph policies get full context
        stage1_capped = _cap_per_document(stage1_scored, max_per_doc=2)

        # Stage 2: Adaptive Reranking
        # 1) Adaptive skip when <= top_k chunks exist (0 ms overhead)
        # 2) Local FlashRank ONNX cross-encoder (~15-30ms on CPU) over N=15 candidates
        # 3) Optional Gemini Generative Reranker if FlashRank is disabled & RAG_SKIP_RERANKER=false
        candidate_k = settings.RAG_CANDIDATE_K
        stage2_input = stage1_capped[:candidate_k]

        if len(stage2_input) <= top_k:
            res_list = stage2_input[:top_k]
        elif getattr(settings, "RAG_USE_FLASHRANK", True):
            res_list = cls._flashrank_rerank(
                clean_query,
                stage2_input,
                top_k=top_k,
                min_score=getattr(settings, "RAG_FLASHRANK_MIN_SCORE", 0.35),
            )
        elif getattr(settings, "RAG_SKIP_RERANKER", True):
            logger.debug("[search_knowledge] Reranker skipped (RAG_SKIP_RERANKER=true). Returning Stage 1 top-k.")
            res_list = stage2_input[:top_k]
        else:
            res_list = cls._generative_relevance_rank(clean_query, stage2_input, top_k=top_k)

        for item in res_list:
            if item.get("snippet"):
                item["snippet"] = _truncate_snippet(item["snippet"], 700)
        return res_list

    # Legacy stop words (kept for reference, no longer used in RRF path)
    STOPWORDS = {
        "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for", "with",
        "about", "against", "between", "into", "through", "during", "before", "after",
        "above", "below", "from", "up", "down", "in", "out", "on", "off", "over", "under",
        "again", "further", "then", "once", "here", "there", "when", "where", "why", "how",
        "all", "any", "both", "each", "few", "more", "most", "other", "some", "such", "no",
        "nor", "not", "only", "own", "same", "so", "than", "too", "very", "s", "t", "can",
        "will", "just", "don", "should", "now", "you", "your", "yours", "yourself",
        "he", "him", "his", "she", "her", "hers", "it", "its", "they", "them", "their",
        "what", "which", "who", "whom", "this", "that", "these", "those", "am", "is",
        "are", "was", "were", "be", "been", "being", "have", "has", "had", "having",
        "do", "does", "did", "doing", "would", "could", "tell", "sell", "give"
    }
