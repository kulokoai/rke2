"""audit_log.actor_user_id FK -> ON DELETE SET NULL.

Revision ID: 0003
Revises: 0002
Create Date: 2026-07-06

Why: ephemeral smoke-test accounts (and operator-approved purges of stray
test accounts) must be deletable without touching the audit trail. Rows are
NEVER deleted — deleting a user now nulls the actor link while the row (and
the username captured in detail for auth events) remains. Append-only grants
are unchanged.
"""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("audit_log_actor_user_id_fkey", "audit_log", type_="foreignkey")
    op.create_foreign_key(
        "audit_log_actor_user_id_fkey",
        "audit_log",
        "users",
        ["actor_user_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint("audit_log_actor_user_id_fkey", "audit_log", type_="foreignkey")
    op.create_foreign_key(
        "audit_log_actor_user_id_fkey", "audit_log", "users", ["actor_user_id"], ["id"]
    )
