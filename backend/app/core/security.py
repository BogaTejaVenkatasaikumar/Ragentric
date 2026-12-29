import base64
import bcrypt
import jwt
import secrets
import hashlib
from cryptography.fernet import Fernet, InvalidToken
from datetime import datetime, timedelta, timezone
from typing import Optional, Dict, Any
from app.core.config import settings

def hash_password(password: str) -> str:
    salt = bcrypt.gensalt()
    return bcrypt.hashpw(password.encode("utf-8"), salt).decode("utf-8")

def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), hashed_password.encode("utf-8"))
    except Exception:
        return False

def create_access_token(data: Dict[str, Any], expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(minutes=settings.JWT_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)
    return encoded_jwt

def decode_access_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        payload = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
        return payload
    except Exception:
        return None

def generate_api_key() -> tuple[str, str, str]:
    """Generates (full_key, prefix, hash)"""
    token = secrets.token_urlsafe(32)
    full_key = f"af_live_{token}"
    prefix = full_key[:12]
    key_hash = hashlib.sha256(full_key.encode("utf-8")).hexdigest()
    return full_key, prefix, key_hash

def hash_api_key(full_key: str) -> str:
    return hashlib.sha256(full_key.encode("utf-8")).hexdigest()

def create_widget_session_token(agent_id: str, session_id: str) -> str:
    payload = {
        "sub": "widget_session",
        "agent_id": agent_id,
        "session_id": session_id,
        "exp": datetime.now(timezone.utc) + timedelta(hours=settings.WIDGET_SESSION_EXPIRE_HOURS)
    }
    return jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)

def decode_widget_session_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        payload = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
        if payload.get("sub") == "widget_session":
            return payload
        return None
    except Exception:
        return None


_ENC_PREFIX = "enc:"


def _get_fernet() -> Fernet:
    raw_secret = getattr(settings, "SECRET_KEY", None) or settings.JWT_SECRET
    derived_key = base64.urlsafe_b64encode(hashlib.sha256(raw_secret.encode("utf-8")).digest())
    return Fernet(derived_key)


def encrypt_secret(plaintext: Optional[str]) -> Optional[str]:
    """Encrypts sensitive integration secrets at rest using Fernet symmetric encryption."""
    if not plaintext:
        return plaintext
    if plaintext.startswith(_ENC_PREFIX):
        return plaintext
    token = _get_fernet().encrypt(plaintext.encode("utf-8")).decode("utf-8")
    return f"{_ENC_PREFIX}{token}"


def decrypt_secret(ciphertext: Optional[str]) -> Optional[str]:
    """Decrypts Fernet-encrypted secrets; transparently returns legacy unencrypted values."""
    if not ciphertext:
        return ciphertext
    if not ciphertext.startswith(_ENC_PREFIX):
        return ciphertext
    raw_token = ciphertext[len(_ENC_PREFIX):]
    try:
        return _get_fernet().decrypt(raw_token.encode("utf-8")).decode("utf-8")
    except (InvalidToken, Exception):
        return None
