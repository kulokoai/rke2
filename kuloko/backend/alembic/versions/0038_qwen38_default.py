"""Keep the chat-catalog revision id that briefly selected Qwen3.8.

Revision ID: 0038
Revises: 0037
Create Date: 2026-11-17

This revision was applied on MAIN-NEW by the llama.cpp cutover, which does
not belong on this branch. The upgrade is a no-op so a database that has
not reached 0038 stays on the Ollama default. A database that already ran
the original body is put back by 0039.
"""

import sqlalchemy as sa
from alembic import op

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None

_TAG = "qwen3.8:27b-q4_K_M"
_PREVIOUS = "qwen2.5:14b-instruct-q4_K_M"


def upgrade() -> None:
    # Intentionally empty. See the module docstring and revision 0039.
    return None


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text("UPDATE model_catalog SET is_default = false WHERE tag = :tag"),
        {"tag": _TAG},
    )
    bind.execute(sa.text("DELETE FROM model_catalog WHERE tag = :tag"), {"tag": _TAG})
    bind.execute(
        sa.text("UPDATE model_catalog SET is_default = true WHERE tag = :tag"),
        {"tag": _PREVIOUS},
    )
