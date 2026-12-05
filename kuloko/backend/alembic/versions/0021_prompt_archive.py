"""PRM-06 — prompts are archived, never hard-deleted (additive).

Revision ID: 0021
Revises: 0020
Create Date: 2026-10-06

docs/Kuloko_UI_Gap_Audit_2026-10-04.md PRM-06. DELETE /api/prompts/{id} ran
`DELETE FROM prompts`, and prompt_versions cascaded: the body and its whole
history were gone, against the project's "never hard-delete; soft-deactivate"
rule (agents follow it: "disabled, never deleted").

- prompts.archived_at / archived_by: NULL = live. The router's delete now
  stamps these instead of deleting; prompt_visible() (THE single access
  predicate) hides archived rows everywhere, and a prompt manager can
  restore. prompt_versions is untouched, so history survives an archive.
- No grant change: kuloko_api already holds UPDATE on prompts (0011).
- The ON DELETE CASCADE from 0011 stays — only fixture cleanup through psql
  still hard-deletes, which is what it is for.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def _prompt_columns() -> set[str]:
    # Deploy re-runs alembic upgrade head. If the columns already exist but
    # alembic_version is still before 0021 (a prior apply that left the DDL
    # without the stamp), ADD COLUMN must be a no-op — not DuplicateColumn.
    rows = op.get_bind().execute(
        sa.text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'prompts' "
            "AND column_name IN ('archived_at', 'archived_by')"
        )
    )
    return {r[0] for r in rows}


def upgrade() -> None:
    existing = _prompt_columns()
    if "archived_at" not in existing:
        op.add_column(
            "prompts",
            sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        )
    if "archived_by" not in existing:
        op.add_column(
            "prompts",
            sa.Column("archived_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL"),
                      nullable=True),
        )


def downgrade() -> None:
    existing = _prompt_columns()
    if "archived_by" in existing:
        op.drop_column("prompts", "archived_by")
    if "archived_at" in existing:
        op.drop_column("prompts", "archived_at")
