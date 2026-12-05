"""WP-AC4b — label wording and a role's default labels (additive).

Revision ID: 0033
Revises: 0032
Create Date: 2026-11-04

docs/WP-AC4_Labels_Kickoff.md §4 steps 12-13 (AC0 §7.1, Q-9):

- The two reused compartment slugs keep their names (Q-9: reuse avoids churn
  in the Part 11 drift pin) and get label wording. Guarded on the OLD text, the
  0020 idiom: a box whose wording was already changed is left alone.
- role_upload_profiles (group_id PK, default_label_ids uuid[]): a role's
  default labels, pre-filled on the upload picker. Decision 1 keeps document
  types and extra fields for AC5. kuloko_api: SELECT, INSERT, UPDATE, DELETE
  (a profile is configuration, not a record; clearing it is allowed).
- Idempotent (the 0021-0032 pattern).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None

_PERMISSION_TEXT = [
    ("compartments.manage",
     "Create, relabel, and deactivate compartments; grant compartment "
     "membership via groups (audited)",
     "Create, rename and deactivate labels (open or need-to-know); grant labels "
     "to roles (audited)"),
    ("documents.compartment",
     "Assign or remove a document's compartment tag (audited; separate from "
     "classification and governance editors)",
     "Assign or remove a document's labels (audited; separate from "
     "classification and governance editors)"),
]


def _has_table(name: str) -> bool:
    return op.get_bind().execute(
        sa.text("SELECT 1 FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_name = :n"),
        {"n": name},
    ).first() is not None


def upgrade() -> None:
    bind = op.get_bind()
    for slug, old, new in _PERMISSION_TEXT:
        bind.execute(
            sa.text("UPDATE permissions SET description = :new "
                    "WHERE slug = :slug AND description = :old"),
            {"slug": slug, "old": old, "new": new},
        )
    if not _has_table("role_upload_profiles"):
        op.create_table(
            "role_upload_profiles",
            sa.Column("group_id", UUID(as_uuid=True),
                      sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("default_label_ids", sa.ARRAY(UUID(as_uuid=True)), nullable=False,
                      server_default=sa.text("'{}'")),
            sa.Column("updated_by", UUID(as_uuid=True),
                      sa.ForeignKey("users.id", ondelete="SET NULL")),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                      server_default=sa.text("now()")),
        )
    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON role_upload_profiles TO kuloko_api"))


def downgrade() -> None:
    bind = op.get_bind()
    if _has_table("role_upload_profiles"):
        op.drop_table("role_upload_profiles")
    for slug, old, new in _PERMISSION_TEXT:
        bind.execute(
            sa.text("UPDATE permissions SET description = :old "
                    "WHERE slug = :slug AND description = :new"),
            {"slug": slug, "old": old, "new": new},
        )
