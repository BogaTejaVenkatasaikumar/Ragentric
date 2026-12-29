"""Add SaaS subscription, team invite, and object storage fields.

Revision ID: 0001_saas_production_fields
Revises:
Create Date: 2026-12-24
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect

revision: str = "0001_saas_production_fields"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _add_column_if_missing(tbl: str, column: sa.Column) -> None:
    bind = op.get_bind()
    insp = inspect(bind)
    if not insp.has_table(tbl):
        return
    cols = {c["name"] for c in insp.get_columns(tbl)}
    if column.name not in cols:
        op.add_column(tbl, column)


def upgrade() -> None:
    _add_column_if_missing("companies", sa.Column("subscription_id", sa.String(120), nullable=True))
    _add_column_if_missing(
        "companies",
        sa.Column("subscription_status", sa.String(40), nullable=False, server_default="active"),
    )
    _add_column_if_missing("companies", sa.Column("current_period_end", sa.DateTime(timezone=True), nullable=True))
    _add_column_if_missing("companies", sa.Column("billing_email", sa.String(255), nullable=True))
    _add_column_if_missing("companies", sa.Column("gst_number", sa.String(40), nullable=True))
    _add_column_if_missing("documents", sa.Column("storage_key", sa.String(512), nullable=True))

    bind = op.get_bind()
    if not inspect(bind).has_table("workspace_invites"):
        op.create_table(
            "workspace_invites",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("company_id", sa.String(36), sa.ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("email", sa.String(255), nullable=False, index=True),
            sa.Column("role", sa.String(50), nullable=False, server_default="member"),
            sa.Column("token_hash", sa.String(64), nullable=False, unique=True, index=True),
            sa.Column("invited_by", sa.String(36), sa.ForeignKey("profiles.id", ondelete="SET NULL"), nullable=True),
            sa.Column("status", sa.String(30), nullable=False, server_default="pending"),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )


def downgrade() -> None:
    bind = op.get_bind()
    if inspect(bind).has_table("workspace_invites"):
        op.drop_table("workspace_invites")
    for tbl, col in (
        ("documents", "storage_key"),
        ("companies", "gst_number"),
        ("companies", "billing_email"),
        ("companies", "current_period_end"),
        ("companies", "subscription_status"),
        ("companies", "subscription_id"),
    ):
        insp = inspect(bind)
        if insp.has_table(tbl) and col in {c["name"] for c in insp.get_columns(tbl)}:
            op.drop_column(tbl, col)
