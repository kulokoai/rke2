"""WP2a — prompt library: prompts + immutable prompt_versions.

Revision ID: 0011
Revises: 0010
Create Date: 2026-07-12

Phase 2 P1 (LOCKED, revised by Mub 2026-07-12): every prompt carries an
ENFORCED classification (NOT NULL FK to the ladder) composed with a
personal/org/system scope. Default = author's ceiling; below-ceiling
requires classification.downgrade; above-ceiling never. Visibility =
scope AND rank <= caller's clearance, decided by ONE server-side
predicate (routers/prompts.py) — the future compartment insertion point.

P2: versions are immutable append-only rows; every save appends. No
branching. The five prompt.* slugs have been seeded since 0001 — this
migration adds NO slugs; activation is enforcement code.

The app role gets full DML on both tables (prompts are ordinary
admin-curated/user-owned data like the model catalog, not an append-only
record like audit_log).
"""

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE prompts (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name TEXT NOT NULL,
            description TEXT,
            body TEXT NOT NULL,
            scope TEXT NOT NULL CHECK (scope IN ('personal', 'org', 'system')),
            owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
            classification_id UUID NOT NULL REFERENCES classifications(id),
            category TEXT,
            tags TEXT[] NOT NULL DEFAULT '{}',
            pack_label TEXT,
            variables JSONB NOT NULL DEFAULT '[]',
            used_count INTEGER NOT NULL DEFAULT 0,
            last_used_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT personal_prompts_have_owner
                CHECK (scope <> 'personal' OR owner_user_id IS NOT NULL)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE prompt_versions (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            prompt_id UUID NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
            version_no INTEGER NOT NULL,
            body TEXT NOT NULL,
            variables JSONB NOT NULL DEFAULT '[]',
            saved_by UUID REFERENCES users(id) ON DELETE SET NULL,
            saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (prompt_id, version_no)
        )
        """
    )
    op.execute("CREATE INDEX prompts_scope_idx ON prompts (scope)")
    op.execute("CREATE INDEX prompts_owner_idx ON prompts (owner_user_id)")
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON prompts TO kuloko_api"
    )
    op.execute(
        "GRANT SELECT, INSERT, DELETE ON prompt_versions TO kuloko_api"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS prompt_versions")
    op.execute("DROP TABLE IF EXISTS prompts")
