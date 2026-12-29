"""Add instagram_integrations table for Meta Unified Login DM automation.

Revision ID: 0002_instagram_integrations
Revises: 0001_saas_production_fields
Create Date: 2026-12-26
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect

revision: str = "0002_instagram_integrations"
down_revision: Union[str, None] = "0001_saas_production_fields"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    if inspect(bind).has_table("instagram_integrations"):
        return
    op.create_table(
        "instagram_integrations",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("company_id", sa.String(36), sa.ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("agent_id", sa.String(36), sa.ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, unique=True, index=True),
        sa.Column("ig_user_id", sa.String(64), nullable=False, unique=True, index=True),
        sa.Column("page_id", sa.String(64), nullable=True),
        sa.Column("ig_username", sa.String(120), nullable=True),
        sa.Column("account_name", sa.String(255), nullable=True),
        sa.Column("profile_pic_url", sa.Text(), nullable=True),
        sa.Column("access_token", sa.Text(), nullable=True),
        sa.Column("token_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(30), nullable=False, server_default="active"),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("messages_received", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("messages_sent", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_message_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    bind = op.get_bind()
    if inspect(bind).has_table("instagram_integrations"):
        op.drop_table("instagram_integrations")
