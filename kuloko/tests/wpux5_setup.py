"""WP-UX5 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpux5_setup.py

Fixtures for the administrator-floor guard. Everything is run-scoped and
swept by wp_teardown; NOTHING here touches the real `Administrators` group,
which currently holds exactly one member (`admin`) whose recorded password
returns 401. The 2026-08-22 incident is reconstructed on fixtures instead.

  zz-smoke-ux5-actor-<rid>   ACTOR — drives every GROUP write under test. Its
                             own group grants users.manage only; its
                             groups.manage comes from G1, deliberately (see
                             the note on GROUPS below).

  zz-smoke-ux5-actoru-<rid>  ACTOR_U — users.manage ONLY, never groups.manage,
                             so it is not itself counted. Drives the
                             deactivation route, and is the live shape of the
                             section 8.1 finding that a users.manage holder can
                             deactivate the appliance's last administrator.

  zz-smoke-ux5-g1-<rid>      G1 — a NON-SYSTEM group holding groups.manage.
                             This is the "customer group holding the slug"
                             case: its members ARE administrators as far as
                             UX5-alpha is concerned, and the group is not
                             protected by reject_system_group.

  zz-smoke-ux5-a1-<rid>      A1, A2 — two active humans in G1. This is the
  zz-smoke-ux5-a2-<rid>      two-administrators state the incident started
                             from: a save keeping only one of them is exactly
                             what happened on 2026-08-22 (acceptance line 1).

  zz-smoke-ux5-g2-<rid>      G2 — a SECOND non-system granting group, holding
                             groups.manage, whose only member is A2. This is
                             the capability-not-group case (line 3): removing
                             A2 from G1 must be ALLOWED, because A2 still holds
                             the slug through G2.

  zz-smoke-ux5-plain-<rid>   PLAIN — an ordinary non-granting group with two
                             ordinary members, for the POSITIVE CONTROL
                             (line 6). Membership saves here must keep working
                             exactly as today.

  zz-smoke-ux5-ag-<rid>      AGENT — an enabled agent, member of G1. Agents
                             must NOT count toward the floor (line 4): an
                             agent cannot recover a lockout.

WHY THE GROUPS ACTOR *IS* IN G1, which is not the obvious choice:

  The floor counts appliance-wide, and `admin` is always an active holder and
  must never be touched. If the actor held groups.manage through its own group
  as well, then `{admin, actor}` would keep the count at 2 no matter what was
  done to G1, and NO route could ever be observed refusing — every assertion
  would pass by never reaching the floor, which is the vacuous shape this
  project keeps hitting. Sourcing the actor's capability from G1 means emptying
  or stripping G1 genuinely lands the appliance on `{admin}` = 1.

  It is also realistic: the 2026-08-22 incident was an administrator editing
  the group that granted their own access.
"""

import asyncio
import os

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ.get("SMOKE_RUN_ID", "local")
PW = "compartment-smoke-password-55"
CEILING = "PROTECTED_B"

ACTOR = f"zz-smoke-ux5-actor-{RID}"
ACTOR_GRP = f"zz-smoke-ux5-actorgrp-{RID}"
# users.manage WITHOUT groups.manage — so it is NOT itself an administrator and
# does not inflate the count it is used to drive to the floor. This is also the
# shape of the section 8.1 finding: deactivate_user guards only SELF-
# deactivation, and users.manage is a separate delegable slug that WP-UX4 made
# grantable through the UI, so this principal can deactivate the last admin.
ACTOR_U = f"zz-smoke-ux5-actoru-{RID}"
ACTOR_U_GRP = f"zz-smoke-ux5-actorugrp-{RID}"
G1 = f"zz-smoke-ux5-g1-{RID}"
G2 = f"zz-smoke-ux5-g2-{RID}"
PLAIN = f"zz-smoke-ux5-plain-{RID}"
A1 = f"zz-smoke-ux5-a1-{RID}"
A2 = f"zz-smoke-ux5-a2-{RID}"
P1 = f"zz-smoke-ux5-p1-{RID}"
P2 = f"zz-smoke-ux5-p2-{RID}"
AGENT = f"zz-smoke-ux5-ag-{RID}"

USERS = [ACTOR, ACTOR_U, A1, A2, P1, P2]
GROUPS = {
    # NOTE: ACTOR_GRP grants users.manage but NOT groups.manage. The actor's
    # administrative capability comes from G1 instead, so that emptying or
    # stripping G1 really does drive the appliance-wide count to the floor —
    # otherwise the actor's own grant holds the count at 2 and no route can
    # ever be observed refusing.
    ACTOR_GRP: ["users.manage", "query.run"],
    ACTOR_U_GRP: ["users.manage", "query.run"],
    G1: ["groups.manage", "query.run"],
    G2: ["groups.manage", "query.run"],
    PLAIN: ["query.run"],
}
MEMBERS = {
    ACTOR_GRP: [ACTOR],
    ACTOR_U_GRP: [ACTOR_U],
    G1: [ACTOR, A1, A2],
    G2: [A2],
    PLAIN: [P1, P2],
}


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
                    "VALUES (:g, 'ephemeral WP-UX5 admin-floor checkpoint group') "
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
                        "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"
                    ),
                    {"g": g, "u": u},
                )
        # The agent: enabled, and a member of the granting group G1. It must
        # never be counted as an administrator.
        await conn.execute(
            text(
                "INSERT INTO agents (name, description, clearance_id, enabled) "
                "SELECT :n, 'ephemeral WP-UX5 checkpoint agent', c.id, true "
                "FROM classifications c WHERE c.code = :code "
                "ON CONFLICT (name) DO UPDATE SET enabled = true, "
                "clearance_id = EXCLUDED.clearance_id"
            ),
            {"n": AGENT, "code": CEILING},
        )
        # WP-AC3a (A-11, γ): an agent holds a SET of levels (agent_levels);
        # an agent with none holds only the lowest level. Grant every level at
        # or below its clearance_id: the migration's backfill rule, so the
        # agent's access is identical.
        await conn.execute(
            text(
                "DELETE FROM agent_levels "
                "WHERE agent_id = (SELECT id FROM agents WHERE name = :n)"
            ),
            {"n": AGENT},
        )
        await conn.execute(
            text(
                "INSERT INTO agent_levels (agent_id, classification_id) "
                "SELECT a.id, c.id FROM agents a "
                "JOIN classifications ac ON ac.id = a.clearance_id "
                "JOIN classifications c ON c.rank <= ac.rank "
                "WHERE a.name = :n ON CONFLICT DO NOTHING"
            ),
            {"n": AGENT},
        )
        await conn.execute(
            text(
                "INSERT INTO agent_group_members (group_id, agent_id) "
                "SELECT g.id, a.id FROM groups g, agents a "
                "WHERE g.name = :g AND a.name = :a ON CONFLICT DO NOTHING"
            ),
            {"g": G1, "a": AGENT},
        )

        # ── Non-vacuity guards ────────────────────────────────────────────
        n1 = (await conn.execute(
            text("SELECT count(*) FROM group_members gm JOIN groups g ON g.id=gm.group_id "
                 "JOIN users u ON u.id=gm.user_id WHERE g.name=:g AND u.is_active"),
            {"g": G1})).scalar_one()
        if n1 != 3:
            raise SystemExit(
                f"FATAL: G1 holds {n1} active members, expected 3 "
                "(the groups actor plus the two administrators)."
            )
        nag = (await conn.execute(
            text("SELECT count(*) FROM agent_group_members agm JOIN groups g ON g.id=agm.group_id "
                 "JOIN agents a ON a.id=agm.agent_id WHERE g.name=:g AND a.enabled"),
            {"g": G1})).scalar_one()
        if nag != 1:
            raise SystemExit(
                "FATAL: the agent is not a member of the granting group. "
                "Acceptance line 4 (agents excluded) would be vacuous."
            )
        # The real Administrators group must be untouched by all of this.
        nadm = (await conn.execute(
            text("SELECT count(*) FROM group_members gm JOIN groups g ON g.id=gm.group_id "
                 "WHERE g.name='Administrators'")).scalar_one() if False else
            (await conn.execute(
                text("SELECT count(*) FROM group_members gm JOIN groups g "
                     "ON g.id=gm.group_id WHERE g.name='Administrators'"))).scalar_one())
        print(f"  (Administrators membership observed, untouched: {nadm})")

    await invalidate_permissions()
    r = get_redis()
    for u in USERS:
        await r.delete(f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}")
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print(f"WP-UX5 admin-floor checkpoint setup done (rid {RID})")


asyncio.run(main())
