"""Per-connection Ask context notes for NL→SQL.

Revision ID: 0031
Revises: 0030
Create Date: 2026-11-05

Admins edit free-text domain glossary / join hints on
structured_connections.ask_notes; Ask prepends them to the schema prompt.
"""

import sqlalchemy as sa
from alembic import op

revision = "0031"
down_revision = "0030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "structured_connections",
        sa.Column(
            "ask_notes",
            sa.Text,
            nullable=False,
            server_default=sa.text("''"),
        ),
    )


def downgrade() -> None:
    op.drop_column("structured_connections", "ask_notes")
