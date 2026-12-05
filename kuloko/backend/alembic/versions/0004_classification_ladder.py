"""WP1a-0 — fill the Phase 0 classification stubs (docs/phase1-decisions.md).

Revision ID: 0004
Revises: 0003
Create Date: 2026-07-06

Decision 1 (hierarchical ladder, configurable labels):
  classifications gains an immutable integer `rank` (unique, not null —
  higher = more sensitive) and an admin-editable `description`; `name` is
  renamed `display_label` to make the editable/immutable split explicit.
  Immutability is enforced at the DB layer, not by application politeness:
  kuloko_api receives a COLUMN-level UPDATE grant on (display_label,
  description) only, and no INSERT/DELETE — so the app can relabel rungs but
  can never re-rank, add, or remove them. Ladder depth is an install-time
  seed change (the audit_log append-only philosophy, applied to the ladder).

Decision 2 (groups carry clearance):
  group_classifications becomes ONE ceiling per group — PK narrows from
  (group_id, classification_id) to (group_id). A user's effective clearance
  is the max rank across their groups' ceilings (resolved in rbac.py).

Document mapping (workplan WP1a-0):
  document_classifications maps a document to its level, keyed by the
  basename that is the document's identity everywhere today (the rag-files
  volume, the /api/documents download route, ingestion_events.display_name,
  and the Qdrant payload `source`). Retrieval (WP1a-2) and download gating
  (WP1a-3) both read it. ON DELETE RESTRICT on the classification FK: a rung
  with documents mapped to it can never be dropped out from under them.

No behavior change: nothing reads these columns/tables yet.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

from kuloko_api.seeds import CLASSIFICATION_LADDER

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ── classifications: rank (immutable) + editable label/description ──────
    op.add_column("classifications", sa.Column("rank", sa.Integer))
    op.add_column("classifications", sa.Column("description", sa.Text))
    op.alter_column("classifications", "name", new_column_name="display_label")

    bind = op.get_bind()
    bind.execute(
        sa.text(
            "UPDATE classifications SET rank = :rank, description = :description "
            "WHERE code = :code"
        ),
        [
            {"code": c, "rank": r, "description": d}
            for c, r, _label, d in CLASSIFICATION_LADDER
        ],
    )
    # Fails loudly if any seeded row has a code the ladder does not know.
    op.alter_column("classifications", "rank", nullable=False)
    op.create_unique_constraint("ux_classifications_rank", "classifications", ["rank"])

    # ── group_classifications: one clearance ceiling per group ──────────────
    op.drop_constraint(
        "group_classifications_pkey", "group_classifications", type_="primary"
    )
    op.create_primary_key(
        "group_classifications_pkey", "group_classifications", ["group_id"]
    )

    # ── document → classification mapping ────────────────────────────────────
    op.create_table(
        "document_classifications",
        sa.Column("document_name", sa.Text, primary_key=True),
        sa.Column(
            "classification_id", UUID(as_uuid=True),
            sa.ForeignKey("classifications.id", ondelete="RESTRICT"), nullable=False,
        ),
        sa.Column(
            "classified_by", UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index(
        "ix_document_classifications_classification_id",
        "document_classifications", ["classification_id"],
    )

    # ── Grants (tables owned by kuloko_admin; app gets only what it needs) ──
    # Relabel yes, re-rank/add/remove rungs no — column-level UPDATE only.
    bind.execute(
        sa.text(
            "GRANT UPDATE (display_label, description) ON classifications TO kuloko_api"
        )
    )
    # No DELETE yet: document purge is WP1a-5, which adds its grant then.
    bind.execute(
        sa.text("GRANT SELECT, INSERT, UPDATE ON document_classifications TO kuloko_api")
    )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text("REVOKE ALL ON document_classifications FROM kuloko_api")
    )
    op.drop_table("document_classifications")
    op.drop_constraint(
        "group_classifications_pkey", "group_classifications", type_="primary"
    )
    op.create_primary_key(
        "group_classifications_pkey",
        "group_classifications",
        ["group_id", "classification_id"],
    )
    bind.execute(
        sa.text(
            "REVOKE UPDATE (display_label, description) ON classifications FROM kuloko_api"
        )
    )
    op.drop_constraint("ux_classifications_rank", "classifications", type_="unique")
    op.alter_column("classifications", "display_label", new_column_name="name")
    op.drop_column("classifications", "description")
    op.drop_column("classifications", "rank")
