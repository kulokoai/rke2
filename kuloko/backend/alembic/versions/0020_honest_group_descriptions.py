"""UI gap audit (GRP-17, GRP-10) — descriptions that promised what isn't there.

Revision ID: 0020
Revises: 0019
Create Date: 2026-10-06

Data only — no schema change, no slug change, no grant change.

- GRP-17: groups.manage read "Manage groups, memberships, permissions, and
  source assignment". Source assignment was in the wireframe and was never
  built; the fourth thing groups.manage actually does is set a group's
  clearance grant (PUT /api/groups/{id}/ceiling). users.manage's "edit" is
  left alone: Users gained an Edit action (USR-03), so it is now true.
- GRP-10: the All Users system group was seeded as "Every active account",
  but deactivating a user keeps their memberships, so the group holds
  deactivated accounts too. seeds.py carries the new wording for fresh
  installs; this brings upgraded boxes into line.

Each UPDATE is guarded on the OLD text, so a box where someone has already
changed the wording is left exactly as it is, and a fresh install (which
seeds the new text) is a no-op. downgrade() restores the old text under the
same guard.
"""

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

# (slug, old, new) — literals, not imported from seeds.py: seeds.py only holds
# the NEW text, and a migration must not change meaning when seeds.py moves on.
_PERMISSION_TEXT = [
    (
        "groups.manage",
        "Manage groups, memberships, permissions, and source assignment",
        "Manage groups, memberships, permissions, and clearance grants",
    ),
]

_ALL_USERS_OLD = "Every active account. Baseline group; holds no permissions by default."
_ALL_USERS_NEW = (
    "Every account, including deactivated ones. Baseline group; "
    "holds no permissions by default."
)


def upgrade() -> None:
    bind = op.get_bind()
    for slug, old, new in _PERMISSION_TEXT:
        bind.execute(
            sa.text(
                "UPDATE permissions SET description = :new "
                "WHERE slug = :slug AND description = :old"
            ),
            {"slug": slug, "old": old, "new": new},
        )
    bind.execute(
        sa.text(
            "UPDATE groups SET description = :new "
            "WHERE name = 'All Users' AND is_system AND description = :old"
        ),
        {"old": _ALL_USERS_OLD, "new": _ALL_USERS_NEW},
    )


def downgrade() -> None:
    bind = op.get_bind()
    for slug, old, new in _PERMISSION_TEXT:
        bind.execute(
            sa.text(
                "UPDATE permissions SET description = :old "
                "WHERE slug = :slug AND description = :new"
            ),
            {"slug": slug, "old": old, "new": new},
        )
    bind.execute(
        sa.text(
            "UPDATE groups SET description = :old "
            "WHERE name = 'All Users' AND is_system AND description = :new"
        ),
        {"old": _ALL_USERS_OLD, "new": _ALL_USERS_NEW},
    )
