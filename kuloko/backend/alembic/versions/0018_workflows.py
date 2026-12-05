"""WP-W1 — workflow definitions (authoring only; no execution).

Revision ID: 0018
Revises: 0017
Create Date: 2026-07-29

docs/WP-W1_WorkflowBuilder_UI_Kickoff.md (W1-α/β/γ locked 2026-07-29):

- workflows: the AUTHORING artifact — a JSON node-graph definition
  (nodes + edges + per-node config), name, status, owner, classification.
  Nothing here runs: there is no engine, no schedule, no trigger (W1-α).
  The definition is born security-aware (W1-γ): node configs carry
  classification/compartment context, validated at save time by the
  router against the author's C2-β assignable set.
- status is 'draft' ONLY in W1 — the CHECK admits the future engine's
  states so deploying later is a data change, not a schema change; the
  router refuses every transition today (Deploy stubs at 501).
- classification_id: the workflow artifact's own level (stamped like
  agent briefs, 0015) — capped at the author's clearance on write.
- created_by SET NULL (audit keeps the username); definitions are
  owner-scoped in the router (the agent-runs per-invoker idiom) until a
  sharing/visibility model is designed with the execution phase.
- NO slug seeding: agent.create ("Build custom workflows in Workflow
  Builder") has been seeded since 0001 — this WP activates the wireframe
  stub for its literal purpose (the Part-11 drift-pin pattern).
- kuloko_api gets full DML (runtime data).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()

    op.create_table(
        "workflows",
        sa.Column("id", UUID(as_uuid=True), primary_key=True,
                  server_default=sa.text("gen_random_uuid()")),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("status", sa.Text, nullable=False,
                  server_default=sa.text("'draft'")),
        sa.Column("definition", JSONB, nullable=False,
                  server_default=sa.text("'{}'")),
        sa.Column("classification_id", UUID(as_uuid=True),
                  sa.ForeignKey("classifications.id", ondelete="RESTRICT"),
                  nullable=False),
        sa.Column("created_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.CheckConstraint(
            "status IN ('draft','deployed','disabled')",
            name="ck_workflows_status"),
    )
    op.create_index("ix_workflows_created_by", "workflows", ["created_by"])

    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON workflows TO kuloko_api"
    ))


def downgrade() -> None:
    op.drop_table("workflows")
