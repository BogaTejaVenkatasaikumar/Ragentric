import logging
from fastapi import APIRouter, Depends, HTTPException, status, UploadFile, File
from sqlalchemy.orm import Session
from typing import List, Optional
from app.core.database import get_db
from app.core.dependencies import get_current_company
from app.core.plans import get_plan_config
from app.models.entities import Company, Agent, Document, FAQ
from app.schemas.all_schemas import (
    DocumentResponse, FAQCreate, FAQUpdate, FAQResponse
)
from app.services.knowledge_service import KnowledgeService, invalidate_knowledge_cache

logger = logging.getLogger("agentforge.knowledge")

router = APIRouter(prefix="/agents/{agent_id}", tags=["Knowledge Management"])


def _bump_knowledge_version(db: Session, agent_id: str) -> Optional[Agent]:
    agent = db.query(Agent).filter(Agent.id == agent_id).first()
    if agent:
        agent.knowledge_version = (getattr(agent, "knowledge_version", 1) or 1) + 1
    return agent

def verify_agent_ownership(agent_id: str, company: Company, db: Session) -> Agent:
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found in this workspace.")
    return agent

# --- Documents ---
@router.post("/documents", response_model=DocumentResponse)
def upload_document(
    agent_id: str,
    file: UploadFile = File(...),
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    verify_agent_ownership(agent_id, company, db)
    plan_cfg = get_plan_config(getattr(company, "plan", "free"))
    doc = KnowledgeService.process_document(
        db=db,
        company_id=company.id,
        agent_id=agent_id,
        file=file,
        max_upload_mb=plan_cfg.get("max_upload_mb"),
    )
    return DocumentResponse.model_validate(doc)

@router.get("/documents", response_model=List[DocumentResponse])
def list_documents(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    verify_agent_ownership(agent_id, company, db)
    docs = db.query(Document).filter(
        Document.company_id == company.id,
        Document.agent_id == agent_id
    ).order_by(Document.created_at.desc()).all()
    return [DocumentResponse.model_validate(d) for d in docs]

@router.delete("/documents/{document_id}")
def delete_document(
    agent_id: str,
    document_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    verify_agent_ownership(agent_id, company, db)
    doc = db.query(Document).filter(
        Document.id == document_id,
        Document.agent_id == agent_id,
        Document.company_id == company.id
    ).first()

    # 1. Explicitly delete vector chunks from PostgreSQL document_chunks table
    try:
        from app.enterprise_rag.db_pool import get_db_connection
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM document_chunks WHERE company_id = %s AND agent_id = %s AND (document_id = %s OR (document_id IS NULL AND faq_id IS NULL));",
                    (str(company.id), str(agent_id), str(document_id))
                )
                cur.execute(
                    "DELETE FROM semantic_cache WHERE company_id = %s AND agent_id = %s;",
                    (str(company.id), str(agent_id))
                )
            conn.commit()
    except Exception as e:
        logger.warning(f"Error purging document chunks for document {document_id}: {e}")

    # 2. Delete stored object (best-effort), ORM Document record & bump knowledge_version
    if doc:
        if getattr(doc, "storage_key", None):
            try:
                from app.services.storage_service import StorageService
                StorageService.delete(doc.storage_key)
            except Exception:
                pass
        db.delete(doc)
    has_docs = db.query(Document).filter(Document.company_id == company.id, Document.agent_id == agent_id, Document.id != document_id).count() > 0
    has_faqs = db.query(FAQ).filter(FAQ.company_id == company.id, FAQ.agent_id == agent_id).count() > 0
    agent = _bump_knowledge_version(db, agent_id)
    if agent and not has_docs and not has_faqs:
        agent.knowledge_status = "draft"
    db.commit()

    # 3. Invalidate Redis, semantic, in-process, and disk embedding caches
    invalidate_knowledge_cache(company.id, agent_id)

    return {"message": "Document and all associated vector chunks deleted successfully."}


@router.delete("/purge-all")
def purge_all_knowledge(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    """
    Purges ALL documents, document chunks, FAQs, semantic cache, response cache,
    and disk embedding indices for this agent.
    """
    verify_agent_ownership(agent_id, company, db)

    # 1. Purge all document_chunks and semantic_cache via raw SQL
    try:
        from app.enterprise_rag.db_pool import get_db_connection
        with get_db_connection() as conn:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM document_chunks WHERE company_id = %s AND agent_id = %s;", (str(company.id), str(agent_id)))
                cur.execute("DELETE FROM semantic_cache WHERE company_id = %s AND agent_id = %s;", (str(company.id), str(agent_id)))
            conn.commit()
    except Exception as e:
        logger.warning(f"Error purging raw SQL chunks/cache for agent {agent_id}: {e}")

    # 2. Capture stored object keys, delete Document & FAQ rows in ORM, then clean up object storage
    storage_keys = [
        row[0]
        for row in db.query(Document.storage_key)
        .filter(
            Document.agent_id == agent_id,
            Document.company_id == company.id,
            Document.storage_key.isnot(None),
        )
        .all()
        if row[0]
    ]
    db.query(Document).filter(Document.agent_id == agent_id, Document.company_id == company.id).delete()
    db.query(FAQ).filter(FAQ.agent_id == agent_id, FAQ.company_id == company.id).delete()

    agent = _bump_knowledge_version(db, agent_id)
    if agent:
        agent.knowledge_status = "draft"
    db.commit()

    if storage_keys:
        try:
            from app.services.storage_service import StorageService
            for key in storage_keys:
                StorageService.delete(key)
        except Exception as exc:
            logger.warning(f"Storage cleanup warning during purge-all for agent {agent_id}: {exc}")

    # 3. Invalidate all cache layers (Redis, in-memory, disk)
    invalidate_knowledge_cache(company.id, agent_id)

    return {"message": "All knowledge documents, vector chunks, FAQs, and caches purged successfully."}

# --- FAQs ---
@router.post("/faqs", response_model=FAQResponse)
def create_faq(
    agent_id: str,
    data: FAQCreate,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent = verify_agent_ownership(agent_id, company, db)
    faq = FAQ(
        company_id=company.id,
        agent_id=agent_id,
        question=data.question.strip(),
        answer=data.answer.strip()
    )
    db.add(faq)

    # Mark agent knowledge ready and bump knowledge_version
    agent.knowledge_status = "ready"
    agent.knowledge_version = (getattr(agent, "knowledge_version", 1) or 1) + 1
    if agent.status == "draft":
        agent.status = "ready_to_test"

    db.commit()
    db.refresh(faq)
    try:
        KnowledgeService.sync_faq_chunks(db, company.id, agent_id, faq_id=faq.id)
    except Exception:
        pass
    invalidate_knowledge_cache(company.id, agent_id)
    return FAQResponse.model_validate(faq)

@router.get("/faqs", response_model=List[FAQResponse])
def list_faqs(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    verify_agent_ownership(agent_id, company, db)
    faqs = db.query(FAQ).filter(
        FAQ.company_id == company.id,
        FAQ.agent_id == agent_id
    ).order_by(FAQ.created_at.desc()).all()
    return [FAQResponse.model_validate(f) for f in faqs]

@router.patch("/faqs/{faq_id}", response_model=FAQResponse)
def update_faq(
    agent_id: str,
    faq_id: str,
    data: FAQUpdate,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    verify_agent_ownership(agent_id, company, db)
    faq = db.query(FAQ).filter(
        FAQ.id == faq_id,
        FAQ.agent_id == agent_id,
        FAQ.company_id == company.id
    ).first()
    if not faq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="FAQ entry not found.")

    if data.question is not None:
        faq.question = data.question.strip()
    if data.answer is not None:
        faq.answer = data.answer.strip()

    _bump_knowledge_version(db, agent_id)
    db.commit()
    db.refresh(faq)
    try:
        KnowledgeService.sync_faq_chunks(db, company.id, agent_id, faq_id=faq.id)
    except Exception:
        pass
    invalidate_knowledge_cache(company.id, agent_id)
    return FAQResponse.model_validate(faq)

@router.delete("/faqs/{faq_id}")
def delete_faq(
    agent_id: str,
    faq_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    verify_agent_ownership(agent_id, company, db)
    faq = db.query(FAQ).filter(
        FAQ.id == faq_id,
        FAQ.agent_id == agent_id,
        FAQ.company_id == company.id
    ).first()
    if not faq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="FAQ entry not found.")

    db.delete(faq)
    has_docs = db.query(Document).filter(Document.company_id == company.id, Document.agent_id == agent_id).count() > 0
    has_faqs = db.query(FAQ).filter(FAQ.company_id == company.id, FAQ.agent_id == agent_id, FAQ.id != faq_id).count() > 0
    agent = _bump_knowledge_version(db, agent_id)
    if agent and not has_docs and not has_faqs:
        agent.knowledge_status = "draft"
    db.commit()
    try:
        KnowledgeService.sync_faq_chunks(db, company.id, agent_id, faq_id=faq_id)
    except Exception:
        pass
    invalidate_knowledge_cache(company.id, agent_id)

    return {"message": "FAQ deleted successfully."}
