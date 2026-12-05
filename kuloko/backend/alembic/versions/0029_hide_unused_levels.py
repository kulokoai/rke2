"""WP-AC3b — a company can hide the levels it doesn't use (Q-26; additive).

Revision ID: 0029
Revises: 0028
Create Date: 2026-11-04

docs/WP-AC3_LevelsAsTags_Kickoff.md §3 (Q-26 row), A-10:

- classifications.hidden: false by default. A hidden level leaves every
  picker, filter and chip list; unhiding is always allowed. Rank, code and
  collection stay immutable (0004's column grant is unchanged).
- kuloko_api gets UPDATE (hidden) only. The rules for WHEN a level may be
  hidden live in the router (routers/classifications.py), not here.
- Idempotent (the 0021-0028 pattern).
"""

import sqlalchemy as sa
from alembic import op

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None


def _has_column(table: str, column: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :t AND column_name = :c"),
        {"t": table, "c": column},
    ).first() is not None


def upgrade() -> None:
    if not _has_column("classifications", "hidden"):
        op.add_column("classifications",
                      sa.Column("hidden", sa.Boolean, nullable=False,
                                server_default=sa.text("false")))
    op.get_bind().execute(sa.text("GRANT UPDATE (hidden) ON classifications TO kuloko_api"))


def downgrade() -> None:
    op.get_bind().execute(sa.text("REVOKE UPDATE (hidden) ON classifications FROM kuloko_api"))
    if _has_column("classifications", "hidden"):
        op.drop_column("classifications", "hidden")
