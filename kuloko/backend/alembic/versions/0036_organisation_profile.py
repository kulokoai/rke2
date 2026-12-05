"""WP-AC5F-1 — the organisation profile (additive).

Revision ID: 0036
Revises: 0035
Create Date: 2026-11-05

docs/WP-AC5F_FirstRun_Kickoff.md §3.1, §3.7: one appliance_policies row,
key 'appliance.profile' (JSONB). The app role already holds SELECT/UPDATE on
the table (0014); it has no INSERT, so the row is created here.

- An appliance that already has data (more than one user, or any classified
  document) gets the profile that IS today's behaviour: police wording,
  restricted cases on, first_run 'skipped' — no wizard interrupts it.
- A fresh appliance (migrations run before the bootstrap CLI creates the
  first administrator) gets first_run 'pending': the first administrator is
  taken to the first run after the forced password change.
- Idempotent: an existing row is left alone.
"""

import sqlalchemy as sa
from alembic import op

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    has_data = bind.execute(sa.text(
        "SELECT (SELECT count(*) FROM users) > 1 "
        "OR EXISTS (SELECT 1 FROM document_classifications)")).scalar()
    state = "skipped" if has_data else "pending"
    bind.execute(sa.text(
        "INSERT INTO appliance_policies (key, value) VALUES ('appliance.profile', "
        "CAST(:v AS jsonb)) ON CONFLICT (key) DO NOTHING"),
        {"v": '{"organisation_name": null, "industry": "police", '
              '"features": {"restricted_cases": true}, "first_run": "%s"}' % state})


def downgrade() -> None:
    op.get_bind().execute(sa.text(
        "DELETE FROM appliance_policies WHERE key = 'appliance.profile'"))
