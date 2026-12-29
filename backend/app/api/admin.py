from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from typing import List
from app.core.database import get_db
from app.core.dependencies import require_admin
from app.models.entities import Profile, AgentTemplate, Company, Agent, UsageEvent
from app.schemas.all_schemas import (
    AgentTemplateCreate, AgentTemplateUpdate, AgentTemplateResponse
)

router = APIRouter(prefix="/admin", tags=["Platform Administration"])

SUPPORTED_RUNTIMES = ["support_forge", "agentic_forge"]

@router.get("/templates", response_model=List[AgentTemplateResponse])
def admin_list_templates(
    admin: Profile = Depends(require_admin),
    db: Session = Depends(get_db)
):
    templates = db.query(AgentTemplate).order_by(AgentTemplate.created_at.desc()).all()
    return [AgentTemplateResponse.model_validate(t) for t in templates]

@router.post("/templates", response_model=AgentTemplateResponse)
def admin_create_template(
    data: AgentTemplateCreate,
    admin: Profile = Depends(require_admin),
    db: Session = Depends(get_db)
):
    existing = db.query(AgentTemplate).filter(AgentTemplate.slug == data.slug).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"A template with slug '{data.slug}' already exists."
        )

    # If publication status is requested as published, validate runtime
    if data.publication_status == "published" and data.runtime_type not in SUPPORTED_RUNTIMES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot publish template with unsupported runtime '{data.runtime_type}'. Supported runtimes: {', '.join(SUPPORTED_RUNTIMES)}. You can save it as 'draft' or 'coming_soon'."
        )

    template = AgentTemplate(
        name=data.name,
        slug=data.slug,
        category=data.category,
        short_description=data.short_description,
        detailed_description=data.detailed_description,
        icon=data.icon or "Bot",
        features=data.features,
        example_use_cases=data.example_use_cases,
        required_setup_fields=data.required_setup_fields,
        required_knowledge_sources=data.required_knowledge_sources,
        default_instructions=data.default_instructions,
        default_fallback_message=data.default_fallback_message,
        allowed_capabilities=data.allowed_capabilities,
        runtime_type=data.runtime_type,
        version=data.version,
        publication_status=data.publication_status
    )
    db.add(template)
    db.commit()
    db.refresh(template)
    from app.api.templates import invalidate_template_caches
    invalidate_template_caches()
    return AgentTemplateResponse.model_validate(template)

@router.get("/templates/{template_id}", response_model=AgentTemplateResponse)
def admin_get_template(
    template_id: str,
    admin: Profile = Depends(require_admin),
    db: Session = Depends(get_db)
):
    template = db.query(AgentTemplate).filter(AgentTemplate.id == template_id).first()
    if not template:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found.")
    return AgentTemplateResponse.model_validate(template)

@router.patch("/templates/{template_id}", response_model=AgentTemplateResponse)
def admin_update_template(
    template_id: str,
    data: AgentTemplateUpdate,
    admin: Profile = Depends(require_admin),
    db: Session = Depends(get_db)
):
    template = db.query(AgentTemplate).filter(AgentTemplate.id == template_id).first()
    if not template:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found.")

    update_dict = data.model_dump(exclude_unset=True)
    if "publication_status" in update_dict and update_dict["publication_status"] == "published":
        target_runtime = update_dict.get("runtime_type", template.runtime_type)
        if target_runtime not in SUPPORTED_RUNTIMES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Cannot publish template with unsupported runtime '{target_runtime}'."
            )

    for field, val in update_dict.items():
        setattr(template, field, val)

    db.commit()
    db.refresh(template)
    from app.api.templates import invalidate_template_caches
    invalidate_template_caches()
    return AgentTemplateResponse.model_validate(template)

@router.post("/templates/{template_id}/publish", response_model=AgentTemplateResponse)
def admin_publish_template(
    template_id: str,
    admin: Profile = Depends(require_admin),
    db: Session = Depends(get_db)
):
    template = db.query(AgentTemplate).filter(AgentTemplate.id == template_id).first()
    if not template:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found.")

    if template.runtime_type not in SUPPORTED_RUNTIMES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot publish template '{template.name}' because its runtime handler '{template.runtime_type}' is not yet supported. Only '{', '.join(SUPPORTED_RUNTIMES)}' is supported at launch."
        )

    template.publication_status = "published"
    db.commit()
    db.refresh(template)
    from app.api.templates import invalidate_template_caches
    invalidate_template_caches()
    return AgentTemplateResponse.model_validate(template)

@router.post("/templates/{template_id}/unpublish", response_model=AgentTemplateResponse)
def admin_unpublish_template(
    template_id: str,
    admin: Profile = Depends(require_admin),
    db: Session = Depends(get_db)
):
    template = db.query(AgentTemplate).filter(AgentTemplate.id == template_id).first()
    if not template:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found.")

    template.publication_status = "unpublished"
    db.commit()
    db.refresh(template)
    from app.api.templates import invalidate_template_caches
    invalidate_template_caches()
    return AgentTemplateResponse.model_validate(template)

@router.post("/templates/{template_id}/archive", response_model=AgentTemplateResponse)
def admin_archive_template(
    template_id: str,
    admin: Profile = Depends(require_admin),
    db: Session = Depends(get_db)
):
    template = db.query(AgentTemplate).filter(AgentTemplate.id == template_id).first()
    if not template:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found.")

    template.publication_status = "archived"
    db.commit()
    db.refresh(template)
    from app.api.templates import invalidate_template_caches
    invalidate_template_caches()
    return AgentTemplateResponse.model_validate(template)

@router.get("/metrics")
def admin_platform_metrics(
    admin: Profile = Depends(require_admin),
    db: Session = Depends(get_db)
):
    workspaces_count = db.query(Company).count()
    agents_count = db.query(Agent).count()
    templates_count = db.query(AgentTemplate).count()
    published_templates = db.query(AgentTemplate).filter(AgentTemplate.publication_status == "published").count()
    total_messages = db.query(UsageEvent).count()

    return {
        "workspaces_count": workspaces_count,
        "agents_count": agents_count,
        "templates_count": templates_count,
        "published_templates": published_templates,
        "total_messages": total_messages
    }
