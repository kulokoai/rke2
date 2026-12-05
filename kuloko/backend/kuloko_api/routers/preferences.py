"""/api/preferences — small per-user settings blob (SQLite UserPreference
replacement). Lenient auth: preferences load on any authenticated page."""

import json

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..db import get_engine
from ..deps import CurrentUserLenient

router = APIRouter(prefix="/api/preferences", tags=["preferences"])

_MAX_PREFS_BYTES = 32 * 1024


class PrefsBody(BaseModel):
    prefs: dict = Field(default_factory=dict)


@router.get("")
async def get_preferences(ctx: CurrentUserLenient):
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT prefs FROM user_preferences WHERE user_id = :uid"),
                {"uid": str(ctx.user["id"])},
            )
        ).first()
    return {"prefs": row[0] if row else {}}


@router.put("")
async def put_preferences(body: PrefsBody, ctx: CurrentUserLenient):
    raw = json.dumps(body.prefs)
    if len(raw) > _MAX_PREFS_BYTES:
        from fastapi import HTTPException

        raise HTTPException(status_code=422, detail="preferences too large")
    async with get_engine().begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO user_preferences (user_id, prefs) "
                "VALUES (:uid, CAST(:p AS jsonb)) "
                "ON CONFLICT (user_id) DO UPDATE SET prefs = CAST(:p AS jsonb), "
                "updated_at = now()"
            ),
            {"uid": str(ctx.user["id"]), "p": raw},
        )
    return {"status": "ok"}
