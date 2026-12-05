"""WP-AC2 — documents: every upload gets its own identity (additive).

Revision ID: 0027
Revises: 0026
Create Date: 2026-11-04

docs/WP-AC2_DocumentIdentity_Kickoff.md §3 β, §4 step 1 (AC0 design §3.3, Q-8):

- documents: one row per document uploaded from AC2 on. document_name is
  the identity (`<stem>__<12 hex>.<ext>`, minted by the appliance) and the
  value every access table already keys on (document_classifications,
  document_compartments, document_governance, media_assets, legal_holds) —
  those tables are NOT changed. display_name is the uploaded file name
  (basename only, Q-24).
- Legacy documents get no row (Tery, 2026-11-04: no backfill). Every reader
  uses COALESCE(display_name, document_name), so a legacy name shows as
  itself.
- kuloko_api gets SELECT, INSERT, and UPDATE on display_name only. No
  DELETE: the identity row outlives a purge, like the audit trail that
  names it (never hard-delete).
- Idempotent (the 0021-0025 pattern, e1af3c9/909ba35): re-running on a
  database that already has the table changes nothing.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def _has_table(name: str) -> bool:
    row = op.get_bind().execute(
        sa.text(
            "SELECT 1 FROM information_schema.tables "
            "WHERE table_schema = 'public' AND table_name = :n"
        ),
        {"n": name},
    ).first()
    return row is not None


def _has_index(name: str) -> bool:
    row = op.get_bind().execute(
        sa.text(
            "SELECT 1 FROM pg_indexes "
            "WHERE schemaname = 'public' AND indexname = :n"
        ),
        {"n": name},
    ).first()
    return row is not None


def upgrade() -> None:
    if not _has_table("documents"):
        op.create_table(
            "documents",
            sa.Column("document_name", sa.Text, primary_key=True),
            sa.Column("display_name", sa.Text, nullable=False),
            sa.Column("first_uploaded_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL")),
            sa.Column("first_uploaded_at", sa.DateTime(timezone=True),
                      nullable=False, server_default=sa.text("now()")),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                      server_default=sa.text("now()")),
        )
    # The UI-03 "already exists" match and register-lookup search by display
    # name (case-insensitive).
    if not _has_index("ix_documents_display_name_lower"):
        op.get_bind().execute(sa.text(
            "CREATE INDEX ix_documents_display_name_lower "
            "ON documents (lower(display_name))"
        ))

    bind = op.get_bind()
    bind.execute(sa.text("REVOKE ALL ON documents FROM kuloko_api"))
    bind.execute(sa.text("GRANT SELECT, INSERT ON documents TO kuloko_api"))
    bind.execute(sa.text("GRANT UPDATE (display_name) ON documents TO kuloko_api"))


def downgrade() -> None:
    if _has_index("ix_documents_display_name_lower"):
        op.drop_index("ix_documents_display_name_lower", table_name="documents")
    if _has_table("documents"):
        op.drop_table("documents")
