"""OAQ-3 resolution — native ingest finalization (Decision-6 amendment).

The flow keeps doing what it does well (read -> Docling -> chunk -> embed ->
upsert); what moved here is the COMPLETION ACCOUNTING that failed three
ways in Node-RED flow context (docs/open-architecture-questions.md OAQ-3):

  POST /internal/ingestion/report   the flow reports each upsert batch's
                                    per-chunk outcomes (same machine auth as
                                    the callback relay: X-Ingestion-Secret,
                                    internal network only — Caddy routes
                                    /api/*, never /internal/*).

Design invariants:
  * DURABLE — receipts and status live in Postgres, not process memory;
    a Node-RED or kuloko-api restart converges instead of forgetting.
  * IDEMPOTENT — chunk receipts are PK-deduped; re-reads, retries and
    re-uploads of the same path are safe. Terminal rows reset to a fresh
    generation when the same path is ingested again.
  * EXACTLY-ONCE MOVES — the filesystem move happens only after winning
    `UPDATE ... WHERE status='accumulating'`; moves are Python
    (shutil.move), never a shell — no quoting class of bugs.
  * LOUD — every anomaly is a WARNING/ERROR with the filepath in it, and
    terminal failures write an ingestion_events row the Documents screen
    shows. Nothing fails silently.
  * NO FAST LOOPS, structurally — the flow no longer releases its dedupe
    guards on completion; a file leaves `pending/` when finalized, and a
    file that CANNOT finalize goes terminal (stalled -> failed/) via the
    reconciler instead of re-ingesting forever.
"""

import asyncio
import json
import logging
import os
import shutil
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..config import get_settings
from ..db import get_engine

log = logging.getLogger("kuloko.finalize")
router = APIRouter(tags=["finalize"])

_BASE = Path("/mnt/data/shared/rag-files")
_PENDING = _BASE / "pending"
_PROCESSED = _BASE / "processed"
_FAILED = _BASE / "failed"
_META = _BASE / "meta"

# Reconciler knobs (env-overridable; defaults tuned for the appliance).
_STALL_MINUTES = int(os.getenv("KULOKO_FINALIZE_STALL_MINUTES", "15"))
_STALL_MAX_ATTEMPTS = int(os.getenv("KULOKO_FINALIZE_STALL_ATTEMPTS", "3"))
_RECONCILE_SECONDS = int(os.getenv("KULOKO_FINALIZE_RECONCILE_SECONDS", "60"))
# Transient-failure budget: extract/upsert failures leave the file in
# pending/ for a paced retry (dedupe TTL ≈ 5 min) this many times before
# going terminal. Attempts shares the stall counter — any 3 strikes is out.
_FAIL_MAX_ATTEMPTS = int(os.getenv("KULOKO_FINALIZE_FAIL_ATTEMPTS", "3"))

_TERMINAL = ("finalized", "skipped_empty", "failed", "stalled")


class ReportItem(BaseModel):
    filepath: str = Field(min_length=1, max_length=1024)
    outcome: str = Field(pattern="^(upserted|upsert_failed|skip_empty|extract_failed)$")
    processed: str | None = Field(default=None, max_length=1024)
    source_file: str | None = Field(default=None, max_length=512)
    document_id: str | None = Field(default=None, max_length=64)
    collection: str | None = Field(default=None, max_length=128)
    chunk_index: int | None = Field(default=None, ge=0, le=1_000_000)
    chunk_count: int | None = Field(default=None, ge=1, le=1_000_000)


class ReportBody(BaseModel):
    items: list[ReportItem] = Field(max_length=512)


def _require_secret(header_value: str) -> None:
    import hmac

    secret = get_settings().ingestion_callback_secret or ""
    if not secret or not hmac.compare_digest(header_value, secret):
        raise HTTPException(status_code=401, detail="bad callback secret")


def _safe_pending_path(raw: str) -> Path | None:
    """Only paths inside pending/ are movable — anything else is a bug in
    the reporter and gets logged, never acted on."""
    try:
        p = Path(raw).resolve()
        p.relative_to(_PENDING.resolve())
        return p
    except (ValueError, OSError):
        return None


def _place_file(src: Path, dst_dir: Path) -> str:
    """Idempotent placement: missing src with an existing dst copy is
    success (an earlier attempt won); missing src with NO copy anywhere is
    an ERROR worth shouting about."""
    dst = dst_dir / src.name
    if src.exists():
        dst_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        return "moved"
    if dst.exists():
        return "already-placed"
    return "missing"


def _read_meta(source_file: str | None) -> dict:
    if not source_file:
        return {}
    try:
        p = _META / f"{source_file}.json"
        if p.exists():
            return json.loads(p.read_text())
    except (OSError, json.JSONDecodeError) as e:
        log.warning("meta sidecar unreadable for %s: %s", source_file, e)
    return {}


async def _emit_event(conn, document_id, display_name, stage, chunk_count,
                      detail: dict) -> None:
    await conn.execute(
        text(
            "INSERT INTO ingestion_events "
            "(document_id, display_name, stage, chunk_count, detail) "
            "VALUES (:d, :n, :s, :c, CAST(:x AS jsonb))"
        ),
        {"d": document_id, "n": display_name, "s": stage, "c": chunk_count,
         "x": json.dumps(detail)},
    )


async def _parent_progress(conn, item_document_id: str | None,
                           source_file: str | None, own_chunks: int | None,
                           own_status: str = "finalized"):
    """Split-page parents: emit the completion event exactly when every
    page of the parent is terminal-successful. Durable equivalent of the
    flow's old in-memory ingestParentChunks accounting.

    A completed document with ZERO chunks (unsupported format such as
    .jwpub, or an all-blank scan) emits 'no_content', never 'indexed' —
    an operator must be able to see it is not searchable."""
    meta = _read_meta(source_file)
    parent = meta.get("parentDisplayName")
    split_total = meta.get("splitPageCount")
    doc_id = item_document_id or meta.get("documentId")
    if not parent or not isinstance(split_total, int) or split_total <= 1:
        # whole (unsplit) document — its own finalize IS the completion signal
        searchable = own_status == "finalized" and (own_chunks or 0) > 0
        await _emit_event(conn, doc_id, source_file,
                          "indexed" if searchable else "no_content",
                          own_chunks if searchable else 0,
                          {"finalizedBy": "kuloko-api", "status": own_status})
        if not searchable:
            log.warning("completed WITHOUT searchable content (%s): %s",
                        own_status, source_file)
        return
    row = (
        await conn.execute(
            text(
                "SELECT count(*) AS pages, COALESCE(sum(chunk_count),0) AS chunks "
                "FROM ingest_files WHERE document_id = :d "
                "AND status IN ('finalized','skipped_empty')"
            ),
            {"d": doc_id},
        )
    ).first()
    if row and row[0] >= split_total:
        total_chunks = int(row[1])
        await _emit_event(conn, doc_id, parent,
                          "indexed" if total_chunks > 0 else "no_content",
                          total_chunks,
                          {"finalizedBy": "kuloko-api", "pages": int(row[0]),
                           "splitPageCount": split_total})
        log.info("parent complete: %s (%s pages, %s chunks)",
                 parent, row[0], row[1])


def _video_failure(filepath: str) -> str | None:
    """WP-V5: the reason in a video's failure marker
    (meta/<name>.video-failed), or None when it has none. The video worker
    writes the marker only after its own retries (backend/kuloko_api/
    video_queue.py). The flow's prep check writes one when the prepared text
    it was given cannot be used (scripts/patch-flows-video-wait-backoff.cjs).
    Either way the verdict is final."""
    marker = _META / f"{Path(filepath).name}.video-failed"
    try:
        raw = marker.read_text(encoding="utf-8")
    except OSError:
        return None
    try:
        reason = json.loads(raw).get("reason")
    except (ValueError, AttributeError):
        reason = None
    return reason if isinstance(reason, str) and reason else "the video could not be prepared"


def _consume_video_failure(filepath: str) -> None:
    """The marker has been used: its upload is in failed/. It must never
    apply to a later upload of the same name."""
    try:
        (_META / f"{Path(filepath).name}.video-failed").unlink(missing_ok=True)
    except OSError as e:
        log.warning("video failure marker not removed for %s: %s", filepath, e)


async def _finalize_row(conn, file_id, filepath: str, new_status: str,
                        dst_dir: Path, item: ReportItem,
                        extra: dict | None = None) -> bool:
    """Win the transition, then place the file. Returns True if this call
    performed the finalization."""
    won = (
        await conn.execute(
            text(
                "UPDATE ingest_files SET status = :st, finalized_at = now(), "
                "updated_at = now() "
                "WHERE id = :id AND status = 'accumulating' RETURNING id"
            ),
            {"st": new_status, "id": file_id},
        )
    ).first()
    if not won:
        return False

    src = _safe_pending_path(filepath)
    placement = "rejected-path" if src is None else _place_file(src, dst_dir)
    if placement == "missing":
        log.error("finalize %s: file missing from pending/ AND %s/ — "
                  "placement unresolved", filepath, dst_dir.name)
        await conn.execute(
            text("UPDATE ingest_files SET last_error = :e, updated_at = now() "
                 "WHERE id = :id"),
            {"e": f"placement missing at finalize ({dst_dir.name})", "id": file_id},
        )
    elif placement == "rejected-path":
        log.error("finalize %s: path outside pending/ — refused", filepath)
        await conn.execute(
            text("UPDATE ingest_files SET last_error = 'path outside pending/', "
                 "updated_at = now() WHERE id = :id"),
            {"id": file_id},
        )
    else:
        log.info("finalized %s -> %s/ (%s, %s)", filepath, dst_dir.name,
                 new_status, placement)

    if new_status in ("finalized", "skipped_empty"):
        await _parent_progress(conn, item.document_id, item.source_file,
                               item.chunk_count, own_status=new_status)
    else:
        await _emit_event(conn, item.document_id, item.source_file, "failed",
                          item.chunk_count,
                          {"finalizedBy": "kuloko-api", "status": new_status,
                           "outcome": item.outcome, **(extra or {})})
    return True


@router.post("/internal/ingestion/report")
async def ingest_report(
    body: ReportBody,
    x_ingestion_secret: str = Header(default=""),
):
    _require_secret(x_ingestion_secret)
    finalized = failed = receipts = retried = 0
    terminal_paths: list[str] = []
    retry_paths: list[str] = []
    async with get_engine().begin() as conn:
        for item in body.items:
            # One row per path per generation; a terminal row for a path
            # that is being ingested again resets to a fresh generation.
            row = (
                await conn.execute(
                    text("SELECT id, status, chunk_count FROM ingest_files "
                         "WHERE filepath = :p FOR UPDATE"),
                    {"p": item.filepath},
                )
            ).first()
            if row is None:
                row = (
                    await conn.execute(
                        text(
                            "INSERT INTO ingest_files "
                            "(filepath, processed_path, source_file, "
                            " document_id, collection, chunk_count) "
                            "VALUES (:p, :pp, :sf, :d, :c, :cc) "
                            "ON CONFLICT (filepath) DO UPDATE "
                            "SET updated_at = now() "
                            "RETURNING id, status, chunk_count"
                        ),
                        {"p": item.filepath, "pp": item.processed,
                         "sf": item.source_file, "d": item.document_id,
                         "c": item.collection, "cc": item.chunk_count},
                    )
                ).first()
            elif row[1] in _TERMINAL:
                # A terminal row resets to a fresh generation ONLY when the
                # file is really back in pending/ (a re-upload/re-drop).
                # Late events from zombie pipelines of an old generation
                # (task polls that outlived their file) must not resurrect
                # or fail a settled row.
                src = _safe_pending_path(item.filepath)
                if src is None or not src.exists():
                    log.info("ignoring zombie %s report for terminal %s (%s)",
                             item.outcome, item.filepath, row[1])
                    continue
                await conn.execute(
                    text(
                        "UPDATE ingest_files SET status = 'accumulating', "
                        "chunk_count = :cc, processed_path = :pp, "
                        "source_file = :sf, document_id = :d, collection = :c, "
                        "attempts = 0, last_error = NULL, finalized_at = NULL, "
                        "first_seen_at = now(), updated_at = now() "
                        "WHERE id = :id"
                    ),
                    {"id": row[0], "cc": item.chunk_count,
                     "pp": item.processed, "sf": item.source_file,
                     "d": item.document_id, "c": item.collection},
                )
                await conn.execute(
                    text("DELETE FROM ingest_file_chunks WHERE file_id = :id"),
                    {"id": row[0]},
                )
                log.info("re-ingest generation reset for %s (was %s)",
                         item.filepath, row[1])
            file_id = row[0]

            if item.outcome == "upserted":
                if item.chunk_index is None or item.chunk_count is None:
                    log.warning("upserted report without parts for %s — "
                                "receipt skipped", item.filepath)
                    continue
                await conn.execute(
                    text(
                        "INSERT INTO ingest_file_chunks (file_id, chunk_index) "
                        "VALUES (:id, :ix) ON CONFLICT DO NOTHING"
                    ),
                    {"id": file_id, "ix": item.chunk_index},
                )
                receipts += 1
                await conn.execute(
                    text(
                        "UPDATE ingest_files SET chunk_count = :cc, "
                        "processed_path = COALESCE(:pp, processed_path), "
                        "document_id = COALESCE(:d, document_id), "
                        "collection = COALESCE(:c, collection), "
                        "updated_at = now() WHERE id = :id"
                    ),
                    {"cc": item.chunk_count, "pp": item.processed,
                     "d": item.document_id, "c": item.collection,
                     "id": file_id},
                )
                have = (
                    await conn.execute(
                        text("SELECT count(*) FROM ingest_file_chunks "
                             "WHERE file_id = :id"),
                        {"id": file_id},
                    )
                ).scalar()
                if have >= item.chunk_count:
                    if await _finalize_row(conn, file_id, item.filepath,
                                           "finalized", _PROCESSED, item):
                        finalized += 1
                        terminal_paths.append(item.filepath)
            elif item.outcome == "skip_empty":
                if await _finalize_row(conn, file_id, item.filepath,
                                       "skipped_empty", _PROCESSED, item):
                    finalized += 1
                    terminal_paths.append(item.filepath)
            else:  # upsert_failed | extract_failed — transient until proven not
                # WP-V5: a video with a failure marker is proven not. The
                # marker is final (the worker spent its own retries first),
                # and a retry would only read the same marker again. So it
                # fails terminally on this report, with the marker's reason.
                video_reason = (_video_failure(item.filepath)
                                if item.outcome == "extract_failed" else None)
                final = video_reason is not None
                # Pacing window: several failure events inside one window
                # (parallel branches, zombie polls) count as ONE attempt —
                # attempts must measure paced retries, not event volume.
                # A final failure is not paced: there is nothing to retry.
                window = ("" if final else
                          "AND (last_error IS NULL OR "
                          "     updated_at < now() - interval '4 minutes') ")
                cur = (
                    await conn.execute(
                        text(
                            "UPDATE ingest_files SET attempts = attempts + 1, "
                            "last_error = :e, updated_at = now() "
                            "WHERE id = :id AND status = 'accumulating' "
                            + window +
                            "RETURNING attempts"
                        ),
                        {"id": file_id, "e": item.outcome},
                    )
                ).scalar()
                if cur is None:
                    continue  # terminal via racing report, or inside the window
                if final:
                    if await _finalize_row(conn, file_id, item.filepath,
                                           "failed", _FAILED, item,
                                           extra={"reason": video_reason}):
                        failed += 1
                        terminal_paths.append(item.filepath)
                        _consume_video_failure(item.filepath)
                        log.warning("ingest FAILED terminally (video not prepared: "
                                    "%s): %s", video_reason, item.filepath)
                elif cur < _FAIL_MAX_ATTEMPTS:
                    # leave the file in pending/ — the poller retries it at
                    # dedupe pace once the flow releases its inflight slot
                    retried += 1
                    retry_paths.append(item.filepath)
                    log.warning(
                        "ingest transient failure (%s) %s — retry %s/%s at "
                        "dedupe pace", item.outcome, item.filepath, cur,
                        _FAIL_MAX_ATTEMPTS,
                    )
                elif await _finalize_row(conn, file_id, item.filepath,
                                         "failed", _FAILED, item):
                    failed += 1
                    terminal_paths.append(item.filepath)
                    log.warning("ingest FAILED terminally (%s, attempt %s): %s",
                                item.outcome, cur, item.filepath)

    # terminal_paths lets the flow release its inflight/dedupe guards for
    # files the BACKEND confirms are done (already out of pending/);
    # retry_paths releases ONLY the inflight slot — the dedupe TTL paces
    # the bounded retry of a transient failure. Both releases are
    # downstream of durable truth, never of flow bookkeeping, so neither
    # reopens the silent-loop class.
    return {"ok": True, "receipts": receipts, "finalized": finalized,
            "failed": failed, "retried": retried,
            "terminal_paths": terminal_paths, "retry_paths": retry_paths}


# ── Reconciler — stalls become loud and terminal, never loops ────────────────

async def _reconcile_once() -> None:
    async with get_engine().begin() as conn:
        stalled = (
            await conn.execute(
                text(
                    "UPDATE ingest_files SET attempts = attempts + 1, "
                    "updated_at = now() "
                    "WHERE status = 'accumulating' "
                    "AND updated_at < now() - make_interval(mins => :m) "
                    "RETURNING id, filepath, attempts, chunk_count, "
                    "(SELECT count(*) FROM ingest_file_chunks c "
                    " WHERE c.file_id = ingest_files.id) AS have, "
                    "source_file, document_id"
                ),
                {"m": _STALL_MINUTES},
            )
        ).mappings().all()
        for row in stalled:
            if row["attempts"] < _STALL_MAX_ATTEMPTS:
                log.warning(
                    "ingest STALLED %s: %s/%s chunk receipts after %s min "
                    "(attempt %s/%s) — will go terminal if no progress",
                    row["filepath"], row["have"], row["chunk_count"],
                    _STALL_MINUTES * row["attempts"], row["attempts"],
                    _STALL_MAX_ATTEMPTS,
                )
                continue
            won = (
                await conn.execute(
                    text(
                        "UPDATE ingest_files SET status = 'stalled', "
                        "last_error = :e, finalized_at = now(), "
                        "updated_at = now() "
                        "WHERE id = :id AND status = 'accumulating' "
                        "RETURNING id"
                    ),
                    {"id": row["id"],
                     "e": f"stalled: {row['have']}/{row['chunk_count']} "
                          f"receipts after {_STALL_MAX_ATTEMPTS} checks"},
                )
            ).first()
            if not won:
                continue
            src = _safe_pending_path(row["filepath"])
            placement = "rejected-path" if src is None else _place_file(src, _FAILED)
            log.error(
                "ingest went TERMINAL-STALLED %s (%s/%s receipts) -> failed/ "
                "[%s] — operator attention needed",
                row["filepath"], row["have"], row["chunk_count"], placement,
            )
            await _emit_event(
                conn, row["document_id"], row["source_file"], "failed",
                row["chunk_count"],
                {"finalizedBy": "kuloko-api", "status": "stalled",
                 "receipts": int(row["have"] or 0)},
            )

        # Placement repair for recent terminal rows: the file belongs in
        # processed/ or failed/ per status. Covers (a) the crash window
        # between winning the transition and moving, and (b) a transient
        # failure generation that later succeeded — the file went to
        # failed/, then late chunk receipts reset + finalized the row, so
        # the copy in failed/ is now in the WRONG directory.
        recent_terminal = (
            await conn.execute(
                text(
                    "SELECT id, filepath, status, "
                    "(updated_at > now() - interval '10 minutes') AS recent "
                    "FROM ingest_files "
                    "WHERE status IN ('finalized','skipped_empty','failed','stalled') "
                    "AND updated_at > now() - interval '2 days'"
                )
            )
        ).mappings().all()
        for row in recent_terminal:
            name = Path(row["filepath"]).name
            dst_dir = _FAILED if row["status"] in ("failed", "stalled") else _PROCESSED

            # Terminal row + copy in pending/. Two very different meanings:
            #  * transition won moments ago, move died (crash window, rare)
            #    -> re-place, but ONLY while the row is fresh (<10 min);
            #  * an operator re-drop / re-upload arriving any later
            #    -> reset to a new generation and let the poller ingest it.
            #    (mtime is useless here: mv preserves it.)
            #
            # "Fresh" alone cannot tell them apart: a re-upload inside the
            # 10 minutes looked like a crash leftover, and this pass moved the
            # NEW copy to processed/ while the pipeline was still embedding it
            # — its report was then ignored as a zombie and the re-sent
            # document silently lost (2026-10-04; tests/redrop_check.py). The
            # distinguishing fact is the destination: a crash-window move
            # never completed, so no copy is there yet; a re-send follows a
            # move that DID complete. When a copy is already placed, this is a
            # re-send. Ambiguity resolves toward re-ingesting — receipts are
            # idempotent, whereas moving a new arrival away loses it.
            pend = _safe_pending_path(str(_PENDING / name))
            if pend is not None and pend.exists():
                if row["recent"] and not (dst_dir / name).exists():
                    placement = _place_file(pend, dst_dir)
                    log.warning("reconciler re-placed %s: pending/ -> %s/ [%s]",
                                name, dst_dir.name, placement)
                else:
                    await conn.execute(
                        text(
                            "UPDATE ingest_files SET status = 'accumulating', "
                            "attempts = 0, last_error = NULL, "
                            "finalized_at = NULL, first_seen_at = now(), "
                            "updated_at = now() WHERE id = :id"
                        ),
                        {"id": row["id"]},
                    )
                    await conn.execute(
                        text("DELETE FROM ingest_file_chunks WHERE file_id = :id"),
                        {"id": row["id"]},
                    )
                    log.info("reconciler: re-drop of %s detected — fresh "
                             "generation (was %s)", name, row["status"])
                continue

            # Copy in the OPPOSITE terminal directory (e.g. a transient
            # failure generation parked it in failed/, then a later
            # generation finalized) — the latest verdict wins.
            other_dir = _PROCESSED if dst_dir is _FAILED else _FAILED
            src = other_dir / name
            if src.exists() and not (dst_dir / name).exists():
                placement = _place_file(src, dst_dir)
                log.warning("reconciler re-placed %s: %s/ -> %s/ [%s]",
                            name, other_dir.name, dst_dir.name, placement)


async def reconciler_loop(stop: asyncio.Event) -> None:
    log.info("finalize reconciler up (stall=%smin, attempts=%s, every %ss)",
             _STALL_MINUTES, _STALL_MAX_ATTEMPTS, _RECONCILE_SECONDS)
    while not stop.is_set():
        try:
            await _reconcile_once()
        except Exception:
            log.exception("finalize reconciler pass failed")
        try:
            await asyncio.wait_for(stop.wait(), timeout=_RECONCILE_SECONDS)
        except asyncio.TimeoutError:
            pass
    log.info("finalize reconciler stopped")
