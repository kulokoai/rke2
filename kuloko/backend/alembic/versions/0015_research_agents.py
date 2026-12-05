"""Phase B / WP-B1 — read-only research agent: principal + runs + briefs.

Revision ID: 0015
Revises: 0014
Create Date: 2026-07-19

docs/phaseB-research-agent-plan.md (LOCKED 2026-07-19):

- agents: the agent is a PRINCIPAL with its own clearance ceiling
  (clearance_id FK, NOT NULL — enforced ≤ creator at create/edit in the
  router; run-time effective clearance = min(ceiling, invoker)). The
  ceiling exists NOW even though Phase B runs are invoker-interactive:
  future saved/scheduled agents have no invoker to inherit from.
- agent_runs: one row per invocation — the resolved effective clearance,
  the audited plan, status, counts, and the LEGIBLE bounds_hit record
  (locked requirement: a capped run must never read as a thorough one).
- agent_run_briefs: the stored artifact (B1 stub carries structured
  findings; B2 adds the classified HTML). A brief is a CLASSIFIED
  ARTIFACT — classification_id stamped from its sources, re-checked on
  every fetch (locked requirement).
- ON DELETE RESTRICT from runs to agents: run history (and briefs) are
  records; an agent with runs is disabled, not deleted.
- NO slug seeding here: agent.create / agent.run have been seeded since
  0001 (wireframe stubs). Activation is enforcement code (the Phase-2
  prompts idiom); the Part 11 drift pin now counts them referenced.
- kuloko_api gets full DML on all three (runtime data).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()

    op.create_table(
        "agents",
        sa.Column("id", UUID(as_uuid=True), primary_key=True,
                  server_default=sa.text("gen_random_uuid()")),
        sa.Column("name", sa.Text, nullable=False, unique=True),
        sa.Column("description", sa.Text),
        sa.Column("clearance_id", UUID(as_uuid=True),
                  sa.ForeignKey("classifications.id", ondelete="RESTRICT"),
                  nullable=False),
        sa.Column("model_tag", sa.Text),
        sa.Column("bounds", JSONB, nullable=False, server_default=sa.text("'{}'")),
        sa.Column("created_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("enabled", sa.Boolean, nullable=False,
                  server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )

    op.create_table(
        "agent_runs",
        sa.Column("id", UUID(as_uuid=True), primary_key=True,
                  server_default=sa.text("gen_random_uuid()")),
        sa.Column("agent_id", UUID(as_uuid=True),
                  sa.ForeignKey("agents.id", ondelete="RESTRICT"),
                  nullable=False),
        sa.Column("invoked_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("effective_clearance_id", UUID(as_uuid=True),
                  sa.ForeignKey("classifications.id", ondelete="RESTRICT"),
                  nullable=False),
        sa.Column("question", sa.Text, nullable=False),
        sa.Column("plan", JSONB),
        sa.Column("status", sa.Text, nullable=False,
                  server_default=sa.text("'running'")),
        sa.Column("sub_questions_used", sa.Integer, nullable=False,
                  server_default="0"),
        sa.Column("retrievals_used", sa.Integer, nullable=False,
                  server_default="0"),
        sa.Column("bounds_hit", JSONB, nullable=False,
                  server_default=sa.text("'{}'")),
        sa.Column("error", sa.Text),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "status IN ('running','completed','partial','failed')",
            name="ck_agent_runs_status"),
    )
    op.create_index("ix_agent_runs_invoked_by", "agent_runs", ["invoked_by"])
    op.create_index("ix_agent_runs_agent", "agent_runs", ["agent_id"])

    op.create_table(
        "agent_run_briefs",
        sa.Column("run_id", UUID(as_uuid=True),
                  sa.ForeignKey("agent_runs.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("classification_id", UUID(as_uuid=True),
                  sa.ForeignKey("classifications.id", ondelete="RESTRICT")),
        sa.Column("findings", JSONB, nullable=False,
                  server_default=sa.text("'{}'")),
        sa.Column("html", sa.Text),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )

    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON agents, agent_runs, "
        "agent_run_briefs TO kuloko_api"
    ))


def downgrade() -> None:
    op.drop_table("agent_run_briefs")
    op.drop_table("agent_runs")
    op.drop_table("agents")
