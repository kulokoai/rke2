"""OAQ-3 resolution — native ingest finalization state (Decision-6 amendment).

Revision ID: 0008
Revises: 0007
Create Date: 2026-07-08

The flow's in-memory finalize tracker failed three distinct ways (see
docs/open-architecture-questions.md OAQ-3). Completion accounting moves to
Postgres, owned by kuloko-api:

  ingest_files        one row per pending file per ingest generation —
                      status machine: accumulating -> finalized |
                      skipped_empty | failed | stalled (terminal states
                      never loop; a re-upload of the same path resets the
                      row to a fresh generation).
  ingest_file_chunks  chunk-index receipts, idempotent by PK — a re-read
                      or restarted pipeline converges instead of double
                      counting.

kuloko_api gets full DML: this is runtime accounting, not policy. The move
itself happens in Python (no shell, no quoting class of bugs) and only
after winning the status-transition UPDATE — exactly-once by construction.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ingest_files",
        sa.Column("id", UUID(as_uuid=True), primary_key=True,
                  server_default=sa.text("gen_random_uuid()")),
        sa.Column("filepath", sa.Text, nullable=False, unique=True),
        sa.Column("processed_path", sa.Text),
        sa.Column("source_file", sa.Text),
        sa.Column("document_id", sa.Text),
        sa.Column("collection", sa.Text),
        sa.Column("chunk_count", sa.Integer),
        sa.Column("status", sa.Text, nullable=False,
                  server_default="accumulating"),
        sa.Column("attempts", sa.Integer, nullable=False, server_default="0"),
        sa.Column("last_error", sa.Text),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("finalized_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "status IN ('accumulating','finalized','skipped_empty',"
            "'failed','stalled')",
            name="ck_ingest_files_status",
        ),
    )
    op.create_index("ix_ingest_files_status", "ingest_files",
                    ["status", "updated_at"])
    op.create_index("ix_ingest_files_document_id", "ingest_files",
                    ["document_id"])

    op.create_table(
        "ingest_file_chunks",
        sa.Column(
            "file_id", UUID(as_uuid=True),
            sa.ForeignKey("ingest_files.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("chunk_index", sa.Integer, primary_key=True),
    )

    bind = op.get_bind()
    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON ingest_files TO kuloko_api"))
    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON ingest_file_chunks TO kuloko_api"))


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("REVOKE ALL ON ingest_file_chunks FROM kuloko_api"))
    bind.execute(sa.text("REVOKE ALL ON ingest_files FROM kuloko_api"))
    op.drop_table("ingest_file_chunks")
    op.drop_index("ix_ingest_files_document_id", table_name="ingest_files")
    op.drop_index("ix_ingest_files_status", table_name="ingest_files")
    op.drop_table("ingest_files")
