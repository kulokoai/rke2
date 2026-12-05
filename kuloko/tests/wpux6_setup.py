"""WP-UX6 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpux6_setup.py

Fixtures for the dashboard's ENTITLEMENT GATING. The property under test is
that `GET /api/dashboard/summary` OMITS a section the caller holds no slug for
— absent, not zero — so the fixtures are three principals at three different
entitlement levels, and the assertions are about which keys are MISSING.

  zz-smoke-ux6-alba-<rid>   ALBA — query.run + source.view only. The outside
                            account. Must receive NO queries, NO access, NO
                            agents section: she cannot administer, audit or
                            build, and a dashboard that told her those metrics
                            exist would be leaking the shape of the appliance.

  zz-smoke-ux6-cassie-<rid> CASSIE — adds agent.run + agent.create. Gains the
                            agents section and NOTHING else. This is the
                            positive control for the agents tile: without it,
                            "alba has no agents section" passes for any reason
                            at all, including the endpoint being broken.

  zz-smoke-ux6-audit-<rid>  AUDITOR — audit.view + groups.manage. Receives the
                            queries, authz_denied and access sections. The
                            positive control for the audit and access tiles.

Every account is run-scoped, prefixed zz-smoke-* so wp_teardown sweeps it, and
none of them touches a real group or the Administrators group.

NOTE ON THE FLOOR: none of these groups grants groups.manage EXCEPT the
auditor's, which is deliberate and safe — adding an administrator can never
drive the appliance BELOW the UX5 floor, only above it.
"""

import asyncio
import os

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.security import hash_password

RID = os.environ.get("SMOKE_RUN_ID", "local")
PW = "compartment-smoke-password-55"
CEILING = "PROTECTED_B"

ALBA = f"zz-smoke-ux6-alba-{RID}"
CASSIE = f"zz-smoke-ux6-cassie-{RID}"
AUDITOR = f"zz-smoke-ux6-audit-{RID}"

ALBA_G = f"zz-smoke-ux6-albagrp-{RID}"
CASSIE_G = f"zz-smoke-ux6-cassiegrp-{RID}"
AUDITOR_G = f"zz-smoke-ux6-auditgrp-{RID}"

USERS = [ALBA, CASSIE, AUDITOR]
GROUPS = {
    # Deliberately NO audit.view, NO agent.*, NO *.manage.
    ALBA_G: ["query.run", "source.view"],
    # Adds ONLY the agent family, so the agents section is attributable.
    CASSIE_G: ["query.run", "source.view", "agent.run", "agent.create"],
    # audit.view drives queries + authz_denied; groups.manage drives access.
    AUDITOR_G: ["query.run", "source.view", "audit.view", "groups.manage"],
}
MEMBERS = {ALBA_G: [ALBA], CASSIE_G: [CASSIE], AUDITOR_G: [AUDITOR]}


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for u in USERS:
            await conn.execute(
                text(
                    "INSERT INTO users (username, display_name, password_hash) "
                    "VALUES (:u, :u, :h) "
                    "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
                    "is_active = true, must_change_password = false, "
                    "totp_enabled = false, totp_secret = NULL"
                ),
                {"u": u, "h": hash_password(PW)},
            )
        for g, slugs in GROUPS.items():
            await conn.execute(
                text(
                    "INSERT INTO groups (name, description) "
                    "VALUES (:g, 'ephemeral WP-UX6 dashboard checkpoint group') "
                    "ON CONFLICT (name) DO NOTHING"
                ),
                {"g": g},
            )
            # WP-AC3a (A-11): a group holds a SET of levels (group_levels);
            # group_classifications is frozen and read by nothing. Grant every
            # level at or below the code: the migration's backfill rule, so
            # the access is identical. Was a group_classifications upsert.
            await conn.execute(
                text(
                    "DELETE FROM group_levels "
                    "WHERE group_id = (SELECT id FROM groups WHERE name = :g)"
                ),
                {"g": g},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_levels (group_id, classification_id) "
                    "SELECT g.id, c.id FROM groups g, classifications c "
                    "WHERE g.name = :g AND c.rank <= "
                    "(SELECT rank FROM classifications WHERE code = :code) "
                    "ON CONFLICT DO NOTHING"
                ),
                {"g": g, "code": CEILING},
            )
            await conn.execute(
                text("DELETE FROM group_permissions WHERE group_id = "
                     "(SELECT id FROM groups WHERE name = :g)"),
                {"g": g},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_permissions (group_id, permission_slug) "
                    "SELECT id, s FROM groups, unnest(CAST(:slugs AS text[])) s "
                    "WHERE name = :g"
                ),
                {"g": g, "slugs": slugs},
            )
        for g, members in MEMBERS.items():
            await conn.execute(
                text("DELETE FROM group_members WHERE group_id = "
                     "(SELECT id FROM groups WHERE name = :g)"),
                {"g": g},
            )
            for u in members:
                await conn.execute(
                    text(
                        "INSERT INTO group_members (group_id, user_id) "
                        "SELECT g.id, u.id FROM groups g, users u "
                        "WHERE g.name = :g AND u.username = :u "
                        "ON CONFLICT DO NOTHING"
                    ),
                    {"g": g, "u": u},
                )

        # ── Non-vacuity guard ─────────────────────────────────────────────
        # If a fixture failed to attach, the checkpoint's "section absent"
        # assertions would all pass for the wrong reason. Fail loudly here.
        for u, expect in ((ALBA, 2), (CASSIE, 4), (AUDITOR, 4)):
            n = (await conn.execute(
                text("SELECT count(DISTINCT gp.permission_slug) "
                     "FROM group_permissions gp "
                     "JOIN group_members gm ON gm.group_id = gp.group_id "
                     "JOIN users u ON u.id = gm.user_id "
                     "WHERE u.username = :u"),
                {"u": u},
            )).scalar_one()
            assert n == expect, f"{u} resolved {n} slugs, expected {expect}"

    await invalidate_permissions()
    print("wpux6 fixtures ready")


asyncio.run(main())
