"""
Authentication endpoints for AgentForge.

Since migrating to Supabase Auth:
  - signup / login / logout / forgot-password are handled entirely by Supabase
    on the FRONTEND using @supabase/supabase-js.  No backend routes needed for
    these flows.

  - /auth/me  — returns the current user's profile + company.  Also upserts the
    local Profile row on first login (belt-and-suspenders alongside the DB trigger).

  - /auth/bootstrap-admin — allows granting platform-admin to a Supabase-authenticated
    user using the ADMIN_BOOTSTRAP_KEY secret.  Call once after first sign-up.
"""

import hmac
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.dependencies import get_current_user
from app.core.config import settings
from app.models.entities import Profile, Company, CompanyMember
from app.schemas.all_schemas import TokenResponse, UserProfileResponse
from pydantic import BaseModel

router = APIRouter(prefix="/auth", tags=["Authentication"])


# ── /auth/me ──────────────────────────────────────────────────────────────────

@router.get("/me", response_model=TokenResponse)
def get_me(user: Profile = Depends(get_current_user), db: Session = Depends(get_db)):
    """
    Returns the authenticated user's profile and their active workspace (if any).
    Called by the frontend AuthContext on page load / token refresh.
    """
    row = (
        db.query(CompanyMember, Company)
        .join(Company, Company.id == CompanyMember.company_id)
        .filter(CompanyMember.user_id == user.id)
        .first()
    )
    company_data = None
    if row:
        membership, company = row
        from app.schemas.all_schemas import CompanyResponse
        company_data = CompanyResponse(
            id=company.id,
            name=company.name,
            slug=company.slug,
            industry=company.industry,
            website=company.website,
            description=company.description,
            primary_goal=company.primary_goal,
            preferred_language=company.preferred_language,
            escalation_contact=company.escalation_contact,
            logo_url=company.logo_url,
            monthly_quota=company.monthly_quota,
            plan=company.plan or "free",
            role=membership.role,
            created_at=company.created_at,
        ).model_dump(mode="json")
    return TokenResponse(
        access_token="",          # token is managed by Supabase, not returned here
        token_type="bearer",
        user=UserProfileResponse.model_validate(user),
        company=company_data,
    )


# ── /auth/bootstrap-admin ─────────────────────────────────────────────────────

class BootstrapAdminRequest(BaseModel):
    bootstrap_key: str


@router.post("/bootstrap-admin")
def bootstrap_admin(
    data: BootstrapAdminRequest,
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Grants platform_admin to the currently authenticated Supabase user.
    Requires the ADMIN_BOOTSTRAP_KEY secret — set it in backend/.env.

    Usage (call once after first sign-up / sign-in):
        POST /api/v1/auth/bootstrap-admin
        Authorization: Bearer <supabase_access_token>
        Body: { "bootstrap_key": "your_secret" }
    """
    if not settings.ADMIN_BOOTSTRAP_KEY or not hmac.compare_digest(data.bootstrap_key, settings.ADMIN_BOOTSTRAP_KEY):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid or unconfigured admin bootstrap key.",
        )
    if user.is_platform_admin:
        return {"message": "User is already a platform administrator.", "user_id": user.id}

    user.is_platform_admin = True
    db.commit()
    db.refresh(user)
    return {
        "message": "Platform administrator privileges granted successfully.",
        "user_id": user.id,
        "email": user.email,
    }
