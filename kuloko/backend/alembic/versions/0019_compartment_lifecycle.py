"""WP-C6 — compartment lifecycle & evidentiary retention (additive).

Revision ID: 0019
Revises: 0018
Create Date: 2026-08-02

docs/WP-C6_CompartmentLifecycle_Kickoff.md (α-η + θ, LOCKED; §3a evidentiary
posture ratified Mub with Mike):

- compartments.retired_at / retired_by: C6-α's THIRD state, expressed
  additively. active stays the enforcement column both
  user_compartment_set and assignable_compartments already filter on
  (checkpoint_wp_c0.sh §B asserts its presence) — retired_at is a NEW,
  independent marker, never a replacement. dormant = active=false,
  retired_at NULL (exactly today's deactivate). retired = active=false,
  retired_at NOT NULL (terminal; only reachable once empty, enforced in
  the router, not the schema — the FK RESTRICT on document_compartments
  already refuses a hard delete, this migration adds no new constraint
  there because none is needed).
- legal_holds: C6-delta, revised by §3a to be ARTIFACT-TYPED
  (artifact_type, artifact_id) rather than document-only, so agent
  briefs (and Phase D's reports/exports later) are covered by the same
  table with no second migration. PURE EVENT LOG, not an object with a
  mutable release column: each row is one event ('applied' or
  'released'); "currently held" = the MOST RECENT event row for an
  artifact is 'applied'. Releasing therefore INSERTS a new 'released' row
  — it never touches the original 'applied' row — which is what makes
  kuloko_api's grant SELECT, INSERT ONLY (no UPDATE, no DELETE) exactly
  true, the way audit_log's grant is (0001), rather than merely close to
  it (a single-row-with-released_at-column design, as first drafted here,
  would have required an UPDATE to close it out — rejected once that
  conflict with the acceptance line was noticed).
- documents.legalhold: new slug, NOT admin_only (records-officer function,
  grantable to a customer-created group per §3a — mirrors
  documents.purge/documents.govern, not compartments.manage/users.manage).
  Seeded to Administrators (every slug), inserted idempotently here per
  the 0013/0016 idiom.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

from kuloko_api.seeds import PERMISSIONS

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None

_SLUG = "documents.legalhold"


def upgrade() -> None:
    bind = op.get_bind()

    # ── C6-alpha: additive third state on compartments ──────────────────────
    op.add_column(
        "compartments",
        sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "compartments",
        sa.Column("retired_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
    )

    # ── C6-delta (revised by §3a): artifact-typed, append-only EVENT log ───
    op.create_table(
        "legal_holds",
        sa.Column("id", UUID(as_uuid=True), primary_key=True,
                  server_default=sa.text("gen_random_uuid()")),
        sa.Column("artifact_type", sa.Text, nullable=False),
        sa.Column("artifact_id", sa.Text, nullable=False),
        sa.Column("event", sa.Text, nullable=False),
        sa.Column("reason", sa.Text, nullable=False),
        sa.Column("actor_user_id", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.CheckConstraint(
            "artifact_type IN ('document','agent_brief')",
            name="ck_legal_holds_artifact_type"),
        sa.CheckConstraint(
            "event IN ('applied','released')",
            name="ck_legal_holds_event"),
    )
    # The "is X currently held" query (purge, register, brief view) is:
    # ORDER BY occurred_at DESC, id DESC LIMIT 1, event = 'applied'. Index
    # the lookup column pair; occurred_at DESC ordering rides the same
    # index (Postgres can walk a btree backward).
    op.create_index(
        "ix_legal_holds_artifact", "legal_holds",
        ["artifact_type", "artifact_id", sa.text("occurred_at DESC")],
    )

    bind.execute(sa.text(
        "GRANT SELECT, INSERT ON legal_holds TO kuloko_api"
    ))

    # ── Slug seed (0013/0016 idiom: idempotent, description from seeds.py) ──
    desc, admin_only = next((d, a) for s, d, a in PERMISSIONS if s == _SLUG)
    bind.execute(
        sa.text(
            "INSERT INTO permissions (slug, description, admin_only) "
            "VALUES (:slug, :d, :a) ON CONFLICT (slug) DO NOTHING"
        ),
        {"slug": _SLUG, "d": desc, "a": admin_only},
    )
    bind.execute(
        sa.text(
            "INSERT INTO group_permissions (group_id, permission_slug) "
            "SELECT g.id, :slug FROM groups g "
            "WHERE g.name = 'Administrators' "
            "ON CONFLICT DO NOTHING"
        ),
        {"slug": _SLUG},
    )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text("DELETE FROM group_permissions WHERE permission_slug = :slug"),
        {"slug": _SLUG},
    )
    bind.execute(
        sa.text("DELETE FROM permissions WHERE slug = :slug"), {"slug": _SLUG},
    )
    op.drop_table("legal_holds")
    op.drop_column("compartments", "retired_by")
    op.drop_column("compartments", "retired_at")
