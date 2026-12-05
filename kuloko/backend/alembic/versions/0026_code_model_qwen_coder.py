"""Replace the code-chat catalog model with Qwen 2.5 Coder 14B Q5_K_M.

Revision ID: 0026
Revises: 0025
Create Date: 2026-10-27

The deployment code model is qwen2.5-coder:14b-instruct-q5_K_M. The
DeepSeek row stays in the catalog so existing references still resolve,
and it is turned off so the picker no longer offers it.

num_ctx is 4096, the appliance operating point. The model's advertised
32k window is not the runtime context. vram_mb is left unset: it has
not been read from `ollama ps` at this context. ctx_char_budget reuses
the measured Qwen 2.5 figure from migration 0009.
"""

import sqlalchemy as sa
from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None

_NEW = "qwen2.5-coder:14b-instruct-q5_K_M"
_OLD = "deepseek-coder-v2:16b-lite-instruct-q4_K_M"


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "INSERT INTO model_catalog "
            "(name, tag, purpose, vram_mb, num_ctx, ctx_char_budget, "
            " provenance, license, enabled, is_default) "
            "VALUES (:name, :tag, 'code', NULL, 4096, 8000, "
            "        'Alibaba Cloud (PRC)', 'Apache-2.0', true, false) "
            "ON CONFLICT (name) DO NOTHING"
        ),
        {"name": "Qwen 2.5 Coder 14B", "tag": _NEW},
    )
    bind.execute(
        sa.text(
            "UPDATE model_catalog SET ctx_char_budget = 8000, num_ctx = 4096, "
            "enabled = true WHERE tag = :t"
        ),
        {"t": _NEW},
    )
    bind.execute(
        sa.text("UPDATE model_catalog SET enabled = false WHERE tag = :t"),
        {"t": _OLD},
    )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text("UPDATE model_catalog SET enabled = true WHERE tag = :t"),
        {"t": _OLD},
    )
    bind.execute(
        sa.text("DELETE FROM model_catalog WHERE tag = :t"),
        {"t": _NEW},
    )
