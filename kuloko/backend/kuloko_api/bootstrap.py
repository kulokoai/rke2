"""Bootstrap CLI — the ONLY path that creates the first administrator.

    docker compose ... run --rm kuloko-api python -m kuloko_api.bootstrap [--username NAME]

Rules (CLAUDE.md hard rule 6 — no default credentials, ever):
- Refuses to run if the Administrators group already has a member.
- The password is NEVER a fixed default: it is taken from the
  KULOKO_BOOTSTRAP_PASSWORD environment variable if set (so operators can
  choose one without echoing it), otherwise a random one is generated and
  printed exactly once, to the operator's terminal only.
- The account is created with must_change_password=true; the first login
  forces a change either way.
"""

import argparse
import asyncio
import re
import secrets
import sys

from sqlalchemy import text

from .audit import audit
from .db import get_engine
from .security import hash_password


async def _run(username: str, password: str, generated: bool) -> int:
    engine = get_engine()
    async with engine.connect() as conn:
        existing = (
            await conn.execute(
                text(
                    "SELECT count(*) FROM group_members gm "
                    "JOIN groups g ON g.id = gm.group_id "
                    "WHERE g.name = 'Administrators'"
                )
            )
        ).scalar_one()
    if existing:
        print(
            "REFUSED: an administrator already exists. "
            "Use the admin UI/API (WP4) to manage further accounts.",
            file=sys.stderr,
        )
        return 2

    async with engine.begin() as conn:
        row = (
            await conn.execute(
                text(
                    "INSERT INTO users (username, display_name, password_hash, "
                    "must_change_password) "
                    "VALUES (:u, :d, :h, true) RETURNING id"
                ),
                {"u": username, "d": username, "h": hash_password(password)},
            )
        ).first()
        user_id = row[0]
        await conn.execute(
            text(
                "INSERT INTO group_members (group_id, user_id) "
                "SELECT id, :uid FROM groups WHERE name IN ('Administrators', 'All Users')"
            ),
            {"uid": str(user_id)},
        )

    await audit(
        "user.created",
        actor_user_id=user_id,
        target_type="user",
        target_id=str(user_id),
        detail={"username": username, "bootstrap": True},
    )

    print(f"Administrator account created: {username}")
    if generated:
        # Printed once, to the operator's terminal, by design. Not logged.
        print(f"Temporary password (change forced at first login): {password}")
    else:
        print("Password taken from KULOKO_BOOTSTRAP_PASSWORD (change forced at first login).")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="python -m kuloko_api.bootstrap",
        description="Create the first administrator (refuses if one exists).",
    )
    parser.add_argument("--username", default="admin")
    args = parser.parse_args()

    if not re.fullmatch(r"[a-zA-Z0-9._-]{3,64}", args.username):
        print("Invalid username (3-64 chars: letters, digits, . _ -)", file=sys.stderr)
        return 2

    import os

    env_pw = os.environ.get("KULOKO_BOOTSTRAP_PASSWORD")
    generated = env_pw is None
    password = env_pw or secrets.token_urlsafe(16)
    if env_pw is not None and len(env_pw) < 12:
        print("KULOKO_BOOTSTRAP_PASSWORD must be at least 12 characters.", file=sys.stderr)
        return 2

    return asyncio.run(_run(args.username, password, generated))


if __name__ == "__main__":
    sys.exit(main())
