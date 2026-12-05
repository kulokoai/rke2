"""WP-P1 checkpoint setup — run inside kuloko-api:
    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpp1_setup.py

Fixtures for the Kuloko Prep verify-then-bypass checkpoint. Two principals at
the SAME clearance (Protected B) — the Internal Affairs shape: same level,
different need-to-know — so every compartment assertion isolates the one axis
clearance cannot express.

  zz-smoke-p1-cassie-<rid>  CASSIE — source.upload + query.run + source.view +
                            documents.compartment, and a member of
                            p1-smoke-heron. The POSITIVE control for every
                            compartment and register-lookup line: without it,
                            "alba is refused" passes when the path is broken.
  zz-smoke-p1-alba-<rid>    ALBA — source.upload + query.run + source.view.
                            No documents.compartment, member of nothing.

Two compartments:
  p1-smoke-heron   granted to Cassie's group (assignable by Cassie)
  p1-smoke-osprey  granted to NO ONE — the "exists but not yours" case, which
                   must be indistinguishable from a key that does not exist.

Compartments cannot be deleted (C3-α: deactivation is one-way), so the keys
are fixed and the inserts idempotent across runs. Accounts and groups are
run-scoped and prefixed zz-smoke-* so the suite's teardown sweeps them.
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

CASSIE = f"zz-smoke-p1-cassie-{RID}"
ALBA = f"zz-smoke-p1-alba-{RID}"
CASSIE_G = f"zz-smoke-p1-cassiegrp-{RID}"
ALBA_G = f"zz-smoke-p1-albagrp-{RID}"

COMPARTMENTS = {
    "p1-smoke-heron": "P1 Smoke - Heron",
    "p1-smoke-osprey": "P1 Smoke - Osprey",
}

GROUPS = {
    CASSIE_G: ["source.upload", "query.run", "source.view", "documents.compartment"],
    ALBA_G: ["source.upload", "query.run", "source.view"],
}
MEMBERS = {CASSIE_G: [CASSIE], ALBA_G: [ALBA]}
GRANTS = {CASSIE_G: ["p1-smoke-heron"]}


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for key, label in COMPARTMENTS.items():
            await conn.execute(
                text("INSERT INTO compartments (key, label, active) "
                     "VALUES (:k, :l, true) ON CONFLICT (key) DO NOTHING"),
                {"k": key, "l": label},
            )
        for u in (CASSIE, ALBA):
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
                text("INSERT INTO groups (name, description) "
                     "VALUES (:g, 'ephemeral WP-P1 prep checkpoint group') "
                     "ON CONFLICT (name) DO NOTHING"),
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
            await conn.execute(
                text("DELETE FROM group_compartments WHERE group_id = "
                     "(SELECT id FROM groups WHERE name = :g)"),
                {"g": g},
            )
            for key in GRANTS.get(g, []):
                await conn.execute(
                    text(
                        "INSERT INTO group_compartments (group_id, compartment_id) "
                        "SELECT g.id, c.id FROM groups g, compartments c "
                        "WHERE g.name = :g AND c.key = :k ON CONFLICT DO NOTHING"
                    ),
                    {"g": g, "k": key},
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
        # A fixture that failed to attach would make every "alba is refused"
        # line pass for the wrong reason. Fail loudly here instead.
        for u, slugs, comps in ((CASSIE, 4, 1), (ALBA, 3, 0)):
            n = (await conn.execute(
                text("SELECT count(DISTINCT gp.permission_slug) FROM group_permissions gp "
                     "JOIN group_members gm ON gm.group_id = gp.group_id "
                     "JOIN users u ON u.id = gm.user_id WHERE u.username = :u"),
                {"u": u},
            )).scalar_one()
            c = (await conn.execute(
                text("SELECT count(DISTINCT gc.compartment_id) FROM group_compartments gc "
                     "JOIN group_members gm ON gm.group_id = gc.group_id "
                     "JOIN users u ON u.id = gm.user_id WHERE u.username = :u"),
                {"u": u},
            )).scalar_one()
            assert n == slugs, f"{u} resolved {n} slugs, expected {slugs}"
            assert c == comps, f"{u} resolved {c} compartments, expected {comps}"

    await invalidate_permissions()
    print(f"wpp1 fixtures ready (rid={RID}): {CASSIE}, {ALBA}; "
          f"compartments {', '.join(COMPARTMENTS)}")


asyncio.run(main())
