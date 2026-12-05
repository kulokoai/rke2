"""WP6 — UI persistence moves off SQLite into the control-plane Postgres,
keyed to the authenticated user.

Revision ID: 0002
Revises: 0001
Create Date: 2026-07-06

Tables:
  conversations / conversation_messages — saved chat history per user
  user_preferences                      — small per-user settings blob
  ingestion_events                      — pipeline status callbacks (Node-RED
                                          -> rag-ui -> kuloko-api relay), for
                                          the documents/ingestion screen

Grants follow the WP2 model: owned by kuloko_admin, kuloko_api gets what it
needs. ingestion_events is machine-generated history: INSERT/SELECT only,
like audit_log.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "conversations",
        sa.Column("id", UUID(as_uuid=True), primary_key=True,
                  server_default=sa.text("gen_random_uuid()")),
        sa.Column("user_id", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.Text, nullable=False, server_default=sa.text("'New conversation'")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )
    op.create_index("ix_conversations_user_id", "conversations", ["user_id"])

    op.create_table(
        "conversation_messages",
        sa.Column("id", sa.BigInteger, sa.Identity(), primary_key=True),
        sa.Column("conversation_id", UUID(as_uuid=True),
                  sa.ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("role", sa.Text, nullable=False),  # user | assistant
        sa.Column("content", sa.Text, nullable=False),
        # Opaque client sidecar (sources, images, model, output format) —
        # the chat shell round-trips it so source pills survive reloads.
        sa.Column("metadata", JSONB),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )
    op.create_index("ix_conversation_messages_conversation_id",
                    "conversation_messages", ["conversation_id"])

    op.create_table(
        "user_preferences",
        sa.Column("user_id", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("prefs", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )

    op.create_table(
        "ingestion_events",
        sa.Column("id", sa.BigInteger, sa.Identity(), primary_key=True),
        sa.Column("ts", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("document_id", sa.Text),
        sa.Column("display_name", sa.Text),
        sa.Column("stage", sa.Text, nullable=False),
        sa.Column("attempt_number", sa.Integer),
        sa.Column("chunk_count", sa.Integer),
        sa.Column("detail", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
    )
    op.create_index("ix_ingestion_events_display_name", "ingestion_events", ["display_name"])
    op.create_index("ix_ingestion_events_ts", "ingestion_events", ["ts"])

    bind = op.get_bind()
    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON "
        "conversations, conversation_messages, user_preferences TO kuloko_api"
    ))
    bind.execute(sa.text("GRANT SELECT, INSERT ON ingestion_events TO kuloko_api"))
    bind.execute(sa.text("GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO kuloko_api"))


def downgrade() -> None:
    for t in ("ingestion_events", "user_preferences", "conversation_messages", "conversations"):
        op.drop_table(t)
