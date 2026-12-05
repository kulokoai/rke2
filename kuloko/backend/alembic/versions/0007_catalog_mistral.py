"""WP1a-4b — seed the Mistral 7B pairing candidate into model_catalog.

Revision ID: 0007
Revises: 0006
Create Date: 2026-07-07

WP1a-4a measured that the two installed 13-17 GB models cannot co-reside on
the Starter tier's 24 GB, so D4's two-model concurrency story needs the 14B
paired with an ~8B. mistral:7b-instruct-v0.3-q4_K_M is that candidate:
7.8 GB at ctx 4096, co-resident with qwen2.5:14b + the embed model at
21.5 GB total (all 100% GPU, measured 2026-07-07 — docs/gpu-concurrency.md),
Apache-2.0, Mistral AI (France) provenance.

Re-seeds from seeds.MODEL_CATALOG idempotently (ON CONFLICT DO NOTHING), so
fresh installs (0006 already seeds the full list) and this upgraded install
converge on the same catalog.
"""

import sqlalchemy as sa
from alembic import op

from kuloko_api.seeds import MODEL_CATALOG

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

_MISTRAL_TAG = "mistral:7b-instruct-v0.3-q4_K_M"


def upgrade() -> None:
    op.get_bind().execute(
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


def downgrade() -> None:
    op.get_bind().execute(
        sa.text("DELETE FROM model_catalog WHERE tag = :t"),
        {"t": _MISTRAL_TAG},
    )
