"""WP1a-1 — per-level collection mapping + the down-classification slug.

Revision ID: 0005
Revises: 0004
Create Date: 2026-07-06

Decision 5 (leave-and-map): each rung gains its write-target Qdrant
collection (collection_name) plus read-side legacy_collections — rag-docs is
mapped to Unclassified and never re-ingested. Both are install-time
configuration like rank: the app role gets NO update grant on them (its
column-level UPDATE stays display_label/description only).

Decision 3: the `classification.downgrade` slug — classifying an upload
BELOW one's own clearance ceiling is permission-gated. Seeded here for
existing installs (fresh installs get it from seeds.PERMISSIONS via 0001);
granted to Administrators, whose seed contract is "every slug".
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ARRAY

from kuloko_api.seeds import CLASSIFICATION_COLLECTIONS, PERMISSIONS

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

_DOWNGRADE_SLUG = "classification.downgrade"


def upgrade() -> None:
    op.add_column("classifications", sa.Column("collection_name", sa.Text))
    op.add_column(
        "classifications",
        sa.Column(
            "legacy_collections", ARRAY(sa.Text), nullable=False,
            server_default=sa.text("'{}'::text[]"),
        ),
    )

    bind = op.get_bind()
    bind.execute(
        sa.text(
            "UPDATE classifications SET collection_name = :coll, "
            "legacy_collections = CAST(:legacy AS text[]) WHERE code = :code"
        ),
        [
            {"code": code, "coll": coll, "legacy": legacy}
            for code, (coll, legacy) in CLASSIFICATION_COLLECTIONS.items()
        ],
    )
    # Fails loudly if a rung has no collection mapping.
    op.alter_column("classifications", "collection_name", nullable=False)
    op.create_unique_constraint(
        "ux_classifications_collection_name", "classifications", ["collection_name"]
    )

    # classification.downgrade — idempotent for both fresh (seeded by 0001)
    # and existing installs.
    desc, admin_only = next(
        (d, a) for s, d, a in PERMISSIONS if s == _DOWNGRADE_SLUG
    )
    bind.execute(
        sa.text(
            "INSERT INTO permissions (slug, description, admin_only) "
            "VALUES (:slug, :d, :a) ON CONFLICT (slug) DO NOTHING"
        ),
        {"slug": _DOWNGRADE_SLUG, "d": desc, "a": admin_only},
    )
    bind.execute(
        sa.text(
            "INSERT INTO group_permissions (group_id, permission_slug) "
            "SELECT g.id, :slug FROM groups g WHERE g.name = 'Administrators' "
            "ON CONFLICT DO NOTHING"
        ),
        {"slug": _DOWNGRADE_SLUG},
    )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text("DELETE FROM group_permissions WHERE permission_slug = :slug"),
        {"slug": _DOWNGRADE_SLUG},
    )
    bind.execute(
        sa.text("DELETE FROM permissions WHERE slug = :slug"), {"slug": _DOWNGRADE_SLUG}
    )
    op.drop_constraint(
        "ux_classifications_collection_name", "classifications", type_="unique"
    )
    op.drop_column("classifications", "legacy_collections")
    op.drop_column("classifications", "collection_name")
