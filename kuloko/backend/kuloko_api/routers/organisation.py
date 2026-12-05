"""WP-AC5F-1 — Admin → Organisation, the first run, and the starter packs.

docs/WP-AC5F_FirstRun_Kickoff.md §3.1-§3.3, §3.5-§3.7.

- GET /api/appliance/public: the organisation name only, for the login page
  (no session). Nothing else about the appliance is public.
- GET /api/appliance/profile: any session — name, industry, features, first
  run state. Screens use it to show only what the organisation uses.
- PUT /api/appliance/profile: policies.manage (an Administrators-only slug,
  the Models & Policies gate). Audited. Turning restricted cases OFF is
  refused while any case is open, closed or archived (decision 2).
- GET /api/appliance/starter-packs[/{id}]: policies.manage. Plain data; the
  first-run screens apply a pack through the SAME audited endpoints the admin
  screens use (roles, labels, levels, case types). No back door here.

Enforcement never reads the profile (profile.py docstring).
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..access import live_case_count
from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext, CurrentUser
from ..profile import INDUSTRIES, get_profile, save_profile
from ..rbac import require

router = APIRouter(prefix="/api/appliance", tags=["organisation"])

PACK_DIR = Path(__file__).resolve().parent.parent / "starter_packs"
CASES_LIVE_REFUSAL = ("Restricted cases can be turned off only when none is open, closed or "
                      "archived. Retire them first.")


def _packs() -> dict[str, dict]:
    out = {}
    for f in sorted(PACK_DIR.glob("*.json")):
        pack = json.loads(f.read_text(encoding="utf-8"))
        out[pack["id"]] = pack
    return out


def _public(profile: dict) -> dict:
    return {"organisation_name": profile["organisation_name"], "industry": profile["industry"],
            "features": profile["features"], "first_run": profile["first_run"]}


@router.get("/public")
async def public_profile():
    """The organisation name, for the login page. Nothing else."""
    async with get_engine().connect() as conn:
        return {"organisation_name": (await get_profile(conn))["organisation_name"]}


@router.get("/profile")
async def read_profile(ctx: CurrentUser):
    async with get_engine().connect() as conn:
        return _public(await get_profile(conn))


class FeaturesBody(BaseModel):
    restricted_cases: bool | None = None


class ProfileBody(BaseModel):
    organisation_name: str | None = Field(default=None, max_length=120)
    industry: str | None = None
    features: FeaturesBody | None = None
    first_run: str | None = Field(default=None, pattern="^(done|skipped)$")


@router.put("/profile")
async def update_profile(body: ProfileBody,
                         ctx: AuthContext = Depends(require("policies.manage"))):
    if body.industry is not None and body.industry not in INDUSTRIES:
        raise HTTPException(status_code=422, detail="unknown industry")
    async with get_engine().begin() as conn:
        old = await get_profile(conn)
        new = json.loads(json.dumps(old))
        if body.organisation_name is not None:
            new["organisation_name"] = body.organisation_name.strip() or None
        if body.industry is not None:
            new["industry"] = body.industry
        if body.features is not None and body.features.restricted_cases is not None:
            turning_off = old["features"]["restricted_cases"] and not body.features.restricted_cases
            if turning_off and await live_case_count(conn):
                raise HTTPException(status_code=409, detail=CASES_LIVE_REFUSAL)
            new["features"]["restricted_cases"] = body.features.restricted_cases
        if body.first_run is not None:
            new["first_run"] = body.first_run
            new["first_run_by"] = str(ctx.user["id"])
            new["first_run_at"] = datetime.now(timezone.utc).isoformat()
        await save_profile(conn, new, ctx.user["id"])
        saved = await get_profile(conn)
    changed = {k: {"old": old.get(k), "new": saved.get(k)}
               for k in ("organisation_name", "industry", "features", "first_run")
               if old.get(k) != saved.get(k)}
    if changed:
        await audit("appliance.profile.updated", actor_user_id=ctx.user["id"], ip=ctx.ip,
                    user_agent=ctx.user_agent, target_type="appliance", target_id="profile",
                    detail=changed)
    return _public(saved)


@router.get("/starter-packs")
async def list_packs(ctx: AuthContext = Depends(require("policies.manage"))):
    return {"packs": [{"id": p["id"], "name": p["name"], "description": p["description"],
                       "restricted_cases": p["restricted_cases"]}
                      for p in _packs().values()]}


@router.get("/starter-packs/{pack_id}")
async def get_pack(pack_id: str, ctx: AuthContext = Depends(require("policies.manage"))):
    pack = _packs().get(pack_id)
    if pack is None:
        raise HTTPException(status_code=404, detail="starter pack not found")
    return pack
