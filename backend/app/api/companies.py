import hashlib
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.dependencies import get_current_user, get_current_company, _USER_COMPANY_ID_CACHE
from app.core.plans import PLAN_CONFIG, get_plan_config
from app.models.entities import (
    Agent,
    Company,
    CompanyMember,
    Conversation,
    Document,
    FAQ,
    Message,
    Product,
    Profile,
    WorkspaceInvite,
)
from app.schemas.all_schemas import CompanyCreate, CompanyUpdate, CompanyResponse

router = APIRouter(prefix="/companies", tags=["Workspaces"])


class InviteCreateRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    role: Literal["admin", "member"] = "member"


class InviteAcceptRequest(BaseModel):
    token: str = Field(..., min_length=16, max_length=256)


class DeleteWorkspaceRequest(BaseModel):
    confirm_name: str = Field(..., min_length=1, max_length=255)


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", text.strip().lower()).strip("-")
    return slug or f"workspace-{uuid.uuid4().hex[:6]}"


def _require_role(db: Session, company_id: str, user_id: str, allowed_roles: tuple[str, ...]) -> CompanyMember:
    membership = (
        db.query(CompanyMember)
        .filter(CompanyMember.company_id == company_id, CompanyMember.user_id == user_id)
        .first()
    )
    if not membership or membership.role not in allowed_roles:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient workspace permissions for this action.",
        )
    return membership


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


@router.post("", response_model=CompanyResponse)
def create_company(
    data: CompanyCreate,
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    existing_membership = db.query(CompanyMember).filter(CompanyMember.user_id == user.id).first()
    if existing_membership:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You already have an active business workspace.",
        )

    base_slug = slugify(data.name)
    slug = base_slug
    counter = 1
    while db.query(Company).filter(Company.slug == slug).first():
        slug = f"{base_slug}-{counter}"
        counter += 1

    company = Company(
        name=data.name,
        slug=slug,
        industry=data.industry,
        website=data.website,
        description=data.description,
        primary_goal=data.primary_goal,
        preferred_language=data.preferred_language or "English",
        escalation_contact=data.escalation_contact,
        logo_url=data.logo_url,
        monthly_quota=PLAN_CONFIG["free"]["monthly_quota"],
        plan="free",
        messages_used=0,
    )
    db.add(company)
    db.commit()
    db.refresh(company)

    membership = CompanyMember(company_id=company.id, user_id=user.id, role="owner")
    db.add(membership)
    db.commit()

    resp = CompanyResponse.model_validate(company)
    resp.role = "owner"
    return resp


@router.get("/mine")
def list_my_workspaces(
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List all workspaces the authenticated user belongs to (supports agency/multi-store switching)."""
    rows = (
        db.query(Company, CompanyMember.role)
        .join(CompanyMember, CompanyMember.company_id == Company.id)
        .filter(CompanyMember.user_id == user.id)
        .order_by(Company.created_at.asc())
        .all()
    )
    return [
        {
            "id": c.id,
            "name": c.name,
            "slug": c.slug,
            "plan": c.plan,
            "role": role,
            "logo_url": c.logo_url,
        }
        for c, role in rows
    ]


@router.get("/current", response_model=CompanyResponse)
def get_current_workspace(
    company: Company = Depends(get_current_company),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    membership = (
        db.query(CompanyMember)
        .filter(CompanyMember.company_id == company.id, CompanyMember.user_id == user.id)
        .first()
    )
    role = membership.role if membership else "member"

    resp = CompanyResponse.model_validate(company)
    resp.role = role
    return resp


@router.patch("/current", response_model=CompanyResponse)
def update_current_workspace(
    data: CompanyUpdate,
    company: Company = Depends(get_current_company),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    membership = _require_role(db, company.id, user.id, ("owner", "admin"))

    for field, val in data.model_dump(exclude_unset=True).items():
        if field == "monthly_quota" and not user.is_platform_admin:
            continue
        setattr(company, field, val)

    db.commit()
    db.refresh(company)

    try:
        from app.services.agent_runtime import invalidate_runtime_company_cache
        from app.api.agents import invalidate_agent_caches
        invalidate_runtime_company_cache(company.id)
        invalidate_agent_caches(company_id=company.id)
    except Exception:
        pass

    resp = CompanyResponse.model_validate(company)
    resp.role = membership.role
    return resp


@router.get("/members")
def list_workspace_members(
    company: Company = Depends(get_current_company),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_role(db, company.id, user.id, ("owner", "admin", "member"))
    members = (
        db.query(CompanyMember, Profile)
        .join(Profile, Profile.id == CompanyMember.user_id)
        .filter(CompanyMember.company_id == company.id)
        .order_by(CompanyMember.created_at.asc())
        .all()
    )
    invites = (
        db.query(WorkspaceInvite)
        .filter(WorkspaceInvite.company_id == company.id, WorkspaceInvite.status == "pending")
        .order_by(WorkspaceInvite.created_at.desc())
        .all()
    )
    plan_cfg = get_plan_config(company.plan)
    return {
        "max_seats": int(plan_cfg.get("max_seats", 1)),
        "members": [
            {
                "user_id": p.id,
                "email": p.email,
                "full_name": p.full_name,
                "role": m.role,
                "joined_at": m.created_at.isoformat(),
            }
            for m, p in members
        ],
        "pending_invites": [
            {
                "id": inv.id,
                "email": inv.email,
                "role": inv.role,
                "expires_at": inv.expires_at.isoformat(),
            }
            for inv in invites
        ],
    }


@router.post("/invites")
def create_workspace_invite(
    data: InviteCreateRequest,
    company: Company = Depends(get_current_company),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_role(db, company.id, user.id, ("owner", "admin"))
    invite_email = data.email.strip().lower()
    plan_cfg = get_plan_config(company.plan)
    max_seats = int(plan_cfg.get("max_seats", 1))
    member_count = db.query(CompanyMember).filter(CompanyMember.company_id == company.id).count()
    pending_count = (
        db.query(WorkspaceInvite)
        .filter(WorkspaceInvite.company_id == company.id, WorkspaceInvite.status == "pending")
        .count()
    )
    if (member_count + pending_count) >= max_seats:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Team seat limit reached ({member_count + pending_count}/{max_seats}) on the {plan_cfg['name']} plan.",
        )

    raw_token = secrets.token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(days=7)
    invite = WorkspaceInvite(
        company_id=company.id,
        email=invite_email,
        role=data.role,
        token_hash=_hash_token(raw_token),
        invited_by=user.id,
        status="pending",
        expires_at=expires_at,
    )
    db.add(invite)
    db.commit()

    invite_url = f"{settings.FRONTEND_URL.rstrip('/')}/accept-invite?token={raw_token}"
    try:
        from app.services.email_service import EmailService
        EmailService.send_team_invite(invite_email, company.name, data.role, invite_url)
    except Exception:
        pass

    resp = {
        "id": invite.id,
        "email": invite_email,
        "role": data.role,
        "expires_at": expires_at.isoformat(),
    }
    if settings.APP_ENV != "production":
        resp["invite_token"] = raw_token
        resp["invite_url"] = invite_url
    return resp


@router.post("/invites/accept")
def accept_workspace_invite(
    data: InviteAcceptRequest,
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    token_hash = _hash_token(data.token.strip())
    invite = db.query(WorkspaceInvite).filter(WorkspaceInvite.token_hash == token_hash).first()
    if not invite or invite.status != "pending":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation is invalid or already used.")
    exp = invite.expires_at
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if exp < datetime.now(timezone.utc):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation has expired.")
    if invite.email and user.email and invite.email.lower() != user.email.lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This invitation was sent to a different email address.",
        )

    existing = (
        db.query(CompanyMember)
        .filter(CompanyMember.company_id == invite.company_id, CompanyMember.user_id == user.id)
        .first()
    )
    if not existing:
        db.add(CompanyMember(company_id=invite.company_id, user_id=user.id, role=invite.role))
    invite.status = "accepted"
    db.commit()
    _USER_COMPANY_ID_CACHE.pop(str(user.id), None)
    try:
        from app.core.cache_sync import publish_invalidation
        publish_invalidation("user_company", user_id=str(user.id))
    except Exception:
        pass
    return {"ok": True, "company_id": invite.company_id, "role": invite.role}


@router.delete("/members/{member_user_id}")
def remove_workspace_member(
    member_user_id: str,
    company: Company = Depends(get_current_company),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_role(db, company.id, user.id, ("owner", "admin"))
    target = (
        db.query(CompanyMember)
        .filter(CompanyMember.company_id == company.id, CompanyMember.user_id == member_user_id)
        .first()
    )
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not found.")
    if target.role == "owner":
        owner_count = (
            db.query(CompanyMember)
            .filter(CompanyMember.company_id == company.id, CompanyMember.role == "owner")
            .count()
        )
        if owner_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot remove the last workspace owner.",
            )
    db.delete(target)
    db.commit()
    _USER_COMPANY_ID_CACHE.pop(str(member_user_id), None)
    try:
        from app.core.cache_sync import publish_invalidation
        publish_invalidation("user_company", user_id=str(member_user_id))
    except Exception:
        pass
    return {"ok": True}


@router.get("/export")
def export_workspace_data(
    company: Company = Depends(get_current_company),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Self-serve GDPR/DPDP workspace data export (owner/admin only)."""
    _require_role(db, company.id, user.id, ("owner", "admin"))
    agents = db.query(Agent).filter(Agent.company_id == company.id).all()
    docs = db.query(Document).filter(Document.company_id == company.id).all()
    faqs = db.query(FAQ).filter(FAQ.company_id == company.id).all()
    products = db.query(Product).filter(Product.company_id == company.id).all()
    convs = db.query(Conversation).filter(Conversation.company_id == company.id).all()
    conv_ids = [c.id for c in convs]
    msgs = db.query(Message).filter(Message.conversation_id.in_(conv_ids)).all() if conv_ids else []
    return {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "workspace": {
            "id": company.id,
            "name": company.name,
            "slug": company.slug,
            "plan": company.plan,
            "billing_email": company.billing_email,
            "gst_number": company.gst_number,
        },
        "agents": [{"id": a.id, "name": a.name, "status": a.status} for a in agents],
        "documents": [{"id": d.id, "filename": d.filename, "size_bytes": d.size_bytes, "status": d.processing_status} for d in docs],
        "faqs": [{"id": f.id, "question": f.question, "answer": f.answer} for f in faqs],
        "products": [{"id": p.id, "title": p.title, "sku": p.sku, "price": p.price, "in_stock": p.in_stock} for p in products],
        "conversations": [
            {
                "id": c.id,
                "session_id": c.session_id,
                "channel": c.channel,
                "lead_name": c.lead_name,
                "lead_email": c.lead_email,
                "lead_phone": c.lead_phone,
            }
            for c in convs
        ],
        "messages_count": len(msgs),
    }


@router.delete("/current")
def delete_current_workspace(
    data: DeleteWorkspaceRequest,
    company: Company = Depends(get_current_company),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Self-serve permanent workspace deletion (owner only, requires exact workspace name confirmation)."""
    _require_role(db, company.id, user.id, ("owner",))
    if data.confirm_name.strip() != (company.name or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace name confirmation does not match.",
        )

    # Clean up stored files best-effort before cascading DB delete
    from app.services.storage_service import StorageService
    for doc in db.query(Document).filter(Document.company_id == company.id).all():
        if getattr(doc, "storage_key", None):
            StorageService.delete(doc.storage_key)

    member_ids = [
        str(m.user_id)
        for m in db.query(CompanyMember.user_id).filter(CompanyMember.company_id == company.id).all()
    ]
    cid = str(company.id)
    db.delete(company)
    db.commit()

    for uid in member_ids:
        _USER_COMPANY_ID_CACHE.pop(uid, None)
        try:
            from app.core.cache_sync import publish_invalidation
            publish_invalidation("user_company", user_id=uid)
        except Exception:
            pass
    try:
        from app.services.agent_runtime import invalidate_runtime_company_cache
        from app.api.agents import invalidate_agent_caches
        from app.api.billing import invalidate_billing_cache
        from app.core.cache_sync import publish_invalidation
        invalidate_runtime_company_cache(cid)
        invalidate_agent_caches(company_id=cid)
        invalidate_billing_cache(cid)
        publish_invalidation("billing", company_id=cid)
    except Exception:
        pass
    return {"ok": True, "deleted_company_id": cid}
