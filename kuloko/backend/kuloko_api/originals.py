"""WP-OR1 — originals stay home (docs/WP-OR1_OriginalsStayHome_Kickoff.md).

With the appliance setting "Keep original files" off (`documents.keep_originals`,
the default), an upload's original is removed from the appliance once its
pipeline run is indexed. What stays:

* the index (search reads only Qdrant and Postgres, never these files);
* a **preview** of a photo (640 px JPEG, metadata stripped) and **stills** of
  a video's described frames, under ``rag-files/previews/``;
* the **origin**: where the original lives as the uploader's computer recorded
  it, its SHA-256 and size (``document_origins``, append-only, latest wins).

Nothing here decides who may see what. The routes that serve previews and
origins apply the document's own gate first (routers/documents.py).

The sweep runs beside the finalize reconciler and touches nothing until a run
has been indexed for ``SWEEP_AFTER_S``: the reconciler tells a re-upload from a
crash leftover by whether a copy already sits in processed/, and that copy
must still be there while it looks (finalize.py, 2026-10-04).
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from pathlib import Path

import httpx
from sqlalchemy import text

log = logging.getLogger("kuloko.originals")

RAG_FILES = Path("/mnt/data/shared/rag-files")
POLICY_KEY = "documents.keep_originals"
#: Where an original can sit once its run is indexed. failed/ is never swept:
#: an administrator needs the file to see why it failed.
_SWEPT_DIRS = ("landing", "processed")
SWEEP_AFTER_S = 15 * 60
#: Only recent uploads are looked at, so the sweep stays small. An original
#: still here after this is left alone (fail-safe: kept, never lost).
SWEEP_WINDOW_DAYS = 30
SWEEP_EVERY_S = 120

LOCATION_KINDS = ("local", "network", "typed")
MAX_LOCATION = 1024
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_DRIVE_PATH = re.compile(r"^[A-Za-z]:[\\/]")
_PAGE = re.compile(r"^(?P<stem>.+)-page-\d+\.pdf$", re.IGNORECASE)
_STILL = re.compile(r"^(?P<ms>\d{1,10})\.jpg$")


def _root() -> Path:
    return RAG_FILES


def _safe_name(name: str) -> bool:
    return bool(name) and Path(name).name == name and not name.startswith(".")


# ── The setting ─────────────────────────────────────────────────────────────

async def keep_originals() -> bool:
    """The appliance setting now. Missing row = False (Q-3: default No)."""
    from .governance import policy_bool

    return await policy_bool(POLICY_KEY)


# ── The location ────────────────────────────────────────────────────────────

def clean_location(location: str | None, kind: str | None) -> tuple[str | None, str, str | None]:
    """(location, kind, why it was ignored). Fail-open, the governance idiom:
    a bad location never blocks an upload, it is recorded as none and the
    reason goes in the upload's audit row.

    The kind is the client's word, checked against the text's shape: a desktop
    path that is not a drive path or a network path is recorded as typed."""
    raw = (location or "").strip()
    if not raw:
        return None, "none", None
    if len(raw) > MAX_LOCATION:
        return None, "none", "too long"
    if _CONTROL.search(raw):
        return None, "none", "control characters"
    claimed = (kind or "typed").strip().lower()
    if claimed not in LOCATION_KINDS:
        claimed = "typed"
    if claimed == "network" and not raw.startswith("\\\\"):
        claimed = "typed"
    if claimed == "local" and not _DRIVE_PATH.match(raw):
        claimed = "typed"
    return raw, claimed, None


async def record_origin(conn, *, document_name: str, document_id: str,
                        location: str | None, location_kind: str, sha256: str,
                        size_bytes: int, original_kept: bool, recorded_by) -> None:
    """One row per upload, in the upload's own transaction."""
    await conn.execute(
        text("INSERT INTO document_origins (document_name, document_id, location, "
             "location_kind, sha256, size_bytes, original_kept, recorded_by) "
             "VALUES (:n, :d, :l, :k, :s, :b, :kept, :u)"),
        {"n": document_name, "d": document_id, "l": location, "k": location_kind,
         "s": sha256, "b": size_bytes, "kept": original_kept,
         "u": str(recorded_by) if recorded_by else None},
    )


async def latest_origin(conn, document_name: str) -> dict | None:
    """The document's latest origin row, or None (ingested before WP-OR1)."""
    row = (
        await conn.execute(
            text("SELECT document_name, document_id, location, location_kind, sha256, "
                 "size_bytes, original_kept, recorded_at FROM document_origins "
                 "WHERE document_name = :n ORDER BY recorded_at DESC, id DESC LIMIT 1"),
            {"n": document_name},
        )
    ).mappings().first()
    return dict(row) if row else None


def stored_original(name: str) -> Path | None:
    """The original's bytes on the appliance, where downloads find them."""
    if not _safe_name(name):
        return None
    base = _root()
    for sub in ("processed", "landing", "pending", "pending-code", "failed"):
        candidate = (base / sub / name).resolve()
        if str(candidate).startswith(str(base.resolve())) and candidate.is_file():
            return candidate
    return None


def origin_public(origin: dict | None, name: str) -> dict:
    """What a person allowed to see the document is told about its original."""
    if origin is None:
        # Ingested before WP-OR1: nothing was recorded, and the appliance
        # still holds the original exactly as it always did.
        return {"recorded": False, "location": None, "location_kind": "none",
                "sha256": None, "size_bytes": None,
                "on_appliance": stored_original(name) is not None}
    return {
        "recorded": True,
        "location": origin["location"],
        "location_kind": origin["location_kind"],
        "sha256": origin["sha256"],
        "size_bytes": int(origin["size_bytes"]),
        "original_kept": bool(origin["original_kept"]),
        "on_appliance": stored_original(name) is not None,
    }


# ── Previews and stills ─────────────────────────────────────────────────────

def previews_dir() -> Path:
    return _root() / "previews"


def preview_path(name: str) -> Path | None:
    if not _safe_name(name):
        return None
    p = previews_dir() / f"{name}.jpg"
    return p if p.is_file() else None


def preview_size(name: str) -> dict | None:
    if not _safe_name(name):
        return None
    try:
        return json.loads((previews_dir() / f"{name}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{time.time_ns()}.tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


async def make_preview(data: bytes) -> tuple[bytes, dict] | None:
    """pre-ingest's small JPEG of a PNG or JPEG, or None (never raises: a
    missing preview only means a result shows its icon)."""
    from .config import get_settings

    url = f"{get_settings().pre_ingest_url.rstrip('/')}/v1/preview"
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            resp = await client.post(url, content=data,
                                     headers={"Content-Type": "application/octet-stream"})
    except httpx.HTTPError as exc:
        log.warning("preview not made: %s", exc)
        return None
    if resp.status_code != 200 or not resp.content.startswith(b"\xff\xd8\xff"):
        return None
    try:
        size = {"width": int(resp.headers["x-preview-width"]),
                "height": int(resp.headers["x-preview-height"]),
                "source_width": int(resp.headers["x-source-width"]),
                "source_height": int(resp.headers["x-source-height"])}
    except (KeyError, ValueError):
        return None
    return resp.content, size


def write_preview(name: str, jpeg: bytes, size: dict) -> None:
    if not _safe_name(name):
        raise ValueError("unsafe document name")
    _atomic_write(previews_dir() / f"{name}.json", json.dumps(size).encode("utf-8"))
    _atomic_write(previews_dir() / f"{name}.jpg", jpeg)


def drop_previews(name: str) -> None:
    """A re-upload replaces the earlier upload's pictures; a purge removes them."""
    if not _safe_name(name):
        return
    for suffix in (".jpg", ".json"):
        (previews_dir() / f"{name}{suffix}").unlink(missing_ok=True)
    stills = previews_dir() / f"{name}.stills"
    if stills.is_dir():
        for p in stills.iterdir():
            p.unlink(missing_ok=True)
        try:
            stills.rmdir()
        except OSError:
            pass


def write_still(name: str, seconds: float, jpeg: bytes) -> None:
    if not _safe_name(name):
        raise ValueError("unsafe document name")
    ms = max(0, int(round(seconds * 1000)))
    _atomic_write(previews_dir() / f"{name}.stills" / f"{ms}.jpg", jpeg)


def still_for(name: str, at: float) -> Path | None:
    """The still for a moment: the last one at or before it, else the first."""
    if not _safe_name(name):
        return None
    folder = previews_dir() / f"{name}.stills"
    if not folder.is_dir():
        return None
    stills = sorted(
        (int(m.group("ms")), p) for p in folder.iterdir()
        if (m := _STILL.match(p.name)) and p.is_file())
    if not stills:
        return None
    target = max(0, int(at * 1000))
    before = [p for ms, p in stills if ms <= target]
    return before[-1] if before else stills[0][1]


# ── The sweep ───────────────────────────────────────────────────────────────

def _original_files(name: str) -> list[Path]:
    """Every copy of an upload's original the pipeline leaves behind: the
    landing copy, the processed copy, a split PDF's page files, and a JSON
    upload's renamed text."""
    base = _root()
    out: list[Path] = []
    stem = Path(name).stem
    for sub in _SWEPT_DIRS:
        folder = base / sub
        if not folder.is_dir():
            continue
        out += [p for p in (folder / name, folder / f"{stem}.flow.txt") if p.is_file()]
        if name.lower().endswith(".pdf"):
            out += [p for p in folder.glob(f"{glob_escape(stem)}-page-*.pdf")
                    if (m := _PAGE.match(p.name)) and m.group("stem") == stem]
    return out


def glob_escape(s: str) -> str:
    return re.sub(r"([*?\[])", r"[\1]", s)


async def _due(conn) -> list[dict]:
    """Uploads whose latest origin says 'not kept' and whose run has been
    indexed (or completed with no content) for SWEEP_AFTER_S."""
    rows = (
        await conn.execute(
            text(
                "SELECT o.document_name, o.document_id FROM ("
                "  SELECT DISTINCT ON (document_name) document_name, document_id, "
                "         original_kept FROM document_origins "
                "  WHERE recorded_at > now() - make_interval(days => :days) "
                "  ORDER BY document_name, recorded_at DESC, id DESC) o "
                "WHERE NOT o.original_kept AND EXISTS ("
                "  SELECT 1 FROM ingestion_events e WHERE e.document_id = o.document_id "
                "  AND e.stage IN ('indexed', 'no_content') "
                "  AND e.ts < now() - make_interval(secs => :after))"
            ),
            {"days": SWEEP_WINDOW_DAYS, "after": SWEEP_AFTER_S},
        )
    ).mappings().all()
    return [dict(r) for r in rows]


async def sweep_once() -> int:
    """Remove the originals that are due. Returns how many documents."""
    from .audit import audit
    from .db import get_engine

    async with get_engine().connect() as conn:
        due = await _due(conn)
    removed = 0
    for row in due:
        name = row["document_name"]
        if not _safe_name(name):
            continue
        files = _original_files(name)
        if not files:
            continue
        # A replace of this name writes its origin row BEFORE its file reaches
        # landing/ (gateway.ingest_document). Re-read the latest row now, and
        # remove only files older than this moment: a newer upload's file is
        # never touched.
        started = time.time()
        async with get_engine().connect() as conn:
            latest = await latest_origin(conn, name)
        if latest is None or latest["document_id"] != row["document_id"] or latest["original_kept"]:
            continue
        gone: list[str] = []
        for p in files:
            try:
                if p.stat().st_mtime < started - 1:
                    p.unlink()
                    gone.append(f"{p.parent.name}/{p.name}")
            except FileNotFoundError:
                continue
            except OSError as exc:
                log.warning("original not removed %s: %s", p, exc)
        if gone:
            removed += 1
            log.info("original removed for %s: %s", name, gone)
            await audit("document.original.removed", actor_user_id=None,
                        target_type="document", target_id=name,
                        detail={"filename": name, "files": gone,
                                "document_id": row["document_id"],
                                "policy": POLICY_KEY})
    return removed


async def sweep_loop(stop: asyncio.Event) -> None:
    log.info("originals sweep up (after %ss, every %ss)", SWEEP_AFTER_S, SWEEP_EVERY_S)
    while not stop.is_set():
        try:
            await sweep_once()
        except Exception:  # noqa: BLE001 - a failed pass keeps the originals
            log.exception("originals sweep pass failed")
        try:
            await asyncio.wait_for(stop.wait(), timeout=SWEEP_EVERY_S)
        except asyncio.TimeoutError:
            pass
    log.info("originals sweep stopped")
