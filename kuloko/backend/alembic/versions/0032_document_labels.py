"""WP-AC4a — compartments become labels: many per document (additive).

Revision ID: 0032
Revises: 0031
Create Date: 2026-11-04

docs/WP-AC4_Labels_Kickoff.md §3, §4 step 1 (AC0 design §3.3; D3 "a separate
table, never a relaxation"; meeting items #19, #20):

- document_labels (document_name, compartment_id): zero or more labels per
  document. A document is visible only to someone who holds EVERY label on it
  (and on its parent, for split pages). Backfilled from document_compartments
  (one row per tagged document), so access is unchanged by the migration.
- document_compartments is FROZEN, not dropped: kuloko_api keeps SELECT only.
- compartments.visibility: 'need_to_know' (today's behaviour; every existing
  compartment) or 'open' (a department label whose name any labeller may see
  and assign — Tery, 2026-11-04, decision 2). Visibility never changes who sees
  a DOCUMENT, only who sees and may assign the label's NAME. The app role gets
  UPDATE (visibility) for the Labels screen (AC4b).
- Idempotent (the 0021-0029 pattern).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None


def _has_table(name: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT 1 FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_name = :n"),
        {"n": name},
    ).first() is not None


def _has_column(table: str, column: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :t AND column_name = :c"),
        {"t": table, "c": column},
    ).first() is not None


def upgrade() -> None:
    bind = op.get_bind()
    if not _has_table("document_labels"):
        op.create_table(
            "document_labels",
            sa.Column("document_name", sa.Text, primary_key=True),
            sa.Column("compartment_id", UUID(as_uuid=True),
                      sa.ForeignKey("compartments.id", ondelete="RESTRICT"),
                      primary_key=True),
            sa.Column("tagged_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL")),
            sa.Column("tagged_at", sa.DateTime(timezone=True), nullable=False,
                      server_default=sa.text("now()")),
        )
        op.create_index("ix_document_labels_compartment", "document_labels",
                        ["compartment_id"])
        bind.execute(sa.text(
            "INSERT INTO document_labels (document_name, compartment_id, tagged_by, tagged_at) "
            "SELECT document_name, compartment_id, tagged_by, tagged_at "
            "FROM document_compartments ON CONFLICT DO NOTHING"
        ))
    if not _has_column("compartments", "visibility"):
        op.add_column("compartments", sa.Column(
            "visibility", sa.Text, nullable=False, server_default=sa.text("'need_to_know'")))
        bind.execute(sa.text(
            "ALTER TABLE compartments ADD CONSTRAINT ck_compartments_visibility "
            "CHECK (visibility IN ('open', 'need_to_know'))"))

    bind.execute(sa.text("GRANT SELECT, INSERT, DELETE ON document_labels TO kuloko_api"))
    bind.execute(sa.text("GRANT UPDATE (visibility) ON compartments TO kuloko_api"))
    # Freeze: kept for the record; nothing reads it for access any more.
    bind.execute(sa.text(
        "REVOKE INSERT, UPDATE, DELETE ON document_compartments FROM kuloko_api"))


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text(
        "GRANT INSERT, UPDATE, DELETE ON document_compartments TO kuloko_api"))
    if _has_column("compartments", "visibility"):
        bind.execute(sa.text(
            "ALTER TABLE compartments DROP CONSTRAINT IF EXISTS ck_compartments_visibility"))
        op.drop_column("compartments", "visibility")
    if _has_table("document_labels"):
        op.drop_table("document_labels")
