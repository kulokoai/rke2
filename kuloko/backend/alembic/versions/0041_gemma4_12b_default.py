"""Make Gemma 4 12B QAT Q4_0 the chat default (12 GB single-node).

Revision ID: 0041
Revises: 0040
Create Date: 2026-12-06

Pulls Google's Q4_0 GGUF via Ollama's Hugging Face registry tag
hf.co/google/gemma-4-12B-it-qat-q4_0-gguf:Q4_0 (~6.98 GB). Context 32768.
Does not add the assistant/MTP speculative-decoding add-on.

Disables the previous 14B chat/code defaults so the picker cannot select
models that do not fit a 12 GB card beside Gemma.
"""

import sqlalchemy as sa
from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None

_TAG = "hf.co/google/gemma-4-12B-it-qat-q4_0-gguf:Q4_0"
_PREVIOUS = "qwen2.5:14b-instruct-q4_K_M"
_DISABLE = (
    "qwen2.5:14b-instruct-q4_K_M",
    "mistral:7b-instruct-v0.3-q4_K_M",
    "qwen2.5-coder:14b-instruct-q5_K_M",
)


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("UPDATE model_catalog SET is_default = false WHERE is_default"))
    for tag in _DISABLE:
        bind.execute(
            sa.text(
                "UPDATE model_catalog SET enabled = false, is_default = false "
                "WHERE tag = :tag"
            ),
            {"tag": tag},
        )
    found = bind.execute(
        sa.text("SELECT 1 FROM model_catalog WHERE tag = :tag"),
        {"tag": _TAG},
    ).first()
    if found is None:
        bind.execute(
            sa.text(
                "INSERT INTO model_catalog "
                "(name, tag, purpose, vram_mb, num_ctx, ctx_char_budget, "
                " provenance, license, enabled, is_default) "
                "VALUES (:name, :tag, :purpose, :vram_mb, :num_ctx, "
                "        :ctx_char_budget, :provenance, :license, true, true)"
            ),
            {
                "name": "Gemma 4 12B IT QAT Q4_0",
                "tag": _TAG,
                "purpose": "chat",
                "vram_mb": None,
                "num_ctx": 32768,
                "ctx_char_budget": 32000,
                "provenance": "Google",
                "license": "Apache-2.0",
            },
        )
    else:
        bind.execute(
            sa.text(
                "UPDATE model_catalog SET enabled = true, is_default = true, "
                "num_ctx = 32768, ctx_char_budget = 32000 "
                "WHERE tag = :tag"
            ),
            {"tag": _TAG},
        )


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("UPDATE model_catalog SET is_default = false WHERE is_default"))
    bind.execute(sa.text("DELETE FROM model_catalog WHERE tag = :tag"), {"tag": _TAG})
    found = bind.execute(
        sa.text("SELECT 1 FROM model_catalog WHERE tag = :tag"),
        {"tag": _PREVIOUS},
    ).first()
    if found is None:
        return
    bind.execute(
        sa.text(
            "UPDATE model_catalog SET enabled = true, is_default = true "
            "WHERE tag = :tag"
        ),
        {"tag": _PREVIOUS},
    )
