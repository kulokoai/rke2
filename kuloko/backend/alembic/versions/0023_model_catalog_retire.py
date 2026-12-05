"""UI gap audit SYS-06 / SYS-22 — retire model catalog rows instead of
deleting them, and record who last changed a row (additive).

Revision ID: 0023
Revises: 0022
Create Date: 2026-10-06

- model_catalog.retired_at: a retired row is out of every picker and the
  query/agent gates (models._VISIBLE_SQL is the one place that filters it)
  but keeps its id, measured VRAM, provenance and group visibility, so the
  `model.catalog.*` audit trail (keyed by target_id) stays continuous and a
  restore brings everything back. Replaces the hard DELETE (CLAUDE.md §6:
  never hard-delete; soft-deactivate).
- model_catalog.updated_by: the account behind the last change, shown on
  the Models screen next to updated_at. NULL for rows changed before this
  migration; SET NULL if that account is ever removed.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def _catalog_columns() -> set[str]:
    rows = op.get_bind().execute(
        sa.text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'model_catalog' "
            "AND column_name IN ('retired_at', 'updated_by')"
        )
    )
    return {r[0] for r in rows}


def upgrade() -> None:
    existing = _catalog_columns()
    if "retired_at" not in existing:
        op.add_column(
            "model_catalog",
            sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
        )
    if "updated_by" not in existing:
        op.add_column(
            "model_catalog",
            sa.Column("updated_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL")),
        )


def downgrade() -> None:
    existing = _catalog_columns()
    if "updated_by" in existing:
        op.drop_column("model_catalog", "updated_by")
    if "retired_at" in existing:
        op.drop_column("model_catalog", "retired_at")
