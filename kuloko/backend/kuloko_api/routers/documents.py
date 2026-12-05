"""GET /api/documents/{filename} — authenticated source-document download.

Replaces the unauthenticated files.rag.local host closed in WP5b. Serves the
original bytes from the shared rag-files volume (mounted read-only), behind
source.view, with every download audited (document.download). Filenames are
basename-only; anything path-like is rejected — no traversal, ever.

WP1a-3: clearance gate. A document may only be downloaded at-or-below the
caller's effective clearance, even via a direct link — the same server-side
claim as retrieval (the UI hiding a citation is convenience, this refusal is
the guarantee). Document rank comes from document_classifications; unmapped
names are legacy pre-Phase-1a content = Unclassified (decisions brief D5).
Split-PDF page files (<stem>-page-N.pdf) inherit the parent document's
classification — the mapping is keyed by the uploaded basename, and a page
must never be more downloadable than its parent. Denials are audited.
"""

import logging
import re
from datetime import date
from pathlib import Path
from uuid import UUID as UUIDv

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text

from ..access import labels_only
from ..audit import audit
from ..compartments import (assignable_compartments,
                            covered_compartment_labels, document_tags,
                            hidden_document_names, name_hidden,
                            source_tag_names, user_compartment_set,
                            covered)
from ..db import get_engine
from ..deps import AuthContext
from ..governance import (MAX_INTERVAL_DAYS, MAX_TAG_LEN, MAX_TAGS,
                          MAX_TEXT_LEN, PAGE_RE, freshness,
                          governance_changes, governance_public,
                          governance_row, governance_rows, governance_upsert)
from ..document_identity import display_name_of, display_names
from ..legal_holds import current_hold, held_ids
from ..originals import (latest_origin, origin_public, preview_path,
                         still_for, stored_original)
from ..rbac import effective_levels, require
from .ingestion import EVENT_SEQ_SQL

log = logging.getLogger("kuloko.documents")
router = APIRouter(prefix="/api/documents", tags=["documents"])

_BASE = Path("/mnt/data/shared/rag-files")
# Search order mirrors the reindex/download fix from the pipeline work:
# processed first, then still-in-flight and failed locations.
_SUBDIRS = ("processed", "landing", "pending", "pending-code", "failed")

_MEDIA = {
    ".pdf": "application/pdf",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".json": "application/json",
    ".csv": "text/csv; charset=utf-8",
}

# WP-V3a: photos the UI may show in place (?inline=1) — results thumbnails
# and the source viewer. Only these types, and only when the stored bytes
# really are that type: nothing that could execute (HTML, SVG, PDF) is ever
# served inline. Every other request stays an attachment, as before.
_INLINE_IMAGES = {
    ".png": ("image/png", b"\x89PNG\r\n\x1a\n"),
    ".jpg": ("image/jpeg", b"\xff\xd8\xff"),
    ".jpeg": ("image/jpeg", b"\xff\xd8\xff"),
}
_INLINE_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, no-store",
}


# A video shown in place, at the moment a search found (Tery, 2026-11-02).
# Same rule as photos: only these types, and only when the bytes are one.
# MP4/MOV carry "ftyp" at byte 4; WebM starts with the EBML magic.
_INLINE_VIDEOS = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
}


def _inline_image_type(path: Path) -> str | None:
    """The image (or video) media type to serve `path` inline as, or None."""
    suffix = path.suffix.lower()
    video = _INLINE_VIDEOS.get(suffix)
    if video is not None:
        try:
            with path.open("rb") as fh:
                head = fh.read(12)
        except OSError:
            return None
        if suffix == ".webm":
            return video if head[:4] == b"\x1a\x45\xdf\xa3" else None
        return video if head[4:8] == b"ftyp" else None
    spec = _INLINE_IMAGES.get(suffix)
    if spec is None:
        return None
    try:
        with path.open("rb") as fh:
            head = fh.read(len(spec[1]))
    except OSError:
        return None
    return spec[0] if head == spec[1] else None

# Shared with retrieval/gateway since WPA-3 (page files inherit the parent's
# classification AND governance — one regex, no drift).
_PAGE_RE = PAGE_RE


async def document_rank(name: str) -> dict:
    """Resolve a document's classification by basename; split-PDF pages fall
    back to their parent's mapping; unmapped => Unclassified (ladder floor)."""
    candidates = [name]
    m = _PAGE_RE.match(name)
    if m:
        candidates.append(f"{m.group('stem')}{m.group('ext')}")
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT c.rank, c.code, c.display_label "
                    "FROM document_classifications dc "
                    "JOIN classifications c ON c.id = dc.classification_id "
                    "WHERE dc.document_name = ANY(:names) "
                    "ORDER BY c.rank DESC LIMIT 1"  # level-order: a document's/object's own level, not access
                ),
                {"names": candidates},
            )
        ).first()
        if row is None:
            row = (
                await conn.execute(
                    text(
                        "SELECT rank, code, display_label FROM classifications "
                        "ORDER BY rank ASC LIMIT 1"
                    )
                )
            ).first()
    return {"rank": row[0], "code": row[1], "display_label": row[2]}


@router.get("/{filename}")
async def download(filename: str,
                   # WP-V3a: show a photo in place instead of downloading it.
                   # Same gate, same refusals, same audit row (marked inline).
                   inline: bool = Query(default=False),
                   ctx: AuthContext = Depends(require("source.view"))):
    name = Path(filename).name
    if name != filename or name.startswith(".") or not name:
        raise HTTPException(status_code=400, detail="invalid filename")

    # Clearance first: an over-clearance link is refused regardless of
    # whether the bytes exist — no existence oracle above your level.
    doc_cls = await document_rank(name)
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    if not levels.holds_rank(doc_cls["rank"]):
        await audit(
            "document.download", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=name,
            detail={"filename": name, "reason": "above clearance",
                    "document_classification": doc_cls["code"],
                    "clearance": clearance["code"]},
        )
        raise HTTPException(status_code=403, detail="document above clearance")

    # WP-C1 (D4, no-oracle): the compartment gate answers 404, NEVER 403 — a
    # 403 would confirm the document exists, and in the IA scenario existence
    # is the secret. The refusal below is byte-identical to the genuine
    # not-found response at the bottom of this handler, so a non-member
    # cannot distinguish 'hidden from me' from 'no such document'. Page
    # files inherit the parent's tag, same as classification above.
    async with get_engine().connect() as conn:
        tags = await document_tags(conn, source_tag_names(name))
    if tags:
        allowed = await user_compartment_set(ctx.user["id"])
        if not covered(name, tags, allowed):
            await audit(
                "document.download", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, success=False,
                target_type="document", target_id=name,
                detail={"filename": name, "reason": "compartment not covered",
                        "compartments": labels_only(allowed),
                        "document_classification": doc_cls["code"]},
            )
            raise HTTPException(status_code=404, detail="document not found")

    found: Path | None = None
    for sub in _SUBDIRS:
        candidate = (_BASE / sub / name).resolve()
        # Belt and braces: resolved path must stay inside the base dir.
        if not str(candidate).startswith(str(_BASE)):
            raise HTTPException(status_code=400, detail="invalid filename")
        if candidate.is_file():
            found = candidate
            break

    await audit(
        "document.download", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=found is not None,
        target_type="document", target_id=name,
        detail={"filename": name, "found_in": found.parent.name if found else None,
                "document_classification": doc_cls["code"],
                **({"inline": True} if inline else {})},
    )
    if found is None:
        raise HTTPException(status_code=404, detail="document not found")
    # WP-AC2: the saved file carries the name people know, not the identity.
    save_as = await display_name_of(name)
    image_type = _inline_image_type(found) if inline else None
    if image_type is not None:
        return FileResponse(found, media_type=image_type, filename=save_as,
                            content_disposition_type="inline",
                            headers=_INLINE_HEADERS)
    return FileResponse(
        found,
        media_type=_MEDIA.get(found.suffix.lower(), "application/octet-stream"),
        filename=save_as,
    )


# ── Phase A / WPA-1: governance metadata (docs/phaseA-freshness-plan.md) ─────
# Editing governance is NOT reclassification — nothing here touches
# document_classifications. documents.govern gates writes; clearance is
# enforced with the strictest no-oracle discipline (an over-clearance
# document 404s exactly like a nonexistent one — the register idiom, not
# the download 403). Every write audits old -> new per changed field (D4).


class GovernanceBody(BaseModel):
    """PATCH body. exclude_unset semantics: an absent field is untouched,
    an explicit null clears. This is the admin-edit path — unlike the
    fail-open upload capture, invalid input here is a plain 422."""
    owner_user_id: UUIDv | None = None
    review_date: date | None = None
    review_interval_days: int | None = Field(default=None, ge=1,
                                             le=MAX_INTERVAL_DAYS)
    expiry_date: date | None = None
    department: str | None = Field(default=None, max_length=MAX_TEXT_LEN)
    source_system: str | None = Field(default=None, max_length=MAX_TEXT_LEN)
    tags: list[str] | None = None

    @field_validator("tags")
    @classmethod
    def _tags_bounded(cls, v):
        if v is None:
            return v
        v = [t.strip() for t in v if t and t.strip()]
        if len(v) > MAX_TAGS:
            raise ValueError(f"at most {MAX_TAGS} tags")
        if any(len(t) > MAX_TAG_LEN for t in v):
            raise ValueError(f"tags are at most {MAX_TAG_LEN} chars")
        return v

    @field_validator("review_date")
    @classmethod
    def _review_not_future(cls, v):
        # DOC-22: a review date records a review that HAPPENED; a future one
        # would be a fabricated Green.
        if v is not None and v > date.today():
            raise ValueError("review date cannot be in the future")
        return v


async def _document_exists(name: str) -> bool:
    """Does this name denote a known document? Mapping row, ingest
    accounting, or original bytes on disk (covers legacy pre-control-plane
    documents, which have neither Postgres row). Governance rows are never
    created for names the appliance has no trace of."""
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT 1 FROM document_classifications WHERE document_name = :n "
                    "UNION ALL "
                    "SELECT 1 FROM ingest_files "
                    "WHERE source_file = :n OR filepath LIKE '%/' || :n LIMIT 1"
                ),
                {"n": name},
            )
        ).first()
    if row:
        return True
    for sub in _SUBDIRS:
        candidate = (_BASE / sub / name).resolve()
        if str(candidate).startswith(str(_BASE)) and candidate.is_file():
            return True
    return False


async def _governance_gate(name: str, filename: str, ctx: AuthContext,
                           action: str) -> None:
    """Shared gate for governance writes: filename sanitation, then
    clearance BEFORE existence (no oracle above your level: over-clearance
    and nonexistent are indistinguishable 404s), then the compartment guard
    (WP-AC1), then existence."""
    if name != filename or name.startswith(".") or not name:
        raise HTTPException(status_code=400, detail="invalid filename")
    doc_cls = await document_rank(name)
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    if not levels.holds_rank(doc_cls["rank"]):
        await audit(
            action, actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=name,
            detail={"filename": name, "reason": "above clearance",
                    "document_classification": doc_cls["code"],
                    "clearance": clearance["code"]},
        )
        raise HTTPException(status_code=404, detail="document not found")
    # WP-AC1 (AC1-θ): a document the caller's compartments do not cover
    # answers exactly like a missing one: the same 404, nothing read,
    # nothing written (audit K-6, AC0 G-4). Pages inherit the parent's tag.
    async with get_engine().connect() as conn:
        tags = await document_tags(conn, source_tag_names(name))
    if tags:
        allowed = await user_compartment_set(ctx.user["id"])
        if not covered(name, tags, allowed):
            await audit(
                action, actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, success=False,
                target_type="document", target_id=name,
                detail={"filename": name, "reason": "compartment not covered"},
            )
            raise HTTPException(status_code=404, detail="document not found")
    if not await _document_exists(name):
        raise HTTPException(status_code=404, detail="document not found")


@router.get("/governance/owner-candidates")
async def owner_candidates(ctx: AuthContext = Depends(require("documents.govern"))):
    """Minimal identity list for the owner picker — id, username,
    display_name of ACTIVE users only. Deliberately not /api/users (that
    full surface stays users.manage/admin-only): a governance steward needs
    just enough identity to assign ownership, nothing more. Inactive users
    are excluded from assignment; documents already owned by a deactivated
    user still render their stored identity in the register."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT id, username, display_name FROM users "
                    "WHERE is_active ORDER BY lower(coalesce(display_name, username))"
                )
            )
        ).mappings().all()
    return {"users": [
        {"id": str(r["id"]), "username": r["username"],
         "display_name": r["display_name"]}
        for r in rows
    ]}


@router.patch("/{filename}/governance")
async def update_governance(filename: str, body: GovernanceBody,
                            ctx: AuthContext = Depends(require("documents.govern"))):
    name = Path(filename).name
    await _governance_gate(name, filename, ctx, "document.governance.updated")

    fields = body.model_dump(exclude_unset=True)
    if not fields:
        raise HTTPException(status_code=422, detail="no fields provided")
    if fields.get("owner_user_id") is not None:
        async with get_engine().connect() as conn:
            known = (
                await conn.execute(
                    text("SELECT 1 FROM users WHERE id = :u"),
                    {"u": str(fields["owner_user_id"])},
                )
            ).first()
        if not known:
            raise HTTPException(status_code=422, detail="unknown owner user")

    async with get_engine().begin() as conn:
        prev = await governance_row(conn, name)
        changes = governance_changes(prev, fields)
        await governance_upsert(conn, name, fields, ctx.user["id"])
        new_row = await governance_row(conn, name)

    await audit(
        "document.governance.updated", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent, success=True,
        target_type="document", target_id=name,
        detail={"filename": name, "changes": changes},
    )
    return {"name": name, "governance": governance_public(new_row)}


@router.post("/{filename}/reviewed")
async def mark_reviewed(filename: str,
                        ctx: AuthContext = Depends(require("documents.govern"))):
    """The explicit, affirmative review claim (LOCKED D1): stamps
    review_date = today. Nothing infers this; a human says it."""
    name = Path(filename).name
    await _governance_gate(name, filename, ctx, "document.reviewed")

    today = date.today()
    async with get_engine().begin() as conn:
        prev = await governance_row(conn, name)
        changes = governance_changes(prev, {"review_date": today})
        await governance_upsert(conn, name, {"review_date": today},
                                ctx.user["id"])
        new_row = await governance_row(conn, name)

    await audit(
        "document.reviewed", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=True,
        target_type="document", target_id=name,
        detail={"filename": name, "changes": changes},
    )
    return {"name": name, "governance": governance_public(new_row)}


# ── WP-AC4a: the label editor (was WP-C2's single-compartment editor) ────────
# Name-keyed like governance so LEGACY documents are labellable. A document
# carries zero or more labels (document_labels); PUT sends the WHOLE set.
# documents.compartment is enforced server-side (C2-alpha); hiding the UI is
# convenience. The read side is the one coverage predicate.


class LabelsBody(BaseModel):
    """PUT body: the document's whole label set (ids). [] clears."""
    label_ids: list[UUIDv] = Field(default_factory=list, max_length=64)


async def _assignable_by_id(ctx: AuthContext) -> dict[str, dict]:
    """id -> {id,key,label,visibility} the actor may assign (C2-beta for
    need-to-know labels; any active OPEN label for a documents.compartment
    holder — WP-AC4a decision 2)."""
    manager = "compartments.manage" in (ctx.permissions or set())
    async with get_engine().connect() as conn:
        rows = await assignable_compartments(conn, ctx.user["id"], manager)
    return {r["id"]: r for r in rows}


async def _current_labels(conn, name: str) -> list[dict]:
    rows = (
        await conn.execute(
            text(
                "SELECT c.id, c.key, c.label FROM document_labels dl "
                "JOIN compartments c ON c.id = dl.compartment_id "
                "WHERE dl.document_name = :n ORDER BY lower(c.label), c.key"
            ),
            {"n": name},
        )
    ).mappings().all()
    return [{**dict(r), "id": str(r["id"])} for r in rows]


def _labels_hidden_404(cur: list[dict], assignable: dict[str, dict]) -> None:
    """The D4 no-oracle for the editor: a document carrying ANY label the
    actor cannot assign (including labels in deactivated compartments, dark
    for everyone) must look exactly like a document that does not exist."""
    if any(c["id"] not in assignable for c in cur):
        raise HTTPException(status_code=404, detail="document not found")


@router.get("/{filename}/labels")
async def get_labels(filename: str,
                     ctx: AuthContext = Depends(require("documents.compartment"))):
    name = Path(filename).name
    await _governance_gate(name, filename, ctx, "document.labels.updated")
    assignable = await _assignable_by_id(ctx)
    async with get_engine().connect() as conn:
        cur = await _current_labels(conn, name)
    _labels_hidden_404(cur, assignable)
    return {"name": name, "labels": [{"id": c["id"], "key": c["key"], "label": c["label"]}
                                     for c in cur]}


@router.put("/{filename}/labels")
async def set_labels(filename: str, body: LabelsBody,
                     ctx: AuthContext = Depends(require("documents.compartment"))):
    name = Path(filename).name
    await _governance_gate(name, filename, ctx, "document.labels.updated")
    assignable = await _assignable_by_id(ctx)
    wanted = sorted({str(i) for i in body.label_ids})
    unknown = [i for i in wanted if i not in assignable]
    if unknown:
        # Unknown and not-assignable ids are indistinguishable (no existence
        # oracle on guessed ids); the refusal is audited.
        await audit(
            "document.labels.updated", actor_user_id=ctx.user["id"],
            ip=ctx.ip, user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=name,
            detail={"filename": name, "reason": "label not found or not assignable",
                    "label_ids": unknown},
        )
        raise HTTPException(status_code=404, detail="compartment not found")

    async with get_engine().begin() as conn:
        cur = await _current_labels(conn, name)
        _labels_hidden_404(cur, assignable)
        have = {c["id"] for c in cur}
        for cid in sorted(have - set(wanted)):
            await conn.execute(
                text("DELETE FROM document_labels "
                     "WHERE document_name = :n AND compartment_id = :c"),
                {"n": name, "c": cid},
            )
        for cid in sorted(set(wanted) - have):
            await conn.execute(
                text("INSERT INTO document_labels (document_name, compartment_id, tagged_by) "
                     "VALUES (:n, :c, :uid) ON CONFLICT DO NOTHING"),
                {"n": name, "c": cid, "uid": str(ctx.user["id"])},
            )
    chosen = [assignable[i] for i in wanted]
    await audit(
        "document.labels.updated", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent, success=True,
        target_type="document", target_id=name,
        detail={"filename": name,
                "from": [c["key"] for c in cur],
                "to": [c["key"] for c in chosen]},
    )
    return {"name": name,
            "labels": [{"id": c["id"], "key": c["key"], "label": c["label"]} for c in chosen]}


# ── UB-3: the document register ──────────────────────────────────────────────
# One row per DOCUMENT from durable state (document_classifications +
# ingest_files + per-source Qdrant counts) — never the event feed, whose
# 50-row window made older documents invisible (the 2026-07-10 corpus reset
# had to be driven by raw psql/Qdrant enumeration).
#
# The register is a VIEW with the same clearance discipline as everything
# else: rows are clearance-filtered server-side (vector-derived names come
# only from collections at-or-below the caller's clearance; mapped names
# only at rank <= clearance), so an over-clearance document is ABSENT — for
# a list, absence is the no-oracle property (identical to nonexistence).
# Row actions re-check server-side on their own routes (download WP1a-3,
# purge WP1a-5); nothing here relies on the UI hiding a button.

from ..retrieval import allowed_collections, get_retrieval_client
from ..config import get_settings


def _parent_of(source: str) -> str:
    m = _PAGE_RE.match(source)
    return f"{m.group('stem')}{m.group('ext')}" if m else source


async def _vector_rollup(colls: list[dict]) -> dict[str, dict]:
    """parent name -> {vector_count, page_sources, collections} across the
    caller's allowed collections, one scroll pass per collection."""
    s = get_settings()
    out: dict[str, dict] = {}
    for c in colls:
        offset = None
        while True:
            resp = await get_retrieval_client().post(
                f"{s.qdrant_url}/collections/{c['collection']}/points/scroll",
                json={"limit": 1000, "offset": offset,
                      "with_payload": ["source"], "with_vector": False},
            )
            if resp.status_code != 200:
                break
            result = resp.json().get("result") or {}
            for p in result.get("points", []):
                src = (p.get("payload") or {}).get("source") or "?"
                parent = _parent_of(src)
                row = out.setdefault(parent, {
                    "vector_count": 0, "pages": set(), "collections": set()})
                row["vector_count"] += 1
                row["collections"].add(c["collection"])
                if src != parent:
                    row["pages"].add(src)
            offset = result.get("next_page_offset")
            if offset is None:
                break
    return out


_STATUS_ORDER = ("processing", "attention", "indexed")


def _status_rollup(statuses: set[str], vector_count: int) -> str:
    if "accumulating" in statuses:
        return "processing"
    if statuses & {"failed", "stalled"}:
        return "attention"
    if vector_count > 0:
        return "indexed"
    if statuses:
        # Terminal success but nothing searchable (e.g. an unsupported
        # format like .jwpub, or an all-blank scan): the pipeline finished,
        # but calling this "indexed" misled an operator into thinking the
        # document was queryable. Say what it is.
        return "no-content"
    return "no-vectors"


# DOC-03: last_error values the finalizer/reconciler write, folded into the
# few kinds the UI explains in plain language.
def _failure_kind(errors: set[str]) -> str:
    if any(e.startswith("stalled") for e in errors):
        return "stalled"
    if "extract_failed" in errors:
        return "extract_failed"
    if "upsert_failed" in errors:
        return "upsert_failed"
    return "unknown"


def _facets(rows: list[dict]) -> dict:
    owners: dict[str, dict] = {}
    departments: dict[str, str] = {}
    tags: dict[str, str] = {}
    for r in rows:
        g = r["governance"] or {}
        if g.get("owner"):
            owners[g["owner"]["id"]] = g["owner"]
        if g.get("department"):
            departments.setdefault(g["department"].lower(), g["department"])
        for t in g.get("tags") or []:
            tags.setdefault(t.lower(), t)
    return {
        "owners": sorted(owners.values(), key=lambda o: (
            (o.get("display_name") or o.get("username") or "").lower())),
        "departments": sorted(departments.values(), key=str.lower),
        "tags": sorted(tags.values(), key=str.lower),
    }


_SORT_KEYS = ("name", "classification", "freshness", "owner", "chunks",
              "status", "added", "last_activity")
_FRESH_ORDER = {"red": 0, "amber": 1, "green": 2}


def _sorted_rows(rows: list[dict], key: str, desc: bool) -> list[dict]:
    """DOC-15: column sort. Rows with no value for the key (no owner, no
    date) always sort last, whichever the direction; name breaks ties."""
    def value(r: dict):
        if key == "name":
            # WP-AC2: people sort by the name they see.
            return (r.get("display_name") or r["name"]).lower()
        if key == "classification":
            return r["classification"]["rank"]
        if key == "freshness":
            return _FRESH_ORDER.get(r["freshness"]["colour"], 3)
        if key == "owner":
            o = (r["governance"] or {}).get("owner")
            return ((o.get("display_name") or o.get("username") or "").lower()
                    if o else None)
        if key == "chunks":
            return r["vector_count"]
        if key == "status":
            return r["status"]
        if key == "added":
            return r["first_seen"]
        return r["last_activity"]
    present = [r for r in rows if value(r) is not None]
    missing = [r for r in rows if value(r) is None]
    present.sort(key=lambda r: r["name"].lower())
    present.sort(key=value, reverse=desc)
    missing.sort(key=lambda r: r["name"].lower())
    return present + missing


@router.get("")
async def list_documents(
    ctx: AuthContext = Depends(require("source.view")),
    q: str | None = None,
    classification: str | None = None,
    # WPA-2 (locked D5): the review queue IS this register filtered — same
    # endpoint, same clearance discipline, computed on demand (read-time
    # scoring: nothing to scan, no scheduler). owner takes a user id.
    freshness_filter: str | None = Query(default=None, alias="freshness"),
    # WP-UX1 (UX1-ζ): status filter on THIS endpoint — never a new endpoint,
    # never a second query path. Applied below, downstream of the clearance
    # and C2.1 compartment guards, so it inherits both for free; its purpose
    # is making no-content documents discoverable rather than merely present.
    status_filter: str | None = Query(default=None, alias="status"),
    owner: str | None = None,
    department: str | None = None,
    # DOC-12: tag filter (exact, case-insensitive) beside department.
    tag: str | None = None,
    # DOC-09: only documents currently under legal hold. The hold badge is
    # already shown to anyone who can see the row, so this narrows nothing
    # the caller could not read off the page.
    held: bool = False,
    limit: int = 200,
    # DOC-15: paging past the first page, and a column sort. Both apply to
    # the guarded, filtered list — after every guard, so a page boundary or
    # an ordering can never reveal a hidden row.
    offset: int = 0,
    sort: str | None = None,
    sort_dir: str = Query(default="asc", alias="dir"),
):
    if freshness_filter is not None and freshness_filter not in (
        "red", "amber", "green", "needs-review",
    ):
        raise HTTPException(status_code=422,
                            detail="freshness must be red|amber|green|needs-review")
    if status_filter is not None and status_filter not in (
        "indexed", "processing", "attention", "no-content", "no-vectors",
    ):
        raise HTTPException(
            status_code=422,
            detail="status must be indexed|processing|attention|no-content|no-vectors")
    if sort is not None and sort not in _SORT_KEYS:
        raise HTTPException(status_code=422,
                            detail="sort must be " + "|".join(_SORT_KEYS))
    if sort_dir not in ("asc", "desc"):
        raise HTTPException(status_code=422, detail="dir must be asc|desc")
    limit = max(1, min(limit, 1000))
    offset = max(0, offset)
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    colls = await allowed_collections(levels)
    coll_cls = {c["collection"]: c for c in colls}

    vectors = await _vector_rollup(colls)

    async with get_engine().connect() as conn:
        mapped = (
            await conn.execute(
                text(
                    "SELECT dc.document_name, c.code, c.rank, c.display_label, "
                    "dc.created_at, dc.updated_at "
                    "FROM document_classifications dc "
                    "JOIN classifications c ON c.id = dc.classification_id "
                    "WHERE c.rank = ANY(:ranks)"
                ),
                {"ranks": levels.ranks},
            )
        ).mappings().all()
        accounting = (
            await conn.execute(
                text(
                    "SELECT source_file, status, first_seen_at, updated_at, "
                    "last_error "
                    "FROM ingest_files WHERE source_file IS NOT NULL"
                )
            )
        ).mappings().all()

    floor = (
        min(colls, key=lambda c: c["rank"])
        if colls else {"code": "UNCLASSIFIED", "rank": 0, "display_label": "Unclassified"}
    )
    rows: dict[str, dict] = {}

    def row_for(parent: str) -> dict:
        return rows.setdefault(parent, {
            "name": parent,
            "classification": {"code": floor["code"], "rank": floor["rank"],
                               "display_label": floor["display_label"]},
            "vector_count": 0, "page_count": 0,
            "statuses": set(), "first_seen": None, "last_activity": None,
            "errors": set(),
        })

    for m in mapped:
        # page-name mapping rows roll up to the parent document
        parent = _parent_of(m["document_name"])
        r = row_for(parent)
        if m["rank"] >= r["classification"]["rank"]:  # level-order: a document's/object's own level, not access
            r["classification"] = {"code": m["code"], "rank": m["rank"],
                                   "display_label": m["display_label"]}
        r["first_seen"] = min(filter(None, [r["first_seen"], m["created_at"]]))
        r["last_activity"] = max(filter(None, [r["last_activity"], m["updated_at"]]))

    for parent, v in vectors.items():
        r = row_for(parent)
        r["vector_count"] = v["vector_count"]
        r["page_count"] = len(v["pages"])
        # a vector-only legacy doc inherits its collection's level (visible
        # by construction: the collection is at-or-below clearance)
        top = max((coll_cls[c] for c in v["collections"]), key=lambda c: c["rank"])
        if top["rank"] > r["classification"]["rank"]:  # level-order: a document's/object's own level, not access
            r["classification"] = {"code": top["code"], "rank": top["rank"],
                                   "display_label": top["display_label"]}

    for a in accounting:
        parent = _parent_of(a["source_file"])
        if parent not in rows:
            # accounting-only names (in-flight/unmapped) surface at the floor
            row_for(parent)
        r = rows[parent]
        r["statuses"].add(a["status"])
        if a["status"] in ("failed", "stalled") and a["last_error"]:
            r["errors"].add(a["last_error"])
        r["first_seen"] = min(filter(None, [r["first_seen"], a["first_seen_at"]]))
        r["last_activity"] = max(filter(None, [r["last_activity"], a["updated_at"]]))

    # over-clearance guard for accounting-derived rows: a name whose MAPPING
    # is above clearance must not appear at all (its mapped row was filtered
    # out above, so re-check by absence of a visible classification is not
    # enough — drop any row whose mapping exists above the caller's rank).
    async with get_engine().connect() as conn:
        hidden = (
            await conn.execute(
                text(
                    "SELECT dc.document_name FROM document_classifications dc "
                    "JOIN classifications c ON c.id = dc.classification_id "
                    "WHERE NOT (c.rank = ANY(:ranks))"
                ),
                {"ranks": levels.ranks},
            )
        ).scalars().all()
    for h in hidden:
        rows.pop(_parent_of(h), None)

    # WP-C2.1: the compartment guard, beside the clearance guard above and
    # with the same property — for a list, ABSENCE is the no-oracle shape
    # (D4). Dropped here, before governance/freshness/search/queue/counts,
    # so every downstream number (total, freshness_counts, filtered subsets)
    # excludes hidden documents; a count that included one would be a count
    # oracle. Untagged rows are untouched (D3).
    comp_set = await user_compartment_set(ctx.user["id"])
    async with get_engine().connect() as conn:
        comp_hidden = await hidden_document_names(conn, comp_set)
    for h in [n for n in rows if name_hidden(n, comp_hidden)]:
        rows.pop(h, None)

    # Phase A: attach governance metadata + the read-time freshness score.
    # Absence of a row is the honest "ungoverned" state (null governance) —
    # and it scores Amber, never silently Green (locked D2). EVERY row gets
    # a score; the sentence is the score's explanation.
    async with get_engine().connect() as conn:
        gov = await governance_rows(conn, list(rows.keys()))

    today = date.today()
    out = []
    for r in rows.values():
        status = _status_rollup(r.pop("statuses"), r["vector_count"])
        errors = r.pop("errors")
        row = {**r, "status": status,
               "governance": governance_public(gov.get(r["name"])),
               "freshness": freshness(gov.get(r["name"]), today)}
        if status == "attention":
            # DOC-03: why it needs attention, as a small fixed vocabulary —
            # never the raw last_error text (which can name internal paths).
            # Attached only to rows that survived both guards above.
            row["failure"] = {"kind": _failure_kind(errors)}
        out.append(row)

    # WP-AC2: every row gains `display_name` beside its identity (attached
    # after both guards, so it names only visible documents).
    async with get_engine().connect() as conn:
        disp = await display_names(conn, [r["name"] for r in out])
    for r in out:
        r["display_name"] = disp.get(r["name"], r["name"])

    # DOC-12 / DOC-25: filter choices drawn from every VISIBLE document
    # (after both guards, before any filter), so the owner list does not
    # shrink to the current result and never names a hidden document's owner.
    facets = _facets(out)

    if q:
        needle = q.lower()
        out = [r for r in out if needle in r["display_name"].lower()
               or needle in r["name"].lower()]
    if classification:
        out = [r for r in out if r["classification"]["code"] == classification]
    if status_filter:
        # UX1-ζ: a plain row-status filter beside the classification filter —
        # same position in the pipeline (after both guards, before counts).
        out = [r for r in out if r["status"] == status_filter]

    # Register-header chips count the whole visible (clearance-filtered,
    # search-filtered) set BEFORE the queue filters below narrow it.
    freshness_counts = {"red": 0, "amber": 0, "green": 0}
    for r in out:
        freshness_counts[r["freshness"]["colour"]] += 1

    if freshness_filter == "needs-review":
        # The D5 review queue: everything not Green, i.e. Red + Amber.
        out = [r for r in out if r["freshness"]["colour"] != "green"]
    elif freshness_filter:
        out = [r for r in out if r["freshness"]["colour"] == freshness_filter]
    if owner:
        out = [r for r in out
               if ((r["governance"] or {}).get("owner") or {}).get("id") == owner]
    if department:
        out = [r for r in out
               if ((r["governance"] or {}).get("department") or "").lower()
               == department.lower()]
    if tag:
        needle_tag = tag.strip().lower()
        out = [r for r in out
               if needle_tag in [t.lower() for t in
                                 ((r["governance"] or {}).get("tags") or [])]]
    if held:
        async with get_engine().connect() as conn:
            held_names = await held_ids(conn, "document")
        out = [r for r in out if r["name"] in held_names]

    if sort:
        out = _sorted_rows(out, sort, sort_dir == "desc")
    else:
        dated = sorted((r for r in out if r["last_activity"] is not None),
                       key=lambda r: r["last_activity"], reverse=True)
        undated = sorted((r for r in out if r["last_activity"] is None),
                         key=lambda r: r["display_name"].lower())
        out = dated + undated
    total = len(out)
    # WP-UX6: the dashboard's "chunks" tile. Summed HERE — after the clearance
    # guard, after the C2.1 compartment guard, and BEFORE the page slice — so
    # it counts vectors in exactly the documents this caller may see. A
    # dashboard that queried Qdrant or ingest_file_chunks directly would report
    # the WHOLE corpus and become a count oracle on the landing page, which is
    # deliberate-by-design item 3 ("the register never says N documents hidden
    # from you") by another door. Additive: no existing field changes.
    vector_total = sum(r["vector_count"] for r in out)
    page = out[offset:offset + limit]

    # WP-C5 (C5-α): compartment chip labels on rows the viewer COVERS —
    # attached after every filter, count, and the limit slice, so this can
    # change no number and no row (presentation only, §6.6 invariance).
    # Non-covered/untagged rows get NO field at all (absence, not null —
    # D4: a non-coverer's payload is byte-identical to pre-C5). Serves the
    # register, the governance/freshness register, and the review queue in
    # one place (locked WPA-2 D5: they are this endpoint filtered).
    async with get_engine().connect() as conn:
        comp_labels = await covered_compartment_labels(
            conn, [r["name"] for r in page], comp_set)
    for r in page:
        if r["name"] in comp_labels:
            # WP-AC4a: a LIST of the labels the viewer holds.
            r["labels"] = comp_labels[r["name"]]

    # WP-C6 (C6-delta): hold state on the register row, same attach-after-
    # slice discipline as the compartment chip above (presentation only,
    # changes no row/count). Unlike the chip, a hold is not coverage-gated —
    # documents.legalhold is orthogonal to compartment membership (the same
    # "managing != membership" precedent compartments.manage established) —
    # so this is visible to anyone who can already see the row at all.
    async with get_engine().connect() as conn:
        for r in page:
            hold = await current_hold(conn, "document", r["name"])
            if hold is not None:
                r["legal_hold"] = {
                    "reason": hold["reason"],
                    "applied_at": hold["applied_at"].isoformat(),
                }

    return {"documents": page, "total": total,
            "offset": offset,
            "vector_total": vector_total,
            "freshness_counts": freshness_counts,
            "facets": facets,
            "clearance": {"code": clearance["code"], "rank": clearance["rank"]},
            # WP-AC3a: the caller's held set (the register filter's choices).
            "levels": levels.public()}



# ── UI gap audit: one document's detail panel, and Retry (DOC-03/08/26/31) ──
# Both routes answer ONLY for a document the caller could already see in the
# register: the register's own two guards (clearance, then the C2.1
# compartment set) applied to one name, then existence. Every refusal is the
# same "document not found" 404 (deliberate-by-design item 4), so neither
# route can tell a hidden document from one that never existed.


async def _visible_gate(name: str, filename: str, ctx: AuthContext,
                        action: str) -> None:
    if name != filename or name.startswith(".") or not name:
        raise HTTPException(status_code=400, detail="invalid filename")
    doc_cls = await document_rank(name)
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    comp_set = await user_compartment_set(ctx.user["id"])
    async with get_engine().connect() as conn:
        comp_hidden = await hidden_document_names(conn, comp_set)
    reason = ("above clearance" if not levels.holds_rank(doc_cls["rank"])
              else "compartment not covered" if name_hidden(name, comp_hidden)
              else None)
    if reason is not None:
        await audit(
            action, actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=name,
            detail={"filename": name, "reason": reason},
        )
        raise HTTPException(status_code=404, detail="document not found")
    if not await _document_exists(name):
        raise HTTPException(status_code=404, detail="document not found")


def _event_failure_kind(detail: dict | None) -> str:
    d = detail or {}
    if d.get("status") == "stalled":
        return "stalled"
    if d.get("outcome") in ("extract_failed", "upsert_failed"):
        return d["outcome"]
    return "unknown"


def _video_state(name: str) -> str | None:
    """video_queue.job_state, fail-open to None: a detail panel must still
    open when the queue's volume is unreadable."""
    from ..video_queue import job_state

    try:
        return job_state(name)
    except OSError:
        return None


@router.get("/{filename}/details")
async def document_details(filename: str,
                           ctx: AuthContext = Depends(require("source.view"))):
    """DOC-08's detail panel: who added it (DOC-26), who extracted the text
    (DOC-31), and its own pipeline history (DOC-23) — for one document the
    caller can already see. Read-only; nothing here changes state."""
    name = Path(filename).name
    await _visible_gate(name, filename, ctx, "document.details")
    stem, ext = Path(name).stem, Path(name).suffix
    async with get_engine().connect() as conn:
        added = (
            await conn.execute(
                text(
                    "SELECT dc.created_at, dc.updated_at, u.id AS uid, "
                    "u.username, u.display_name "
                    "FROM document_classifications dc "
                    "LEFT JOIN users u ON u.id = dc.classified_by "
                    "WHERE dc.document_name = :n"
                ),
                {"n": name},
            )
        ).mappings().first()
        events = (
            await conn.execute(
                text(
                    "SELECT e.ts, e.display_name, e.stage, e.attempt_number, "
                    f"e.chunk_count, e.detail, {EVENT_SEQ_SQL} AS seq "
                    "FROM ingestion_events e "
                    "WHERE e.display_name = :n OR e.display_name LIKE :pages "
                    "ORDER BY e.id DESC LIMIT 200"
                ),
                {"n": name, "pages": f"{stem}-page-%{ext}"},
            )
        ).mappings().all()
        # DOC-31: which path produced the text of the CURRENT content. A
        # Prep submission audits ingest.upload (inside the shared handler)
        # and THEN prep.submit, so a prep.submit with a higher id than the
        # latest ingest.upload is the latest submission. Ordered by id,
        # never ts (audit assertions use id watermarks).
        last_upload = (
            await conn.execute(
                text("SELECT max(id) FROM audit_log WHERE action = 'ingest.upload' "
                     "AND target_id = :n AND success"),
                {"n": name},
            )
        ).scalar()
        last_prep = (
            await conn.execute(
                text("SELECT id, detail->>'outcome' AS outcome, "
                     "detail->>'reason' AS reason FROM audit_log "
                     "WHERE action = 'prep.submit' AND target_id = :n AND success "
                     "ORDER BY id DESC LIMIT 1"),
                {"n": name},
            )
        ).mappings().first()

    if last_prep is not None and (last_upload is None or last_prep["id"] > last_upload):
        extraction = (
            {"by": "workstation", "verified": True, "reason": None}
            if last_prep["outcome"] == "accepted-bypass"
            else {"by": "appliance", "verified": False, "via_prep": True,
                  "reason": last_prep["reason"]}
        )
    elif last_upload is not None:
        extraction = {"by": "appliance", "verified": False, "reason": None}
    else:
        extraction = None  # legacy content: no upload record to read

    mine = [e for e in events if _parent_of(e["display_name"] or "") == name][:20]
    async with get_engine().connect() as conn:
        disp = await display_names(conn, [name] + [e["display_name"] for e in mine])
        origin = await latest_origin(conn, name)
    return {
        "name": name,
        # WP-AC2: the name people know, beside the identity.
        "display_name": disp.get(name, name),
        "added_at": added["created_at"].isoformat() if added and added["created_at"] else None,
        "last_uploaded_at": added["updated_at"].isoformat() if added and added["updated_at"] else None,
        "last_uploaded_by": (
            {"id": str(added["uid"]), "username": added["username"],
             "display_name": added["display_name"]}
            if added and added["uid"] else None),
        "extraction": extraction,
        # A video still with the appliance's video worker: "queued" (waiting
        # its turn; one video at a time) or "preparing". None otherwise. A
        # state, never a count of other videos (video_queue.job_state).
        "video_state": _video_state(name),
        # WP-OR1: where the original lives (None fields before WP-OR1).
        "origin": origin_public(origin, name),
        "events": [
            # AC1-η: `seq` (per-document event number), never the global id.
            {"seq": e["seq"], "ts": e["ts"].isoformat() if e["ts"] else None,
             "display_name": e["display_name"],
             "document_display_name": disp.get(e["display_name"], e["display_name"]),
             "stage": e["stage"],
             "attempt_number": e["attempt_number"],
             "chunk_count": e["chunk_count"],
             **({"failure_kind": _event_failure_kind(e["detail"])}
                if e["stage"] == "failed" else {})}
            for e in mine
        ],
    }


# ── WP-OR1: originals stay home ─────────────────────────────────────────────
# The picture a result shows, and where the original lives. Each answers ONLY
# for a document the caller can already see (the register's gate above), with
# the same "document not found" 404 otherwise. Nothing here reveals whether
# the appliance still holds the original to someone who cannot see it.


@router.get("/{filename}/preview")
async def document_preview(filename: str,
                           at: float | None = Query(default=None, ge=0, le=10_000_000),
                           ctx: AuthContext = Depends(require("source.view"))):
    """A photo's preview, or (with ``at``, seconds) a video's still for that
    moment. A document ingested before WP-OR1 has no preview: its photo is
    served from the original exactly as ?inline=1 serves it. Audited as a
    viewing (document.download, inline)."""
    name = Path(filename).name
    await _visible_gate(name, filename, ctx, "document.download")
    served: Path | None = None
    media = "image/jpeg"
    kind = None
    if at is not None:
        served, kind = still_for(name, at), "still"
    else:
        served, kind = preview_path(name), "preview"
        if served is None:
            legacy = stored_original(name)
            legacy_type = _inline_image_type(legacy) if legacy is not None else None
            if legacy_type is not None and legacy_type.startswith("image/"):
                served, media, kind = legacy, legacy_type, "original"
    await audit(
        "document.download", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=served is not None,
        target_type="document", target_id=name,
        detail={"filename": name, "inline": True, "picture": kind,
                **({"at": at} if at is not None else {})},
    )
    if served is None:
        raise HTTPException(status_code=404, detail="document not found")
    return FileResponse(served, media_type=media, content_disposition_type="inline",
                        headers=_INLINE_HEADERS)


@router.get("/{filename}/origin")
async def document_origin(filename: str,
                          ctx: AuthContext = Depends(require("source.view"))):
    """Where the original lives, its SHA-256 and size, and whether the
    appliance still holds it. The desktop app asks this before it opens the
    original; it never takes a path from the page. Every read is audited."""
    name = Path(filename).name
    await _visible_gate(name, filename, ctx, "document.origin")
    async with get_engine().connect() as conn:
        origin = await latest_origin(conn, name)
        disp = await display_names(conn, [name])
    public = origin_public(origin, name)
    await audit("document.origin", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, target_type="document", target_id=name,
                detail={"filename": name, "location_kind": public["location_kind"]})
    return {"name": name, "display_name": disp.get(name, name), **public}


class OriginalOpenedBody(BaseModel):
    outcome: str = Field(pattern="^(opened|changed|missing|refused)$")
    at: float | None = Field(default=None, ge=0, le=10_000_000)


@router.post("/{filename}/original-opened", status_code=204)
async def original_opened(filename: str, body: OriginalOpenedBody,
                          ctx: AuthContext = Depends(require("source.view"))):
    """The desktop app says it opened (or could not open) the original from
    its location. Advisory: the file server's own log is the record of
    every read of that file (WP-OR1 §3.3 step 5)."""
    name = Path(filename).name
    await _visible_gate(name, filename, ctx, "document.original.opened")
    await audit("document.original.opened", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, success=body.outcome in ("opened", "changed"),
                target_type="document", target_id=name,
                detail={"filename": name, "outcome": body.outcome,
                        "fingerprint_matched": body.outcome == "opened",
                        **({"at": body.at} if body.at is not None else {})})


@router.post("/{filename}/reingest")
async def reingest(filename: str,
                   ctx: AuthContext = Depends(require("source.upload.reindex"))):
    """DOC-03 / DOC-07: Retry. Re-sends the stored original through THE
    upload handler (POST /api/ingest/upload's own function, the way Prep's
    submit does), at the document's recorded classification and with no
    compartment or governance fields — so every upload rule (type gate,
    classification ceiling/downgrade, the compartment no-oracle re-check)
    applies exactly as it would to the same file dropped again, and the
    tag and governance are left as they are. source.upload.reindex is the
    slug; the visibility gate above comes first."""
    name = Path(filename).name
    await _visible_gate(name, filename, ctx, "ingest.reindex")

    async def refuse(status: int, reason: str):
        await audit(
            "ingest.reindex", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=name,
            detail={"filename": name, "reason": reason},
        )
        raise HTTPException(status_code=status, detail=reason)

    async with get_engine().connect() as conn:
        mapped = (
            await conn.execute(
                text("SELECT c.code FROM document_classifications dc "
                     "JOIN classifications c ON c.id = dc.classification_id "
                     "WHERE dc.document_name = :n"),
                {"n": name},
            )
        ).first()
    if mapped is None:
        # Legacy content has no recorded level; defaulting one here could
        # reclassify it. A person re-uploads it and chooses.
        await refuse(409, "This document has no recorded classification. "
                          "Upload it again to choose one.")

    found: Path | None = None
    for sub in _SUBDIRS:
        candidate = (_BASE / sub / name).resolve()
        if str(candidate).startswith(str(_BASE)) and candidate.is_file():
            found = candidate
            break
    if found is None:
        await refuse(409, "The original file is not kept on the appliance. "
                          "Upload it again.")

    # Imported here: gateway and prep import this module (cycle).
    from .gateway import ingest_document
    from .prep import _remove_sidecar
    # A retry is parsed on the appliance: an older workstation extraction
    # for this name must not be reused for it.
    _remove_sidecar(name)
    with found.open("rb") as fh:
        try:
            # WP-AC2 (A-11): a retry is a REPLACE of itself — same identity,
            # no second document. It passes the replace checks (visible,
            # then not under legal hold). WP-V4a: no media fields, so the
            # stored capture context is kept.
            upstream = await ingest_document(
                UploadFile(file=fh, filename=name),
                classification=mapped[0],
                replace=name, carry_origin=True, ctx=ctx)
        except HTTPException as e:
            await audit(
                "ingest.reindex", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, success=False,
                target_type="document", target_id=name,
                detail={"filename": name, "status": e.status_code,
                        "found_in": found.parent.name},
            )
            raise
    ok = upstream.status_code < 400
    await audit(
        "ingest.reindex", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=ok,
        target_type="document", target_id=name,
        detail={"filename": name, "classification": mapped[0],
                "found_in": found.parent.name,
                "status": upstream.status_code},
    )
    if not ok:
        raise HTTPException(status_code=503, detail="pipeline unavailable")
    return {"name": name, "queued": True}
