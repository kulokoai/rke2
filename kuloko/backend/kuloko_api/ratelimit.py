"""Login rate limiting / lockout — Redis counters, per-user and per-IP.

Policy (WP3): 5 failures within a 15-minute window locks the identity for
15 minutes, doubling on each consecutive lockout up to 1 hour (backoff).
Per-IP threshold is higher (20) so one noisy account on a shared LAN IP does
not lock out colleagues. Counters reset on successful login.

Keys:
  kuloko:rl:{kind}:{ident}    failure counter (EXPIRE = window)
  kuloko:lock:{kind}:{ident}  active lock     (EXPIRE = lock duration)
  kuloko:lockn:{kind}:{ident} consecutive-lockout count (24h) — drives backoff
"""

import redis.asyncio as redis

WINDOW_SECONDS = 15 * 60
USER_THRESHOLD = 5
IP_THRESHOLD = 20
BASE_LOCK_SECONDS = 15 * 60
MAX_LOCK_SECONDS = 60 * 60

_THRESHOLDS = {"user": USER_THRESHOLD, "ip": IP_THRESHOLD}


def _rl(kind: str, ident: str) -> str:
    return f"kuloko:rl:{kind}:{ident}"


def _lock(kind: str, ident: str) -> str:
    return f"kuloko:lock:{kind}:{ident}"


def _lockn(kind: str, ident: str) -> str:
    return f"kuloko:lockn:{kind}:{ident}"


async def locked_ttl(r: redis.Redis, kind: str, ident: str | None) -> int:
    """Seconds remaining on an active lock, or 0 if not locked."""
    if not ident:
        return 0
    ttl = await r.ttl(_lock(kind, ident))
    return max(ttl, 0)


async def register_failure(r: redis.Redis, kind: str, ident: str | None) -> int:
    """Record one failure. Returns the lock duration in seconds if THIS
    failure crossed the threshold and created a lock, else 0."""
    if not ident:
        return 0
    n = await r.incr(_rl(kind, ident))
    if n == 1:
        await r.expire(_rl(kind, ident), WINDOW_SECONDS)
    if n < _THRESHOLDS[kind]:
        return 0
    lockn = await r.incr(_lockn(kind, ident))
    await r.expire(_lockn(kind, ident), 24 * 3600)
    duration = min(BASE_LOCK_SECONDS * (2 ** (lockn - 1)), MAX_LOCK_SECONDS)
    pipe = r.pipeline()
    pipe.set(_lock(kind, ident), "1", ex=duration)
    pipe.delete(_rl(kind, ident))
    await pipe.execute()
    return duration


async def reset_failures(r: redis.Redis, kind: str, ident: str | None) -> None:
    if not ident:
        return
    await r.delete(_rl(kind, ident), _lockn(kind, ident))


async def clear_lock(r: redis.Redis, kind: str, ident: str | None) -> bool:
    """USR-04: an administrator's unlock. Unlike reset_failures (a successful
    login, which can only happen when NOT locked) this also deletes the active
    lock key, which login checks first. Returns whether a lock was active."""
    if not ident:
        return False
    was_locked = bool(await r.exists(_lock(kind, ident)))
    await r.delete(_rl(kind, ident), _lock(kind, ident), _lockn(kind, ident))
    return was_locked


async def locked_ttls(r: redis.Redis, kind: str, idents: list[str]) -> list[int]:
    """USR-04: locked_ttl for many identities in one round trip (the Users
    list). Same semantics: seconds remaining, 0 when not locked."""
    if not idents:
        return []
    pipe = r.pipeline()
    for ident in idents:
        pipe.ttl(_lock(kind, ident))
    return [max(int(t), 0) for t in await pipe.execute()]
