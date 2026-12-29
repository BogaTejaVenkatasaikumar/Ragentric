"""
Ragentric Enterprise RAG Platform: Database Migration & Verification Runner
Applies schema.sql, migrates existing documents into the pgvector HNSW schema,
and executes benchmark verification queries.
"""

import os
import sys
import time
import logging

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("ragentric.migration")

from app.enterprise_rag.db_pool import get_db_connection
from app.enterprise_rag.search_service import HybridSearchEngine
from app.enterprise_rag.config import enterprise_settings


def apply_schema():
    """Reads and executes schema.sql."""
    schema_path = os.path.join(os.path.dirname(__file__), "..", "app", "enterprise_rag", "schema.sql")
    logger.info(f"Applying DDL schema from: {schema_path}")
    
    with open(schema_path, "r", encoding="utf-8") as f:
        sql = f.read()

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(sql)
        conn.commit()
    logger.info("Successfully executed schema.sql (Extensions, Table, HNSW, GIN, B-Tree indexes created).")


def migrate_existing_data():
    """
    Chunks all existing documents using STAIR structure-aware parser,
    computes normalized embeddings, and inserts them into the pgvector document_chunks table.
    """
    from app.enterprise_rag.tasks import _clean_doc_title, _detect_heading
    from app.enterprise_rag.search_service import embed_texts_unified
    import psycopg2.extras
    import uuid

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT id, company_id, agent_id, filename, extracted_text 
                FROM documents 
                WHERE extracted_text IS NOT NULL AND length(extracted_text) > 20;
            """)
            docs = cur.fetchall()

    logger.info(f"Found {len(docs)} documents to process into pgvector document_chunks.")
    if not docs:
        return

    all_insert_rows = []

    for doc_id, company_id, agent_id, filename, text in docs:
        doc_title = _clean_doc_title(filename, text[:300])
        lines = text.splitlines()
        current_section = "Overview"
        current_page = 1
        chunk_idx = 0
        buf = []

        for line in lines:
            line_str = line.strip()
            if not line_str:
                continue
            if line_str.startswith("--- Page ") and " ---" in line_str:
                try:
                    current_page = int(line_str.split("Page")[1].split("---")[0].replace("(", "").replace("OCR", "").replace(")", "").strip())
                except Exception:
                    pass
                continue

            detected = _detect_heading(line_str)
            if detected:
                if buf:
                    content_str = "\n".join(buf).strip()
                    if len(content_str) >= 20:
                        bc = f"[Document: {doc_title} > Section: {current_section} (Page {current_page})]"
                        full_c = f"{bc}\n{content_str}"
                        all_insert_rows.append({
                            "id": str(uuid.uuid4()),
                            "company_id": str(company_id),
                            "agent_id": str(agent_id),
                            "document_id": str(doc_id),
                            "document_title": doc_title,
                            "section_title": current_section,
                            "page_number": current_page,
                            "chunk_index": chunk_idx,
                            "breadcrumb": bc,
                            "content": full_c
                        })
                        chunk_idx += 1
                    buf = []
                current_section = detected
            else:
                buf.append(line_str)
                if sum(len(l) for l in buf) >= 650:
                    content_str = "\n".join(buf).strip()
                    bc = f"[Document: {doc_title} > Section: {current_section} (Page {current_page})]"
                    full_c = f"{bc}\n{content_str}"
                    all_insert_rows.append({
                        "id": str(uuid.uuid4()),
                        "company_id": str(company_id),
                        "agent_id": str(agent_id),
                        "document_id": str(doc_id),
                        "document_title": doc_title,
                        "section_title": current_section,
                        "page_number": current_page,
                        "chunk_index": chunk_idx,
                        "breadcrumb": bc,
                        "content": full_c
                    })
                    chunk_idx += 1
                    buf = buf[-2:] if len(buf) >= 2 else []

        if buf:
            content_str = "\n".join(buf).strip()
            if len(content_str) >= 20:
                bc = f"[Document: {doc_title} > Section: {current_section} (Page {current_page})]"
                full_c = f"{bc}\n{content_str}"
                all_insert_rows.append({
                    "id": str(uuid.uuid4()),
                    "company_id": str(company_id),
                    "agent_id": str(agent_id),
                    "document_id": str(doc_id),
                    "document_title": doc_title,
                    "section_title": current_section,
                    "page_number": current_page,
                    "chunk_index": chunk_idx,
                    "breadcrumb": bc,
                    "content": full_c
                })

    logger.info(f"Generated {len(all_insert_rows)} STAIR chunks. Computing embeddings in batches...")
    texts = [r["content"] for r in all_insert_rows]
    embs, emb_model_name = embed_texts_unified(texts, task_type="RETRIEVAL_DOCUMENT")
    has_embs = len(embs) == len(all_insert_rows)

    insert_tuples = []
    for idx, r in enumerate(all_insert_rows):
        emb_val = None
        if has_embs:
            vec = embs[idx]
            emb_val = vec.tolist() if hasattr(vec, "tolist") else list(vec)
        insert_tuples.append((
            r["id"], r["company_id"], r["agent_id"], r["document_id"],
            r["document_title"], r["section_title"], r["page_number"],
            r["chunk_index"], r["breadcrumb"], r["content"],
            emb_val, emb_model_name if emb_val is not None else None,
        ))

    insert_sql = """
    INSERT INTO document_chunks (
        id, company_id, agent_id, document_id, document_title, section_title,
        page_number, chunk_index, breadcrumb, content, embedding, embedding_model
    ) VALUES %s;
    """

    with get_db_connection() as conn:
        with conn.cursor() as cur:
            psycopg2.extras.execute_values(
                cur,
                insert_sql,
                insert_tuples,
                template="(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::vector, %s)",
                page_size=500
            )
        conn.commit()
    logger.info(f"Successfully inserted {len(insert_tuples)} chunks into pgvector document_chunks table.")


def verify_hybrid_search():
    """Runs verification query through HybridSearchEngine."""
    logger.info("Initializing HybridSearchEngine to verify sub-50ms hybrid search...")
    engine = HybridSearchEngine()

    test_agent_id = "1ba84ac0-274c-4bbd-9657-73b63d9f80f3"
    queries = [
        "what are the disciplinary consequences for violations?",
        "what is the policy on gifts and entertainment?",
        "what is STAIR and how does it work?"
    ]

    for q in queries:
        t0 = time.time()
        results = engine.execute_hybrid_search(
            agent_id=test_agent_id,
            query_text=q,
            top_k=3,
            rrf_k=60,
            max_per_doc=2
        )
        latency = (time.time() - t0) * 1000
        logger.info(f"\n--- Query: '{q}' ---")
        logger.info(f"Execution Latency: {latency:.2f}ms | Results: {len(results)}")
        for i, r in enumerate(results, 1):
            logger.info(f"  [{i}] Score: {r['score']} | {r['title']}")
            logger.info(f"      Snippet: {r['snippet'][:120]}...\n")


if __name__ == "__main__":
    logger.info("Starting Enterprise RAG Platform Migration...")
    try:
        apply_schema()
        migrate_existing_data()
        verify_hybrid_search()
        logger.info("Enterprise RAG Platform Migration & Verification Complete!")
    except Exception as e:
        logger.critical(f"Migration failed: {e}", exc_info=True)
        sys.exit(1)
