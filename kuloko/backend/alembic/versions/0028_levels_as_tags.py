"""WP-AC3a — levels become tags (additive; nobody's access changes).

Revision ID: 0028
Revises: 0027
Create Date: 2026-11-04

docs/WP-AC3_LevelsAsTags_Kickoff.md §3 α, γ, δ, §4 step 1 (AC0 design §3.2, §3.3; Q-3):

- group_levels: a role holds a SET of levels. Backfilled from each group's
  ceiling as THAT LEVEL ONLY (Tery, 2026-11-04: "We have NO valid data in
  the database. I don't see the need for backwards compat." A higher level
  no longer includes the lower ones, from the first day). The lowest level
  stays implicit for everyone and is not stored.
- group_classifications is FROZEN, not dropped: kuloko_api keeps SELECT
  (the T-20 equivalence check reads it) and DELETE (a group delete cascades
  through it, A-9), and loses INSERT and UPDATE. Nothing reads it for
  access any more.
- agent_levels (γ): an agent holds a set, backfilled the same way (its
  single clearance_id only). agents.clearance_id stays (NOT NULL), meaning the
  agent's most sensitive level, for display.
- agent_runs.effective_level_ids (γ): the run's set = agent ∩ invoker.
  NULL on legacy rows, which read through effective_clearance_id.
- agent_run_briefs.level_ids (δ): every level the brief cites; a reader
  must hold all of them. NULL on legacy rows, which read through
  classification_id.
- grant_levels_up_to(group, code): one-line fixture helper (A-11), owned by
  the admin role; the app role is not granted EXECUTE.
- Idempotent (the 0021-0027 pattern).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0028"
down_revision = "0027"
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

    if not _has_table("group_levels"):
        op.create_table(
            "group_levels",
            sa.Column("group_id", UUID(as_uuid=True),
                      sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("classification_id", UUID(as_uuid=True),
                      sa.ForeignKey("classifications.id", ondelete="RESTRICT"),
                      primary_key=True),
            sa.Column("granted_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL")),
            sa.Column("granted_at", sa.DateTime(timezone=True), nullable=False,
                      server_default=sa.text("now()")),
        )
        # Backfill: each group holds its old ceiling level, and nothing below.
        bind.execute(sa.text(
            "INSERT INTO group_levels (group_id, classification_id) "
            "SELECT gc.group_id, gc.classification_id FROM group_classifications gc "
            "ON CONFLICT DO NOTHING"
        ))

    if not _has_table("agent_levels"):
        op.create_table(
            "agent_levels",
            sa.Column("agent_id", UUID(as_uuid=True),
                      sa.ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("classification_id", UUID(as_uuid=True),
                      sa.ForeignKey("classifications.id", ondelete="RESTRICT"),
                      primary_key=True),
        )
        bind.execute(sa.text(
            "INSERT INTO agent_levels (agent_id, classification_id) "
            "SELECT a.id, a.clearance_id FROM agents a "
            "ON CONFLICT DO NOTHING"
        ))

    if not _has_column("agent_runs", "effective_level_ids"):
        op.add_column("agent_runs",
                      sa.Column("effective_level_ids", sa.ARRAY(UUID(as_uuid=True))))
    if not _has_column("agent_run_briefs", "level_ids"):
        op.add_column("agent_run_briefs",
                      sa.Column("level_ids", sa.ARRAY(UUID(as_uuid=True))))

    bind.execute(sa.text("""
        CREATE OR REPLACE FUNCTION grant_levels_up_to(p_group uuid, p_code text)
        RETURNS void LANGUAGE sql AS $$
            DELETE FROM group_levels WHERE group_id = p_group;
            INSERT INTO group_levels (group_id, classification_id)
            SELECT p_group, c.id FROM classifications c
            WHERE c.rank <= (SELECT rank FROM classifications WHERE code = p_code)
            ON CONFLICT DO NOTHING;
        $$
    """))
    bind.execute(sa.text(
        "REVOKE ALL ON FUNCTION grant_levels_up_to(uuid, text) FROM PUBLIC"))

    bind.execute(sa.text("GRANT SELECT, INSERT, DELETE ON group_levels TO kuloko_api"))
    bind.execute(sa.text("GRANT SELECT, INSERT, DELETE ON agent_levels TO kuloko_api"))
    # Freeze: kept for the record and the T-20 equivalence check.
    bind.execute(sa.text(
        "REVOKE INSERT, UPDATE ON group_classifications FROM kuloko_api"))


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text(
        "GRANT INSERT, UPDATE ON group_classifications TO kuloko_api"))
    bind.execute(sa.text("DROP FUNCTION IF EXISTS grant_levels_up_to(uuid, text)"))
    if _has_column("agent_run_briefs", "level_ids"):
        op.drop_column("agent_run_briefs", "level_ids")
    if _has_column("agent_runs", "effective_level_ids"):
        op.drop_column("agent_runs", "effective_level_ids")
    if _has_table("agent_levels"):
        op.drop_table("agent_levels")
    if _has_table("group_levels"):
        op.drop_table("group_levels")
