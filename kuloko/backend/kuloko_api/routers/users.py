"""/api/users — admin user management, behind users.manage. Every action is
audited with actor + target."""

import re
import secrets

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from .. import ratelimit
from ..admin_floor import admin_principals, guard_admin_floor
from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext
from ..rbac import effective_levels, invalidate_permissions, require
from ..redis_client import get_redis
from ..security import hash_password
from ..sessions import revoke_all_for_user
from .cases import on_credentials_reset, on_user_deactivated

router = APIRouter(prefix="/api/users", tags=["users"])

_USERNAME_RE = re.compile(r"[a-zA-Z0-9._-]{3,64}")


class CreateUserBody(BaseModel):
    username: str = Field(min_length=3, max_length=64)
    display_name: str | None = Field(default=None, max_length=128)
    email: str | None = Field(default=None, max_length=256)
    # Optional operator-chosen temporary password; generated when omitted.
    temp_password: str | None = Field(default=None, min_length=12, max_length=1024)


class PatchUserBody(BaseModel):
    display_name: str | None = Field(default=None, max_length=128)
    email: str | None = Field(default=None, max_length=256)
    reactivate: bool | None = None  # deactivation only via /deactivate


async def _get_user_or_404(user_id: str) -> dict:
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(text("SELECT * FROM users WHERE id = :id"), {"id": user_id})
        ).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="user not found")
    return dict(row)


@router.get("")
async def list_users(ctx: AuthContext = Depends(require("users.manage"))):
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT u.id, u.username, u.display_name, u.email, u.is_active, "
                    "u.totp_enabled, u.must_change_password, u.created_at, u.last_login_at, "
                    "coalesce(array_agg(g.name ORDER BY g.name) "
                    "  FILTER (WHERE g.name IS NOT NULL), '{}') AS groups "
                    "FROM users u "
                    "LEFT JOIN group_members gm ON gm.user_id = u.id "
                    "LEFT JOIN groups g ON g.id = gm.group_id "
                    "GROUP BY u.id ORDER BY u.username"
                )
            )
        ).mappings().all()
    users = [dict(r) for r in rows]
    # WP-AC3a: one resolver for levels (no second copy of the rule in SQL).
    # `clearance` is the most sensitive held level (display); `levels` is
    # the held set.
    for u in users:
        lv = await effective_levels(u["id"])
        u["clearance"] = lv.top
        u["levels"] = lv.public()
    # USR-04: seconds left on each account's sign-in lock (0 = not locked), so
    # the screen can show the lock and offer Unlock. Keyed exactly as login
    # keys it (lower-cased username). Only per-USER locks: a per-IP lock
    # belongs to an address, not an account, and is not shown here.
    ttls = await ratelimit.locked_ttls(
        get_redis(), "user", [u["username"].lower() for u in users]
    )
    for u, ttl in zip(users, ttls):
        u["lock_seconds"] = ttl
    return {"users": users}


@router.post("", status_code=201)
async def create_user(body: CreateUserBody, ctx: AuthContext = Depends(require("users.manage"))):
    if not _USERNAME_RE.fullmatch(body.username):
        raise HTTPException(status_code=422, detail="invalid username")
    temp_password = body.temp_password or secrets.token_urlsafe(16)
    async with get_engine().begin() as conn:
        exists = (
            await conn.execute(
                text("SELECT 1 FROM users WHERE lower(username) = lower(:u)"),
                {"u": body.username},
            )
        ).first()
        if exists:
            raise HTTPException(status_code=409, detail="username already exists")
        row = (
            await conn.execute(
                text(
                    "INSERT INTO users (username, display_name, email, password_hash, "
                    "must_change_password) VALUES (:u, :d, :e, :h, true) RETURNING id"
                ),
                {
                    "u": body.username,
                    "d": body.display_name or body.username,
                    "e": body.email,
                    "h": hash_password(temp_password),
                },
            )
        ).first()
        user_id = str(row[0])
        # Every account belongs to All Users (wireframe baseline group).
        await conn.execute(
            text(
                "INSERT INTO group_members (group_id, user_id) "
                "SELECT id, :uid FROM groups WHERE name = 'All Users'"
            ),
            {"uid": user_id},
        )
    await invalidate_permissions()
    await audit(
        "user.created", actor_user_id=ctx.user["id"], target_type="user",
        target_id=user_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"username": body.username},
    )
    # Temp password is returned exactly once; change forced at first login.
    return {"id": user_id, "username": body.username, "temp_password": temp_password}


@router.patch("/{user_id}")
async def patch_user(
    user_id: str, body: PatchUserBody, ctx: AuthContext = Depends(require("users.manage"))
):
    user = await _get_user_or_404(user_id)
    changes: dict = {}
    # None = unchanged; an empty (or blank) string clears the field to NULL.
    if body.display_name is not None:
        changes["display_name"] = body.display_name.strip() or None
    if body.email is not None:
        changes["email"] = body.email.strip() or None
    if body.reactivate:
        changes["is_active"] = True
    if not changes:
        raise HTTPException(status_code=422, detail="nothing to change")
    sets = ", ".join(f"{k} = :{k}" for k in changes)
    async with get_engine().begin() as conn:
        await conn.execute(text(f"UPDATE users SET {sets} WHERE id = :id"), {**changes, "id": user_id})
    await audit(
        "user.updated", actor_user_id=ctx.user["id"], target_type="user",
        target_id=user_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"username": user["username"], "fields": sorted(changes)},
    )
    return {"status": "ok"}


@router.post("/{user_id}/deactivate")
async def deactivate_user(user_id: str, ctx: AuthContext = Depends(require("users.manage"))):
    user = await _get_user_or_404(user_id)
    if str(user["id"]) == str(ctx.user["id"]):
        raise HTTPException(status_code=409, detail="cannot deactivate yourself")
    async with get_engine().begin() as conn:
        # UX5-α: this route guarded only SELF-deactivation, so it could always
        # take out somebody else's administrative capability. That matters more
        # since WP-UX4 made `users.manage` grantable through the UI: it is a
        # separate delegable slug, so a principal holding users.manage WITHOUT
        # groups.manage can deactivate the appliance's last administrator.
        # is_active is the liveness test the floor counts on, so this is a
        # route to the floor even though it never touches a group.
        floor_before = await admin_principals(conn)
        await conn.execute(
            text("UPDATE users SET is_active = false WHERE id = :id"), {"id": user_id}
        )
        await guard_admin_floor(conn, floor_before)
    # Belt and braces: sessions are revoked in Redis AND deps re-check
    # is_active per request, so a live session dies on its next request.
    await revoke_all_for_user(get_redis(), user_id)
    await audit(
        "user.deactivated", actor_user_id=ctx.user["id"], target_type="user",
        target_id=user_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"username": user["username"]},
    )
    # WP-AC6 (AC0 §5 e): owner continuity for restricted cases. Silent to
    # the caller by design: the response is the same whether or not the
    # user owned any case.
    await on_user_deactivated(str(user_id))
    return {"status": "ok"}


@router.post("/{user_id}/reset-totp")
async def reset_totp(user_id: str, ctx: AuthContext = Depends(require("users.manage"))):
    user = await _get_user_or_404(user_id)
    async with get_engine().begin() as conn:
        await conn.execute(
            text("UPDATE users SET totp_secret = NULL, totp_enabled = false WHERE id = :id"),
            {"id": user_id},
        )
    await audit(
        "user.totp.reset", actor_user_id=ctx.user["id"], target_type="user",
        target_id=user_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"username": user["username"]},
    )
    # WP-AC6 (AC0 §7.3): a member's credential reset is loud to their cases.
    await on_credentials_reset(str(user_id), "second factor", ctx.user["id"])
    return {"status": "ok"}


@router.post("/{user_id}/reset-password")
async def reset_password(user_id: str, ctx: AuthContext = Depends(require("users.manage"))):
    user = await _get_user_or_404(user_id)
    temp_password = secrets.token_urlsafe(16)
    async with get_engine().begin() as conn:
        await conn.execute(
            text(
                "UPDATE users SET password_hash = :h, must_change_password = true "
                "WHERE id = :id"
            ),
            {"h": hash_password(temp_password), "id": user_id},
        )
    await revoke_all_for_user(get_redis(), user_id)
    # USR-04: a reset that leaves the sign-in lock in place looks like a reset
    # that failed — the officer is still refused with the new password. Login
    # checks the lock before the password, so the lock has to go too.
    await ratelimit.clear_lock(get_redis(), "user", user["username"].lower())
    await audit(
        "user.password.reset", actor_user_id=ctx.user["id"], target_type="user",
        target_id=user_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"username": user["username"]},
    )
    await on_credentials_reset(str(user_id), "password", ctx.user["id"])
    return {"temp_password": temp_password}


@router.post("/{user_id}/unlock")
async def unlock_user(user_id: str, ctx: AuthContext = Depends(require("users.manage"))):
    """USR-04: clear the account's sign-in lock (and its failure and backoff
    counters) without touching the password. The lock is per lower-cased
    username, exactly as login applies it. Audited whether or not a lock was
    active, so the record shows the admin's intent as well as its effect."""
    user = await _get_user_or_404(user_id)
    was_locked = await ratelimit.clear_lock(get_redis(), "user", user["username"].lower())
    await audit(
        "user.unlocked", actor_user_id=ctx.user["id"], target_type="user",
        target_id=user_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"username": user["username"], "was_locked": was_locked},
    )
    return {"status": "ok", "was_locked": was_locked}


@router.post("/{user_id}/sign-out")
async def sign_out_user(user_id: str, ctx: AuthContext = Depends(require("users.manage"))):
    """USR-20: end every session of this account without changing its password
    or deactivating it (a workstation left signed in at a front counter).
    Refused on yourself, as deactivate is: it would end the very session making
    the request, and Sign out in the account menu is the way to do that."""
    user = await _get_user_or_404(user_id)
    if str(user["id"]) == str(ctx.user["id"]):
        raise HTTPException(status_code=409, detail="cannot sign yourself out here")
    await revoke_all_for_user(get_redis(), user_id)
    await audit(
        "user.signed_out", actor_user_id=ctx.user["id"], target_type="user",
        target_id=user_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"username": user["username"]},
    )
    return {"status": "ok"}
