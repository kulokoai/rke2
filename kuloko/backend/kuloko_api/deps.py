"""FastAPI dependencies: resolve the session cookie to a live user.

Two flavours:
  CurrentUser        — strict: rejects with 403 password_change_required when
                       must_change_password is set. Use for everything except
                       the endpoints a half-onboarded user legitimately needs.
  CurrentUserLenient — allows must_change_password users; ONLY for
                       /api/auth/me, /api/auth/password, /api/auth/logout.

Both re-read the user row on every request, so deactivation kills a live
session at the next request (WP4 exit test), and revocation in Redis kills it
instantly.
"""

import logging
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from sqlalchemy import text

from .config import get_settings
from .db import get_engine
from .redis_client import get_redis
from .sessions import SESSION_COOKIE, get_session, revoke_session

log = logging.getLogger("kuloko.auth")


@dataclass
class AuthContext:
    user: dict  # row mapping from users
    token: str
    ip: str | None
    user_agent: str | None
    permissions: set[str] | None = None  # populated by rbac.require()


def client_ip(request: Request) -> str | None:
    # Caddy is the only ingress (WP5); it sets X-Forwarded-For. Direct
    # in-network calls fall back to the socket peer.
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else None


async def fetch_user_by_username(username: str) -> dict | None:
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT * FROM users WHERE lower(username) = lower(:u)"),
                {"u": username},
            )
        ).mappings().first()
    return dict(row) if row else None


async def fetch_user_by_id(user_id: str) -> dict | None:
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT * FROM users WHERE id = :id"), {"id": user_id}
            )
        ).mappings().first()
    return dict(row) if row else None


async def _resolve(request: Request) -> AuthContext:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(status_code=401, detail="not authenticated")
    settings = get_settings()
    data = await get_session(
        get_redis(), token, idle_seconds=settings.session_idle_seconds
    )
    if data is None:
        raise HTTPException(status_code=401, detail="session expired")
    user = await fetch_user_by_id(data["user_id"])
    if user is None or not user["is_active"]:
        await revoke_session(get_redis(), token)
        raise HTTPException(status_code=401, detail="account unavailable")
    return AuthContext(
        user=user,
        token=token,
        ip=client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )


async def _resolve_strict(request: Request) -> AuthContext:
    ctx = await _resolve(request)
    if ctx.user["must_change_password"]:
        raise HTTPException(status_code=403, detail="password_change_required")
    return ctx


CurrentUser = Annotated[AuthContext, Depends(_resolve_strict)]
CurrentUserLenient = Annotated[AuthContext, Depends(_resolve)]
