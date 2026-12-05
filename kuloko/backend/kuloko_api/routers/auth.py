"""/api/auth/* — login (password → optional TOTP challenge → session),
logout, me, self-service password change, TOTP enrolment.

Every event is audited: auth.login.success / auth.login.failure /
auth.lockout / auth.logout / auth.totp.enrolled / user.password.changed.
"""

import json
import logging
import secrets

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import text

from .. import ratelimit
from ..admin_floor import ADMIN_SLUG, admin_principals
from ..audit import audit
from ..config import get_settings
from ..db import get_engine
from ..deps import (
    CurrentUser,
    CurrentUserLenient,
    client_ip,
    fetch_user_by_id,
    fetch_user_by_username,
)
from ..redis_client import get_redis
from ..security import (
    decrypt_totp_secret,
    encrypt_totp_secret,
    hash_password,
    new_totp_secret,
    totp_provisioning_uri,
    validate_new_password,
    verify_password,
    verify_totp,
)
from ..sessions import (
    COOKIE_KWARGS,
    SESSION_COOKIE,
    create_session,
    revoke_all_for_user,
    revoke_session,
)

log = logging.getLogger("kuloko.auth")
router = APIRouter(prefix="/api/auth", tags=["auth"])

_CHALLENGE_TTL = 300  # seconds a pending-TOTP challenge stays valid
_CHALLENGE_MAX_ATTEMPTS = 5


class LoginBody(BaseModel):
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=1024)


class TotpBody(BaseModel):
    challenge: str = Field(min_length=1, max_length=128)
    code: str = Field(min_length=6, max_length=16)


class PasswordBody(BaseModel):
    current_password: str = Field(min_length=1, max_length=1024)
    new_password: str = Field(min_length=1, max_length=1024)


class EnrollVerifyBody(BaseModel):
    code: str = Field(min_length=6, max_length=16)


def _ckey(token: str) -> str:
    return f"kuloko:totp:challenge:{token}"


async def _establish_session(user: dict, request: Request, *, via_totp: bool) -> JSONResponse:
    settings = get_settings()
    token = await create_session(
        get_redis(),
        str(user["id"]),
        ttl_seconds=settings.session_ttl_seconds,
        idle_seconds=settings.session_idle_seconds,
    )
    async with get_engine().begin() as conn:
        await conn.execute(
            text("UPDATE users SET last_login_at = now() WHERE id = :id"),
            {"id": str(user["id"])},
        )
    await audit(
        "auth.login.success",
        actor_user_id=user["id"],
        ip=client_ip(request),
        user_agent=request.headers.get("user-agent"),
        detail={"totp": via_totp},
    )
    resp = JSONResponse(
        {
            "status": "ok",
            "username": user["username"],
            "must_change_password": user["must_change_password"],
        }
    )
    resp.set_cookie(
        SESSION_COOKIE, token, max_age=settings.session_ttl_seconds, **COOKIE_KWARGS
    )
    return resp


@router.post("/login")
async def login(body: LoginBody, request: Request):
    r = get_redis()
    uname = body.username.strip().lower()
    ip = client_ip(request)
    ua = request.headers.get("user-agent")

    if await ratelimit.locked_ttl(r, "user", uname) or await ratelimit.locked_ttl(r, "ip", ip):
        await audit(
            "auth.login.failure", ip=ip, user_agent=ua, success=False,
            detail={"username": uname, "locked": True},
        )
        raise HTTPException(status_code=429, detail="temporarily locked")

    user = await fetch_user_by_username(uname)
    password_ok = verify_password(user["password_hash"] if user else None, body.password)

    if user is None or not user["is_active"] or not password_ok:
        lock_u = await ratelimit.register_failure(r, "user", uname)
        lock_i = await ratelimit.register_failure(r, "ip", ip)
        await audit(
            "auth.login.failure",
            actor_user_id=user["id"] if user else None,
            ip=ip, user_agent=ua, success=False,
            detail={"username": uname},
        )
        if lock_u or lock_i:
            await audit(
                "auth.lockout",
                actor_user_id=user["id"] if user else None,
                ip=ip, user_agent=ua, success=False,
                detail={"username": uname, "lock_seconds": max(lock_u, lock_i)},
            )
        raise HTTPException(status_code=401, detail="invalid credentials")

    await ratelimit.reset_failures(r, "user", uname)

    if user["totp_enabled"]:
        # Password verified but login is NOT complete: no session cookie yet.
        challenge = secrets.token_urlsafe(32)
        await r.set(
            _ckey(challenge),
            json.dumps({"user_id": str(user["id"]), "attempts": 0}),
            ex=_CHALLENGE_TTL,
        )
        return {"status": "totp_required", "challenge": challenge}

    return await _establish_session(user, request, via_totp=False)


@router.post("/totp")
async def totp_complete(body: TotpBody, request: Request):
    r = get_redis()
    ip = client_ip(request)
    ua = request.headers.get("user-agent")

    raw = await r.get(_ckey(body.challenge))
    if raw is None:
        raise HTTPException(status_code=401, detail="challenge expired")
    state = json.loads(raw)
    user = await fetch_user_by_id(state["user_id"])
    if user is None or not user["is_active"] or not user["totp_enabled"]:
        await r.delete(_ckey(body.challenge))
        raise HTTPException(status_code=401, detail="challenge invalid")

    secret = decrypt_totp_secret(user["totp_secret"] or "")
    if secret is None or not verify_totp(secret, body.code):
        state["attempts"] += 1
        if state["attempts"] >= _CHALLENGE_MAX_ATTEMPTS:
            await r.delete(_ckey(body.challenge))
        else:
            await r.set(_ckey(body.challenge), json.dumps(state), keepttl=True)
        lock = await ratelimit.register_failure(r, "user", user["username"].lower())
        await audit(
            "auth.login.failure", actor_user_id=user["id"], ip=ip, user_agent=ua,
            success=False, detail={"username": user["username"], "stage": "totp"},
        )
        if lock:
            await audit(
                "auth.lockout", actor_user_id=user["id"], ip=ip, user_agent=ua,
                success=False, detail={"username": user["username"], "lock_seconds": lock},
            )
        raise HTTPException(status_code=401, detail="invalid code")

    await r.delete(_ckey(body.challenge))
    await ratelimit.reset_failures(r, "user", user["username"].lower())
    return await _establish_session(user, request, via_totp=True)


@router.post("/logout")
async def logout(ctx: CurrentUserLenient):
    await revoke_session(get_redis(), ctx.token)
    await audit(
        "auth.logout", actor_user_id=ctx.user["id"], ip=ctx.ip, user_agent=ctx.user_agent
    )
    resp = JSONResponse({"status": "ok"})
    resp.delete_cookie(SESSION_COOKIE, path=COOKIE_KWARGS["path"])
    return resp


@router.get("/me")
async def me(ctx: CurrentUserLenient):
    from ..rbac import effective_levels, effective_permissions  # local import avoids a cycle

    u = ctx.user
    perms = sorted(await effective_permissions(u["id"]))
    body = {
        "id": str(u["id"]),
        "username": u["username"],
        "display_name": u["display_name"],
        "email": u["email"],
        "totp_enabled": u["totp_enabled"],
        "must_change_password": u["must_change_password"],
        # The UI hides nav items without the matching slug (WP6).
        "permissions": perms,
        # WP1a-0: max clearance rank across groups; floor is Unclassified.
        # Gating (retrieval fan-out, downloads) lands in WP1a-2/3.
        # WP-AC3a: `clearance` is the most sensitive HELD level (display);
        # `levels` is the held set, which is what decides access.
        **(lambda lv: {"clearance": lv.top, "levels": lv.public()})(
            await effective_levels(u["id"])),
    }
    # WP-UX5 (UX5-γ): how many administrators the appliance has, for the
    # standing single-administrator banner. Rides /me because the session
    # provider already calls it on every screen — no new route, no extra
    # request, and the banner needs to be app-wide.
    #
    # GATED ON groups.manage DELIBERATELY. Telling every records officer that
    # the appliance has exactly one administrator is a disclosure with no
    # upside: they cannot act on it, and the banner's own text ("add a second
    # administrator") is addressed to someone who can. Absent for everyone
    # else, so no field, no placeholder, no count.
    if ADMIN_SLUG in perms:
        async with get_engine().connect() as conn:
            body["admin_count"] = len(await admin_principals(conn))
    return body


@router.post("/password")
async def change_password(body: PasswordBody, ctx: CurrentUserLenient, request: Request):
    u = ctx.user
    if not verify_password(u["password_hash"], body.current_password):
        await audit(
            "user.password.changed", actor_user_id=u["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"reason": "current password incorrect"},
        )
        raise HTTPException(status_code=401, detail="current password incorrect")
    err = validate_new_password(body.new_password, u["username"])
    if err:
        raise HTTPException(status_code=422, detail=err)
    # USR-05: a forced change exists so the admin, and whatever carried the
    # temp password, no longer knows the credential. Typing the same one back
    # in defeated that while the audit row said it worked. Checked after the
    # policy, against the hash already verified above.
    if verify_password(u["password_hash"], body.new_password):
        raise HTTPException(
            status_code=422, detail="new password must differ from the current one"
        )

    async with get_engine().begin() as conn:
        await conn.execute(
            text(
                "UPDATE users SET password_hash = :h, must_change_password = false "
                "WHERE id = :id"
            ),
            {"h": hash_password(body.new_password), "id": str(u["id"])},
        )
    # Instant revocation of every session (including this one), then re-issue
    # so the caller stays logged in on a fresh token.
    await revoke_all_for_user(get_redis(), str(u["id"]))
    await audit(
        "user.password.changed", actor_user_id=u["id"], ip=ctx.ip,
        user_agent=ctx.user_agent,
    )
    user = await fetch_user_by_id(str(u["id"]))
    return await _establish_session(user, request, via_totp=False)


@router.post("/totp/enroll")
async def totp_enroll(ctx: CurrentUserLenient):
    u = ctx.user
    if u["totp_enabled"]:
        raise HTTPException(status_code=409, detail="TOTP already enabled")
    secret = new_totp_secret()
    async with get_engine().begin() as conn:
        await conn.execute(
            text("UPDATE users SET totp_secret = :s, totp_enabled = false WHERE id = :id"),
            {"s": encrypt_totp_secret(secret), "id": str(u["id"])},
        )
    # Secret + provisioning URI are returned exactly once; the UI renders the
    # QR client-side. Enrolment activates only after /totp/enroll/verify.
    return {
        "secret": secret,
        "otpauth_uri": totp_provisioning_uri(secret, u["username"]),
    }


@router.post("/totp/enroll/verify")
async def totp_enroll_verify(body: EnrollVerifyBody, ctx: CurrentUserLenient):
    u = ctx.user
    if u["totp_enabled"]:
        raise HTTPException(status_code=409, detail="TOTP already enabled")
    secret = decrypt_totp_secret(u["totp_secret"] or "")
    if secret is None:
        raise HTTPException(status_code=400, detail="no pending enrolment")
    if not verify_totp(secret, body.code):
        raise HTTPException(status_code=401, detail="invalid code")
    async with get_engine().begin() as conn:
        await conn.execute(
            text("UPDATE users SET totp_enabled = true WHERE id = :id"),
            {"id": str(u["id"])},
        )
    await audit(
        "auth.totp.enrolled", actor_user_id=u["id"], ip=ctx.ip, user_agent=ctx.user_agent
    )
    return {"status": "ok"}
