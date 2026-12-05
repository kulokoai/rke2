"""Phase 1b — seed the retrieval re-ranker into model_catalog.

Revision ID: 0012
Revises: 0011
Create Date: 2026-07-16

The re-ranker rides the catalog like every other model (provenance, license,
measured VRAM, purpose) and its `enabled` flag is the runtime toggle the
retrieval path checks per query: an appliance under memory pressure disables
re-ranking in admin > Models without a deploy. vram_mb=0 is measured truth —
the model runs on CPU in the reranker sidecar (zero GPU residency; the
qwen+mistral+embed 21.5 GB serve pair is untouched).

Re-seeds from seeds.MODEL_CATALOG idempotently (ON CONFLICT DO NOTHING), the
0007 idiom: fresh installs converge via the full 0006/0007 seed list, and
this upgraded install gains only the new row.
"""

import sqlalchemy as sa
from alembic import op

from kuloko_api.seeds import MODEL_CATALOG

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

_RERANKER_TAG = "Xenova/ms-marco-MiniLM-L-12-v2"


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
        {"t": _RERANKER_TAG},
    )
