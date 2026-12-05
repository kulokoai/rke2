"""WP1a-5 — audited document purge (+ the OAQ-2 stale-vector helper).

POST /api/documents/{filename}/purge  (documents.purge, confirm required)

Decision 5 shape, exactly:
  * explicit, authenticated HUMAN action — there is deliberately no
    automated or scheduled retention on the appliance (the authoritative
    source system owns retention; Kuloko holds derived vectors);
  * clearance-gated with the SAME no-oracle discipline as the WP1a-3
    download gate: the clearance refusal comes before any existence
    check, so a caller can never probe for documents above their level;
  * soft delete: vectors are removed from EVERY collection, the
    classification mapping and ingest accounting rows are removed, and
    the original files + meta sidecars are MOVED to rag-files/purged/
    (recoverable by an operator; vectors rebuild deterministically on
    re-ingest) — never silently destroyed;
  * every purge writes an append-only audit row (actor, document,
    classification at time of purge, per-collection vector counts,
    pages covered); every refusal audits too (the permission denial via
    require()'s authz.denied, the clearance denial explicitly here).

Split documents: purging a parent covers its split pages — page names are
resolved from ingest accounting (shared document_id) AND from the files on
disk (storm-era pages that pre-date the accounting), always as EXACT
source names. There is no wildcard deletion anywhere: the blast radius of
a purge is the resolved name set, nothing else.

remove_vectors() is shared with the upload gate's reclassification path,
which closes OAQ-2: up-classifying a document now removes the stale copies
from every other collection instead of leaving readable vectors at the old
level.
"""

import logging
import re
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text

from ..access import labels_only
from ..audit import audit
from ..compartments import covered, document_tags, source_tag_names, user_compartment_set
from ..config import get_settings
from ..db import get_engine
from ..deps import AuthContext
from ..governance import parent_of
from ..legal_holds import current_hold
from ..rbac import effective_levels, require
from ..retrieval import get_retrieval_client
from .documents import document_rank

log = logging.getLogger("kuloko.purge")
router = APIRouter(prefix="/api/documents", tags=["purge"])

_BASE = Path("/mnt/data/shared/rag-files")
_FILE_DIRS = ("processed", "landing", "pending", "pending-code", "failed")
_PAGE_RE_TPL = r"^{stem}-page-\d+{ext}$"


class PurgeBody(BaseModel):
    # Decision 5's two-step confirm, server-side: the UI dialog is
    # convenience; this field is the contract.
    confirm: bool = False


async def _all_collections() -> list[str]:
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT collection_name, legacy_collections FROM classifications")
            )
        ).all()
    out: list[str] = []
    for coll, legacy in rows:
        if coll and coll not in out:
            out.append(coll)
        for l in legacy or []:
            if l not in out:
                out.append(l)
    return out


async def _count_vectors(collection: str, names: list[str]) -> int:
    s = get_settings()
    resp = await get_retrieval_client().post(
        f"{s.qdrant_url}/collections/{collection}/points/count",
        json={"filter": {"must": [{"key": "source", "match": {"any": names}}]},
              "exact": True},
    )
    if resp.status_code != 200:
        return 0
    return int(resp.json().get("result", {}).get("count", 0))


async def remove_vectors(names: list[str],
                         exclude_collection: str | None = None) -> dict[str, int]:
    """Delete points whose payload `source` EXACTLY matches one of `names`,
    across every classification collection (plus legacy), returning the
    per-collection counts actually removed. No wildcards — the caller's
    resolved name set IS the blast radius."""
    removed: dict[str, int] = {}
    s = get_settings()
    for coll in await _all_collections():
        if exclude_collection and coll == exclude_collection:
            continue
        n = await _count_vectors(coll, names)
        if n <= 0:
            continue
        resp = await get_retrieval_client().post(
            f"{s.qdrant_url}/collections/{coll}/points/delete?wait=true",
            json={"filter": {"must": [{"key": "source", "match": {"any": names}}]}},
        )
        if resp.status_code == 200:
            removed[coll] = n
            log.info("removed %s vectors for %s name(s) from %s", n, len(names), coll)
        else:
            log.error("vector delete FAILED in %s (HTTP %s) for %s",
                      coll, resp.status_code, names[:3])
    return removed


async def resolve_purge_names(name: str) -> list[str]:
    """The exact source names a purge of `name` covers: the document itself,
    its split pages known to ingest accounting (shared document_id), and
    split-page FILES on disk (covers storm-era pages with no accounting
    rows). Exact names only."""
    names: set[str] = {name}
    async with get_engine().connect() as conn:
        pages = (
            await conn.execute(
                text(
                    "SELECT DISTINCT source_file FROM ingest_files "
                    "WHERE source_file IS NOT NULL AND document_id IN ("
                    "  SELECT DISTINCT document_id FROM ingest_files "
                    "  WHERE document_id IS NOT NULL AND source_file = :n)"
                ),
                {"n": name},
            )
        ).scalars().all()
    names.update(pages)

    stem, ext = Path(name).stem, Path(name).suffix
    page_re = re.compile(
        _PAGE_RE_TPL.format(stem=re.escape(stem), ext=re.escape(ext)),
        re.IGNORECASE,
    )
    for sub in _FILE_DIRS:
        d = _BASE / sub
        if not d.is_dir():
            continue
        for f in d.iterdir():
            if page_re.match(f.name):
                names.add(f.name)
    return sorted(names)


def _soft_delete_files(names: list[str], ts_label: str) -> dict[str, int]:
    """Move originals + meta sidecars into rag-files/purged/<label>/ —
    recoverable by an operator, never served, never re-ingested."""
    dest = _BASE / "purged" / ts_label
    moved = {"files": 0, "sidecars": 0}
    for n in names:
        # EVERY copy — the upload path leaves one in landing/ and finalize
        # puts one in processed/; leaving any copy behind keeps the document
        # downloadable after its purge.
        for sub in _FILE_DIRS:
            src = _BASE / sub / n
            if src.is_file():
                dest.mkdir(parents=True, exist_ok=True)
                target = dest / n
                if target.exists():
                    target = dest / f"{sub}__{n}"
                src.rename(target)
                moved["files"] += 1
        sidecar = _BASE / "meta" / f"{n}.json"
        if sidecar.is_file():
            dest.mkdir(parents=True, exist_ok=True)
            sidecar.rename(dest / f"{n}.json")
            moved["sidecars"] += 1
        # WP-OR1: a photo's preview and a video's stills are pictures of the
        # document; they go with it (recoverable, never served again).
        for pic in (_BASE / "previews" / f"{n}.jpg", _BASE / "previews" / f"{n}.json",
                    _BASE / "previews" / f"{n}.stills"):
            if pic.exists():
                dest.mkdir(parents=True, exist_ok=True)
                pic.rename(dest / f"previews__{pic.name}")
                moved["previews"] = moved.get("previews", 0) + 1
    return moved


@router.post("/{filename}/purge")
async def purge_document(
    filename: str,
    body: PurgeBody,
    ctx: AuthContext = Depends(require("documents.purge")),
):
    name = Path(filename).name
    if name != filename or name.startswith(".") or not name:
        raise HTTPException(status_code=400, detail="invalid filename")

    # Clearance BEFORE existence — no oracle above your level (WP1a-3 rule).
    doc_cls = await document_rank(name)
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    if not levels.holds_rank(doc_cls["rank"]):
        await audit(
            "document.purge", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=name,
            detail={"filename": name, "reason": "above clearance",
                    "document_classification": doc_cls["code"],
                    "clearance": clearance["code"]},
        )
        raise HTTPException(status_code=403, detail="document above clearance")

    if not body.confirm:
        raise HTTPException(status_code=400,
                            detail="confirmation required (confirm: true)")

    # WP-C2.1 (D4): purge is a name-probe door too — a 200 with vector
    # counts would CONFIRM (and destroy) a document behind a wall the
    # caller cannot see. The refusal must be INDISTINGUISHABLE from purging
    # a nonexistent name at every step, which is why it sits AFTER the
    # confirm check: no-confirm gives the uniform 400 for every name, and a
    # confirmed purge of a nonexistent name already 404s below ("if not
    # existed") — so a hidden document answers the exact same 404 here,
    # with nothing purged.
    async with get_engine().connect() as conn:
        tags = await document_tags(conn, source_tag_names(name))
    if tags:
        allowed = await user_compartment_set(ctx.user["id"])
        if not covered(name, tags, allowed):
            await audit(
                "document.purge", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, success=False,
                target_type="document", target_id=name,
                detail={"filename": name, "reason": "compartment not covered",
                        "compartments": labels_only(allowed)},
            )
            raise HTTPException(status_code=404, detail="document not found")

    # WP-C6 (C6-epsilon): a held document REFUSES purge, audited as a
    # refusal naming the hold. No-oracle is NOT engaged here (unlike the
    # compartment check above) — by this point the caller has already
    # passed clearance, confirm, and coverage, so they know the document
    # exists; naming the hold reveals nothing new (§3a/ε). Checked on the
    # PARENT name (governance.parent_of) — the same inheritance compartment
    # tags and document_governance already use, so a hold on a split-PDF's
    # parent covers its pages without a separate row per page.
    async with get_engine().connect() as conn:
        hold = await current_hold(conn, "document", parent_of(name))
    if hold is not None:
        await audit(
            "document.purge", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=name,
            detail={"filename": name, "reason": "legal hold",
                    "hold_reason": hold["reason"],
                    "held_since": hold["applied_at"].isoformat()},
        )
        raise HTTPException(status_code=409, detail="document is under legal hold")

    names = await resolve_purge_names(name)
    # WP-V5: a video still being prepared is withdrawn FIRST, so the worker
    # writes nothing after this purge (it used to re-index the faces the
    # purge removes below). Fail-open: a queue problem must not block a purge.
    from ..video_queue import withdraw
    try:
        video_jobs_withdrawn: int | str = withdraw(names)
    except Exception:
        log.exception("video job withdrawal failed for %s", name)
        video_jobs_withdrawn = "failed"
    removed = await remove_vectors(names)
    total_vectors = sum(removed.values())
    # WP-V5: the faces seen in a video, or found in an image, and their crops,
    # go with it. If this fails they are still invisible - such a face is
    # shown only while its document exists and is visible
    # (faces.drop_unseen_document_faces) - so purge goes on and the audit row
    # says so. The audit key keeps its WP-V5 name.
    from ..faces import remove_document_faces
    try:
        video_faces_removed: int | str = await remove_document_faces(names)
    except Exception:
        log.exception("video face removal failed for %s", name)
        video_faces_removed = "failed"

    async with get_engine().begin() as conn:
        mappings_deleted = (
            await conn.execute(
                text("DELETE FROM document_classifications "
                     "WHERE document_name = ANY(:names) RETURNING document_name"),
                {"names": names},
            )
        ).rowcount
        accounting_deleted = (
            await conn.execute(
                text("DELETE FROM ingest_files "
                     "WHERE source_file = ANY(:names) RETURNING id"),
                {"names": names},
            )
        ).rowcount
        # Phase A / WPA-1: purge is the full removal path — an orphan
        # governance row after a purge would be litter (and would resurrect
        # as stale metadata on a future re-upload of the same name).
        governance_deleted = (
            await conn.execute(
                text("DELETE FROM document_governance "
                     "WHERE document_name = ANY(:names) RETURNING document_name"),
                {"names": names},
            )
        ).rowcount
        # WP-V4a: photo capture context follows governance — full removal.
        media_deleted = (
            await conn.execute(
                text("DELETE FROM media_assets "
                     "WHERE document_name = ANY(:names) RETURNING document_name"),
                {"names": names},
            )
        ).rowcount

    stamp =datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    ts_label = f"{name}-{stamp}"
    moved = _soft_delete_files(names, ts_label)

    existed = bool(total_vectors or mappings_deleted or accounting_deleted
                   or moved["files"])
    await audit(
        "document.purge", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=existed,
        target_type="document", target_id=name,
        detail={
            "filename": name,
            "document_classification": doc_cls["code"],
            "names_covered": len(names),
            "collections": removed,
            "vectors_removed": total_vectors,
            "mappings_deleted": mappings_deleted,
            "accounting_rows_deleted": accounting_deleted,
            "governance_rows_deleted": governance_deleted,
            "media_rows_deleted": media_deleted,
            "video_faces_removed": video_faces_removed,
            "video_jobs_withdrawn": video_jobs_withdrawn,
            "files_soft_deleted": moved["files"],
            "sidecars_soft_deleted": moved["sidecars"],
            "retained_under": f"purged/{ts_label}" if moved["files"] or moved["sidecars"] else None,
        },
    )
    log.info("PURGE %s by %s: %s vectors across %s collection(s), "
             "%s pages, files -> purged/%s",
             name, ctx.user["id"], total_vectors, len(removed),
             len(names) - 1, ts_label)

    if not existed:
        raise HTTPException(status_code=404, detail="document not found")
    return {
        "purged": name,
        "names_covered": len(names),
        "vectors_removed": total_vectors,
        "collections": removed,
        "retained_under": f"purged/{ts_label}",
    }
