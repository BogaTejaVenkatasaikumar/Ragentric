import secrets
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from typing import List
from app.core.database import get_db
from app.core.dependencies import get_current_company
from app.core.security import generate_api_key
from app.models.entities import Company, Agent, Deployment, ApiCredential
from app.schemas.all_schemas import (
    DeploymentCreate, DeploymentResponse, ApiKeyCreate, ApiKeyResponse, ApiKeyCreatedResponse
)

router = APIRouter(tags=["Deployments & Credentials"])

# --- Deployments ---
@router.post("/agents/{agent_id}/deployments", response_model=DeploymentResponse)
def create_deployment(
    agent_id: str,
    data: DeploymentCreate,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    agent = db.query(Agent).filter(
        Agent.id == agent_id,
        Agent.company_id == company.id
    ).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")

    # Check if a deployment of this type already exists for this agent
    existing = db.query(Deployment).filter(
        Deployment.agent_id == agent_id,
        Deployment.deployment_type == data.deployment_type,
        Deployment.status == "active"
    ).first()
    if existing:
        existing.allowed_domains = data.allowed_domains
        db.commit()
        db.refresh(existing)
        return DeploymentResponse.model_validate(existing)

    public_id = f"ag_{data.deployment_type}_{secrets.token_hex(12)}"
    deployment = Deployment(
        company_id=company.id,
        agent_id=agent_id,
        deployment_type=data.deployment_type,
        public_id=public_id,
        allowed_domains=data.allowed_domains,
        status="active"
    )
    db.add(deployment)
    db.commit()
    db.refresh(deployment)
    return DeploymentResponse.model_validate(deployment)

@router.get("/agents/{agent_id}/deployments", response_model=List[DeploymentResponse])
def list_deployments(
    agent_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    deployments = db.query(Deployment).filter(
        Deployment.agent_id == agent_id,
        Deployment.company_id == company.id
    ).order_by(Deployment.created_at.desc()).all()
    return [DeploymentResponse.model_validate(d) for d in deployments]

@router.post("/deployments/{deployment_id}/revoke", response_model=DeploymentResponse)
def revoke_deployment(
    deployment_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    deployment = db.query(Deployment).filter(
        Deployment.id == deployment_id,
        Deployment.company_id == company.id
    ).first()
    if not deployment:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deployment not found.")

    deployment.status = "revoked"
    db.commit()
    db.refresh(deployment)
    return DeploymentResponse.model_validate(deployment)

# --- API Credentials ---
@router.post("/credentials", response_model=ApiKeyCreatedResponse)
def create_api_credential(
    data: ApiKeyCreate,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    if data.agent_id:
        agent = db.query(Agent).filter(
            Agent.id == data.agent_id,
            Agent.company_id == company.id
        ).first()
        if not agent:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Scoped agent not found.")

    full_key, prefix, key_hash = generate_api_key()
    cred = ApiCredential(
        company_id=company.id,
        agent_id=data.agent_id,
        name=data.name,
        credential_prefix=prefix,
        key_hash=key_hash,
        scopes=data.scopes or ["chat:invoke"],
        is_active=True
    )
    db.add(cred)
    db.commit()
    db.refresh(cred)

    return ApiKeyCreatedResponse(
        id=cred.id,
        name=cred.name,
        agent_id=cred.agent_id,
        credential_prefix=cred.credential_prefix,
        scopes=cred.scopes,
        is_active=cred.is_active,
        created_at=cred.created_at,
        raw_key=full_key
    )

@router.get("/credentials", response_model=List[ApiKeyResponse])
def list_api_credentials(
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    creds = db.query(ApiCredential).filter(
        ApiCredential.company_id == company.id
    ).order_by(ApiCredential.created_at.desc()).all()
    return [ApiKeyResponse.model_validate(c) for c in creds]

@router.delete("/credentials/{credential_id}")
def revoke_api_credential(
    credential_id: str,
    company: Company = Depends(get_current_company),
    db: Session = Depends(get_db)
):
    cred = db.query(ApiCredential).filter(
        ApiCredential.id == credential_id,
        ApiCredential.company_id == company.id
    ).first()
    if not cred:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Credential not found.")

    cred.is_active = False
    db.delete(cred)
    db.commit()
    return {"message": "API key revoked and deleted successfully."}
