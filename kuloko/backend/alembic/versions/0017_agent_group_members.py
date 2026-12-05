"""Compartments phase / WP-C4 — agent group membership (C4-β gap closure).

Revision ID: 0017
Revises: 0016
Create Date: 2026-07-26

docs/WP-C4_Compartments_Kickoff.md §7.1 + docs/WP-C4_Assumptions_Confirmed.md:
agents are first-class principals (0015) but group_members is user-keyed
(user_id NOT NULL FK users), so an agent cannot hold group membership and the
C1 resolver cannot resolve its compartment set. This table closes that gap
with the exact group_members shape, agent-keyed — one membership mechanism
(D5), so compartment grants for agents ride the existing group_compartments
rows and the C3 compartments.manage surface unchanged.

- agent_group_members: (group_id, agent_id) PK; both FKs CASCADE like
  group_members (deleting a group or an agent sweeps its memberships — a
  delete only ever narrows coverage, the safe direction).
- added_by references users(id) ON DELETE SET NULL — the house user-FK idiom
  (0003 audit-actor lesson; 0016 granted_by).
- ix on agent_id: the WP-C4 resolver (agent_compartment_set) looks up by
  agent, and the PK leads with group_id. Postgres does not auto-index FK
  columns (0016 note).
- Membership feeds COMPARTMENT resolution ONLY. Agent clearance stays the
  agents.clearance_id ceiling and agent capability stays slug-gated on the
  INVOKER — group ceilings (group_classifications) and group permissions
  (group_permissions) never apply to agent principals; nothing joins them.
- No new slugs: membership writes are groups.manage (existing), compartment
  grant/revoke stays compartments.manage (C3).
- kuloko_api gets full DML (runtime membership data, 0016 idiom).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "agent_group_members",
        sa.Column("group_id", UUID(as_uuid=True),
                  sa.ForeignKey("groups.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("agent_id", UUID(as_uuid=True),
                  sa.ForeignKey("agents.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("added_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("added_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )
    op.create_index("ix_agent_group_members_agent",
                    "agent_group_members", ["agent_id"])
    op.get_bind().execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON agent_group_members "
        "TO kuloko_api"
    ))


def downgrade() -> None:
    op.drop_table("agent_group_members")
