"""Compartments phase / WP-C0 — data model & slugs (additive, no behavior change).

Revision ID: 0016
Revises: 0015
Create Date: 2026-07-23

docs/Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md (D1-D8) +
docs/WP-C0_Compartments_Kickoff.md:

- compartments: first-class need-to-know containers (client/case/file),
  non-hierarchical, orthogonal to clearance (D1). key is the stable machine
  identity; label is the relabelable display (police vertical: "File").
  Deactivate, never delete (WP-C3): active=false. The first-class id is the
  stable FK target a future compartment_links table references (locked-FUTURE
  requirement; zero extra build now). NO 'sealed' column — deliberately
  deferred per the open design note: a later clean ALTER adds it; speculative
  columns are banned.
- group_compartments: membership granted via GROUPS (D5), mirroring
  clearance-via-groups — one membership mechanism, less admin surface.
  compartment_id ON DELETE CASCADE: removing a compartment that tags nothing
  should clean up stray grants.
- document_compartments: keyed on document_name like document_governance so
  LEGACY rag-docs documents are taggable; document_name as PRIMARY KEY
  enforces ONE compartment per document (D3) at the schema level — if linking
  arrives later it is a separate table, never a relaxation of this one.
  ON DELETE RESTRICT to compartments: a compartment that still tags documents
  cannot be hard-deleted (deactivate instead) — intended, do not CASCADE.
- created_by / granted_by / tagged_by reference users(id) ON DELETE SET NULL
  (nullable) — the repo's user-FK idiom (0003 audit-actor lesson; 0013
  updated_by; 0015 created_by), adapting the brief's reference DDL to the
  house FK style per its own §2 "consistency over preference" guardrail:
  deleting an account (e.g. suite teardown of zz-smoke users) must never be
  blocked by, nor rewrite, the records it once touched.
- Slugs compartments.manage + documents.compartment come from kuloko_api.seeds
  (the single source of truth; fresh installs get them via 0001's seed loop)
  and are inserted here idempotently for upgraded boxes (0013 idiom), granted
  to Administrators ONLY (D6). No endpoint or UI is wired to them in this WP;
  enforcement lands WP-C1+ — the Part 11 drift pin allows seeded-but-
  unreferenced (the wireframe-stub pattern agent.* followed since 0001).
- NO code reads these tables yet: the package is provably inert — the full
  suite and the retrieval eval must come out identical to baseline.
- Compartment rows are admin-curated RUNTIME data: kuloko_api gets full DML
  (document_governance idiom).
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

from kuloko_api.seeds import PERMISSIONS

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

_SLUGS = ("compartments.manage", "documents.compartment")


def upgrade() -> None:
    bind = op.get_bind()

    op.create_table(
        "compartments",
        sa.Column("id", UUID(as_uuid=True), primary_key=True,
                  server_default=sa.text("gen_random_uuid()")),
        sa.Column("key", sa.Text, nullable=False, unique=True),
        sa.Column("label", sa.Text, nullable=False),
        sa.Column("active", sa.Boolean, nullable=False,
                  server_default=sa.text("true")),
        sa.Column("created_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )

    op.create_table(
        "group_compartments",
        sa.Column("group_id", UUID(as_uuid=True),
                  sa.ForeignKey("groups.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("compartment_id", UUID(as_uuid=True),
                  sa.ForeignKey("compartments.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("granted_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("granted_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )

    op.create_table(
        "document_compartments",
        sa.Column("document_name", sa.Text, primary_key=True),
        sa.Column("compartment_id", UUID(as_uuid=True),
                  sa.ForeignKey("compartments.id", ondelete="RESTRICT"),
                  nullable=False),
        sa.Column("tagged_by", UUID(as_uuid=True),
                  sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("tagged_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )
    # WP-C1's coverage check reads by document_name (the PK) and by the user's
    # compartment set; the RESTRICT probe and WP-C3's docs-per-compartment
    # views read by compartment_id — indexed from day one (0013 idiom: trivial,
    # avoids a later hunt). Postgres does not auto-index FK columns.
    op.create_index("ix_document_compartments_compartment",
                    "document_compartments", ["compartment_id"])
    op.create_index("ix_group_compartments_compartment",
                    "group_compartments", ["compartment_id"])

    bind.execute(sa.text(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON compartments, "
        "group_compartments, document_compartments TO kuloko_api"
    ))

    # ── Slug seed (0013 idiom: idempotent, descriptions from seeds.py) ──────
    for slug in _SLUGS:
        desc, admin_only = next((d, a) for s, d, a in PERMISSIONS if s == slug)
        bind.execute(
            sa.text(
                "INSERT INTO permissions (slug, description, admin_only) "
                "VALUES (:slug, :d, :a) ON CONFLICT (slug) DO NOTHING"
            ),
            {"slug": slug, "d": desc, "a": admin_only},
        )
        bind.execute(
            sa.text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT g.id, :slug FROM groups g "
                "WHERE g.name = 'Administrators' "
                "ON CONFLICT DO NOTHING"
            ),
            {"slug": slug},
        )


def downgrade() -> None:
    bind = op.get_bind()
    for slug in _SLUGS:
        bind.execute(
            sa.text("DELETE FROM group_permissions WHERE permission_slug = :slug"),
            {"slug": slug},
        )
        bind.execute(
            sa.text("DELETE FROM permissions WHERE slug = :slug"),
            {"slug": slug},
        )
    op.drop_table("document_compartments")
    op.drop_table("group_compartments")
    op.drop_table("compartments")
