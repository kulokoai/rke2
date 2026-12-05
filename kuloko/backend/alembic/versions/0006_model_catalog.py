"""WP1a-4 — fill the Phase 0 model_catalog stub (phase1-decisions.md D4).

Revision ID: 0006
Revises: 0005
Create Date: 2026-07-07

Decision 4 (tier-bound, admin-curated, VRAM-aware catalog):
  model_catalog gains the columns the Starter tier needs — measured
  vram_mb + the num_ctx it was measured at (context length, not weights,
  dominates VRAM: deepseek-coder 16B is 17 GB at ctx 4096 but 70 GB with a
  70% CPU spill at its 32k default), provenance + license (so a
  sovereignty-conscious or best-quality set ships per customer without a
  code change), an enabled flag (picker visibility), and a single default
  model (partial unique index). `tag` is the Ollama identity the flow's
  chat_model handoff uses — becomes NOT NULL / UNIQUE.

  model_catalog_groups is the allowed-roles mechanism: no rows for a model
  = visible to every query.run user; any rows = visible only to members of
  those groups. Same groups-carry-capability shape as clearance ceilings.

  Catalog rows are admin-curated RUNTIME data (unlike the classification
  ladder), so kuloko_api gets full DML on both tables. models.manage slug
  gates the admin surface; granted to Administrators.

Seeded from seeds.MODEL_CATALOG (measured figures, docs/gpu-concurrency.md).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

from kuloko_api.seeds import MODEL_CATALOG, MODELS_MANAGE_SLUG, PERMISSIONS

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()

    # ── model_catalog: fill the stub ─────────────────────────────────────────
    op.add_column("model_catalog", sa.Column("vram_mb", sa.Integer))
    op.add_column(
        "model_catalog",
        sa.Column("num_ctx", sa.Integer, nullable=False, server_default="4096"),
    )
    op.add_column("model_catalog", sa.Column("provenance", sa.Text))
    op.add_column("model_catalog", sa.Column("license", sa.Text))
    op.add_column(
        "model_catalog",
        sa.Column("enabled", sa.Boolean, nullable=False,
                  server_default=sa.text("false")),
    )
    op.add_column(
        "model_catalog",
        sa.Column("is_default", sa.Boolean, nullable=False,
                  server_default=sa.text("false")),
    )
    op.add_column(
        "model_catalog",
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )

    # Seed BEFORE tightening tag: any pre-existing stub rows without a tag
    # would fail the NOT NULL — none exist on our installs, but fail loudly
    # rather than silently if they do.
    bind.execute(
        sa.text(
            "INSERT INTO model_catalog "
            "(name, tag, purpose, vram_mb, num_ctx, provenance, license, "
            " enabled, is_default) "
            "VALUES (:name, :tag, :purpose, :vram_mb, :num_ctx, :provenance, "
            "        :license, :enabled, :is_default) "
            "ON CONFLICT (name) DO NOTHING"
        ),
        [
            {"tag": t, "name": n, "purpose": p, "vram_mb": v, "num_ctx": c,
             "provenance": pr, "license": li, "enabled": e, "is_default": d}
            for t, n, p, v, c, pr, li, e, d in MODEL_CATALOG
        ],
    )

    op.alter_column("model_catalog", "tag", nullable=False)
    op.create_unique_constraint("ux_model_catalog_tag", "model_catalog", ["tag"])
    op.create_index(
        "ux_model_catalog_one_default", "model_catalog", ["is_default"],
        unique=True, postgresql_where=sa.text("is_default"),
    )

    # ── allowed-roles: group visibility join ─────────────────────────────────
    op.create_table(
        "model_catalog_groups",
        sa.Column(
            "model_id", UUID(as_uuid=True),
            sa.ForeignKey("model_catalog.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "group_id", UUID(as_uuid=True),
            sa.ForeignKey("groups.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )

    # ── models.manage slug (idempotent, same idiom as 0005) ──────────────────
    desc, admin_only = next(
        (d, a) for s, d, a in PERMISSIONS if s == MODELS_MANAGE_SLUG
    )
    bind.execute(
        sa.text(
            "INSERT INTO permissions (slug, description, admin_only) "
            "VALUES (:slug, :d, :a) ON CONFLICT (slug) DO NOTHING"
        ),
        {"slug": MODELS_MANAGE_SLUG, "d": desc, "a": admin_only},
    )
    bind.execute(
        sa.text(
            "INSERT INTO group_permissions (group_id, permission_slug) "
            "SELECT g.id, :slug FROM groups g WHERE g.name = 'Administrators' "
            "ON CONFLICT DO NOTHING"
        ),
        {"slug": MODELS_MANAGE_SLUG},
    )

    # ── Grants: catalog is runtime data — app role gets full DML ─────────────
    bind.execute(
        sa.text(
            "GRANT SELECT, INSERT, UPDATE, DELETE ON model_catalog TO kuloko_api"
        )
    )
    bind.execute(
        sa.text(
            "GRANT SELECT, INSERT, UPDATE, DELETE ON model_catalog_groups "
            "TO kuloko_api"
        )
    )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("REVOKE ALL ON model_catalog_groups FROM kuloko_api"))
    bind.execute(sa.text("REVOKE ALL ON model_catalog FROM kuloko_api"))
    bind.execute(
        sa.text("DELETE FROM group_permissions WHERE permission_slug = :slug"),
        {"slug": MODELS_MANAGE_SLUG},
    )
    bind.execute(
        sa.text("DELETE FROM permissions WHERE slug = :slug"),
        {"slug": MODELS_MANAGE_SLUG},
    )
    op.drop_table("model_catalog_groups")
    op.drop_index("ux_model_catalog_one_default", table_name="model_catalog")
    op.drop_constraint("ux_model_catalog_tag", "model_catalog", type_="unique")
    op.alter_column("model_catalog", "tag", nullable=True)
    op.drop_column("model_catalog", "updated_at")
    op.drop_column("model_catalog", "is_default")
    op.drop_column("model_catalog", "enabled")
    op.drop_column("model_catalog", "license")
    op.drop_column("model_catalog", "provenance")
    op.drop_column("model_catalog", "num_ctx")
    op.drop_column("model_catalog", "vram_mb")
