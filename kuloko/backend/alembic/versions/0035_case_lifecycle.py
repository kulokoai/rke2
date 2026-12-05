"""WP-AC6 — case lifecycle: the review date (additive).

Revision ID: 0035
Revises: 0034
Create Date: 2026-11-05

docs/WP-AC6_CaseLifecycle_Kickoff.md §2-§3 (AC0 design §6, review and
recertification, NIST SP 800-53 AC-2):

- cases.review_due: when the owner should next confirm the members.
  Backfilled as created_at + the type's review period, or 90 days.
  Nothing auto-revokes on it; it is read to flag overdue cases.
- The app role may UPDATE it (recertify moves it), alongside the 0034
  mutable columns. `restricted`, `handle` and the type stay immutable.
- Idempotent (the 0021-0034 pattern).
"""

import sqlalchemy as sa
from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def _has_column(table: str, column: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :t AND column_name = :c"),
        {"t": table, "c": column},
    ).first() is not None


def upgrade() -> None:
    bind = op.get_bind()
    if not _has_column("cases", "review_due"):
        op.add_column("cases", sa.Column("review_due", sa.DateTime(timezone=True)))
    bind.execute(sa.text(
        "UPDATE cases k SET review_due = k.created_at + make_interval(days => "
        "COALESCE((SELECT t.review_interval_days FROM case_types t "
        "WHERE t.id = k.case_type_id), 90)) WHERE k.review_due IS NULL"))
    bind.execute(sa.text("GRANT UPDATE (review_due) ON cases TO kuloko_api"))


def downgrade() -> None:
    if _has_column("cases", "review_due"):
        op.drop_column("cases", "review_due")
