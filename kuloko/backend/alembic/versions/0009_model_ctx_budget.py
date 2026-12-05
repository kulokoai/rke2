"""Per-model context character budget (the Mistral grounded-answer fix).

Revision ID: 0009
Revises: 0008
Create Date: 2026-07-08

Two-model testing showed the retrieval handoff was sized for one model:
the same ~8,600-char prompt is ~3,263 tokens for qwen (3.05 chars/token on
this corpus) but ~3,817 for mistral (~2.25–2.7 — SentencePiece is denser on
structured text), which parks the 7B against its 4,096 window where recall
degrades and past which Ollama truncates silently (prompt_eval_count pins
at num_ctx-1; both models then fail).

ctx_char_budget is the measured/curated per-model cap on retrieval context
characters — same catalog philosophy as vram_mb: a measured figure beside
the num_ctx it holds at, never a guess. Seeds (measured 2026-07-08 on the
statute/invoice corpus): qwen 8000 (today's proven working point), mistral
6000 (~3,100 prompt tokens — comfortable recall margin in adversarial
distractor content), deepseek 8000 (unchanged behaviour).
"""

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

_SEED = {
    "qwen2.5:14b-instruct-q4_K_M": 8000,
    "deepseek-coder-v2:16b-lite-instruct-q4_K_M": 8000,
    "mistral:7b-instruct-v0.3-q4_K_M": 6000,
}


def upgrade() -> None:
    op.add_column("model_catalog", sa.Column("ctx_char_budget", sa.Integer))
    bind = op.get_bind()
    for tag, budget in _SEED.items():
        bind.execute(
            sa.text(
                "UPDATE model_catalog SET ctx_char_budget = :b WHERE tag = :t"
            ),
            {"b": budget, "t": tag},
        )


def downgrade() -> None:
    op.drop_column("model_catalog", "ctx_char_budget")
