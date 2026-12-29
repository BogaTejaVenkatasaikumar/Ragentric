"""
Object Storage Abstraction for uploaded knowledge base files.
Supports S3 / Cloudflare R2 when S3_BUCKET + credentials are configured,
and falls back safely to path-traversal-guarded local storage (backend/.uploads/).
"""

import logging
import os
import re
from pathlib import Path
from typing import Optional

from app.core.config import settings

logger = logging.getLogger("agentforge.storage")

_LOCAL_UPLOAD_ROOT = Path(__file__).resolve().parent.parent.parent / ".uploads"


def _sanitize_key(key: str) -> str:
    cleaned = key.replace("\\", "/").lstrip("/")
    parts = [p for p in cleaned.split("/") if p and p not in (".", "..")]
    safe_parts = [re.sub(r"[^a-zA-Z0-9._-]", "_", p) for p in parts]
    if not safe_parts:
        raise ValueError("Invalid storage key.")
    return "/".join(safe_parts)


def _get_s3_client():
    if not (settings.S3_BUCKET and settings.S3_ACCESS_KEY_ID and settings.S3_SECRET_ACCESS_KEY):
        return None
    try:
        import boto3
    except ImportError:
        logger.warning("[Storage] boto3 not installed; using local disk fallback.")
        return None
    kwargs = {
        "aws_access_key_id": settings.S3_ACCESS_KEY_ID,
        "aws_secret_access_key": settings.S3_SECRET_ACCESS_KEY,
        "region_name": settings.S3_REGION or "auto",
    }
    if settings.S3_ENDPOINT_URL:
        kwargs["endpoint_url"] = settings.S3_ENDPOINT_URL
    return boto3.client("s3", **kwargs)


class StorageService:
    @classmethod
    def using_s3(cls) -> bool:
        return bool(settings.S3_BUCKET and settings.S3_ACCESS_KEY_ID and settings.S3_SECRET_ACCESS_KEY)

    @classmethod
    def put_bytes(cls, key: str, data: bytes, content_type: str = "application/octet-stream") -> str:
        safe_key = _sanitize_key(key)
        client = _get_s3_client()
        if client is not None:
            client.put_object(
                Bucket=settings.S3_BUCKET,
                Key=safe_key,
                Body=data,
                ContentType=content_type,
            )
            return safe_key

        target = (_LOCAL_UPLOAD_ROOT / safe_key).resolve()
        root = _LOCAL_UPLOAD_ROOT.resolve()
        if not str(target).startswith(str(root)):
            raise ValueError("Path traversal blocked.")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return safe_key

    @classmethod
    def get_bytes(cls, key: str) -> Optional[bytes]:
        safe_key = _sanitize_key(key)
        client = _get_s3_client()
        if client is not None:
            try:
                obj = client.get_object(Bucket=settings.S3_BUCKET, Key=safe_key)
                return obj["Body"].read()
            except Exception as exc:
                logger.warning(f"[Storage] S3 get failed for {safe_key}: {exc}")
                return None

        target = (_LOCAL_UPLOAD_ROOT / safe_key).resolve()
        if target.is_file() and str(target).startswith(str(_LOCAL_UPLOAD_ROOT.resolve())):
            return target.read_bytes()
        return None

    @classmethod
    def delete(cls, key: Optional[str]) -> None:
        if not key:
            return
        try:
            safe_key = _sanitize_key(key)
        except ValueError:
            return
        client = _get_s3_client()
        if client is not None:
            try:
                client.delete_object(Bucket=settings.S3_BUCKET, Key=safe_key)
            except Exception as exc:
                logger.warning(f"[Storage] S3 delete failed for {safe_key}: {exc}")
            return

        target = (_LOCAL_UPLOAD_ROOT / safe_key).resolve()
        if target.is_file() and str(target).startswith(str(_LOCAL_UPLOAD_ROOT.resolve())):
            try:
                os.remove(target)
            except OSError:
                pass
