"""UI gap audit WFL-11 / WFL-18 — recoverable workflow delete, kept versions,
and a description field (additive).

Revision ID: 0022
Revises: 0021
Create Date: 2026-10-06

docs/Kuloko_UI_Gap_Audit_2026-10-04.md, WFL-11 and WFL-18:

- workflows.deleted_at: the soft delete. DELETE /api/workflows/{id} now
  stamps it instead of removing the row (CLAUDE.md §6: never hard-delete).
  One visibility predicate in the router (deleted_at IS NULL) hides it from
  every live route; the owner can list and restore it.
- workflows.description: optional purpose text shown in the library, so two
  rows called "Review v2" can be told apart.
- workflow_versions: one row per save (create and every update), holding
  the definition exactly as saved. Append-only like audit_log —
  kuloko_api gets SELECT, INSERT, no UPDATE, no DELETE — so an earlier
  design can always be got back. Owner-scoped in the router through the
  parent workflow (_get_owned_or_404), never on its own.
- Backfill: every existing workflow gets its current definition as
  version 1, so the first save after this migration does not lose the
  design that was there before it.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def _workflow_columns() -> set[str]:
    rows = op.get_bind().execute(
        sa.text(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'workflows' "
            "AND column_name IN ('deleted_at', 'description')"
        )
    )
    return {r[0] for r in rows}


def _has_table(name: str) -> bool:
    row = op.get_bind().execute(
        sa.text(
            "SELECT 1 FROM information_schema.tables "
            "WHERE table_schema = 'public' AND table_name = :n"
        ),
        {"n": name},
    ).first()
    return row is not None


def upgrade() -> None:
    bind = op.get_bind()
    existing = _workflow_columns()

    if "deleted_at" not in existing:
        op.add_column(
            "workflows",
            sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        )
    if "description" not in existing:
        op.add_column(
            "workflows",
            sa.Column("description", sa.Text, nullable=True),
        )

    if not _has_table("workflow_versions"):
        op.create_table(
            "workflow_versions",
            sa.Column("id", UUID(as_uuid=True), primary_key=True,
                      server_default=sa.text("gen_random_uuid()")),
            sa.Column("workflow_id", UUID(as_uuid=True),
                      sa.ForeignKey("workflows.id", ondelete="CASCADE"),
                      nullable=False),
            sa.Column("version", sa.Integer, nullable=False),
            sa.Column("name", sa.Text, nullable=False),
            sa.Column("description", sa.Text, nullable=True),
            sa.Column("definition", JSONB, nullable=False),
            sa.Column("classification_id", UUID(as_uuid=True),
                      sa.ForeignKey("classifications.id", ondelete="RESTRICT"),
                      nullable=False),
            sa.Column("created_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL")),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                      server_default=sa.text("now()")),
            sa.UniqueConstraint("workflow_id", "version",
                                name="uq_workflow_versions_workflow_version"),
        )

    bind.execute(sa.text(
        "INSERT INTO workflow_versions "
        "(workflow_id, version, name, definition, classification_id, "
        " created_by, created_at) "
        "SELECT id, 1, name, definition, classification_id, created_by, "
        "updated_at FROM workflows w "
        "WHERE NOT EXISTS ("
        "  SELECT 1 FROM workflow_versions v "
        "  WHERE v.workflow_id = w.id AND v.version = 1"
        ")"
    ))

    bind.execute(sa.text(
        "GRANT SELECT, INSERT ON workflow_versions TO kuloko_api"
    ))


def downgrade() -> None:
    if _has_table("workflow_versions"):
        op.drop_table("workflow_versions")
    existing = _workflow_columns()
    if "description" in existing:
        op.drop_column("workflows", "description")
    if "deleted_at" in existing:
        op.drop_column("workflows", "deleted_at")
