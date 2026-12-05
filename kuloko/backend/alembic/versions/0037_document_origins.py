"""WP-OR1 — originals stay home: where a document's original lives (additive).

Revision ID: 0037
Revises: 0036
Create Date: 2026-11-06

docs/WP-OR1_OriginalsStayHome_Kickoff.md §3.2, §8:

- document_origins: one row per upload (append-only; the latest row for a
  document wins). The location as recorded (a desktop path, a typed one, or
  none), the uploaded bytes' SHA-256 and size, and whether the appliance
  keeps the original (`original_kept`, the setting at upload time).
  Documents ingested before this migration have no row: nothing about them
  changes (Q-4).
- appliance_policies 'documents.keep_originals' = false (Q-3: a setting,
  default No). The app role already holds SELECT/UPDATE on the table (0014)
  but no INSERT, so the row is created here.
- The app role may SELECT and INSERT document_origins, never UPDATE/DELETE.
- Idempotent (the 0021-0036 pattern).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None


def _has_table(name: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT 1 FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_name = :n"),
        {"n": name},
    ).first() is not None


def upgrade() -> None:
    bind = op.get_bind()
    if not _has_table("document_origins"):
        op.create_table(
            "document_origins",
            sa.Column("id", UUID(as_uuid=True), primary_key=True,
                      server_default=sa.text("gen_random_uuid()")),
            sa.Column("document_name", sa.Text(), nullable=False),
            # The upload's pipeline run (ingestion_events.document_id): the
            # sweep removes an original only once THIS run is indexed.
            sa.Column("document_id", sa.Text(), nullable=False),
            sa.Column("location", sa.Text()),
            sa.Column("location_kind", sa.Text(), nullable=False),
            sa.Column("sha256", sa.String(64), nullable=False),
            sa.Column("size_bytes", sa.BigInteger(), nullable=False),
            sa.Column("original_kept", sa.Boolean(), nullable=False),
            sa.Column("recorded_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL")),
            sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False,
                      server_default=sa.text("now()")),
            sa.CheckConstraint(
                "location_kind IN ('local', 'network', 'typed', 'none')",
                name="document_origins_kind"),
            sa.CheckConstraint(
                "(location_kind = 'none') = (location IS NULL)",
                name="document_origins_location_matches_kind"),
            sa.CheckConstraint("char_length(location) <= 1024",
                               name="document_origins_location_len"),
        )
        op.create_index("ix_document_origins_name_at", "document_origins",
                        ["document_name", "recorded_at"])
    bind.execute(sa.text("GRANT SELECT, INSERT ON document_origins TO kuloko_api"))
    bind.execute(sa.text(
        "INSERT INTO appliance_policies (key, value) VALUES "
        "('documents.keep_originals', CAST('false' AS jsonb)) "
        "ON CONFLICT (key) DO NOTHING"))


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text(
        "DELETE FROM appliance_policies WHERE key = 'documents.keep_originals'"))
    if _has_table("document_origins"):
        op.drop_table("document_origins")
