"""
Request-level dependency resolvers for AgentForge.

Authentication flow (post Supabase migration):
  - User-facing endpoints: Supabase-issued JWT → verified with SUPABASE_JWT_SECRET
  - Widget sessions: short-lived tokens signed with JWT_SECRET (unchanged)
  - REST API keys: sha256-hashed af_live_... keys stored in api_credentials table (unchanged)

The Supabase JWT carries `sub` = supabase user UUID.  On first request after sign-up
the backend upserts a local Profile row so all existing foreign-key references continue
to work without change.
"""

from fastapi import Depends, HTTPException, status, Header
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.orm import Session
from typing import Optional, Tuple, Dict
import logging
import time
import jwt as pyjwt
from jwt import PyJWKClient

logger = logging.getLogger("agentforge.auth")

from app.core.database import get_db
from app.core.config import settings
from app.core.security import hash_api_key, decode_widget_session_token
from app.models.entities import Profile, Company, CompanyMember, ApiCredential

security_bearer = HTTPBearer(auto_error=False)

# Fast 60s in-memory cache of user_id -> company_id (stores primitive string IDs, not ORM objects)
_USER_COMPANY_ID_CACHE: Dict[str, Tuple[str, float]] = {}

# Pre-compiled static ECC P-256 public key for instant 0ms in-memory JWT verification
_STATIC_SUPABASE_JWK = {
    "alg": "ES256",
    "crv": "P-256",
    "ext": True,
    "key_ops": ["verify"],
    "kid": "1ffceb71-1b98-4203-9356-af270e2c8710",
    "kty": "EC",
    "use": "sig",
    "x": "bDUg7fLLsXKSFpPUvg87mwwWZkCm7bKntM62sCsdTas",
    "y": "rHstht2oZHt4y3TwXKi1VBq9w7C5QSRZlm7K024UMbM"
}
try:
    from jwt.algorithms import ECAlgorithm
    _STATIC_ES256_KEY = ECAlgorithm.from_jwk(_STATIC_SUPABASE_JWK)
except Exception:
    _STATIC_ES256_KEY = None

_jwks_client: Optional[PyJWKClient] = None


def _get_jwks_client() -> Optional[PyJWKClient]:
    global _jwks_client
    if _jwks_client is None and getattr(settings, 'SUPABASE_URL', None):
        jwks_url = f"{settings.SUPABASE_URL.rstrip('/')}/auth/v1/.well-known/jwks.json"
        try:
            _jwks_client = PyJWKClient(jwks_url, cache_keys=True)
        except Exception:
            _jwks_client = None
    return _jwks_client


def _decode_supabase_jwt(token: str) -> Optional[dict]:
    """
    Verify a Supabase-issued JWT in 0ms using the pre-compiled ECC P-256 public key.
    Falls back to dynamic JWKS network fetch and HS256 symmetric secret.
    Returns the decoded payload or None on any failure.
    """
    try:
        header = pyjwt.get_unverified_header(token)
        alg = header.get("alg", "ES256")
    except Exception:
        return None

    # Fast 0ms in-memory verification for standard ES256 Supabase token
    if alg == "ES256" and _STATIC_ES256_KEY is not None:
        try:
            return pyjwt.decode(
                token,
                _STATIC_ES256_KEY,
                algorithms=["ES256"],
                options={"verify_aud": False},
            )
        except pyjwt.ExpiredSignatureError:
            return None
        except Exception:
            pass

    # Dynamic JWKS lookup fallback
    if alg in ["ES256", "RS256"]:
        client = _get_jwks_client()
        if client:
            try:
                signing_key = client.get_signing_key_from_jwt(token)
                return pyjwt.decode(
                    token,
                    signing_key.key,
                    algorithms=[alg],
                    options={"verify_aud": False},
                )
            except Exception:
                pass

    # Symmetric HS256 fallback — strictly forbid widget JWT_SECRET in production.
    supa_secret = getattr(settings, "SUPABASE_JWT_SECRET", None)
    secrets_to_try = [supa_secret] if supa_secret else []
    if settings.APP_ENV != "production":
        secrets_to_try.append(getattr(settings, "JWT_SECRET", None))
    for secret in secrets_to_try:
        if not secret:
            continue
        try:
            decoded = pyjwt.decode(
                token,
                secret,
                algorithms=["HS256"],
                options={"verify_aud": False},
            )
            if decoded.get("sub") == "widget_session":
                return None
            return decoded
        except pyjwt.InvalidTokenError:
            continue
        except Exception:
            pass

    return None


def _upsert_profile(db: Session, supabase_uid: str, email: str, full_name: str = "") -> Profile:
    """
    Ensure a local Profile row exists for the Supabase user.
    Handles existing pre-Supabase accounts by linking them to the new Supabase UID.
    """
    profile = db.query(Profile).filter(Profile.id == supabase_uid).first()
    if profile:
        return profile

    # Check if an existing profile exists with this email (e.g. pre-Supabase user)
    if email:
        existing = db.query(Profile).filter(Profile.email == email).first()
        if existing:
            old_id = existing.id
            if old_id != supabase_uid:
                try:
                    # FK-safe profile ID migration for both PostgreSQL and SQLite (foreign_keys=ON):
                    # 1. Free the unique email on the old row, 2. insert the new profile row,
                    # 3. repoint all FK references, 4. delete old row — atomically in one transaction.
                    from sqlalchemy import text
                    old_email = existing.email
                    old_name = existing.full_name
                    old_admin = existing.is_platform_admin
                    temp_email = f"__migrating_{old_id}@local.invalid"
                    db.execute(
                        text("UPDATE profiles SET email = :tmp WHERE id = :old_id"),
                        {"tmp": temp_email, "old_id": old_id},
                    )
                    db.add(Profile(
                        id=supabase_uid,
                        email=old_email,
                        full_name=full_name or old_name or (old_email.split("@")[0] if old_email else "User"),
                        password_hash="__supabase_managed__",
                        is_platform_admin=old_admin,
                    ))
                    db.flush()
                    db.execute(
                        text("UPDATE company_members SET user_id = :new_id WHERE user_id = :old_id"),
                        {"new_id": supabase_uid, "old_id": old_id},
                    )
                    db.execute(
                        text("UPDATE workspace_invites SET invited_by = :new_id WHERE invited_by = :old_id"),
                        {"new_id": supabase_uid, "old_id": old_id},
                    )
                    db.execute(
                        text("UPDATE agents SET created_by = :new_id WHERE created_by = :old_id"),
                        {"new_id": supabase_uid, "old_id": old_id},
                    )
                    db.execute(
                        text("UPDATE audit_events SET actor_id = :new_id WHERE actor_id = :old_id"),
                        {"new_id": supabase_uid, "old_id": old_id},
                    )
                    db.execute(text("DELETE FROM profiles WHERE id = :old_id"), {"old_id": old_id})
                    db.commit()
                except Exception as mig_err:
                    db.rollback()
                    logger.warning(f"Failed to migrate profile ID {old_id} -> {supabase_uid}: {mig_err}")
                    return existing

            existing = db.query(Profile).filter(Profile.id == supabase_uid).first()
            if existing and full_name and not existing.full_name:
                existing.full_name = full_name
                db.commit()
            return existing

    # Create new profile
    profile = Profile(
        id=supabase_uid,
        email=email,
        full_name=full_name or (email.split("@")[0] if email else "User"),
        password_hash="__supabase_managed__",
        is_platform_admin=False,
    )
    db.add(profile)
    db.commit()
    db.refresh(profile)
    return profile


def get_current_user(
    auth: Optional[HTTPAuthorizationCredentials] = Depends(security_bearer),
    db: Session = Depends(get_db),
) -> Profile:
    if not auth:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Skip widget session tokens (they start differently and are handled separately)
    if auth.credentials.startswith("af_live_"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Use API key authentication for this endpoint.",
        )

    payload = _decode_supabase_jwt(auth.credentials)
    if not payload or payload.get("sub") == "widget_session":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session. Please log in again.",
        )

    user_id = payload.get("sub")
    email = payload.get("email", "")
    # full_name may be in user_metadata (set at signup) — only used for profile creation
    user_metadata = payload.get("user_metadata", {}) or {}
    full_name = user_metadata.get("full_name", "")

    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid session payload.",
        )

    profile = db.query(Profile).filter(Profile.id == user_id).first()
    if not profile:
        profile = _upsert_profile(db, user_id, email, full_name)
    return profile


def get_current_company(
    x_workspace_id: Optional[str] = Header(None, alias="X-Workspace-Id"),
    user: Profile = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Company:
    now_ts = time.time()
    user_id_str = str(user.id)
    if x_workspace_id:
        requested = x_workspace_id.strip()
        mem = db.query(CompanyMember).filter(
            CompanyMember.user_id == user_id_str,
            CompanyMember.company_id == requested,
        ).first()
        if not mem:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have access to the requested workspace.",
            )
        comp = db.query(Company).filter(Company.id == requested).first()
        if not comp:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found.")
        return comp

    cached_company_id = None
    if user_id_str in _USER_COMPANY_ID_CACHE and _USER_COMPANY_ID_CACHE[user_id_str][1] > now_ts:
        cached_company_id = _USER_COMPANY_ID_CACHE[user_id_str][0]

    if cached_company_id:
        company = db.query(Company).filter(Company.id == cached_company_id).first()
        if company:
            return company

    membership = db.query(CompanyMember).filter(CompanyMember.user_id == user_id_str).first()
    if not membership:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No business workspace found for your account. Please complete onboarding.",
        )
    company = db.query(Company).filter(Company.id == membership.company_id).first()
    if not company:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workspace not found.",
        )
    _USER_COMPANY_ID_CACHE[user_id_str] = (str(company.id), now_ts + 60.0)
    return company


def get_current_company_id(
    x_workspace_id: Optional[str] = Header(None, alias="X-Workspace-Id"),
    auth: Optional[HTTPAuthorizationCredentials] = Depends(security_bearer),
    db: Session = Depends(get_db),
) -> str:
    """
    Zero-DB fast resolver for streaming/read paths: verifies JWT in-memory and
    resolves company_id from _USER_COMPANY_ID_CACHE (60s TTL) with 0 DB round-trips on hit.
    Supports optional X-Workspace-Id header for multi-workspace accounts.
    """
    if not auth:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if auth.credentials.startswith("af_live_"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Use API key authentication for this endpoint.",
        )
    payload = _decode_supabase_jwt(auth.credentials)
    if not payload or not payload.get("sub"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session. Please log in again.",
        )

    user_id_str = str(payload["sub"])
    if not x_workspace_id:
        now_ts = time.time()
        cached = _USER_COMPANY_ID_CACHE.get(user_id_str)
        if cached and cached[1] > now_ts:
            return cached[0]

    user = get_current_user(auth=auth, db=db)
    company = get_current_company(x_workspace_id=x_workspace_id, user=user, db=db)
    return str(company.id)


def require_admin(
    user: Profile = Depends(get_current_user),
) -> Profile:
    if not user.is_platform_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Platform administrator access required.",
        )
    return user


def verify_api_key(
    x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
    auth: Optional[HTTPAuthorizationCredentials] = Depends(security_bearer),
    db: Session = Depends(get_db),
) -> Tuple[Company, Optional[str]]:
    """
    Validates API Key from X-API-Key header, Bearer af_live_..., or Bearer session token.
    Returns (Company, agent_id_scope)
    """
    raw_key = None
    if x_api_key:
        raw_key = x_api_key.strip()
    elif auth and auth.credentials:
        raw_key = auth.credentials.strip()

    if not raw_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="API Key or Bearer token required. Provide X-API-Key header or Authorization: Bearer af_live_...",
        )

    # 1. Standard API Key (af_live_...)
    if raw_key.startswith("af_live_"):
        key_hash = hash_api_key(raw_key)
        credential = db.query(ApiCredential).filter(
            ApiCredential.key_hash == key_hash,
            ApiCredential.is_active == True
        ).first()

        if not credential:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or revoked API Key.",
            )

        company = db.query(Company).filter(Company.id == credential.company_id).first()
        if not company:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Workspace associated with API Key was not found.",
            )

        return company, credential.agent_id

    # 2. JWT Session Token support (e.g. testing API directly from dashboard or script)
    payload = _decode_supabase_jwt(raw_key)
    if payload and payload.get("sub"):
        user_id = payload.get("sub")
        email = payload.get("email", "")
        profile = _upsert_profile(db, user_id, email)
        membership = db.query(CompanyMember).filter(CompanyMember.user_id == profile.id).first()
        if membership:
            company = db.query(Company).filter(Company.id == membership.company_id).first()
            if company:
                return company, None

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid credentials. Provide a valid af_live_... API Key or active authorization token.",
    )
