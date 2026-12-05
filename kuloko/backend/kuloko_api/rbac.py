"""RBAC — effective permission resolution and the require(slug) dependency.

Effective set = UNION of permission slugs across all of the user's groups.
Cached in Redis with a global version key: any group / membership /
group-permission change calls invalidate_permissions(), which bumps the
version and thereby orphans every cached entry at once (they expire by TTL).
On a 1-10 user appliance a global bump is simpler and safer than per-user
invalidation bookkeeping, and a recompute costs one small JOIN.

Every denial is audited as authz.denied (the wireframe's "unauthorised
access attempt" event).
"""

import json

from fastapi import Depends, HTTPException, Request
from sqlalchemy import text

from .audit import audit
from .db import get_engine
from .deps import AuthContext, _resolve_strict
from .redis_client import get_redis

CACHE_TTL_SECONDS = 600
_VER_KEY = "kuloko:perms:ver"


async def invalidate_permissions() -> None:
    """Call after ANY change to groups, memberships, group permissions, or
    group levels — the version key also covers the levels cache
    (effective_levels), so one bump invalidates both."""
    await get_redis().incr(_VER_KEY)


async def effective_permissions(user_id) -> set[str]:
    r = get_redis()
    ver = int(await r.get(_VER_KEY) or 0)
    key = f"kuloko:perms:v{ver}:{user_id}"
    cached = await r.get(key)
    if cached is not None:
        return set(json.loads(cached))
    async with get_engine().connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT DISTINCT gp.permission_slug FROM group_permissions gp "
                "JOIN group_members gm ON gm.group_id = gp.group_id "
                "WHERE gm.user_id = :uid"
            ),
            {"uid": str(user_id)},
        )
        slugs = {row[0] for row in rows}
    await r.set(key, json.dumps(sorted(slugs)), ex=CACHE_TTL_SECONDS)
    return slugs


async def effective_levels(user_id):
    """WP-AC3a (Q-3): the user's held SET of levels — the lowest level plus
    every level any of their groups holds (levels.levels_for_user). Cached
    under the same version key as permissions: membership and level changes
    both go through invalidate_permissions()."""
    from .levels import Levels, levels_for_user
    r = get_redis()
    ver = int(await r.get(_VER_KEY) or 0)
    key = f"kuloko:levels:v{ver}:{user_id}"
    cached = await r.get(key)
    if cached is not None:
        return Levels.from_json(cached)
    async with get_engine().connect() as conn:
        lv = await levels_for_user(conn, user_id)
    await r.set(key, lv.to_json(), ex=CACHE_TTL_SECONDS)
    return lv


async def effective_clearance(user_id) -> dict:
    """The user's MOST SENSITIVE held level, {rank, code, display_label}.
    Display and audit only since WP-AC3a — never an access decision (use
    effective_levels and levels.Levels for those)."""
    return (await effective_levels(user_id)).top


def require(slug: str):
    """Dependency factory: require(slug) -> AuthContext with .permissions set.

    Usage:  ctx: AuthContext = Depends(require("users.manage"))
    """

    async def dependency(
        request: Request, ctx: AuthContext = Depends(_resolve_strict)
    ) -> AuthContext:
        perms = await effective_permissions(ctx.user["id"])
        if slug not in perms:
            await audit(
                "authz.denied",
                actor_user_id=ctx.user["id"],
                ip=ctx.ip,
                user_agent=ctx.user_agent,
                success=False,
                detail={"required": slug, "path": request.url.path},
            )
            raise HTTPException(status_code=403, detail="forbidden")
        ctx.permissions = perms
        return ctx

    return dependency


def require_any(*slugs: str):
    """Dependency factory: ANY of the slugs grants access (WP-B3: the agent
    LIST serves both the run picker and the manage surface — agent.run OR
    agent.create). Same audit-on-denial as require()."""

    async def dependency(
        request: Request, ctx: AuthContext = Depends(_resolve_strict)
    ) -> AuthContext:
        perms = await effective_permissions(ctx.user["id"])
        if not any(s in perms for s in slugs):
            await audit(
                "authz.denied",
                actor_user_id=ctx.user["id"],
                ip=ctx.ip,
                user_agent=ctx.user_agent,
                success=False,
                detail={"required_any": list(slugs), "path": request.url.path},
            )
            raise HTTPException(status_code=403, detail="forbidden")
        ctx.permissions = perms
        return ctx

    return dependency
