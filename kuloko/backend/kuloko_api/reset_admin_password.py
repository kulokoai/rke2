"""Host-side recovery: reset an existing administrator password.

    docker exec kuloko-api python -m kuloko_api.reset_admin_password [--username NAME]

Unlike bootstrap, this REQUIRES the account to already exist (bootstrap
refuses once Administrators has a member). It:

- writes a new argon2id hash
- sets must_change_password=true (first login forces a change)
- reactivates the account
- restores Administrators + All Users membership if missing
- revokes live sessions
- clears login lockout counters for that username

Password source (never a fixed default):
  KULOKO_RESET_PASSWORD, else KULOKO_BOOTSTRAP_PASSWORD, else generated
  and printed exactly once to the operator's terminal.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import re
import secrets
import sys

from sqlalchemy import text

from .audit import audit
from .db import get_engine
from .redis_client import close_redis, get_redis
from .security import MIN_PASSWORD_LENGTH, hash_password, validate_new_password
from .sessions import revoke_all_for_user


async def _clear_user_lockout(username: str) -> None:
    ident = username.strip().lower()
    r = get_redis()
    await r.delete(
        f"kuloko:rl:user:{ident}",
        f"kuloko:lock:user:{ident}",
        f"kuloko:lockn:user:{ident}",
    )


async def _run(username: str, password: str, generated: bool) -> int:
    engine = get_engine()
    async with engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT id, username, is_active FROM users "
                    "WHERE lower(username) = lower(:u)"
                ),
                {"u": username},
            )
        ).mappings().first()
    if row is None:
        print(
            f"REFUSED: no user named {username!r}. "
            "This command resets an existing account; it does not create one.",
            file=sys.stderr,
        )
        return 2

    user_id = str(row["id"])
    canonical = row["username"]

    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE users SET password_hash = :h, must_change_password = true, "
                "is_active = true WHERE id = :id"
            ),
            {"h": hash_password(password), "id": user_id},
        )
        await conn.execute(
            text(
                "INSERT INTO group_members (group_id, user_id) "
                "SELECT g.id, :uid FROM groups g "
                "WHERE g.name IN ('Administrators', 'All Users') "
                "ON CONFLICT DO NOTHING"
            ),
            {"uid": user_id},
        )

    revoked = await revoke_all_for_user(get_redis(), user_id)
    await _clear_user_lockout(canonical)
    await audit(
        "user.password.reset",
        actor_user_id=user_id,
        target_type="user",
        target_id=user_id,
        detail={"username": canonical, "host_reset": True, "sessions_revoked": revoked},
    )

    print(f"Password reset for administrator: {canonical}")
    print("Account is active, Administrators membership restored, sessions revoked.")
    if generated:
        print(f"Temporary password (change forced at first login): {password}")
    else:
        print("Password taken from the environment (change forced at first login).")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="python -m kuloko_api.reset_admin_password",
        description="Reset an existing administrator password (host recovery).",
    )
    parser.add_argument("--username", default="admin")
    args = parser.parse_args()

    if not re.fullmatch(r"[a-zA-Z0-9._-]{3,64}", args.username):
        print("Invalid username (3-64 chars: letters, digits, . _ -)", file=sys.stderr)
        return 2

    env_pw = os.environ.get("KULOKO_RESET_PASSWORD") or os.environ.get(
        "KULOKO_BOOTSTRAP_PASSWORD"
    )
    generated = env_pw is None
    password = env_pw or secrets.token_urlsafe(16)
    err = validate_new_password(password, args.username)
    if env_pw is not None and err:
        print(err, file=sys.stderr)
        return 2
    if generated and len(password) < MIN_PASSWORD_LENGTH:
        print("internal error: generated password too short", file=sys.stderr)
        return 2

    try:
        return asyncio.run(_run(args.username, password, generated))
    finally:
        try:
            asyncio.run(close_redis())
        except RuntimeError:
            # Redis client was bound to the previous loop; the process is exiting.
            pass


if __name__ == "__main__":
    sys.exit(main())
