"""
Ragentric Enterprise RAG Platform: Layer 2 - Single-Pass SQL Hybrid Search
Executes concurrent dense (HNSW) and sparse (GIN) retrieval in a single CTE query
with dynamic Reciprocal Rank Fusion (RRF), STAIR section boosting, adaptive cosine floor,
camelCase/concatenated query normalization, and per-document diversity capping.
Optimized for PgBouncer transaction-pooling safety and sub-30ms execution.
"""

import os
import sys
import re
import time
import logging
import importlib.util
from typing import List, Dict, Any, Optional, Tuple
from concurrent.futures import ThreadPoolExecutor, as_completed
import numpy as np
from psycopg2.extras import RealDictCursor

# Loading PyTorch / SentenceTransformer inside asyncio worker threads on Windows
# Python 3.13 triggers Windows heap corruption (0xc0000374). Default to off there
# unless explicitly opted in via ENABLE_LOCAL_TORCH=1; KnowledgeService falls back
# seamlessly to TF-IDF + BM25 + keyword retrieval.
_HAS_TORCH_STACK = bool(
    importlib.util.find_spec("torch") and importlib.util.find_spec("sentence_transformers")
)
_LOCAL_TORCH_ENABLED = (
    os.environ.get("ENABLE_LOCAL_TORCH", "").strip() == "1"
    or not (sys.platform == "win32" and sys.version_info >= (3, 13))
) and _HAS_TORCH_STACK

class LocalOnnxEmbedder:
    """
    Lightweight local 384-d all-MiniLM-L6-v2 embedder powered by onnxruntime + tokenizers.
    Zero PyTorch dependency (safe on Windows Python 3.13), ~5-15ms per query on CPU,
    and shares the exact same 384-d vector space as SentenceTransformer('all-MiniLM-L6-v2').
    """

    def __init__(self, model_dir: str):
        import json
        import threading
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self.model_dir = model_dir
        model_path = os.path.join(model_dir, "model.onnx")
        tok_path = os.path.join(model_dir, "tokenizer.json")
        if not (os.path.isfile(model_path) and os.path.isfile(tok_path)):
            raise FileNotFoundError(f"ONNX files missing in {model_dir}")

        sess_opts = ort.SessionOptions()
        sess_opts.intra_op_num_threads = 2
        sess_opts.inter_op_num_threads = 1
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self._session = ort.InferenceSession(model_path, sess_options=sess_opts, providers=["CPUExecutionProvider"])
        self._input_names = {inp.name for inp in self._session.get_inputs()}
        self._tokenizer = Tokenizer.from_file(tok_path)
        self._tokenizer.enable_truncation(max_length=256)
        self._tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")
        self._lock = threading.Lock()
        # Warm up 1 inference pass so first real query runs in ~5-10ms
        self.encode(["warmup query"], batch_size=1)
        _ = json  # keep clean

    def encode(self, texts: List[str], batch_size: int = 32) -> List[List[float]]:
        if not texts:
            return []
        results: List[List[float]] = []
        for start in range(0, len(texts), batch_size):
            batch = [t if t else " " for t in texts[start : start + batch_size]]
            with self._lock:
                encoded = self._tokenizer.encode_batch(batch)
                input_ids = np.array([e.ids for e in encoded], dtype=np.int64)
                attention_mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)
                feeds: Dict[str, np.ndarray] = {
                    "input_ids": input_ids,
                    "attention_mask": attention_mask,
                }
                if "token_type_ids" in self._input_names:
                    feeds["token_type_ids"] = np.zeros_like(input_ids, dtype=np.int64)
                outputs = self._session.run(None, feeds)
            token_embs = outputs[0]  # (batch, seq, 384)
            mask = attention_mask[:, :, None].astype(np.float32)
            pooled = (token_embs * mask).sum(axis=1) / np.clip(mask.sum(axis=1), a_min=1e-9, a_max=None)
            norms = np.linalg.norm(pooled, axis=1, keepdims=True)
            normalized = pooled / np.clip(norms, a_min=1e-12, a_max=None)
            results.extend(normalized.astype(np.float32).tolist())
        return results


def _find_local_onnx_dir() -> Optional[str]:
    """Locate a pre-cached all-MiniLM-L6-v2 ONNX directory on disk (zero downloads)."""
    if os.environ.get("FORCE_GEMINI_EMBEDDINGS", "").strip() == "1":
        return None
    candidates: List[str] = []
    try:
        from app.core.config import settings as app_settings
        if getattr(app_settings, "ONNX_EMBED_MODEL_DIR", ""):
            candidates.append(app_settings.ONNX_EMBED_MODEL_DIR)
    except Exception:
        pass
    env_dir = os.environ.get("ONNX_EMBED_MODEL_DIR", "").strip()
    if env_dir:
        candidates.append(env_dir)
    home = os.path.expanduser("~")
    candidates.extend([
        os.path.join(home, ".cache", "chroma", "onnx_models", "all-MiniLM-L6-v2", "onnx"),
        os.path.join(os.getcwd(), ".onnx_models", "all-MiniLM-L6-v2", "onnx"),
    ])
    for d in candidates:
        if d and os.path.isfile(os.path.join(d, "model.onnx")) and os.path.isfile(os.path.join(d, "tokenizer.json")):
            return d
    return None


def canonical_embedding_model(name: Optional[str]) -> str:
    """Normalize embedding model identifiers across OS/deploy environments without mixing vector spaces."""
    raw = (name or "").strip()
    if not raw:
        return "all-MiniLM-L6-v2"
    if raw.startswith("sentence-transformers/"):
        return raw.split("sentence-transformers/", 1)[1]
    return raw


# wordninja: lightweight English word-splitter for concatenated/camelCase tokens
# e.g. "leastsquaresrevisited" → ["least", "squares", "revisited"]
try:
    import wordninja as _wordninja
    _WORDNINJA_AVAILABLE = True
except ImportError:  # graceful fallback — no splitting, raw token used
    _wordninja = None
    _WORDNINJA_AVAILABLE = False

from app.enterprise_rag.config import enterprise_settings
from app.enterprise_rag.db_pool import get_db_connection
from app.enterprise_rag.normalizer import repair_fused_pdf_words

logger = logging.getLogger("ragentric.enterprise.search")
_HNSW_ITERATIVE_SUPPORTED = True

# ── Domain-Specific Enterprise Synonym Map ─────────────────────────────────────
_SYNONYM_MAP: Dict[str, List[str]] = {
    "leave": ["pto", "vacation", "time off", "holiday", "absence", "sick day"],
    "vacation": ["leave", "pto", "holiday", "time off"],
    "pto": ["paid time off", "leave", "vacation"],
    "termination": ["separation", "dismissal", "firing", "exit", "discharge"],
    "harassment": ["bullying", "discrimination", "misconduct", "hostile workplace"],
    "gift": ["hospitality", "entertainment", "courtesy", "gratuity", "bribe"],
    "bribery": ["corruption", "kickback", "facilitation payment", "improper payment"],
    "whistleblower": ["ethics hotline", "reporting violations", "speak up", "anonymous report"],
    "investigation": ["disciplinary action", "compliance review", "inquiry"],
    "safety": ["ehs", "environmental health", "workplace safety", "hazard"],
    "stair": ["structure aware", "table of contents", "toc", "hierarchical retrieval"],
    "salary": ["pay", "compensation", "wages", "payroll", "stipend"],
    "refund": ["reimbursement", "return", "credit", "repay"],
}

_STOPWORDS = {
    "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for", "with",
    "by", "about", "against", "between", "into", "through", "during", "before",
    "after", "above", "below", "from", "up", "down", "is", "are", "was", "were",
    "be", "been", "being", "have", "has", "had", "do", "does", "did", "can",
    "could", "should", "would", "what", "which", "who", "when", "where", "why", "how",
    "explain", "describe", "define", "tell", "give", "please", "work", "works", "working"
}


class HybridSearchEngine:
    """
    Production-grade hybrid search engine orchestrating neural dense search
    and PostgreSQL full-text search with Reciprocal Rank Fusion (RRF),
    cosine similarity relevance floor (>= 0.45), and noise filtering.
    """

    def __init__(self, model_name: Optional[str] = None):
        self.model_name = model_name or enterprise_settings.EMBEDDING_MODEL_NAME
        self._model = None
        self._onnx_embedder: Optional[LocalOnnxEmbedder] = None
        self._genai_client = None
        self._genai_batch_client = None
        self._active_embedding_model = canonical_embedding_model(self.model_name)

        # Priority 1: Local ONNX INT8/FP32 all-MiniLM-L6-v2 (~5-15ms CPU, zero PyTorch,
        # exact same 384-d space as SentenceTransformer on Linux/Docker).
        onnx_dir = _find_local_onnx_dir()
        if onnx_dir:
            try:
                self._onnx_embedder = LocalOnnxEmbedder(onnx_dir)
                self._active_embedding_model = "all-MiniLM-L6-v2"
                logger.info(
                    f"[HybridSearchEngine] Initialized local ONNX embedder (all-MiniLM-L6-v2, 384d) from {onnx_dir}"
                )
                return
            except Exception as onnx_exc:
                logger.warning(f"[HybridSearchEngine] Local ONNX embedder init failed ({onnx_exc}); falling back.")
                self._onnx_embedder = None

        if not _LOCAL_TORCH_ENABLED:
            try:
                from app.core.config import settings
                if settings.GOOGLE_API_KEY:
                    from google import genai
                    from google.genai import types
                    timeout_ms = max(1000, int(getattr(settings, "EMBEDDING_TIMEOUT_SEC", 3.0) * 1000))
                    self._genai_client = genai.Client(
                        api_key=settings.GOOGLE_API_KEY,
                        http_options=types.HttpOptions(
                            timeout=timeout_ms,
                            retry_options=types.HttpRetryOptions(attempts=1),
                        ),
                    )
                    self._genai_batch_client = genai.Client(
                        api_key=settings.GOOGLE_API_KEY,
                        http_options=types.HttpOptions(
                            timeout=30000,
                            retry_options=types.HttpRetryOptions(attempts=3),
                        ),
                    )
                    self._active_embedding_model = "gemini-embedding-001"
                    logger.info(
                        "[HybridSearchEngine] Local dense model unavailable; "
                        "using Gemini API embeddings (gemini-embedding-001, 384d) + Postgres hybrid search."
                    )
                    return
            except Exception as e:
                logger.warning(f"[HybridSearchEngine] Gemini embedding client init failed: {e}")

            logger.info(
                "[HybridSearchEngine] Local dense model unavailable; "
                "using GIN sparse SQL + TF-IDF/BM25 retrieval fallback."
            )
            return

        import torch
        from sentence_transformers import SentenceTransformer
        logger.info(f"[HybridSearchEngine] Loading SentenceTransformer: {self.model_name}")
        try:
            self._model = SentenceTransformer(self.model_name, device="cpu", local_files_only=True)
        except Exception:
            self._model = SentenceTransformer(self.model_name, device="cpu")
        # Pre-warm model in memory under torch.inference_mode()
        with torch.inference_mode():
            self._model.encode(["warmup query"], normalize_embeddings=True)
        logger.info("[HybridSearchEngine] SentenceTransformer initialized and pre-warmed.")

    def _encode_via_gemini(self, texts: List[str], task_type: str = "RETRIEVAL_QUERY", title: Optional[str] = None) -> List[List[float]]:
        """Encode texts to L2-normalized 384-d MRL vectors via Gemini Embedding API."""
        client = self._genai_batch_client if (task_type == "RETRIEVAL_DOCUMENT" and self._genai_batch_client is not None) else self._genai_client
        if client is None or not texts:
            return []
        try:
            from google.genai import types
            cfg_kwargs: Dict[str, Any] = {
                "task_type": task_type,
                "output_dimensionality": 384,
            }
            if title and task_type == "RETRIEVAL_DOCUMENT":
                cfg_kwargs["title"] = title
            res = client.models.embed_content(
                model="gemini-embedding-001",
                contents=texts,
                config=types.EmbedContentConfig(**cfg_kwargs),
            )
            vectors: List[List[float]] = []
            for emb_obj in (res.embeddings or []):
                arr = np.array(emb_obj.values, dtype=np.float32)
                norm = float(np.linalg.norm(arr))
                if norm > 0:
                    arr = arr / norm
                vectors.append(arr.tolist())
            return vectors
        except Exception as e:
            logger.warning(f"[HybridSearchEngine] Gemini embedding call failed: {e}")
            return []

    def compute_query_embedding(self, query: str) -> str:
        """Encodes query into a 384-dimensional normalized vector, returned as pgvector literal string."""
        vecs = self.encode_query(query)
        if not vecs:
            return ""
        return "[" + ",".join(f"{v:.8f}" for v in vecs) + "]"

    def encode_query(self, query: str) -> List[float]:
        """Encodes query returning 384-d L2-normalized float list."""
        if self._onnx_embedder is not None:
            vecs = self._onnx_embedder.encode([query], batch_size=1)
            if vecs and len(vecs[0]) == 384:
                return vecs[0]
        if self._model is not None:
            import torch
            with torch.inference_mode():
                emb = self._model.encode([query], normalize_embeddings=True)[0]
            return emb.tolist()
        if self._genai_client is not None:
            vecs = self._encode_via_gemini([query], task_type="RETRIEVAL_QUERY")
            if vecs and len(vecs[0]) == 384:
                return vecs[0]
        return []

    def encode_documents(
        self,
        texts: List[str],
        title: Optional[str] = None,
        allow_partial: bool = False,
    ) -> List[Optional[List[float]]]:
        """Batch-encodes document chunks into L2-normalized 384-d vectors with retry and sub-batch split."""
        if not texts:
            return []
        if self._onnx_embedder is not None:
            return self._onnx_embedder.encode(texts, batch_size=32)
        if self._model is not None:
            import torch
            with torch.inference_mode():
                embs = self._model.encode(texts, batch_size=32, show_progress_bar=False, normalize_embeddings=True)
            return [e.tolist() for e in embs]
        if self._genai_client is not None or self._genai_batch_client is not None:
            def _encode_batch_with_split(batch: List[str]) -> List[Optional[List[float]]]:
                for attempt in range(3):
                    vecs = self._encode_via_gemini(batch, task_type="RETRIEVAL_DOCUMENT", title=title)
                    if len(vecs) == len(batch):
                        return vecs
                    if attempt < 2:
                        time.sleep(0.8 * (attempt + 1))
                # Sub-batch fallback so one oversized/bad chunk never kills the entire batch
                if len(batch) > 10:
                    partial: List[Optional[List[float]]] = []
                    for j in range(0, len(batch), 10):
                        partial.extend(_encode_batch_with_split(batch[j : j + 10]))
                    return partial
                logger.warning(f"[HybridSearchEngine] Failed to embed sub-batch of {len(batch)} chunks; marking None.")
                return [None] * len(batch)

            out: List[Optional[List[float]]] = []
            batch_size = 50
            for i in range(0, len(texts), batch_size):
                out.extend(_encode_batch_with_split(texts[i : i + batch_size]))
            if not allow_partial and any(v is None for v in out):
                return []
            return out
        return []

    @staticmethod
    def _normalize_query_terms(query: str) -> Tuple[str, str]:
        """
        Normalizes query tokens for both dense embedding and sparse GIN retrieval.
        Applies fused-word repair followed by token-by-token camelCase & wordninja splitting.
        """
        fused_repaired = repair_fused_pdf_words(query.strip())
        raw_tokens = fused_repaired.split()
        normalized_tokens: List[str] = []

        for token in raw_tokens:
            # Strip surrounding punctuation / markdown symbols before length & wordninja checks
            # so tokens like "hypermax?" or "*Dispatch" aren't mangled or left dirty.
            core = token.strip("*_`~?!.,;:'\"()[]{}")
            if not core:
                continue

            # Step 1: CamelCase split (lowercase→UPPERCASE boundary)
            step1 = re.sub(r"([a-z])([A-Z])", r"\1 \2", core)
            step1 = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", step1)

            sub_tokens = step1.split()

            # Step 2: if still a single pure-alpha blob >= 12 chars (true fused PDF word), try wordninja
            if len(sub_tokens) == 1 and len(sub_tokens[0]) >= 12 and sub_tokens[0].isalpha() and _WORDNINJA_AVAILABLE:
                split_words = _wordninja.split(sub_tokens[0].lower())
                if len(split_words) > 1:
                    logger.debug(
                        f"[Normalizer] wordninja: {sub_tokens[0]!r} → {split_words}"
                    )
                    normalized_tokens.extend(split_words)
                    continue

            normalized_tokens.append(step1)

        normalized = " ".join(normalized_tokens)
        return normalized, normalized

    @staticmethod
    def split_multipart_query(query: str) -> List[str]:
        """
        Splits compound queries (e.g. 'What is logistic regression and how does it compare to GDA?')
        into up to 3 focused sub-queries to prevent diluted semantic embeddings.

        Triggers only if word count > 7 and contains compound conjunctions / delimiters:
        - ' and '
        - '; '
        - multiple '?' clauses

        Falls back to [query.strip()] if < 2 valid clauses (>= 2 words each) are produced.
        """
        cleaned = query.strip()
        words = cleaned.split()
        # Avoid splitting short conceptual phrases like "explain supervised learning and unsupervised learning"
        # into 2x embedding + 2x Neon RTT calls.
        has_semicolon = ";" in cleaned
        has_multi_question = cleaned.count("?") >= 2
        if len(words) <= 10 and not (has_semicolon or has_multi_question):
            return [cleaned]

        has_conjunction = bool(re.search(r"\b(and\s+also|also\s+explain|whereas|while)\b", cleaned, re.IGNORECASE))
        if not has_conjunction and len(words) >= 12:
            has_conjunction = bool(re.search(r"\band\b", cleaned, re.IGNORECASE))

        if not (has_conjunction or has_semicolon or has_multi_question):
            return [cleaned]

        pattern = r";\s*|\?\s*(?=[A-Za-z0-9])|\s+(?:and\s+also|also\s+explain|and|while|whereas)\s+"
        raw_parts = re.split(pattern, cleaned, flags=re.IGNORECASE)

        clauses: List[str] = []
        for part in raw_parts:
            p = part.strip().rstrip("?.,;")
            if len(p.split()) >= 2:
                clauses.append(p)

        if len(clauses) < 2:
            return [cleaned]

        return clauses[:2]

    @staticmethod
    def expand_query_synonyms(query: str, normalized_query: Optional[str] = None) -> str:
        """
        Expands query keywords with synonyms for high-recall sparse matching.
        Uses normalized (camelCase-split) form of query for better GIN token matching.
        Produces query compatible with PostgreSQL websearch_to_tsquery.
        """
        # Prefer the normalized (spaced) query for token extraction
        base = (normalized_query or query).strip()
        tokens = re.findall(r"[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*", base.lower())
        expanded_parts: List[str] = []

        for token in tokens:
            if token in _STOPWORDS:
                continue
            if token in _SYNONYM_MAP:
                synonyms = _SYNONYM_MAP[token][:3]
                expanded_parts.append(f'("{token}" OR "{" OR ".join(synonyms)}")')
            else:
                expanded_parts.append(token)

        if not expanded_parts:
            return base

        return " ".join(expanded_parts)

    def _single_query_search(
        self,
        agent_id: str,
        query_text: str,
        company_id: Optional[str] = None,
        query_embedding: Optional[List[float]] = None,
        top_k: int = None,
        rrf_k: int = None,
        max_per_doc: int = None,
        min_dense_sim: float = 0.30
    ) -> List[Dict[str, Any]]:
        """
        Executes single-pass CTE SQL hybrid search under strict SLA:
          1. CamelCase/concatenated query normalization before embedding & GIN
          2. Dense HNSW vector search with adaptive cosine floor (default 0.30) (LIMIT 30)
          3. Sparse GIN full-text search via ts_rank_cd with noise cutoff (LIMIT 30)
          4. Reciprocal Rank Fusion (RRF) with k=60
          5. STAIR Section Boost: min(0.20, 0.08 * title_hits)
          6. Per-document diversity window ranking (doc_chunk_rank <= 3)
          7. Transaction-level PgBouncer parameters (SET LOCAL)
          8. Embedding model version filtering (Upgrade 5)
        """
        start_time = time.perf_counter()
        top_k = top_k or enterprise_settings.DEFAULT_TOP_K
        rrf_k = rrf_k or enterprise_settings.RRF_K
        max_per_doc = max_per_doc or enterprise_settings.MAX_PER_DOC

        clean_query = query_text.strip()
        if not clean_query:
            return []

        # ── Step 1: Normalize camelCase / concatenated terms ──────────────────
        normalized_for_emb, normalized_for_gin = self._normalize_query_terms(clean_query)
        logger.debug(
            f"[HybridSearchEngine] query normalization: "
            f"raw='{clean_query}' → emb='{normalized_for_emb}' gin='{normalized_for_gin}'"
        )

        # ── Step 2: Compute query embedding on normalized form ─────────────────
        t_emb_start = time.perf_counter()
        if query_embedding is not None and len(query_embedding) == 384:
            query_vector = "[" + ",".join(f"{v:.8f}" for v in query_embedding) + "]"
        else:
            query_vector = self.compute_query_embedding(normalized_for_emb)
        has_dense = bool(query_vector)
        emb_latency_ms = int((time.perf_counter() - t_emb_start) * 1000)

        # ── Step 3: Expand query for full-text sparse search ──────────────────
        expanded_query = self.expand_query_synonyms(clean_query, normalized_for_gin)

        # Extract clean keywords for STAIR title matching (tokens >= 3 chars, not stopwords)
        query_keywords = [
            t for t in re.findall(r"[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*", normalized_for_gin.lower())
            if len(t) >= 3 and t not in _STOPWORDS
        ]
        clean_keywords_str = " ".join(query_keywords) if query_keywords else normalized_for_gin.lower()

        # ── Step 4: Single-Pass CTE Hybrid Search (or GIN Sparse-Only Fallback) ─
        if has_dense:
            sql_query = """
            WITH q_ts AS (
                SELECT websearch_to_tsquery('english', %(expanded_query)s) AS tsq
            ),
            dense_candidates AS (
                SELECT 
                    id,
                    ROW_NUMBER() OVER (ORDER BY embedding <=> %(query_vector)s::vector) AS dense_rank,
                    (1.0 - (embedding <=> %(query_vector)s::vector)) AS dense_similarity
                FROM document_chunks
                WHERE agent_id = %(agent_id)s
                  AND (%(company_id)s IS NULL OR company_id = %(company_id)s)
                  AND embedding IS NOT NULL
                  AND REPLACE(COALESCE(embedding_model, 'all-MiniLM-L6-v2'), 'sentence-transformers/', '') = %(embedding_model)s
                  AND (1.0 - (embedding <=> %(query_vector)s::vector)) >= %(min_dense_sim)s
                ORDER BY embedding <=> %(query_vector)s::vector
                LIMIT 30
            ),
            sparse_raw AS (
                SELECT 
                    id,
                    ts_rank_cd(search_vector, q_ts.tsq) AS sparse_score
                FROM document_chunks
                CROSS JOIN q_ts
                WHERE agent_id = %(agent_id)s
                  AND (%(company_id)s IS NULL OR company_id = %(company_id)s)
                  AND %(expanded_query)s <> ''
                  AND search_vector @@ q_ts.tsq
                ORDER BY sparse_score DESC
                LIMIT 30
            ),
            sparse_candidates AS (
                SELECT
                    id,
                    ROW_NUMBER() OVER (ORDER BY sparse_score DESC) AS sparse_rank,
                    sparse_score
                FROM sparse_raw
            ),
            fused_candidates AS (
                SELECT 
                    c.id,
                    c.document_id,
                    c.document_title,
                    c.section_title,
                    c.page_number,
                    c.breadcrumb,
                    c.content,
                    COALESCE(
                        d.dense_similarity,
                        CASE
                            WHEN c.embedding IS NOT NULL
                             AND REPLACE(COALESCE(c.embedding_model, 'all-MiniLM-L6-v2'), 'sentence-transformers/', '') = %(embedding_model)s
                            THEN (1.0 - (c.embedding <=> %(query_vector)s::vector))
                            ELSE 0.0
                        END,
                        0.0
                    ) AS dense_similarity,
                    COALESCE(s.sparse_score, 0.0) AS sparse_score,
                    (
                        COALESCE(1.0 / (%(rrf_k)s + d.dense_rank), 0.0) +
                        COALESCE(1.0 / (%(rrf_k)s + s.sparse_rank), 0.0)
                    ) AS base_rrf_score
                FROM (
                    SELECT id FROM dense_candidates
                    UNION
                    SELECT id FROM sparse_candidates
                    WHERE sparse_score >= 0.02
                ) u
                JOIN document_chunks c ON c.id = u.id
                LEFT JOIN dense_candidates d ON d.id = u.id
                LEFT JOIN sparse_candidates s ON s.id = u.id
            ),
            boosted_candidates AS (
                SELECT 
                    f.*,
                    LEAST(
                        %(max_section_boost)s,
                        %(section_boost_weight)s * (
                            SELECT count(*)::float
                            FROM unnest(string_to_array(%(clean_keywords)s, ' ')) AS kw
                            WHERE length(kw) >= 3 
                              AND POSITION(kw IN lower(coalesce(f.section_title, ''))) > 0
                        )
                    ) AS section_boost
                FROM fused_candidates f
            ),
            scored_candidates AS (
                SELECT 
                    b.*,
                    (b.base_rrf_score + (0.01 * b.section_boost)) AS final_score,
                    ROW_NUMBER() OVER (
                        PARTITION BY b.document_id 
                        ORDER BY (b.base_rrf_score + (0.01 * b.section_boost)) DESC
                    ) AS doc_chunk_rank
                FROM boosted_candidates b
            )
            SELECT 
                id::text,
                document_id,
                document_title,
                section_title,
                page_number,
                breadcrumb,
                content,
                dense_similarity,
                sparse_score,
                base_rrf_score,
                section_boost,
                final_score,
                doc_chunk_rank
            FROM scored_candidates
            WHERE doc_chunk_rank <= %(max_per_doc)s
              AND (dense_similarity >= %(min_dense_sim)s OR sparse_score >= 0.02)
            ORDER BY final_score DESC
            LIMIT %(top_k)s;
            """
        else:
            sql_query = """
            WITH q_ts AS (
                SELECT websearch_to_tsquery('english', %(expanded_query)s) AS tsq
            ),
            sparse_raw AS (
                SELECT 
                    id,
                    ts_rank_cd(search_vector, q_ts.tsq) AS sparse_score
                FROM document_chunks
                CROSS JOIN q_ts
                WHERE agent_id = %(agent_id)s
                  AND (%(company_id)s IS NULL OR company_id = %(company_id)s)
                  AND %(expanded_query)s <> ''
                  AND search_vector @@ q_ts.tsq
                ORDER BY sparse_score DESC
                LIMIT 30
            ),
            sparse_candidates AS (
                SELECT
                    id,
                    ROW_NUMBER() OVER (ORDER BY sparse_score DESC) AS sparse_rank,
                    sparse_score
                FROM sparse_raw
            ),
            fused_candidates AS (
                SELECT 
                    c.id,
                    c.document_id,
                    c.document_title,
                    c.section_title,
                    c.page_number,
                    c.breadcrumb,
                    c.content,
                    0.0::float AS dense_similarity,
                    s.sparse_score,
                    (1.0 / (%(rrf_k)s + s.sparse_rank)) AS base_rrf_score
                FROM sparse_candidates s
                JOIN document_chunks c ON c.id = s.id
                WHERE s.sparse_score >= 0.01
            ),
            boosted_candidates AS (
                SELECT 
                    f.*,
                    LEAST(
                        %(max_section_boost)s,
                        %(section_boost_weight)s * (
                            SELECT count(*)::float
                            FROM unnest(string_to_array(%(clean_keywords)s, ' ')) AS kw
                            WHERE length(kw) >= 3 
                              AND POSITION(kw IN lower(coalesce(f.section_title, ''))) > 0
                        )
                    ) AS section_boost
                FROM fused_candidates f
            ),
            scored_candidates AS (
                SELECT 
                    b.*,
                    (b.base_rrf_score + (0.01 * b.section_boost)) AS final_score,
                    ROW_NUMBER() OVER (
                        PARTITION BY b.document_id 
                        ORDER BY (b.base_rrf_score + (0.01 * b.section_boost)) DESC
                    ) AS doc_chunk_rank
                FROM boosted_candidates b
            )
            SELECT 
                id::text,
                document_id,
                document_title,
                section_title,
                page_number,
                breadcrumb,
                content,
                dense_similarity,
                sparse_score,
                base_rrf_score,
                section_boost,
                final_score,
                doc_chunk_rank
            FROM scored_candidates
            WHERE doc_chunk_rank <= %(max_per_doc)s
            ORDER BY final_score DESC
            LIMIT %(top_k)s;
            """

        params = {
            "query_vector": query_vector,
            "expanded_query": expanded_query,
            "clean_keywords": clean_keywords_str,
            "agent_id": str(agent_id),
            "company_id": str(company_id) if company_id else None,
            "top_k": top_k,
            "rrf_k": rrf_k,
            "max_per_doc": max_per_doc,
            "min_dense_sim": min_dense_sim,
            "embedding_model": self._active_embedding_model,
            "section_boost_weight": enterprise_settings.SECTION_BOOST_WEIGHT,
            "max_section_boost": enterprise_settings.MAX_SECTION_BOOST,
        }

        # 4. Single-RTT autocommit read using statement-local set_config(..., true)
        # (100% PgBouncer transaction-pool safe AND eliminates the extra COMMIT/ROLLBACK RTT).
        global _HNSW_ITERATIVE_SUPPORTED
        t_sql_start = time.perf_counter()
        results: List[Dict[str, Any]] = []

        def _cfg_cte(include_iterative: bool) -> str:
            ef_search = max(16, int(getattr(enterprise_settings, "HNSW_EF_SEARCH", 40)))
            stmt_timeout = max(1000, int(getattr(enterprise_settings, "DB_STATEMENT_TIMEOUT_MS", 5000)))
            if not has_dense:
                return f"WITH _cfg AS (SELECT set_config('statement_timeout', '{stmt_timeout}', true), set_config('work_mem', '64MB', true)),\n"
            if include_iterative:
                return (
                    f"WITH _cfg AS (SELECT set_config('statement_timeout', '{stmt_timeout}', true), "
                    f"set_config('hnsw.ef_search', '{ef_search}', true), "
                    "set_config('hnsw.iterative_scan', 'relaxed_order', true), "
                    "set_config('work_mem', '64MB', true)),\n"
                )
            return (
                f"WITH _cfg AS (SELECT set_config('statement_timeout', '{stmt_timeout}', true), "
                f"set_config('hnsw.ef_search', '{ef_search}', true), "
                "set_config('work_mem', '64MB', true)),\n"
            )

        def _single_rtt_sql(include_iterative: bool) -> str:
            stripped = sql_query.lstrip()
            if stripped.startswith("WITH "):
                body = stripped[5:]
                return _cfg_cte(include_iterative) + body.replace("FROM scored_candidates", "FROM scored_candidates CROSS JOIN _cfg", 1)
            return _cfg_cte(include_iterative).rstrip(",\n") + " " + stripped

        try:
            with get_db_connection() as conn:
                if getattr(conn, "closed", 1) == 0 and not getattr(conn, "autocommit", False):
                    conn.rollback()
                old_ac = conn.autocommit
                conn.autocommit = True
                try:
                    with conn.cursor(cursor_factory=RealDictCursor) as cur:
                        try:
                            cur.execute(_single_rtt_sql(_HNSW_ITERATIVE_SUPPORTED), params)
                        except Exception as tuning_exc:
                            if has_dense and _HNSW_ITERATIVE_SUPPORTED and "hnsw.iterative_scan" in str(tuning_exc):
                                _HNSW_ITERATIVE_SUPPORTED = False
                                cur.execute(_single_rtt_sql(False), params)
                            else:
                                raise
                        rows = cur.fetchall()
                finally:
                    conn.autocommit = old_ac

                for r in rows:
                    results.append({
                        "id": r["id"],
                        "document_id": r["document_id"],
                        "document_title": r["document_title"] or "Document",
                        "section_title": r["section_title"] or "Section",
                        "page_number": r["page_number"] or 1,
                        "breadcrumb": r["breadcrumb"] or "",
                        "content": r["content"],
                        "dense_similarity": float(r["dense_similarity"]),
                        "sparse_score": float(r["sparse_score"]),
                        "base_rrf_score": float(r["base_rrf_score"]),
                        "section_boost": float(r["section_boost"]),
                        "final_score": float(r["final_score"]),
                        "doc_chunk_rank": int(r["doc_chunk_rank"]),
                        # Unified interface fields for runtime display
                        "title": f"{r['document_title'] or 'Doc'} > {r['section_title'] or 'Sec'} (Page {r['page_number'] or 1})",
                        "snippet": r["content"],
                        "source_type": "document"
                    })
        except Exception as e:
            logger.error(f"[HybridSearchEngine] SQL execution failed: {e}", exc_info=True)
            raise

        sql_latency_ms = int((time.perf_counter() - t_sql_start) * 1000)
        total_latency_ms = int((time.perf_counter() - start_time) * 1000)

        logger.info(
            f"[HybridSearchEngine] single_query='{clean_query[:35]}' -> {len(results)} results "
            f"(emb={emb_latency_ms}ms, sql={sql_latency_ms}ms, total={total_latency_ms}ms, min_sim={min_dense_sim})"
        )

        return results

    def search(
        self,
        agent_id: str,
        query_text: str,
        company_id: Optional[str] = None,
        query_embedding: Optional[List[float]] = None,
        top_k: int = None,
        rrf_k: int = None,
        max_per_doc: int = None,
        min_dense_sim: float = 0.30
    ) -> List[Dict[str, Any]]:
        """
        Executes single-pass CTE SQL hybrid search with multi-part query splitting
        and parallel sub-search under strict SLA.
        """
        top_k = top_k or enterprise_settings.DEFAULT_TOP_K
        rrf_k = rrf_k or enterprise_settings.RRF_K
        max_per_doc = max_per_doc or enterprise_settings.MAX_PER_DOC

        clean_query = query_text.strip()
        if not clean_query:
            return []

        # Check multi-part query splitting BEFORE short-circuiting on precomputed embedding
        sub_queries = self.split_multipart_query(clean_query)
        if len(sub_queries) <= 1:
            return self._single_query_search(
                agent_id=agent_id,
                query_text=clean_query,
                company_id=company_id,
                query_embedding=(query_embedding if (query_embedding is not None and len(query_embedding) == 384) else None),
                top_k=top_k,
                rrf_k=rrf_k,
                max_per_doc=max_per_doc,
                min_dense_sim=min_dense_sim
            )

        # Multi-part parallel sub-search (Upgrade 4)
        t_start = time.perf_counter()
        logger.info(f"[HybridSearchEngine] Multi-part query detected ({len(sub_queries)} clauses): {sub_queries}")
        merged_by_id: Dict[str, Dict[str, Any]] = {}

        with ThreadPoolExecutor(max_workers=min(3, len(sub_queries))) as executor:
            futures = {
                executor.submit(
                    self._single_query_search,
                    agent_id=agent_id,
                    query_text=sub_q,
                    company_id=company_id,
                    top_k=top_k * 2,
                    rrf_k=rrf_k,
                    max_per_doc=max_per_doc * 2,
                    min_dense_sim=min_dense_sim
                ): sub_q for sub_q in sub_queries
            }
            for fut in as_completed(futures):
                sub_q = futures[fut]
                try:
                    sub_results = fut.result()
                    for r in sub_results:
                        cid = r["id"]
                        if cid not in merged_by_id:
                            merged_by_id[cid] = r
                        else:
                            if r["final_score"] > merged_by_id[cid]["final_score"]:
                                merged_by_id[cid] = r
                except Exception as exc:
                    logger.warning(f"[HybridSearchEngine] Sub-query '{sub_q}' search failed: {exc}")

        if not merged_by_id:
            return self._single_query_search(
                agent_id=agent_id,
                query_text=clean_query,
                company_id=company_id,
                query_embedding=(query_embedding if (query_embedding is not None and len(query_embedding) == 384) else None),
                top_k=top_k,
                rrf_k=rrf_k,
                max_per_doc=max_per_doc,
                min_dense_sim=min_dense_sim
            )

        sorted_candidates = sorted(
            merged_by_id.values(),
            key=lambda x: x["final_score"],
            reverse=True
        )

        doc_counts: Dict[str, int] = {}
        final_results: List[Dict[str, Any]] = []
        for item in sorted_candidates:
            doc_id = str(item.get("document_id", ""))
            curr_count = doc_counts.get(doc_id, 0)
            if curr_count < max_per_doc:
                doc_counts[doc_id] = curr_count + 1
                item["doc_chunk_rank"] = curr_count + 1
                final_results.append(item)
                if len(final_results) >= top_k:
                    break

        logger.info(
            f"[HybridSearchEngine] Multi-part query resolved {len(final_results)} chunks across "
            f"{len(sub_queries)} clauses in {int((time.perf_counter() - t_start) * 1000)}ms"
        )
        return final_results


# ── Global Singleton Search Engine ─────────────────────────────────────────────
_SEARCH_ENGINE: Optional[HybridSearchEngine] = None


def get_search_engine() -> HybridSearchEngine:
    """Returns singleton instance of HybridSearchEngine."""
    global _SEARCH_ENGINE
    if _SEARCH_ENGINE is None:
        _SEARCH_ENGINE = HybridSearchEngine()
    return _SEARCH_ENGINE


def execute_hybrid_search(
    agent_id: str,
    query_text: str,
    company_id: Optional[str] = None,
    query_embedding: Optional[List[float]] = None,
    top_k: int = 6,
    rrf_k: int = 60,
    max_per_doc: int = 3,
    min_dense_sim: float = 0.30
) -> List[Dict[str, Any]]:
    """Convenience module-level function for executing hybrid search."""
    return get_search_engine().search(
        agent_id=agent_id,
        query_text=query_text,
        company_id=company_id,
        query_embedding=query_embedding,
        top_k=top_k,
        rrf_k=rrf_k,
        max_per_doc=max_per_doc,
        min_dense_sim=min_dense_sim
    )


def execute_unified_chat_preflight(
    company_id: str,
    agent_id: str,
    session_id: Optional[str],
    knowledge_version: int,
    cache_key: str,
    query_text: str,
    query_embedding: Optional[List[float]] = None,
    check_semantic: bool = False,
    semantic_threshold: float = 0.96,
    top_k: int = 10,
    rrf_k: int = 60,
    max_per_doc: int = 3,
    min_dense_sim: float = 0.30,
) -> Dict[str, Any]:
    """
    Production Single-RTT PostgreSQL Pre-Flight + Hybrid Retrieval.
    Collapses up to 5 sequential remote DB round-trips into ONE autocommit statement:
      1. Live session human_takeover status + last 4 conversation messages (always fresh across workers)
      2. Exact response_cache lookup (company_id, agent_id, knowledge_version, cache_key)
      3. Optional semantic_cache HNSW lookup (only when check_semantic=True)
      4. Single-pass hybrid dense (HNSW) + sparse (GIN search_vector) RRF retrieval
    PgBouncer transaction-pool safe (uses statement-local set_config(..., true)) with 1-shot
    retry on dropped idle sockets.
    """
    import psycopg2
    from psycopg2.extras import RealDictCursor

    engine = get_search_engine()
    clean_query = (query_text or "").strip()
    _, normalized_for_gin = engine._normalize_query_terms(clean_query)
    expanded_query = engine.expand_query_synonyms(clean_query, normalized_for_gin) if clean_query else ""
    query_keywords = [
        t for t in re.findall(r"[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*", normalized_for_gin.lower())
        if len(t) >= 3 and t not in _STOPWORDS
    ]
    clean_keywords_str = " ".join(query_keywords) if query_keywords else normalized_for_gin.lower()

    has_dense = bool(query_embedding is not None and len(query_embedding) == 384)
    query_vector = "[" + ",".join(f"{v:.8f}" for v in query_embedding) + "]" if has_dense else None
    ef_search = max(16, int(getattr(enterprise_settings, "HNSW_EF_SEARCH", 40)))
    stmt_timeout = max(1000, int(getattr(enterprise_settings, "DB_STATEMENT_TIMEOUT_MS", 5000)))
    sem_max_dist = max(0.0, 1.0 - float(semantic_threshold))

    params: Dict[str, Any] = {
        "company_id": str(company_id),
        "agent_id": str(agent_id),
        "session_id": str(session_id) if session_id else None,
        "knowledge_version": int(knowledge_version or 1),
        "cache_key": str(cache_key),
        "expanded_query": expanded_query,
        "clean_keywords": clean_keywords_str,
        "query_vector": query_vector,
        "sem_max_dist": sem_max_dist,
        "top_k": int(top_k),
        "rrf_k": int(rrf_k),
        "max_per_doc": int(max_per_doc),
        "min_dense_sim": float(min_dense_sim),
        "embedding_model": engine._active_embedding_model,
        "section_boost_weight": enterprise_settings.SECTION_BOOST_WEIGHT,
        "max_section_boost": enterprise_settings.MAX_SECTION_BOOST,
    }

    sem_expr = (
        """
        (
            SELECT json_build_object(
                'answer', sc.response_text,
                'sources', COALESCE(sc.sources::json, '[]'::json)
            )
            FROM semantic_cache sc
            WHERE sc.company_id = %(company_id)s
              AND sc.agent_id = %(agent_id)s
              AND COALESCE(sc.knowledge_version, 1) = %(knowledge_version)s
              AND sc.expires_at > NOW()
              AND (sc.query_embedding <=> %(query_vector)s::vector) <= %(sem_max_dist)s
            ORDER BY sc.query_embedding <=> %(query_vector)s::vector
            LIMIT 1
        )
        """
        if (check_semantic and has_dense)
        else "NULL::json"
    )

    def _build_sql(include_iterative: bool) -> str:
        iter_part = "set_config('hnsw.iterative_scan', 'relaxed_order', true), " if (has_dense and include_iterative) else ""
        ef_part = f"set_config('hnsw.ef_search', '{ef_search}', true), " if has_dense else ""
        if has_dense:
            chunks_ctes = """
            dense_candidates AS (
                SELECT
                    id,
                    ROW_NUMBER() OVER (ORDER BY embedding <=> %(query_vector)s::vector) AS dense_rank,
                    (1.0 - (embedding <=> %(query_vector)s::vector)) AS dense_similarity
                FROM document_chunks
                CROSS JOIN _cfg
                WHERE agent_id = %(agent_id)s
                  AND company_id = %(company_id)s
                  AND embedding IS NOT NULL
                  AND REPLACE(COALESCE(embedding_model, 'all-MiniLM-L6-v2'), 'sentence-transformers/', '') = %(embedding_model)s
                  AND (1.0 - (embedding <=> %(query_vector)s::vector)) >= %(min_dense_sim)s
                ORDER BY embedding <=> %(query_vector)s::vector
                LIMIT 30
            ),
            sparse_raw AS (
                SELECT
                    id,
                    ts_rank_cd(search_vector, q_ts.tsq) AS sparse_score
                FROM document_chunks
                CROSS JOIN q_ts
                CROSS JOIN _cfg
                WHERE agent_id = %(agent_id)s
                  AND company_id = %(company_id)s
                  AND %(expanded_query)s <> ''
                  AND search_vector @@ q_ts.tsq
                ORDER BY sparse_score DESC
                LIMIT 30
            ),
            sparse_candidates AS (
                SELECT id, ROW_NUMBER() OVER (ORDER BY sparse_score DESC) AS sparse_rank, sparse_score
                FROM sparse_raw
            ),
            fused_candidates AS (
                SELECT
                    c.id,
                    c.document_id,
                    c.document_title,
                    c.section_title,
                    c.page_number,
                    c.breadcrumb,
                    c.content,
                    COALESCE(
                        d.dense_similarity,
                        CASE
                            WHEN c.embedding IS NOT NULL
                             AND REPLACE(COALESCE(c.embedding_model, 'all-MiniLM-L6-v2'), 'sentence-transformers/', '') = %(embedding_model)s
                            THEN (1.0 - (c.embedding <=> %(query_vector)s::vector))
                            ELSE 0.0
                        END,
                        0.0
                    ) AS dense_similarity,
                    COALESCE(s.sparse_score, 0.0) AS sparse_score,
                    (
                        COALESCE(1.0 / (%(rrf_k)s + d.dense_rank), 0.0) +
                        COALESCE(1.0 / (%(rrf_k)s + s.sparse_rank), 0.0)
                    ) AS base_rrf_score
                FROM (
                    SELECT id FROM dense_candidates
                    UNION
                    SELECT id FROM sparse_candidates WHERE sparse_score >= 0.02
                ) u
                JOIN document_chunks c ON c.id = u.id
                LEFT JOIN dense_candidates d ON d.id = u.id
                LEFT JOIN sparse_candidates s ON s.id = u.id
            ),
            """
            outer_chunk_filter = "AND (dense_similarity >= %(min_dense_sim)s OR sparse_score >= 0.02)"
        else:
            chunks_ctes = """
            sparse_raw AS (
                SELECT
                    id,
                    ts_rank_cd(search_vector, q_ts.tsq) AS sparse_score
                FROM document_chunks
                CROSS JOIN q_ts
                CROSS JOIN _cfg
                WHERE agent_id = %(agent_id)s
                  AND company_id = %(company_id)s
                  AND %(expanded_query)s <> ''
                  AND search_vector @@ q_ts.tsq
                ORDER BY sparse_score DESC
                LIMIT 30
            ),
            sparse_candidates AS (
                SELECT id, ROW_NUMBER() OVER (ORDER BY sparse_score DESC) AS sparse_rank, sparse_score
                FROM sparse_raw
            ),
            fused_candidates AS (
                SELECT
                    c.id,
                    c.document_id,
                    c.document_title,
                    c.section_title,
                    c.page_number,
                    c.breadcrumb,
                    c.content,
                    0.0::float AS dense_similarity,
                    s.sparse_score,
                    (1.0 / (%(rrf_k)s + s.sparse_rank)) AS base_rrf_score
                FROM sparse_candidates s
                JOIN document_chunks c ON c.id = s.id
                WHERE s.sparse_score >= 0.01
            ),
            """
            outer_chunk_filter = ""

        return f"""
        WITH _cfg AS MATERIALIZED (
            SELECT
                set_config('statement_timeout', '{stmt_timeout}', true) AS st,
                {ef_part}
                {iter_part}
                set_config('work_mem', '64MB', true) AS wm
        ),
        q_ts AS (
            SELECT websearch_to_tsquery('english', %(expanded_query)s) AS tsq
        ),
        {chunks_ctes}
        boosted_candidates AS (
            SELECT
                f.*,
                LEAST(
                    %(max_section_boost)s,
                    %(section_boost_weight)s * (
                        SELECT count(*)::float
                        FROM unnest(string_to_array(%(clean_keywords)s, ' ')) AS kw
                        WHERE length(kw) >= 3
                          AND POSITION(kw IN lower(coalesce(f.section_title, ''))) > 0
                    )
                ) AS section_boost
            FROM fused_candidates f
        ),
        scored_candidates AS (
            SELECT
                b.*,
                (b.base_rrf_score + (0.01 * b.section_boost)) AS final_score,
                ROW_NUMBER() OVER (
                    PARTITION BY b.document_id
                    ORDER BY (b.base_rrf_score + (0.01 * b.section_boost)) DESC
                ) AS doc_chunk_rank
            FROM boosted_candidates b
        )
        SELECT json_build_object(
            'session', (
                SELECT json_build_object(
                    'conv_id', c.id,
                    'human_takeover', c.human_takeover,
                    'history', COALESCE((
                        SELECT json_agg(json_build_object('role', m.role, 'content', m.content) ORDER BY m.created_at ASC)
                        FROM (
                            SELECT role, content, created_at
                            FROM messages
                            WHERE conversation_id = c.id
                            ORDER BY created_at DESC
                            LIMIT 4
                        ) m
                    ), '[]'::json)
                )
                FROM conversations c
                WHERE %(session_id)s IS NOT NULL
                  AND c.company_id = %(company_id)s
                  AND c.agent_id = %(agent_id)s
                  AND c.session_id = %(session_id)s
                LIMIT 1
            ),
            'exact_cache', (
                SELECT json_build_object(
                    'id', rc.id,
                    'answer', rc.answer,
                    'sources', COALESCE(rc.sources_json::json, '[]'::json)
                )
                FROM response_cache rc
                WHERE rc.company_id = %(company_id)s
                  AND rc.agent_id = %(agent_id)s
                  AND rc.knowledge_version = %(knowledge_version)s
                  AND rc.cache_key = %(cache_key)s
                  AND rc.expires_at > NOW()
                LIMIT 1
            ),
            'sem_cache', {sem_expr},
            'chunks', COALESCE((
                SELECT json_agg(row_data ORDER BY row_data.final_score DESC)
                FROM (
                    SELECT
                        id::text AS id,
                        document_id,
                        COALESCE(document_title, 'Document') AS document_title,
                        COALESCE(section_title, 'Section') AS section_title,
                        COALESCE(page_number, 1) AS page_number,
                        COALESCE(breadcrumb, '') AS breadcrumb,
                        content,
                        dense_similarity::float AS dense_similarity,
                        sparse_score::float AS sparse_score,
                        base_rrf_score::float AS base_rrf_score,
                        section_boost::float AS section_boost,
                        final_score::float AS final_score,
                        doc_chunk_rank::int AS doc_chunk_rank
                    FROM scored_candidates
                    WHERE doc_chunk_rank <= %(max_per_doc)s
                      {outer_chunk_filter}
                    ORDER BY final_score DESC
                    LIMIT %(top_k)s
                ) row_data
            ), '[]'::json)
        ) AS payload;
        """

    global _HNSW_ITERATIVE_SUPPORTED
    raw_payload: Dict[str, Any] = {}
    last_err: Optional[Exception] = None
    for attempt in range(2):
        try:
            with get_db_connection() as conn:
                if getattr(conn, "closed", 1) == 0 and not getattr(conn, "autocommit", False):
                    conn.rollback()
                old_ac = conn.autocommit
                conn.autocommit = True
                try:
                    with conn.cursor(cursor_factory=RealDictCursor) as cur:
                        try:
                            cur.execute(_build_sql(_HNSW_ITERATIVE_SUPPORTED), params)
                        except Exception as tuning_exc:
                            if has_dense and _HNSW_ITERATIVE_SUPPORTED and "hnsw.iterative_scan" in str(tuning_exc):
                                _HNSW_ITERATIVE_SUPPORTED = False
                                cur.execute(_build_sql(False), params)
                            else:
                                raise
                        row = cur.fetchone()
                        if row and row.get("payload"):
                            raw_payload = row["payload"]
                finally:
                    conn.autocommit = old_ac
            last_err = None
            break
        except (psycopg2.OperationalError, psycopg2.InterfaceError) as net_exc:
            last_err = net_exc
            if attempt == 0:
                logger.warning(f"[UnifiedPreflight] Transient DB socket error, retrying once: {net_exc}")
                continue
            raise

    if last_err:
        raise last_err

    formatted_chunks: List[Dict[str, Any]] = []
    for r in (raw_payload.get("chunks") or []):
        formatted_chunks.append({
            "id": r["id"],
            "document_id": r["document_id"],
            "document_title": r["document_title"],
            "section_title": r["section_title"],
            "page_number": r["page_number"],
            "breadcrumb": r["breadcrumb"],
            "content": r["content"],
            "dense_similarity": float(r["dense_similarity"]),
            "sparse_score": float(r["sparse_score"]),
            "base_rrf_score": float(r["base_rrf_score"]),
            "section_boost": float(r["section_boost"]),
            "final_score": float(r["final_score"]),
            "doc_chunk_rank": int(r["doc_chunk_rank"]),
            "score": round(float(r["dense_similarity"]), 4),
            "title": f"{r['document_title']} > {r['section_title']} (Page {r['page_number']})",
            "snippet": r["content"],
            "source_type": "document",
        })

    return {
        "session": raw_payload.get("session"),
        "exact_cache": raw_payload.get("exact_cache"),
        "sem_cache": raw_payload.get("sem_cache"),
        "chunks": formatted_chunks,
    }


def embed_texts_unified(
    texts: List[str],
    task_type: str = "RETRIEVAL_DOCUMENT",
    title: Optional[str] = None,
    allow_partial: bool = False,
) -> Tuple[List[Optional[List[float]]], Optional[str]]:
    """
    Unified 384-d embedding entry point across document ingestion, FAQ sync,
    search fallback, Celery workers, and migration scripts.
    Uses local SentenceTransformer when _LOCAL_TORCH_ENABLED=True or
    Gemini MRL embeddings (gemini-embedding-001, 384d) otherwise.
    Returns (vectors, canonical_active_embedding_model).
    """
    if not texts:
        return [], None
    engine = get_search_engine()
    if task_type == "RETRIEVAL_QUERY":
        vectors: List[Optional[List[float]]] = []
        for txt in texts:
            vec = engine.encode_query(txt)
            if not vec or len(vec) != 384:
                return [], None
            vectors.append(vec)
        return vectors, canonical_embedding_model(engine._active_embedding_model)
    vectors = engine.encode_documents(texts, title=title, allow_partial=allow_partial)
    if not vectors or len(vectors) != len(texts):
        return [], None
    return vectors, canonical_embedding_model(engine._active_embedding_model)

