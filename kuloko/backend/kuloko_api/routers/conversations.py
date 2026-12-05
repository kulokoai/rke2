"""/api/conversations — per-user chat history (SQLite retirement target).

Owned by the authenticated user; every route scopes rows by user_id. Requires
query.history.view (the wireframe slug for "view own conversation history").

UI-06: a chat can be archived (out of the History list, restorable) or
deleted. Delete is a soft delete — deleted_at is stamped, the row and its
messages stay, and every route here treats it as not found (0025).
"""

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext
from ..rbac import require

router = APIRouter(prefix="/api/conversations", tags=["conversations"])


class CreateConversationBody(BaseModel):
    title: str = Field(default="New conversation", max_length=256)


class AppendMessageBody(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(min_length=1, max_length=100_000)
    metadata: dict | None = None


class UpdateBody(BaseModel):
    """PATCH: rename, archive/restore, or both."""
    title: str | None = Field(default=None, min_length=1, max_length=256)
    archived: bool | None = None


# THE predicate for "this caller's live chat" — every route goes through it,
# so a deleted chat can never be opened, appended to, renamed or archived.
_LIVE = "user_id = :uid AND deleted_at IS NULL"


async def _owned(conversation_id: str, user_id) -> dict:
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(f"SELECT * FROM conversations WHERE id = :id AND {_LIVE}"),
                {"id": conversation_id, "uid": str(user_id)},
            )
        ).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="conversation not found")
    return dict(row)


LIST_LIMIT = 200


def _like_pattern(q: str) -> str:
    """CHT-13: a literal substring match — the user's % and _ are not
    wildcards."""
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


@router.get("")
async def list_conversations(
    ctx: AuthContext = Depends(require("query.history.view")),
    include_messages: bool = False,
    q: str | None = Query(default=None, max_length=200),
    archived: bool = False,
):
    # CHT-13: optional search over the caller's OWN titles and message text.
    # Same user_id scope as the plain list — it can only narrow it.
    # UI-06: the History list is live, unarchived chats; ?archived=true lists
    # the archived ones instead. Deleted chats are never listed.
    needle = (q or "").strip()
    where = "c.user_id = :uid AND c.deleted_at IS NULL AND c.archived_at IS " + (
        "NOT NULL" if archived else "NULL"
    )
    params: dict = {"uid": str(ctx.user["id"]), "lim": LIST_LIMIT}
    if needle:
        where += (
            " AND (c.title ILIKE :q ESCAPE '\\' OR EXISTS ("
            "SELECT 1 FROM conversation_messages sm "
            "WHERE sm.conversation_id = c.id AND sm.content ILIKE :q ESCAPE '\\'))"
        )
        params["q"] = _like_pattern(needle)
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT c.id, c.title, c.created_at, c.updated_at, c.archived_at, "
                    "(SELECT count(*) FROM conversation_messages m "
                    " WHERE m.conversation_id = c.id) AS message_count "
                    f"FROM conversations c WHERE {where} "
                    "ORDER BY c.updated_at DESC LIMIT :lim"
                ),
                params,
            )
        ).mappings().all()
        convos = [dict(r) for r in rows]
        if include_messages and convos:
            # CHT-14: only the messages of the conversations actually listed
            # (it used to load every message the user ever had). The UI no
            # longer asks for this; it stays for older callers.
            msgs = (
                await conn.execute(
                    text(
                        "SELECT m.id, m.conversation_id, m.role, m.content, "
                        "m.metadata, m.created_at "
                        "FROM conversation_messages m "
                        "JOIN conversations c ON c.id = m.conversation_id "
                        "WHERE c.user_id = :uid AND c.deleted_at IS NULL "
                        "AND CAST(m.conversation_id AS text) = ANY(:ids) "
                        "ORDER BY m.id"
                    ),
                    {"uid": str(ctx.user["id"]),
                     "ids": [str(c["id"]) for c in convos]},
                )
            ).mappings().all()
            by_convo: dict = {}
            for m in msgs:
                by_convo.setdefault(str(m["conversation_id"]), []).append(dict(m))
            for c in convos:
                c["messages"] = by_convo.get(str(c["id"]), [])
    return {"conversations": convos}


@router.post("", status_code=201)
async def create_conversation(
    body: CreateConversationBody, ctx: AuthContext = Depends(require("query.history.view"))
):
    async with get_engine().begin() as conn:
        row = (
            await conn.execute(
                text(
                    "INSERT INTO conversations (user_id, title) "
                    "VALUES (:uid, :t) RETURNING id, title, created_at, updated_at"
                ),
                {"uid": str(ctx.user["id"]), "t": body.title},
            )
        ).mappings().first()
    return dict(row)


@router.get("/{conversation_id}")
async def get_conversation(
    conversation_id: str, ctx: AuthContext = Depends(require("query.history.view"))
):
    convo = await _owned(conversation_id, ctx.user["id"])
    async with get_engine().connect() as conn:
        msgs = (
            await conn.execute(
                text(
                    "SELECT id, role, content, metadata, created_at "
                    "FROM conversation_messages WHERE conversation_id = :id "
                    "ORDER BY id"
                ),
                {"id": conversation_id},
            )
        ).mappings().all()
    return {**convo, "messages": [dict(m) for m in msgs]}


@router.post("/{conversation_id}/messages", status_code=201)
async def append_message(
    conversation_id: str, body: AppendMessageBody,
    ctx: AuthContext = Depends(require("query.history.view")),
):
    import json as _json

    await _owned(conversation_id, ctx.user["id"])
    async with get_engine().begin() as conn:
        row = (
            await conn.execute(
                text(
                    "INSERT INTO conversation_messages "
                    "(conversation_id, role, content, metadata) "
                    "VALUES (:cid, :r, :c, CAST(:m AS jsonb)) RETURNING id"
                ),
                {"cid": conversation_id, "r": body.role, "c": body.content,
                 "m": _json.dumps(body.metadata) if body.metadata is not None else None},
            )
        ).first()
        await conn.execute(
            # UI-06: continuing an archived chat brings it back to History.
            text("UPDATE conversations SET updated_at = now(), archived_at = NULL "
                 "WHERE id = :id"),
            {"id": conversation_id},
        )
    return {"id": row[0]}


@router.patch("/{conversation_id}")
async def update_conversation(
    conversation_id: str, body: UpdateBody,
    ctx: AuthContext = Depends(require("query.history.view")),
):
    if body.title is None and body.archived is None:
        raise HTTPException(status_code=422, detail="nothing to change")
    await _owned(conversation_id, ctx.user["id"])
    sets: list[str] = []
    params: dict = {"id": conversation_id}
    if body.title is not None:
        sets.append("title = :t")
        params["t"] = body.title
    if body.archived is not None:
        sets.append("archived_at = now()" if body.archived else "archived_at = NULL")
    async with get_engine().begin() as conn:
        await conn.execute(
            # CHT-22: a rename is not activity — it must not move an old chat
            # to the top of the timeline people use to find it. Neither is an
            # archive or a restore (UI-06).
            text(f"UPDATE conversations SET {', '.join(sets)} WHERE id = :id"),
            params,
        )
    if body.archived is not None:
        await audit(
            "conversation.archive" if body.archived else "conversation.restore",
            actor_user_id=ctx.user["id"], ip=ctx.ip, user_agent=ctx.user_agent,
            target_type="conversation", target_id=conversation_id,
        )
    return {"status": "ok"}


@router.delete("/{conversation_id}")
async def delete_conversation(
    conversation_id: str, ctx: AuthContext = Depends(require("query.history.view"))
):
    """UI-06: removes the chat from its owner's view. A soft delete — the row
    and its messages are kept (deleted_at), so records retention is not
    affected — and audited, which the old hard DELETE was not."""
    await _owned(conversation_id, ctx.user["id"])
    async with get_engine().begin() as conn:
        await conn.execute(
            text("UPDATE conversations SET deleted_at = now() WHERE id = :id"),
            {"id": conversation_id},
        )
    await audit(
        "conversation.delete", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="conversation",
        target_id=conversation_id,
    )
    return {"status": "ok"}


# ── Chat images: the photo a user added to a search, kept for their history ──
#
# POST /api/conversations/images        — store one photo (query.run, audited)
# GET  /api/conversations/images/{id}   — the photo, to the user who added it
#
# Stored as <chat_images_dir>/<user_id>/<sha256>.<ext>. A read only ever looks
# in the caller's own folder, so another user's id, a malformed id and a
# missing file all get the same 404 (D4).

import hashlib as _hashlib
import re as _re
from pathlib import Path as _Path

from fastapi import File as _File, UploadFile as _UploadFile
from fastapi.responses import FileResponse as _FileResponse

from ..config import get_settings as _get_settings

_EXT_BY_TYPE = {
    "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif",
    "image/bmp": "bmp", "image/webp": "webp",
}
_TYPE_BY_EXT = {v: k for k, v in _EXT_BY_TYPE.items()}
_IMAGE_ID = _re.compile(r"^[0-9a-f]{64}\.(jpg|png|gif|bmp|webp)$")


def _sniff(data: bytes) -> str | None:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if data.startswith(b"BM"):
        return "image/bmp"
    if len(data) >= 12 and data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _user_dir(user_id) -> _Path:
    return _Path(_get_settings().chat_images_dir) / str(user_id)


@router.post("/images", status_code=201)
async def upload_chat_image(
    file: _UploadFile = _File(),
    ctx: AuthContext = Depends(require("query.run")),
):
    cap = _get_settings().face_max_bytes
    data = await file.read(cap + 1)
    if len(data) > cap:
        raise HTTPException(status_code=413, detail="image is too large")
    content_type = _sniff(data) if data else None
    if content_type is None:
        raise HTTPException(
            status_code=422, detail="unsupported image — use JPEG, PNG, WebP, GIF, or BMP"
        )
    digest = _hashlib.sha256(data).hexdigest()
    image_id = f"{digest}.{_EXT_BY_TYPE[content_type]}"
    folder = _user_dir(ctx.user["id"])
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / image_id
    if not path.is_file():
        tmp = folder / f".{image_id}.tmp"
        tmp.write_bytes(data)
        tmp.replace(path)
    await audit(
        "chat.image.save",
        actor_user_id=ctx.user["id"],
        ip=ctx.ip,
        user_agent=ctx.user_agent,
        target_type="chat_image",
        target_id=image_id,
        detail={"bytes": len(data), "content_type": content_type},
    )
    return {"id": image_id}


@router.get("/images/{image_id}")
async def get_chat_image(
    image_id: str, ctx: AuthContext = Depends(require("query.history.view"))
):
    path = _user_dir(ctx.user["id"]) / image_id if _IMAGE_ID.match(image_id) else None
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="not found")
    return _FileResponse(path, media_type=_TYPE_BY_EXT[image_id.rsplit(".", 1)[1]])
