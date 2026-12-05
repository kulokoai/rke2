"""Face ingest and search.

POST /api/faces/ingest   — copy one image onto the appliance queue and
                           return. OpenCV face recognition and the English description run
                           afterwards, in the API process, and keep going if
                           the browser is gone. Requires source.upload.
                           Classification and compartment follow the document
                           upload rules.
GET  /api/faces/queue    — how many of the CALLER's photos are still waiting.
GET  /api/faces/jobs     — per-photo state of the caller's own jobs (by id).
POST /api/faces/search   — pasted image (OpenCV face recognition) or English text.
                           Requires query.run.
GET  /api/faces/images/  — the stored photo, only when the caller can
                           already see a face from it. Otherwise 404.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from ..audit import audit
from ..compartments import hidden_document_names, user_compartment_set
from ..config import get_settings
from ..db import get_engine
from ..deps import AuthContext
from ..document_identity import display_names
from ..face_queue import enqueue, job_status, queue_status
from ..faces import (
    image_file,
    image_visible,
    media_type_for,
    search_by_image,
    search_by_text,
    sniff_face_image,
    access_filter,
)
from ..rbac import effective_levels, require
from .gateway import _resolve_upload_classification, _resolve_upload_labels

router = APIRouter(prefix="/api/faces", tags=["faces"])


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def _read_image(upload: UploadFile) -> tuple[bytes, str, str]:
    settings = get_settings()
    data = await upload.read(settings.face_max_bytes + 1)
    if len(data) > settings.face_max_bytes:
        raise HTTPException(status_code=413, detail="image is too large")
    if not data:
        raise HTTPException(status_code=422, detail="empty image")
    content_type = sniff_face_image(data)
    if content_type is None:
        raise HTTPException(
            status_code=422,
            detail="unsupported image — use JPEG, PNG, WebP, GIF, or BMP",
        )
    filename = Path(upload.filename or "face").name
    return data, content_type, filename


@router.post("/ingest")
async def face_ingest(
    file: UploadFile = File(),
    classification: str | None = Form(default=None),
    compartment: str | None = Form(default=None),
    ctx: AuthContext = Depends(require("source.upload")),
):
    data, content_type, filename = await _read_image(file)
    chosen = await _resolve_upload_classification(ctx, classification, filename)
    # WP-AC4a (decision 4): a face-import photo has no Postgres row, so its
    # payload carries at most ONE label, filtered as before.
    labs, _assignable = await _resolve_upload_labels(
        ctx, [compartment] if compartment else [], filename)
    compartment_id = labs[0]["id"] if labs else None
    job_id = enqueue(
        data,
        filename=filename,
        content_type=content_type,
        classification=chosen,
        compartment_id=str(compartment_id) if compartment_id else None,
        actor_user_id=str(ctx.user["id"]),
        ip=ctx.ip,
        user_agent=ctx.user_agent,
    )
    # job_id lets the uploader's screen follow THIS photo to its outcome.
    return {"ok": True, "queued": True, "filename": filename, "job_id": job_id}


@router.get("/queue")
async def face_queue(ctx: AuthContext = Depends(require("source.upload"))):
    # D4: only the caller's own jobs are counted or named.
    return queue_status(actor_user_id=str(ctx.user["id"]))


_MAX_JOB_IDS = 200


@router.get("/jobs")
async def face_jobs(ids: str = "", ctx: AuthContext = Depends(require("source.upload"))):
    """State of the caller's own face-import jobs, by job id (comma-separated):
    waiting · retrying · processing · indexed {faces} · no-face {message} ·
    failed {message}. Anything else — unknown, pruned, or another user's — is
    the same {"state": "unknown"} (D4)."""
    job_ids = [j for j in (s.strip() for s in ids.split(",")) if j][:_MAX_JOB_IDS]
    return {"jobs": job_status(job_ids, actor_user_id=str(ctx.user["id"]))}


async def _hidden(compartments: frozenset[str]) -> frozenset[str]:
    """WP-AC1 (AC1-ζ): the same hidden set retrieval pushes into Qdrant."""
    async with get_engine().connect() as conn:
        return frozenset(await hidden_document_names(conn, compartments))


@router.post("/search")
async def face_search(
    request: Request,
    ctx: AuthContext = Depends(require("query.run")),
):
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    compartments = await user_compartment_set(ctx.user["id"])
    hidden = await _hidden(compartments)
    content_type = request.headers.get("content-type", "")
    mode = "text"
    digest = ""
    try:
        if content_type.startswith("application/json"):
            body = await request.json()
            query = str((body or {}).get("query") or "").strip()
            if not query:
                raise HTTPException(status_code=422, detail="enter a description or paste an image")
            if len(query) > get_settings().query_max_chars:
                raise HTTPException(status_code=422, detail="description is too long")
            digest = _sha256(query.encode("utf-8"))
            result = await search_by_text(
                query, levels=levels, compartment_ids=compartments,
                hidden=hidden,
            )
        else:
            form = await request.form()
            upload = form.get("file")
            if upload is None or not hasattr(upload, "read"):
                raise HTTPException(status_code=422, detail="enter a description or paste an image")
            data, sniffed, _filename = await _read_image(upload)
            mode = "image"
            digest = _sha256(data)
            result = await search_by_image(
                data, sniffed,
                levels=levels,
                compartment_ids=compartments,
                hidden=hidden,
            )
    except HTTPException as exc:
        await audit(
            "face.search",
            actor_user_id=ctx.user["id"],
            ip=ctx.ip,
            user_agent=ctx.user_agent,
            success=False,
            target_type="face",
            detail={"mode": mode, "status": exc.status_code},
        )
        raise
    await audit(
        "face.search",
        actor_user_id=ctx.user["id"],
        ip=ctx.ip,
        user_agent=ctx.user_agent,
        target_type="face",
        detail={
            "mode": result["mode"],
            "query_sha256": digest,
            "matches": len(result["matches"]),
            "clearance": clearance["code"],
        },
    )
    # WP-AC2: each match's source document by the name people know, for
    # exactly the matches already filtered to what the caller may see.
    sources = [m.get("source") for m in result.get("matches", []) if isinstance(m, dict)]
    if sources:
        async with get_engine().connect() as conn:
            disp = await display_names(conn, sources)
        for m in result["matches"]:
            if isinstance(m, dict) and m.get("source"):
                m["display_name"] = disp.get(m["source"], m["source"])
    return result


@router.get("/images/{image_id}")
async def face_image(
    image_id: str,
    ctx: AuthContext = Depends(require("query.run")),
):
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    compartments = await user_compartment_set(ctx.user["id"])
    name = await image_visible(
        image_id, access_filter(levels, compartments, await _hidden(compartments)),
        levels=levels, compartment_ids=compartments,
    )
    path = image_file(Path(get_settings().face_store_dir), name) if name else None
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="not found")
    return FileResponse(path, media_type=media_type_for(name or ""))
