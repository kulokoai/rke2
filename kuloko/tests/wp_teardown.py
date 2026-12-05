"""Ephemeral test-account sweeper — run inside kuloko-api at the END (and
start) of every smoke/acceptance run:

    docker exec -i kuloko-api python - < tests/wp_teardown.py

Deletes ONLY run-scoped test artifacts: users and groups whose names start
with zz-smoke- (plus the two legacy test-group names). Audit rows are never
touched — migration 0003 made audit_log.actor_user_id ON DELETE SET NULL, so
the trail survives with the username still recorded in detail for auth
events. Real accounts are never matched by the prefix and are never deleted
by any automated path.
"""

import asyncio

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        # Personal prompts must go before their owners: the owner FK is ON
        # DELETE SET NULL (right for org/system authorship), but personal
        # rows carry the personal_prompts_have_owner check, so an owner
        # delete would abort the whole sweep.
        prompts = (
            await conn.execute(
                text(
                    "DELETE FROM prompts WHERE scope = 'personal' AND owner_user_id IN "
                    "(SELECT id FROM users WHERE username LIKE 'zz-smoke-%') RETURNING name"
                )
            )
        ).all()
        users = (
            await conn.execute(
                text("DELETE FROM users WHERE username LIKE 'zz-smoke-%' RETURNING username")
            )
        ).all()
        # WP-C4: ephemeral AGENT principals (same prefix). Their runs must go
        # first (agent_runs.agent_id is ON DELETE RESTRICT; briefs cascade
        # from runs); agent_group_members cascades from either side.
        await conn.execute(
            text(
                "DELETE FROM agent_runs WHERE agent_id IN "
                "(SELECT id FROM agents WHERE name LIKE 'zz-smoke-%')"
            )
        )
        agents = (
            await conn.execute(
                text("DELETE FROM agents WHERE name LIKE 'zz-smoke-%' RETURNING name")
            )
        ).all()
        groups = (
            await conn.execute(
                text(
                    "DELETE FROM groups WHERE NOT is_system AND ("
                    "name LIKE 'zz-smoke-%' OR name IN ('Gateway Smoke', 'RBAC Test Group')"
                    ") RETURNING name"
                )
            )
        ).all()
    await invalidate_permissions()
    print(
        f"teardown: removed {len(users)} ephemeral user(s), {len(groups)} group(s), "
        f"{len(agents)} agent(s), {len(prompts)} personal prompt(s)"
    )


asyncio.run(main())
