"""Restore the Ollama chat default after the llama.cpp catalog switch.

Revision ID: 0039
Revises: 0038
Create Date: 2026-11-24

0038, as first committed, made qwen3.8:27b-q4_K_M the default. That tag is
the llama.cpp GGUF, and MAIN-NEW serves models with Ollama. Put the previous
default back. The Qwen3.8 row is left in place and disabled so a picker
cannot select a model this branch does not pull.
"""

import sqlalchemy as sa
from alembic import op

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None

_LLAMA_TAG = "qwen3.8:27b-q4_K_M"
_OLLAMA_TAG = "qwen2.5:14b-instruct-q4_K_M"


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "UPDATE model_catalog SET enabled = false, is_default = false "
            "WHERE tag = :tag"
        ),
        {"tag": _LLAMA_TAG},
    )
    found = bind.execute(
        sa.text("SELECT 1 FROM model_catalog WHERE tag = :tag"),
        {"tag": _OLLAMA_TAG},
    ).first()
    if found is None:
        return
    # One partial unique index allows a single is_default=true row. Clear
    # whichever model holds it before promoting Qwen 2.5.
    bind.execute(sa.text("UPDATE model_catalog SET is_default = false WHERE is_default"))
    bind.execute(
        sa.text(
            "UPDATE model_catalog SET is_default = true, enabled = true "
            "WHERE tag = :tag"
        ),
        {"tag": _OLLAMA_TAG},
    )


def downgrade() -> None:
    bind = op.get_bind()
    found = bind.execute(
        sa.text("SELECT 1 FROM model_catalog WHERE tag = :tag"),
        {"tag": _LLAMA_TAG},
    ).first()
    if found is None:
        return
    bind.execute(sa.text("UPDATE model_catalog SET is_default = false WHERE is_default"))
    bind.execute(
        sa.text(
            "UPDATE model_catalog SET enabled = true, is_default = true "
            "WHERE tag = :tag"
        ),
        {"tag": _LLAMA_TAG},
    )
