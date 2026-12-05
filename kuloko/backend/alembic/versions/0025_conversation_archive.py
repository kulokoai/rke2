"""UI-06 — chats can be archived or deleted, and neither destroys them (additive).

Revision ID: 0025
Revises: 0024
Create Date: 2026-10-26

QA UI-06: every chat stayed in the History list for ever. DELETE
/api/conversations/{id} existed but ran `DELETE FROM conversations` (messages
cascaded), unaudited, against the project's "never hard-delete;
soft-deactivate" rule — the same defect PRM-06 fixed for prompts (0021).

- conversations.archived_at: NULL = in the History list. Archived chats are
  listed only when asked for (?archived=true) and can be restored.
- conversations.deleted_at: NULL = live. The router's DELETE now stamps this
  instead of deleting; every user-facing route treats a stamped row as not
  found. The row and its messages stay, so records retention is unaffected.
- No grant change: kuloko_api already holds UPDATE on conversations (0002).
"""

import sqlalchemy as sa
from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def _conversation_columns() -> set[str]:
    rows = op.get_bind().execute(
        sa.text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'conversations' "
            "AND column_name IN ('archived_at', 'deleted_at')"
        )
    )
    return {r[0] for r in rows}


def upgrade() -> None:
    existing = _conversation_columns()
    if "archived_at" not in existing:
        op.add_column(
            "conversations",
            sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        )
    if "deleted_at" not in existing:
        op.add_column(
            "conversations",
            sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        )


def downgrade() -> None:
    existing = _conversation_columns()
    if "deleted_at" in existing:
        op.drop_column("conversations", "deleted_at")
    if "archived_at" in existing:
        op.drop_column("conversations", "archived_at")
