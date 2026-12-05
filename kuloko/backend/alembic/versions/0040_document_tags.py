"""document_tags — governance tags and access labels in one view.

Revision ID: 0040
Revises: 0039
Create Date: 2026-12-01

One row per tag on a document. tag_kind is 'governance'
(document_governance.tags) or 'label' (compartments.key via
document_labels). document_name is the appliance file name, the same
string Qdrant stores as payload source. Selecting names from this view
is how a tag filter feeds a purge of both stores.

Applied by auto/deploy.sh: it builds kuloko-api, then kuloko_deploy_data
runs alembic upgrade head. Not a manual psql step.
"""

import sqlalchemy as sa
from alembic import op

revision = "0040"
down_revision = "0039"
branch_labels = None
depends_on = None

_VIEW = "document_tags"

_SQL = """
CREATE OR REPLACE VIEW document_tags AS
SELECT g.document_name,
       'governance'::text AS tag_kind,
       t.tag
FROM document_governance AS g
CROSS JOIN LATERAL unnest(g.tags) AS t(tag)
UNION ALL
SELECT dl.document_name,
       'label'::text,
       c.key
FROM document_labels AS dl
JOIN compartments AS c ON c.id = dl.compartment_id
"""


def upgrade() -> None:
    op.execute(_SQL)
    op.execute(sa.text(f"GRANT SELECT ON {_VIEW} TO kuloko_api"))
    # The reader role is optional. It exists only where an operator created
    # it for the Data connection. Skip the grant when the role is absent.
    op.execute(
        sa.text(
            "DO $$\n"
            "BEGIN\n"
            "  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kuloko_reader') THEN\n"
            "    EXECUTE 'GRANT SELECT ON document_tags TO kuloko_reader';\n"
            "  END IF;\n"
            "END $$;"
        )
    )


def downgrade() -> None:
    op.execute(sa.text(f"DROP VIEW IF EXISTS {_VIEW}"))
