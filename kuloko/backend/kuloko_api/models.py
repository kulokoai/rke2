"""SQLAlchemy 2.0 declarative models, mirroring migration 0001.

The migration is the authoritative DDL (handwritten, reviewed); these models
must be kept in sync with it. Tables are OWNED by kuloko_admin (migrations run
as admin); the app connects as kuloko_api, which holds only granted privileges
— in particular INSERT/SELECT and no UPDATE/DELETE on audit_log (append-only).
"""

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Identity,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    username: Mapped[str] = mapped_column(Text, unique=True)
    display_name: Mapped[str | None] = mapped_column(Text)
    email: Mapped[str | None] = mapped_column(Text)
    password_hash: Mapped[str] = mapped_column(Text)  # argon2id (WP3)
    totp_secret: Mapped[str | None] = mapped_column(Text)  # encrypted at rest (WP3)
    totp_enabled: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    must_change_password: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Group(Base):
    __tablename__ = "groups"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    name: Mapped[str] = mapped_column(Text, unique=True)
    description: Mapped[str | None] = mapped_column(Text)
    is_system: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))


class GroupMember(Base):
    __tablename__ = "group_members"

    group_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )


class Permission(Base):
    __tablename__ = "permissions"

    slug: Mapped[str] = mapped_column(Text, primary_key=True)
    description: Mapped[str] = mapped_column(Text)
    admin_only: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))


class GroupPermission(Base):
    __tablename__ = "group_permissions"

    group_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True
    )
    permission_slug: Mapped[str] = mapped_column(
        ForeignKey("permissions.slug", ondelete="RESTRICT"), primary_key=True
    )


class AuditLog(Base):
    """Append-only. kuloko_api has INSERT/SELECT only — enforced by grants in
    migration 0001, not by application discipline."""

    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    ts: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()"), index=True
    )
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id"), index=True  # nullable: anonymous / failed logins
    )
    action: Mapped[str] = mapped_column(Text, index=True)
    target_type: Mapped[str | None] = mapped_column(Text)
    target_id: Mapped[str | None] = mapped_column(Text)
    ip: Mapped[str | None] = mapped_column(Text)
    user_agent: Mapped[str | None] = mapped_column(Text)
    detail: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    success: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))


# ── Phase 1 forward-compat stubs (empty tables, no logic in Phase 0) ─────────


class Classification(Base):
    """One rung of the fixed-depth sensitivity ladder (WP1a-0, Decision 1).
    `rank` is immutable ladder position (higher = more sensitive) — the app
    role's UPDATE grant covers display_label/description only, and it holds
    no INSERT/DELETE, so relabelling is runtime config while re-ranking or
    resizing the ladder is an install-time migration."""

    __tablename__ = "classifications"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    code: Mapped[str] = mapped_column(Text, unique=True)
    rank: Mapped[int] = mapped_column(unique=True)
    display_label: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    # WP1a-1: write-target collection for new ingest at this level, plus
    # read-side legacy collections (rag-docs -> Unclassified, leave-and-map).
    # Install-time config like rank — no app UPDATE grant.
    collection_name: Mapped[str] = mapped_column(Text, unique=True)
    legacy_collections: Mapped[list[str]] = mapped_column(
        ARRAY(Text), server_default=text("'{}'::text[]")
    )


class GroupClassification(Base):
    """A group's clearance ceiling — at most one per group (PK group_id).
    Effective user clearance = max rank across their groups (rbac.py)."""

    __tablename__ = "group_classifications"

    group_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True
    )
    classification_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("classifications.id", ondelete="CASCADE")
    )


class DocumentClassification(Base):
    """Document → classification mapping, keyed by the basename that is the
    document's identity across the rag-files volume, the download route,
    ingestion_events, and the Qdrant payload. Read by retrieval fan-out
    (WP1a-2) and download gating (WP1a-3)."""

    __tablename__ = "document_classifications"

    document_name: Mapped[str] = mapped_column(Text, primary_key=True)
    classification_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("classifications.id", ondelete="RESTRICT"), index=True
    )
    classified_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )


class DataSource(Base):
    __tablename__ = "data_sources"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    name: Mapped[str] = mapped_column(Text, unique=True)
    kind: Mapped[str | None] = mapped_column(Text)  # upload / sharepoint / ...
    config: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )


class Conversation(Base):
    __tablename__ = "conversations"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(Text, server_default=text("'New conversation'"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )


class ConversationMessage(Base):
    __tablename__ = "conversation_messages"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    role: Mapped[str] = mapped_column(Text)
    content: Mapped[str] = mapped_column(Text)
    metadata_json: Mapped[dict | None] = mapped_column("metadata", JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )


class UserPreference(Base):
    __tablename__ = "user_preferences"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    prefs: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )


class IngestionEvent(Base):
    __tablename__ = "ingestion_events"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    ts: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()"), index=True
    )
    document_id: Mapped[str | None] = mapped_column(Text)
    display_name: Mapped[str | None] = mapped_column(Text, index=True)
    stage: Mapped[str] = mapped_column(Text)
    attempt_number: Mapped[int | None] = mapped_column()
    chunk_count: Mapped[int | None] = mapped_column()
    detail: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))


class ModelCatalogEntry(Base):
    __tablename__ = "model_catalog"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    name: Mapped[str] = mapped_column(Text, unique=True)
    tag: Mapped[str | None] = mapped_column(Text)  # exact Ollama tag
    purpose: Mapped[str | None] = mapped_column(Text)  # chat / code / embed
