"""Redis-backed opaque-token sessions — WP2 groundwork, wired to /api/auth/*
in WP3.

Decided architecture (do not relitigate): opaque tokens in Redis, HttpOnly +
Secure + SameSite=Strict cookies. Not JWTs — instant revocation beats
statelessness on an appliance.

Layout:
  kuloko:sess:<token>       JSON {user_id, created_at, absolute_deadline}
                            key TTL = idle timeout (refreshed on access,
                            capped by the absolute deadline)
  kuloko:sess:user:<uuid>   SET of the user's live tokens (for instant
                            revoke-all on deactivation / password reset)
"""

import json
import secrets
import time

import redis.asyncio as redis

SESSION_COOKIE = "kuloko_session"
# Passed to Response.set_cookie in WP3. SameSite=Strict + HttpOnly + Secure is
# the CSRF/XSS posture checked in WP7.
COOKIE_KWARGS = {"httponly": True, "secure": True, "samesite": "strict", "path": "/"}


def _skey(token: str) -> str:
    return f"kuloko:sess:{token}"


def _ukey(user_id: str) -> str:
    return f"kuloko:sess:user:{user_id}"


async def create_session(
    r: redis.Redis, user_id: str, *, ttl_seconds: int, idle_seconds: int
) -> str:
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    data = {"user_id": str(user_id), "created_at": now, "absolute_deadline": now + ttl_seconds}
    pipe = r.pipeline()
    pipe.set(_skey(token), json.dumps(data), ex=min(idle_seconds, ttl_seconds))
    pipe.sadd(_ukey(user_id), token)
    pipe.expire(_ukey(user_id), ttl_seconds)
    await pipe.execute()
    return token


async def get_session(r: redis.Redis, token: str, *, idle_seconds: int) -> dict | None:
    """Return the session record, refreshing the idle window — or None if the
    token is unknown, idle-expired (Redis TTL lapsed) or past its absolute
    deadline."""
    raw = await r.get(_skey(token))
    if raw is None:
        return None
    data = json.loads(raw)
    now = int(time.time())
    if now >= data["absolute_deadline"]:
        await revoke_session(r, token)
        return None
    await r.expire(_skey(token), min(idle_seconds, data["absolute_deadline"] - now))
    return data


async def revoke_session(r: redis.Redis, token: str) -> None:
    raw = await r.get(_skey(token))
    pipe = r.pipeline()
    pipe.delete(_skey(token))
    if raw is not None:
        try:
            pipe.srem(_ukey(json.loads(raw)["user_id"]), token)
        except (ValueError, KeyError):
            pass
    await pipe.execute()


async def revoke_all_for_user(r: redis.Redis, user_id: str) -> int:
    """Instant revocation of every live session for a user (deactivation,
    password reset). Returns the number of sessions revoked."""
    tokens = await r.smembers(_ukey(user_id))
    pipe = r.pipeline()
    for t in tokens:
        pipe.delete(_skey(t))
    pipe.delete(_ukey(user_id))
    await pipe.execute()
    return len(tokens)
