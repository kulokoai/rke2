"""WP-V4a — media_assets: capture context for uploaded photos (additive).

Revision ID: 0024
Revises: 0023
Create Date: 2026-10-19

docs/Kuloko_Visual_Media_Search_Plan_PROPOSED.md §3.3 / WP-V4a:

- media_assets: one OPTIONAL row per photo, keyed on document_name like
  document_classifications and document_governance. No FK to the
  classification mapping (the governance precedent): this is descriptive
  metadata, not a security claim, and it inherits the document's
  classification and compartment by name — never its own.
- capture_local is the camera's wall-clock time (after the operator's
  clock correction). capture_ts is the same instant in UTC and is NULL
  whenever the UTC offset is unknown: a camera time is never silently
  assumed to be UTC. Both are indexed — the date-range search (WP-V3)
  reads one or the other.
- capture_time_source / capture_offset_source record where each half came
  from ("time from the camera, timezone from the operator").
- captured_at keeps the operator's literal ISO input, so a re-resolve never
  depends on how a driver round-trips a naive vs aware timestamp.
- kuloko_api gets SELECT/INSERT/UPDATE for uploads and DELETE because purge
  is the full-removal path (the document_governance precedent, purge.py) —
  an orphan row would resurrect as stale metadata on a re-upload.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0024"
down_revision = "0023"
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
    if not _has_table("media_assets"):
        op.create_table(
            "media_assets",
            sa.Column("document_name", sa.Text, primary_key=True),
            sa.Column("sha256", sa.Text, nullable=False),
            sa.Column("media_kind", sa.Text, nullable=False),
            sa.Column("width", sa.Integer),
            sa.Column("height", sa.Integer),
            sa.Column("capture_local", sa.DateTime(timezone=False)),
            sa.Column("capture_utc_offset_min", sa.Integer),
            sa.Column("capture_ts", sa.DateTime(timezone=True)),
            sa.Column("capture_time_source", sa.Text, nullable=False),
            sa.Column("capture_offset_source", sa.Text),
            sa.Column("camera_make", sa.Text),
            sa.Column("camera_model", sa.Text),
            sa.Column("gps_lat", sa.Float),
            sa.Column("gps_lon", sa.Float),
            sa.Column("case_number", sa.Text),
            sa.Column("camera_label", sa.Text),
            sa.Column("timezone", sa.Text),
            sa.Column("clock_offset_s", sa.Integer),
            sa.Column("captured_at", sa.Text),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                      server_default=sa.text("now()")),
            sa.Column("updated_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL")),
            sa.CheckConstraint("media_kind IN ('image', 'video')",
                               name="ck_media_assets_kind"),
            sa.CheckConstraint(
                "capture_time_source IN ('exif', 'operator', 'unknown')",
                name="ck_media_assets_time_source"),
            sa.CheckConstraint(
                "capture_offset_source IS NULL OR "
                "capture_offset_source IN ('exif', 'operator')",
                name="ck_media_assets_offset_source"),
            sa.CheckConstraint(
                "capture_ts IS NULL OR capture_utc_offset_min IS NOT NULL",
                name="ck_media_assets_ts_needs_offset"),
        )

    if not _has_index("ix_media_assets_capture_ts"):
        op.create_index("ix_media_assets_capture_ts", "media_assets",
                        ["capture_ts"])
    if not _has_index("ix_media_assets_capture_local"):
        op.create_index("ix_media_assets_capture_local", "media_assets",
                        ["capture_local"])
    if not _has_index("ix_media_assets_case_number"):
        op.create_index("ix_media_assets_case_number", "media_assets",
                        ["case_number"])

    op.get_bind().execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON media_assets TO kuloko_api"
    ))


def downgrade() -> None:
    if _has_index("ix_media_assets_case_number"):
        op.drop_index("ix_media_assets_case_number", table_name="media_assets")
    if _has_index("ix_media_assets_capture_local"):
        op.drop_index("ix_media_assets_capture_local", table_name="media_assets")
    if _has_index("ix_media_assets_capture_ts"):
        op.drop_index("ix_media_assets_capture_ts", table_name="media_assets")
    if _has_table("media_assets"):
        op.drop_table("media_assets")
