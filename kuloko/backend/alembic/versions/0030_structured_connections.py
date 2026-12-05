"""WP-S0 — external Postgres connection registry + structured.manage slug.

Revision ID: 0030
Revises: 0029
Create Date: 2026-11-05

docs/WP-S0_StructuredConnections_Kickoff.md:

- structured_connections: named external Postgres targets (not kuloko-db).
  Password stored Fernet-encrypted; never selected into API responses.
- Soft-deactivate via deactivated_at; enabled is the operational switch.
- structured.manage seeded to Administrators (admin_only).
- kuloko_api gets full DML (runtime registry).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

from kuloko_api.seeds import PERMISSIONS

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None

_SLUG = "structured.manage"


def upgrade() -> None:
    bind = op.get_bind()

    op.create_table(
        "structured_connections",
        sa.Column("id", UUID(as_uuid=True), primary_key=True,
                  server_default=sa.text("gen_random_uuid()")),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("host", sa.Text, nullable=False),
        sa.Column("port", sa.Integer, nullable=False,
                  server_default=sa.text("5432")),
        sa.Column("dbname", sa.Text, nullable=False),
        sa.Column("username", sa.Text, nullable=False),
        sa.Column("password_enc", sa.Text, nullable=False),
        sa.Column("sslmode", sa.Text, nullable=False,
                  server_default=sa.text("'prefer'")),
        sa.Column("allowed_tables", sa.Text, nullable=False,
                  server_default=sa.text("''")),
        sa.Column("enabled", sa.Boolean, nullable=False,
                  server_default=sa.text("true")),
        sa.Column("deactivated_at", sa.DateTime(timezone=True)),
        sa.Column("last_tested_at", sa.DateTime(timezone=True)),
        sa.Column("last_test_ok", sa.Boolean),
        sa.Column("last_test_detail", sa.Text),
        sa.Column("created_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.UniqueConstraint("name", name="uq_structured_connections_name"),
        sa.CheckConstraint("port >= 1 AND port <= 65535",
                           name="ck_structured_connections_port"),
        sa.CheckConstraint(
            "sslmode IN ('disable','allow','prefer','require',"
            "'verify-ca','verify-full')",
            name="ck_structured_connections_sslmode"),
    )
    op.create_index(
        "ix_structured_connections_active",
        "structured_connections",
        ["enabled"],
        postgresql_where=sa.text("deactivated_at IS NULL"),
    )

    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON structured_connections "
        "TO kuloko_api"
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
    op.drop_table("structured_connections")
