"""Phase A / WPA-1 — governance metadata: freshness & ownership schema.

Revision ID: 0013
Revises: 0012
Create Date: 2026-07-16

docs/phaseA-freshness-plan.md (LOCKED 2026-07-16), D1 + D4:

- document_governance: one OPTIONAL row per document, keyed on
  document_name like document_classifications — a document with no row is
  "ungoverned/unreviewed" and honestly Amber (D2). Deliberately a separate
  table from the classification mapping: that row is a security claim with
  its own writer; this is descriptive metadata with different editors.
  No FK to document_classifications: legacy rag-docs documents have no
  mapping row but may still be governed.
- owner_user_id / updated_by reference users(id) ON DELETE SET NULL — the
  classified_by idiom; identity is reused, never a parallel person concept.
  Owner has NO default anywhere (a claimed, affirmative responsibility).
- documents.govern slug seeded idempotently (0010 idiom) and granted to
  Administrators plus — data-driven, portable across installs — every
  group currently holding documents.purge ("governance stewardship and
  records management are the same role in practice", D4).
- Governance rows are admin-curated RUNTIME data: kuloko_api gets full DML.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ARRAY, UUID

from kuloko_api.seeds import PERMISSIONS

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

_GOVERN_SLUG = "documents.govern"
_PURGE_SLUG = "documents.purge"


def upgrade() -> None:
    bind = op.get_bind()

    op.create_table(
        "document_governance",
        sa.Column("document_name", sa.Text, primary_key=True),
        sa.Column("owner_user_id", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("review_date", sa.Date),
        sa.Column("review_interval_days", sa.Integer),
        sa.Column("expiry_date", sa.Date),
        sa.Column("department", sa.Text),
        sa.Column("source_system", sa.Text),
        sa.Column("tags", ARRAY(sa.Text), nullable=False,
                  server_default=sa.text("'{}'")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.CheckConstraint("review_interval_days > 0",
                           name="ck_document_governance_interval_positive"),
    )
    # The D5 review queue filters by owner; the WPA-3 exclusion policy reads
    # by expiry — both indexed from day one (trivial, avoids a later hunt).
    op.create_index("ix_document_governance_owner", "document_governance",
                    ["owner_user_id"])
    op.create_index("ix_document_governance_expiry", "document_governance",
                    ["expiry_date"])

    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON document_governance TO kuloko_api"
    ))

    desc, admin_only = next(
        (d, a) for s, d, a in PERMISSIONS if s == _GOVERN_SLUG
    )
    bind.execute(
        sa.text(
            "INSERT INTO permissions (slug, description, admin_only) "
            "VALUES (:slug, :d, :a) ON CONFLICT (slug) DO NOTHING"
        ),
        {"slug": _GOVERN_SLUG, "d": desc, "a": admin_only},
    )
    bind.execute(
        sa.text(
            "INSERT INTO group_permissions (group_id, permission_slug) "
            "SELECT g.id, :slug FROM groups g WHERE g.name = 'Administrators' "
            "UNION "
            "SELECT gp.group_id, :slug FROM group_permissions gp "
            "WHERE gp.permission_slug = :purge "
            "ON CONFLICT DO NOTHING"
        ),
        {"slug": _GOVERN_SLUG, "purge": _PURGE_SLUG},
    )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text("DELETE FROM group_permissions WHERE permission_slug = :slug"),
        {"slug": _GOVERN_SLUG},
    )
    bind.execute(
        sa.text("DELETE FROM permissions WHERE slug = :slug"),
        {"slug": _GOVERN_SLUG},
    )
    op.drop_table("document_governance")
