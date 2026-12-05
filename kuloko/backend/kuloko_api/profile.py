"""WP-AC5F-1 — the organisation profile: one record in appliance_policies.

docs/WP-AC5F_FirstRun_Kickoff.md §3.1, §3.3, §3.7. What kind of organisation
this appliance serves, its name, whether restricted cases are switched on,
and whether the first run has happened. Screens read it to show only what
the organisation uses. ENFORCEMENT NEVER READS IT: who may see a document is
decided by the coverage predicate alone (access.py); the switch only hides
screens and refuses creating a case.
"""

from __future__ import annotations

import json

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

PROFILE_KEY = "appliance.profile"
INDUSTRIES = ("police", "education", "shipping", "legal", "hr", "general")
FIRST_RUN_STATES = ("pending", "done", "skipped")
CASES_OFF = "Restricted cases are turned off on this appliance."

# What a missing row means: today's behaviour (police wording, cases on), and
# no first run — an appliance that predates the profile is never interrupted.
DEFAULT_PROFILE: dict = {
    "organisation_name": None,
    "industry": "police",
    "features": {"restricted_cases": True},
    "first_run": "skipped",
}


def normalise(value) -> dict:
    """A stored value, made whole: unknown keys dropped, missing ones defaulted."""
    v = value if isinstance(value, dict) else {}
    feats = v.get("features") if isinstance(v.get("features"), dict) else {}
    name = v.get("organisation_name")
    return {
        "organisation_name": name.strip() if isinstance(name, str) and name.strip() else None,
        "industry": v.get("industry") if v.get("industry") in INDUSTRIES else "police",
        "features": {"restricted_cases": bool(feats.get("restricted_cases", True))},
        "first_run": v.get("first_run") if v.get("first_run") in FIRST_RUN_STATES else "skipped",
        **({"first_run_by": v["first_run_by"]} if v.get("first_run_by") else {}),
        **({"first_run_at": v["first_run_at"]} if v.get("first_run_at") else {}),
    }


async def get_profile(conn: AsyncConnection) -> dict:
    row = (await conn.execute(
        text("SELECT value FROM appliance_policies WHERE key = :k"),
        {"k": PROFILE_KEY})).first()
    return normalise(row[0] if row else DEFAULT_PROFILE)


async def cases_enabled(conn: AsyncConnection) -> bool:
    return (await get_profile(conn))["features"]["restricted_cases"]


async def save_profile(conn: AsyncConnection, profile: dict, user_id) -> None:
    await conn.execute(
        text("UPDATE appliance_policies SET value = CAST(:v AS jsonb), updated_at = now(), "
             "updated_by = :u WHERE key = :k"),
        {"v": json.dumps(normalise(profile)), "u": str(user_id) if user_id else None,
         "k": PROFILE_KEY})
