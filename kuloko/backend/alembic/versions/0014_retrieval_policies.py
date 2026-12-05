"""Phase A / WPA-3 — appliance policy store + the exclude-expired toggle.

Revision ID: 0014
Revises: 0013
Create Date: 2026-07-17

Locked D3 (docs/phaseA-freshness-plan.md): the expired-document exclusion
is "a policy choice a customer makes visibly, never a silent default" —
an admin toggle, OFF by default, enforced inside the single gated
retrieval path.

Storage: a minimal key/value policy table (one row today —
retrieval.exclude_expired = false). Deliberately NOT env config: a policy
flip must be an audited, runtime admin action with no deploy, and the
harness proves each state. policies.manage gates the admin surface
(seeded + granted to Administrators, drift-pin discipline).

kuloko_api gets SELECT/UPDATE only — policy KEYS are migration-defined
(like the classification ladder), their values are runtime data. No
INSERT/DELETE for the app role: a capability cannot invent policies.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

from kuloko_api.seeds import PERMISSIONS

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

_SLUG = "policies.manage"


def upgrade() -> None:
    bind = op.get_bind()

    op.create_table(
        "appliance_policies",
        sa.Column("key", sa.Text, primary_key=True),
        sa.Column("value", JSONB, nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
    )
    bind.execute(sa.text(
        "GRANT SELECT, UPDATE ON appliance_policies TO kuloko_api"
    ))
    bind.execute(sa.text(
        "INSERT INTO appliance_policies (key, value) "
        "VALUES ('retrieval.exclude_expired', 'false'::jsonb) "
        "ON CONFLICT (key) DO NOTHING"
    ))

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
            "SELECT g.id, :slug FROM groups g WHERE g.name = 'Administrators' "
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
        sa.text("DELETE FROM permissions WHERE slug = :slug"),
        {"slug": _SLUG},
    )
    op.drop_table("appliance_policies")
