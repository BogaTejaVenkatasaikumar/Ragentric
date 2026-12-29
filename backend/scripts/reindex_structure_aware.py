import sys
import os

# Add backend directory to sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.core.database import SessionLocal
from app.models.entities import Document, DocumentChunk, Agent
from app.services.knowledge_service import KnowledgeService, invalidate_knowledge_cache

def reindex_all():
    db = SessionLocal()
    try:
        docs = db.query(Document).filter(Document.processing_status == "ready").all()
        print(f"Found {len(docs)} documents to re-index with STAIR Structure-Aware Retrieval...")

        affected_agents = set()

        for doc in docs:
            print(f"\nProcessing {doc.filename} (id={doc.id})...")
            # 1. Delete old flat chunks
            deleted = db.query(DocumentChunk).filter(DocumentChunk.document_id == doc.id).delete()
            print(f"  Deleted {deleted} legacy flat chunks.")

            # 2. Re-index with STAIR structure-aware chunks & embeddings
            KnowledgeService._index_document_chunks(db, doc.company_id, doc.agent_id, doc)
            db.commit()

            new_chunks = db.query(DocumentChunk).filter(DocumentChunk.document_id == doc.id).order_by(DocumentChunk.chunk_index).all()
            print(f"  Created {len(new_chunks)} STAIR structure-aware chunks.")
            for sample_idx in [0, min(1, len(new_chunks)-1), min(3, len(new_chunks)-1)]:
                c = new_chunks[sample_idx]
                first_line = c.content.splitlines()[0] if c.content else ""
                print(f"    - Chunk {c.chunk_index}: {c.title} -> {first_line}")

            affected_agents.add((doc.company_id, doc.agent_id))

        # Bump knowledge_version and clear in-memory & response cache for all affected agents
        for comp_id, ag_id in affected_agents:
            agent = db.query(Agent).filter(Agent.id == ag_id, Agent.company_id == comp_id).first()
            if agent:
                agent.knowledge_version = (getattr(agent, "knowledge_version", 1) or 1) + 1
                db.commit()
            invalidate_knowledge_cache(comp_id, ag_id)
            print(f"Bumped knowledge_version and cleared cache for agent {ag_id}")

        print("\n[SUCCESS] STAIR Structure-Aware re-indexing completed successfully!")

    except Exception as e:
        db.rollback()
        print(f"[ERROR] Re-indexing failed: {e}")
        raise
    finally:
        db.close()

if __name__ == "__main__":
    reindex_all()
