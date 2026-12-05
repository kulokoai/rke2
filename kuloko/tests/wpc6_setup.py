"""WP-C6 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpc6_setup.py

Creates the run-scoped EPHEMERAL principals the WP-C6 compartment-lifecycle
checkpoint (docs/checkpoint_wp_c6.sh) needs. All Protected B ceiling except
UPC (Protected C, for the clearance-split contents/retag test). Compartments
and documents are created LIVE by the checkpoint itself (the C3 idiom) —
this script only seeds accounts, groups, and the one agent needed for the
compartment-bulk hold sweep (δ, acceptance 14).

  MGR  zz-smoke-c6mgr-<rid>   compartments.manage + documents.compartment +
                              source.upload/view + query.run
  TAG  zz-smoke-c6tag-<rid>   documents.compartment + source.upload/view +
                              query.run (member of the checkpoint's fixture
                              compartments once the checkpoint grants them —
                              the "entitled" actor for gamma/theta)
  NON  zz-smoke-c6non-<rid>   source.upload/view + query.run, NO
                              documents.compartment, no memberships (the
                              "non-entitled" actor for theta)
  UPC  zz-smoke-c6upc-<rid>   documents.compartment + source.upload/view,
                              ceiling PROTECTED_C (tags the above-clearance
                              document the contents/retag clearance split
                              needs; also a member once granted)
  LHO  zz-smoke-c6lho-<rid>   documents.legalhold + documents.govern +
                              source.upload/view + query.run (records
                              officer — apply/release holds, read provenance)
  PRG  zz-smoke-c6prg-<rid>   documents.purge + source.upload/view, NO
                              documents.legalhold (separation-of-duties: can
                              purge, cannot release a hold)
  INV  zz-smoke-c6inv-<rid>   agent.run + query.run + source.view (invokes
                              the fixture agent for the brief-sweep test)

  AGENT zz-smoke-c6ag-<rid>   ceiling PROTECTED_B, bounds pinned to 1
                              sub-question/1 retrieval (fast, deterministic),
                              member of AGGRP below

  AGGRP zz-smoke-c6aggrp-<rid> the agent's group — carries NO permissions
                              and NO ceiling (C4 idiom: agent group
                              membership feeds compartment resolution only).
                              The checkpoint grants it the bulk-test
                              compartment directly so the agent's brief is
                              swept as a "derived work" (the C4
                              agent_group_members join is the schema-backed
                              proxy §3a's compartment-bulk hold uses, absent
                              a citation-linkage table).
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

# (username, group, ceiling, slugs)
USERS = [
    (f"zz-smoke-c6mgr-{RID}", f"zz-smoke-c6mgrgrp-{RID}", "PROTECTED_B",
     ["compartments.manage", "documents.compartment", "source.upload",
      "source.view", "query.run"]),
    (f"zz-smoke-c6tag-{RID}", f"zz-smoke-c6taggrp-{RID}", "PROTECTED_B",
     ["documents.compartment", "source.upload", "source.view", "query.run"]),
    (f"zz-smoke-c6non-{RID}", f"zz-smoke-c6nongrp-{RID}", "PROTECTED_B",
     ["source.upload", "source.view", "query.run"]),
    (f"zz-smoke-c6upc-{RID}", f"zz-smoke-c6upcgrp-{RID}", "PROTECTED_C",
     ["documents.compartment", "source.upload", "source.view"]),
    (f"zz-smoke-c6lho-{RID}", f"zz-smoke-c6lhogrp-{RID}", "PROTECTED_B",
     ["documents.legalhold", "documents.govern", "source.upload",
      "source.view", "query.run"]),
    (f"zz-smoke-c6prg-{RID}", f"zz-smoke-c6prggrp-{RID}", "PROTECTED_B",
     ["documents.purge", "source.upload", "source.view"]),
    (f"zz-smoke-c6inv-{RID}", f"zz-smoke-c6invgrp-{RID}", "PROTECTED_B",
     ["agent.run", "query.run", "source.view"]),
]

AGENT = f"zz-smoke-c6ag-{RID}"
AGENT_GROUP = f"zz-smoke-c6aggrp-{RID}"
BOUNDS = '{"max_sub_questions": 1, "max_retrievals": 1, "max_minutes": 5}'


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for username, group, ceiling, slugs in USERS:
            await conn.execute(
                text(
                    "INSERT INTO users (username, display_name, password_hash) "
                    "VALUES (:u, :u, :h) "
                    "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
                    "is_active = true, must_change_password = false, "
                    "totp_enabled = false, totp_secret = NULL"
                ),
                {"u": username, "h": hash_password(PW)},
            )
            await conn.execute(
                text(
                    "INSERT INTO groups (name, description) "
                    "VALUES (:g, 'ephemeral WP-C6 lifecycle checkpoint group') "
                    "ON CONFLICT (name) DO NOTHING"
                ),
                {"g": group},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_members (group_id, user_id) "
                    "SELECT g.id, u.id FROM groups g, users u "
                    "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"
                ),
                {"g": group, "u": username},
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
                {"g": group},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_levels (group_id, classification_id) "
                    "SELECT g.id, c.id FROM groups g, classifications c "
                    "WHERE g.name = :g AND c.rank <= "
                    "(SELECT rank FROM classifications WHERE code = :code) "
                    "ON CONFLICT DO NOTHING"
                ),
                {"g": group, "code": ceiling},
            )
            await conn.execute(
                text(
                    "DELETE FROM group_permissions WHERE group_id = "
                    "(SELECT id FROM groups WHERE name = :g)"
                ),
                {"g": group},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_permissions (group_id, permission_slug) "
                    "SELECT id, s FROM groups, unnest(CAST(:slugs AS text[])) s "
                    "WHERE name = :g"
                ),
                {"g": group, "slugs": slugs},
            )

        # The fixture agent + its (permission-less, ceiling-less) group —
        # the C4 idiom exactly, reused so agent_group_members already means
        # what the compartment-bulk hold sweep expects.
        b_row = (
            await conn.execute(
                text("SELECT id FROM classifications WHERE code = 'PROTECTED_B'")
            )
        ).first()
        await conn.execute(
            text(
                "INSERT INTO agents (name, description, clearance_id, bounds) "
                "VALUES (:n, 'ephemeral WP-C6 checkpoint agent', :cid, "
                "CAST(:b AS jsonb)) "
                "ON CONFLICT (name) DO UPDATE SET clearance_id = EXCLUDED.clearance_id, "
                "bounds = EXCLUDED.bounds, enabled = true"
            ),
            {"n": AGENT, "cid": str(b_row[0]), "b": BOUNDS},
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
                "INSERT INTO groups (name, description) "
                "VALUES (:g, 'ephemeral WP-C6 agent group — no perms/ceiling') "
                "ON CONFLICT (name) DO NOTHING"
            ),
            {"g": AGENT_GROUP},
        )
        await conn.execute(
            text(
                "INSERT INTO agent_group_members (group_id, agent_id) "
                "SELECT g.id, a.id FROM groups g, agents a "
                "WHERE g.name = :g AND a.name = :a ON CONFLICT DO NOTHING"
            ),
            {"g": AGENT_GROUP, "a": AGENT},
        )

    await invalidate_permissions()
    r = get_redis()
    for username, _g, _c, _s in USERS:
        await r.delete(
            f"kuloko:rl:user:{username}",
            f"kuloko:lock:user:{username}",
            f"kuloko:lockn:user:{username}",
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print(f"WP-C6 lifecycle checkpoint setup done (rid {RID})")


asyncio.run(main())
