import time
import weakref
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from typing import Dict, List, Optional, Tuple
from app.core.database import get_db
from app.models.entities import AgentTemplate
from app.schemas.all_schemas import AgentTemplateResponse

router = APIRouter(prefix="/templates", tags=["Marketplace Templates"])

# Key caches by SQLAlchemy Engine (weakref) so separate DB engines / test fixtures never collide
_TEMPLATES_LIST_CACHE: "weakref.WeakKeyDictionary[object, Tuple[List[dict], float]]" = weakref.WeakKeyDictionary()
_TEMPLATE_SLUG_CACHE: "weakref.WeakKeyDictionary[object, Dict[str, Tuple[dict, float]]]" = weakref.WeakKeyDictionary()
_TEMPLATE_CACHE_TTL = 60.0


def invalidate_template_caches() -> None:
    _TEMPLATES_LIST_CACHE.clear()
    _TEMPLATE_SLUG_CACHE.clear()
    try:
        from app.api.agents import invalidate_template_meta_cache
        invalidate_template_meta_cache()
    except Exception:
        pass


@router.get("", response_model=List[AgentTemplateResponse])
def get_marketplace_templates(db: Session = Depends(get_db)):
    bind = db.get_bind()
    now_ts = time.time()
    cached = _TEMPLATES_LIST_CACHE.get(bind) if bind is not None else None
    if cached and cached[1] > now_ts:
        return cached[0]

    # Returns published templates and coming_soon templates for the marketplace
    templates = db.query(AgentTemplate).filter(
        AgentTemplate.publication_status.in_(["published", "coming_soon"])
    ).order_by(
        AgentTemplate.publication_status.asc(),  # "coming_soon" vs "published"
        AgentTemplate.created_at.asc()
    ).all()
    payload = [AgentTemplateResponse.model_validate(t).model_dump(mode="json") for t in templates]
    if bind is not None:
        try:
            _TEMPLATES_LIST_CACHE[bind] = (payload, now_ts + _TEMPLATE_CACHE_TTL)
        except TypeError:
            pass
    return payload


@router.get("/{slug}", response_model=AgentTemplateResponse)
def get_marketplace_template_by_slug(slug: str, db: Session = Depends(get_db)):
    bind = db.get_bind()
    now_ts = time.time()
    slug_map = _TEMPLATE_SLUG_CACHE.get(bind) if bind is not None else None
    cached = slug_map.get(slug) if slug_map else None
    if cached and cached[1] > now_ts:
        return cached[0]

    template = db.query(AgentTemplate).filter(
        AgentTemplate.slug == slug,
        AgentTemplate.publication_status.in_(["published", "coming_soon"])
    ).first()
    if not template:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Agent template not found or currently unavailable."
        )
    payload = AgentTemplateResponse.model_validate(template).model_dump(mode="json")
    if bind is not None:
        try:
            if slug_map is None:
                slug_map = {}
                _TEMPLATE_SLUG_CACHE[bind] = slug_map
            slug_map[slug] = (payload, now_ts + _TEMPLATE_CACHE_TTL)
        except TypeError:
            pass
    return payload
