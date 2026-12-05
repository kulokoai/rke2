"""Phase 0 control-plane schema: users, groups, permissions, audit log,
Phase 1 stubs — plus seeds and the append-only grant model.

Revision ID: 0001
Revises:
Create Date: 2026-07-05

Runs as kuloko_admin (see alembic/env.py): every table is owned by the admin
role, and kuloko_api receives ONLY the grants issued at the bottom of
upgrade(). audit_log gets INSERT/SELECT — no UPDATE, no DELETE — which is what
makes the audit trail append-only at the database layer rather than by
application politeness.

Seed data comes from kuloko_api.seeds — the single source of truth extracted
from docs/Kuloko_UI_Prototype_v2_1.html. Do not add slugs here directly.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

from kuloko_api.seeds import CLASSIFICATIONS, PERMISSIONS, SYSTEM_GROUPS

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

_uuid_pk = lambda: sa.Column(  # noqa: E731
    "id", UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()")
)


def upgrade() -> None:
    # ── Core identity ────────────────────────────────────────────────────────
    op.create_table(
        "users",
        _uuid_pk(),
        sa.Column("username", sa.Text, nullable=False, unique=True),
        sa.Column("display_name", sa.Text),
        sa.Column("email", sa.Text),
        sa.Column("password_hash", sa.Text, nullable=False),
        sa.Column("totp_secret", sa.Text),  # encrypted at rest (WP3, key in .env)
        sa.Column("totp_enabled", sa.Boolean, nullable=False, server_default=sa.text("false")),
        sa.Column("is_active", sa.Boolean, nullable=False, server_default=sa.text("true")),
        sa.Column(
            "must_change_password", sa.Boolean, nullable=False, server_default=sa.text("false")
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
        sa.Column("last_login_at", sa.DateTime(timezone=True)),
    )
    # Case-insensitive uniqueness: 'Admin' and 'admin' are the same account.
    op.create_index("ux_users_username_lower", "users", [sa.text("lower(username)")], unique=True)

    op.create_table(
        "groups",
        _uuid_pk(),
        sa.Column("name", sa.Text, nullable=False, unique=True),
        sa.Column("description", sa.Text),
        sa.Column("is_system", sa.Boolean, nullable=False, server_default=sa.text("false")),
    )

    op.create_table(
        "group_members",
        sa.Column(
            "group_id", UUID(as_uuid=True),
            sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True,
        ),
        sa.Column(
            "user_id", UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True,
        ),
    )

    op.create_table(
        "permissions",
        sa.Column("slug", sa.Text, primary_key=True),
        sa.Column("description", sa.Text, nullable=False),
        sa.Column("admin_only", sa.Boolean, nullable=False, server_default=sa.text("false")),
    )

    op.create_table(
        "group_permissions",
        sa.Column(
            "group_id", UUID(as_uuid=True),
            sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True,
        ),
        sa.Column(
            "permission_slug", sa.Text,
            sa.ForeignKey("permissions.slug", ondelete="RESTRICT"), primary_key=True,
        ),
    )

    # ── Audit log (append-only) ──────────────────────────────────────────────
    op.create_table(
        "audit_log",
        sa.Column("id", sa.BigInteger, sa.Identity(), primary_key=True),
        sa.Column("ts", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("actor_user_id", UUID(as_uuid=True), sa.ForeignKey("users.id")),
        sa.Column("action", sa.Text, nullable=False),
        sa.Column("target_type", sa.Text),
        sa.Column("target_id", sa.Text),
        sa.Column("ip", sa.Text),
        sa.Column("user_agent", sa.Text),
        sa.Column("detail", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("success", sa.Boolean, nullable=False, server_default=sa.text("true")),
    )
    op.create_index("ix_audit_log_ts", "audit_log", ["ts"])
    op.create_index("ix_audit_log_actor_user_id", "audit_log", ["actor_user_id"])
    op.create_index("ix_audit_log_action", "audit_log", ["action"])

    # ── Phase 1 forward-compat stubs (no logic in Phase 0) ───────────────────
    op.create_table(
        "classifications",
        _uuid_pk(),
        sa.Column("code", sa.Text, nullable=False, unique=True),
        sa.Column("name", sa.Text, nullable=False),
    )
    op.create_table(
        "group_classifications",
        sa.Column(
            "group_id", UUID(as_uuid=True),
            sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True,
        ),
        sa.Column(
            "classification_id", UUID(as_uuid=True),
            sa.ForeignKey("classifications.id", ondelete="CASCADE"), primary_key=True,
        ),
    )
    op.create_table(
        "data_sources",
        _uuid_pk(),
        sa.Column("name", sa.Text, nullable=False, unique=True),
        sa.Column("kind", sa.Text),
        sa.Column("config", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
    )
    op.create_table(
        "model_catalog",
        _uuid_pk(),
        sa.Column("name", sa.Text, nullable=False, unique=True),
        sa.Column("tag", sa.Text),
        sa.Column("purpose", sa.Text),
    )

    # ── Seeds (from kuloko_api.seeds — wireframe-extracted) ──────────────────
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "INSERT INTO permissions (slug, description, admin_only) "
            "VALUES (:slug, :description, :admin_only)"
        ),
        [{"slug": s, "description": d, "admin_only": a} for s, d, a in PERMISSIONS],
    )
    bind.execute(
        sa.text(
            "INSERT INTO groups (name, description, is_system) "
            "VALUES (:name, :description, true)"
        ),
        [{"name": n, "description": d} for n, d in SYSTEM_GROUPS],
    )
    # Administrators holds every slug (wireframe: "All permissions").
    bind.execute(
        sa.text(
            "INSERT INTO group_permissions (group_id, permission_slug) "
            "SELECT g.id, p.slug FROM groups g CROSS JOIN permissions p "
            "WHERE g.name = 'Administrators'"
        )
    )
    bind.execute(
        sa.text("INSERT INTO classifications (code, name) VALUES (:code, :name)"),
        [{"code": c, "name": n} for c, n in CLASSIFICATIONS],
    )

    # ── Grants for the app role (tables are owned by kuloko_admin) ──────────
    # audit_log: append-only — INSERT/SELECT, nothing else.
    bind.execute(sa.text("GRANT SELECT, INSERT ON audit_log TO kuloko_api"))
    # Mutable application tables.
    bind.execute(
        sa.text(
            "GRANT SELECT, INSERT, UPDATE, DELETE ON "
            "users, groups, group_members, group_permissions, "
            "group_classifications, data_sources, model_catalog TO kuloko_api"
        )
    )
    # Migration-seeded reference tables: read-only for the app.
    bind.execute(sa.text("GRANT SELECT ON permissions, classifications TO kuloko_api"))
    # Identity/serial sequences (audit_log.id).
    bind.execute(sa.text("GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO kuloko_api"))


def downgrade() -> None:
    for t in (
        "model_catalog", "data_sources", "group_classifications", "classifications",
        "audit_log", "group_permissions", "permissions", "group_members", "groups", "users",
    ):
        op.drop_table(t)
