"""WP-AC5a — restricted cases (additive).

Revision ID: 0034
Revises: 0033
Create Date: 2026-11-04

docs/WP-AC5_RestrictedCases_Kickoff.md §3, §4 step 1 (AC0 design §3.3; Q-5, Q-7, Q-12, Q-15,
Q-18, Q-20, Q-23):

- case_types: company-defined (name, restricted or folder, review period, active).
  case_type_roles: which roles may create cases of a type (they also need cases.create).
- cases: one table for restricted cases and (AC7) folders. `restricted` is copied from the type at
  creation and is IMMUTABLE: the app role gets UPDATE on the mutable columns only (the 0004 rank
  idiom). `handle` is random and unique (never sequential).
- case_members: soft removal only; the rows ARE the history of who could see the case when. A
  partial unique index keeps one active membership per user.
- case_subjects: member-only list of people who must never become members (write-time guard).
- case_documents: native / copy / moved, with the source identity and sha256 for copies.
- notices: server notices for the existing bell.
- audit_log.scope_case_ids: rows touching a case carry it; the app role stays INSERT/SELECT.
- Slugs: cases.create (seeded to Administrators) and cases.custodian (NOT seeded to
  Administrators — Q-5 breaks the "Administrators holds every slug" convention on purpose).
- Idempotent (the 0021-0033 pattern).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None

_SLUGS = [
    ("cases.create",
     "Create restricted cases of the types your role may create; the creator becomes the owner",
     False, True),
    ("cases.custodian",
     "See every restricted case's handle, owner, members and state; grants no reading of case "
     "documents (separation of duties)",
     False, False),
]


def _has_table(name: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT 1 FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_name = :n"),
        {"n": name},
    ).first() is not None


def _has_column(table: str, column: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :t AND column_name = :c"),
        {"t": table, "c": column},
    ).first() is not None


def _uid(name: str, **kw):
    return sa.Column(name, UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), **kw)


def _now(name: str):
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False,
                     server_default=sa.text("now()"))


def upgrade() -> None:
    bind = op.get_bind()
    gen = sa.text("gen_random_uuid()")

    if not _has_table("case_types"):
        op.create_table(
            "case_types",
            sa.Column("id", UUID(as_uuid=True), primary_key=True, server_default=gen),
            sa.Column("name", sa.Text, nullable=False, unique=True),
            sa.Column("restricted", sa.Boolean, nullable=False),
            sa.Column("review_interval_days", sa.Integer),
            sa.Column("active", sa.Boolean, nullable=False, server_default=sa.text("true")),
            _uid("created_by"), _now("created_at"),
        )
    if not _has_table("case_type_roles"):
        op.create_table(
            "case_type_roles",
            sa.Column("case_type_id", UUID(as_uuid=True),
                      sa.ForeignKey("case_types.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("group_id", UUID(as_uuid=True),
                      sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True),
        )
    if not _has_table("cases"):
        op.create_table(
            "cases",
            sa.Column("id", UUID(as_uuid=True), primary_key=True, server_default=gen),
            sa.Column("case_type_id", UUID(as_uuid=True),
                      sa.ForeignKey("case_types.id", ondelete="RESTRICT"), nullable=False),
            sa.Column("handle", sa.Text, nullable=False, unique=True),
            sa.Column("name", sa.Text, nullable=False),
            sa.Column("restricted", sa.Boolean, nullable=False),
            sa.Column("state", sa.Text, nullable=False, server_default=sa.text("'open'")),
            _uid("owner_user_id"), _uid("deputy_user_id"),
            _uid("created_by"), _now("created_at"),
            sa.CheckConstraint("state IN ('open', 'closed', 'archived', 'retired')",
                               name="ck_cases_state"),
        )
    if not _has_table("case_members"):
        op.create_table(
            "case_members",
            sa.Column("id", UUID(as_uuid=True), primary_key=True, server_default=gen),
            sa.Column("case_id", UUID(as_uuid=True),
                      sa.ForeignKey("cases.id", ondelete="RESTRICT"), nullable=False),
            sa.Column("user_id", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
            _uid("added_by"), _now("added_at"),
            sa.Column("added_reason", sa.Text),
            sa.Column("emergency", sa.Boolean, nullable=False, server_default=sa.text("false")),
            sa.Column("removed_at", sa.DateTime(timezone=True)),
            _uid("removed_by"),
        )
        bind.execute(sa.text(
            "CREATE UNIQUE INDEX ux_case_members_active ON case_members (case_id, user_id) "
            "WHERE removed_at IS NULL"))
    if not _has_table("case_subjects"):
        op.create_table(
            "case_subjects",
            sa.Column("id", UUID(as_uuid=True), primary_key=True, server_default=gen),
            sa.Column("case_id", UUID(as_uuid=True),
                      sa.ForeignKey("cases.id", ondelete="RESTRICT"), nullable=False),
            sa.Column("user_id", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
            _uid("added_by"), _now("added_at"),
            sa.Column("removed_at", sa.DateTime(timezone=True)),
            _uid("removed_by"),
        )
        bind.execute(sa.text(
            "CREATE UNIQUE INDEX ux_case_subjects_active ON case_subjects (case_id, user_id) "
            "WHERE removed_at IS NULL"))
    if not _has_table("case_documents"):
        op.create_table(
            "case_documents",
            sa.Column("id", UUID(as_uuid=True), primary_key=True, server_default=gen),
            sa.Column("case_id", UUID(as_uuid=True),
                      sa.ForeignKey("cases.id", ondelete="RESTRICT"), nullable=False),
            sa.Column("document_name", sa.Text, nullable=False),
            sa.Column("mode", sa.Text, nullable=False),
            sa.Column("source_document_name", sa.Text),
            sa.Column("source_sha256", sa.Text),
            _uid("assigned_by"), _now("assigned_at"),
            sa.Column("removed_at", sa.DateTime(timezone=True)),
            _uid("removed_by"),
            sa.CheckConstraint("mode IN ('native', 'copy', 'moved')", name="ck_case_documents_mode"),
        )
        op.create_index("ix_case_documents_document", "case_documents", ["document_name"])
        bind.execute(sa.text(
            "CREATE UNIQUE INDEX ux_case_documents_active ON case_documents (case_id, document_name) "
            "WHERE removed_at IS NULL"))
    if not _has_table("notices"):
        op.create_table(
            "notices",
            sa.Column("id", UUID(as_uuid=True), primary_key=True, server_default=gen),
            sa.Column("recipient_user_id", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("kind", sa.Text, nullable=False),
            sa.Column("case_id", UUID(as_uuid=True), sa.ForeignKey("cases.id", ondelete="SET NULL")),
            sa.Column("body", JSONB, nullable=False, server_default=sa.text("'{}'")),
            _now("created_at"),
            sa.Column("read_at", sa.DateTime(timezone=True)),
        )
        op.create_index("ix_notices_recipient", "notices", ["recipient_user_id", "read_at"])
    if not _has_column("audit_log", "scope_case_ids"):
        op.add_column("audit_log", sa.Column("scope_case_ids", sa.ARRAY(UUID(as_uuid=True))))

    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON case_types, case_type_roles TO kuloko_api"))
    bind.execute(sa.text("GRANT SELECT, INSERT ON cases TO kuloko_api"))
    # `restricted` (and handle, type) are immutable after insert.
    bind.execute(sa.text(
        "GRANT UPDATE (name, state, owner_user_id, deputy_user_id) ON cases TO kuloko_api"))
    bind.execute(sa.text("GRANT SELECT, INSERT ON case_members, case_subjects, case_documents "
                         "TO kuloko_api"))
    for t in ("case_members", "case_subjects", "case_documents"):
        bind.execute(sa.text(f"GRANT UPDATE (removed_at, removed_by) ON {t} TO kuloko_api"))
    bind.execute(sa.text("GRANT UPDATE (emergency) ON case_members TO kuloko_api"))
    bind.execute(sa.text("GRANT SELECT, INSERT ON notices TO kuloko_api"))
    bind.execute(sa.text("GRANT UPDATE (read_at) ON notices TO kuloko_api"))

    for slug, desc, admin_only, to_admins in _SLUGS:
        bind.execute(sa.text(
            "INSERT INTO permissions (slug, description, admin_only) "
            "VALUES (:s, :d, :a) ON CONFLICT (slug) DO NOTHING"),
            {"s": slug, "d": desc, "a": admin_only})
        if to_admins:
            bind.execute(sa.text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT g.id, :s FROM groups g WHERE g.name = 'Administrators' "
                "ON CONFLICT DO NOTHING"), {"s": slug})
        else:
            # Q-5: on a fresh install 0001 grants every seeds.py slug to
            # Administrators; the custodian slug is taken back here.
            bind.execute(sa.text(
                "DELETE FROM group_permissions WHERE permission_slug = :s AND group_id IN "
                "(SELECT id FROM groups WHERE name = 'Administrators')"), {"s": slug})


def downgrade() -> None:
    bind = op.get_bind()
    for slug, *_ in _SLUGS:
        bind.execute(sa.text("DELETE FROM group_permissions WHERE permission_slug = :s"), {"s": slug})
        bind.execute(sa.text("DELETE FROM permissions WHERE slug = :s"), {"s": slug})
    if _has_column("audit_log", "scope_case_ids"):
        op.drop_column("audit_log", "scope_case_ids")
    for t in ("notices", "case_documents", "case_subjects", "case_members", "cases",
              "case_type_roles", "case_types"):
        if _has_table(t):
            op.drop_table(t)
