"""WP1a-5 — audited document purge: slug + the deferred DELETE grant.

Revision ID: 0010
Revises: 0009
Create Date: 2026-07-10

Decision 5: permission-gated (documents.purge), fully-audited, explicitly
human manual purge — no automated/scheduled retention on the appliance
(the authoritative source system owns retention; Kuloko holds derived
vectors). The slug was intended for earlier seeding but never landed in
any migration — seeded here, idempotently, same idiom as 0005/0006.

WP1a-0 deliberately withheld DELETE on document_classifications from the
app role until the purge WP; that grant lands now. ingest_files already
carries full DML from 0008.
"""

import sqlalchemy as sa
from alembic import op

from kuloko_api.seeds import PERMISSIONS

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

_PURGE_SLUG = "documents.purge"


def upgrade() -> None:
    bind = op.get_bind()
    desc, admin_only = next(
        (d, a) for s, d, a in PERMISSIONS if s == _PURGE_SLUG
    )
    bind.execute(
        sa.text(
            "INSERT INTO permissions (slug, description, admin_only) "
            "VALUES (:slug, :d, :a) ON CONFLICT (slug) DO NOTHING"
        ),
        {"slug": _PURGE_SLUG, "d": desc, "a": admin_only},
    )
    bind.execute(
        sa.text(
            "INSERT INTO group_permissions (group_id, permission_slug) "
            "SELECT g.id, :slug FROM groups g WHERE g.name = 'Administrators' "
            "ON CONFLICT DO NOTHING"
        ),
        {"slug": _PURGE_SLUG},
    )
    bind.execute(
        sa.text("GRANT DELETE ON document_classifications TO kuloko_api")
    )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text("REVOKE DELETE ON document_classifications FROM kuloko_api")
    )
    bind.execute(
        sa.text("DELETE FROM group_permissions WHERE permission_slug = :slug"),
        {"slug": _PURGE_SLUG},
    )
    bind.execute(
        sa.text("DELETE FROM permissions WHERE slug = :slug"),
        {"slug": _PURGE_SLUG},
    )
