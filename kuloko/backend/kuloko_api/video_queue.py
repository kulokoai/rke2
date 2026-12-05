"""WP-V5 (V5-δ) — the video worker: a video's Docling JSON becomes timed text.

With video ingest on, a video is forwarded to the flow as any upload is (the
upload response does not change), and the flow HOLDS it in pending/ until this
worker writes its prep sidecar (scripts/patch-flows-video-wait.cjs). Per video:

1. **The document.** The desktop's, if Prep verified one for these exact bytes
   (stored here by SHA-256, with the profile hash it was made under).
   Otherwise the kuloko-video container makes it from the pending file, after
   the file is re-hashed against the upload.
2. **Describe** each frame (scene, floor, motion) with pre-ingest's
   /v1/describe-image, as photos are described. A frame that cannot be
   described keeps its time and says so; a video is never silently dropped.
   A frame the workstation already described (profile v3: its caption, in
   the desktop document) is not described again.
3. **Faces.** Always a timed "A face is visible". With
   KULOKO_VIDEO_FACE_INDEX on, each crop is also indexed into the face store
   under the video's name, time, classification and compartment.
4. **Write the sidecar**: the rendered timed text (video_render), final
   (``ocr_pass``), with its parser. The flow then indexes it like any
   verified extraction. Out of retries, a ``.video-failed`` marker instead,
   and the flow releases the file as failed with the reason.

Jobs are files on the shared volume, as face_queue's are: an API restart
continues the queue. One video at a time.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx
from fastapi import HTTPException

from .video_profile import (FRAME_KINDS, VIDEO_PROFILE, VideoDocumentError,
                            parse_video_document)
from .video_render import render

log = logging.getLogger("kuloko.video")

_MAX_ATTEMPTS = 3
_RETRY_DELAY_S = 60.0
# The flow moves an upload from landing/ to pending/ within seconds; past
# this, the file is not coming.
_PENDING_WAIT_S = 15 * 60.0
_DONE_RETENTION_S = 7 * 24 * 3600

RAG_FILES = Path("/mnt/data/shared/rag-files")
#: Where the kuloko-video container sees pending/ (it mounts the same shared
#: volume at the same place). Sent as is, never this process's own view of it.
SHARED_PENDING = "/mnt/data/shared/rag-files/pending"


class Superseded(Exception):
    """A newer upload of the same name was queued while this job ran."""


class VideoJobError(Exception):
    """A video that cannot be prepared. ``retry`` = worth another attempt."""

    def __init__(self, reason: str, *, retry: bool = False) -> None:
        super().__init__(reason)
        self.reason = reason
        self.retry = retry


# ── Layout ──────────────────────────────────────────────────────────────────

def queue_root() -> Path:
    from .config import get_settings

    settings = get_settings()
    return Path(settings.video_queue_dir) if settings.video_queue_dir else RAG_FILES / "video-queue"


def _dir(name: str, root: Path | None = None) -> Path:
    d = (root or queue_root()) / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def _meta_dir() -> Path:
    return RAG_FILES / "meta"


def _pending_file(doc_name: str) -> Path:
    return RAG_FILES / "pending" / doc_name


def _atomic_write(path: Path, data: bytes) -> None:
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


# ── The desktop's verified document (written by routers/prep.py) ────────────

def documents_dir(root: Path | None = None) -> Path:
    return _dir("documents", root)


def commit_desktop_document(tmp: Path, *, source_sha256: str, record: dict,
                            root: Path | None = None) -> None:
    """Keep a verified desktop document, keyed by the source's SHA-256, so it
    can only ever be applied to those exact bytes."""
    docs = documents_dir(root)
    _atomic_write(docs / f"{source_sha256}.meta.json", json.dumps(record).encode("utf-8"))
    os.replace(tmp, docs / f"{source_sha256}.json")


def drop_desktop_document(source_sha256: str, root: Path | None = None) -> None:
    docs = documents_dir(root)
    for suffix in (".json", ".meta.json"):
        (docs / f"{source_sha256}{suffix}").unlink(missing_ok=True)


# ── The flow's markers ──────────────────────────────────────────────────────

def clear_markers(doc_name: str) -> None:
    """No sidecar or failure marker from an earlier upload of this name may
    apply to this one. Called before the video is forwarded."""
    meta = _meta_dir()
    for suffix in (".prep.json", ".video-failed"):
        (meta / f"{doc_name}{suffix}").unlink(missing_ok=True)


def _write_sidecar(doc_name: str, record: dict) -> None:
    meta = _meta_dir()
    meta.mkdir(parents=True, exist_ok=True)
    _atomic_write(meta / f"{doc_name}.prep.json", json.dumps(record).encode("utf-8"))


def _write_failure(doc_name: str, reason: str) -> None:
    meta = _meta_dir()
    meta.mkdir(parents=True, exist_ok=True)
    _atomic_write(meta / f"{doc_name}.video-failed",
                  json.dumps({"reason": reason, "at": time.time()}).encode("utf-8"))


# ── Jobs ────────────────────────────────────────────────────────────────────

def enqueue(*, doc_name: str, source_sha256: str, classification: dict,
            compartment_id: str | None, document_id: str | None,
            actor_user_id: str | None, ip: str | None, user_agent: str | None,
            root: Path | None = None) -> str:
    job_id = f"{time.time_ns():020d}-{uuid.uuid4().hex}"
    body = {
        "doc_name": doc_name, "source_sha256": source_sha256,
        "classification": {"code": classification["code"], "rank": int(classification["rank"]),
                           "display_label": classification["display_label"]},
        "compartment_id": compartment_id, "document_id": document_id,
        "actor_user_id": actor_user_id, "ip": ip, "user_agent": user_agent,
        "attempts": 0, "enqueued_at": time.time(), "not_before": 0.0,
    }
    _atomic_write(_dir("pending", root) / f"{job_id}.json", json.dumps(body).encode("utf-8"))
    _atomic_write(_current_marker(doc_name, root), job_id.encode("ascii"))
    return job_id


def _current_marker(doc_name: str, root: Path | None = None) -> Path:
    return _dir("current", root) / f"{hashlib.sha256(doc_name.encode('utf-8')).hexdigest()}.txt"


def is_current(job: dict, root: Path | None = None) -> bool:
    """Is this the newest job for its document name?

    Only the newest may write anything. An older one - orphaned when the
    appliance went down between queueing a video and forwarding it, then
    recovered on restart - would otherwise fail the NEWER upload of the same
    name (its .video-failed marker is what the flow waits on) and delete that
    upload's desktop document, which has the same hash. A job queued before
    this marker existed counts as current."""
    try:
        return _current_marker(job["doc_name"], root).read_text(encoding="ascii") == job["_job_id"]
    except FileNotFoundError:
        return True


def withdraw(doc_names: list[str], root: Path | None = None) -> int:
    """The document was purged: no job for these names may write anything.

    Its current marker is set to a value no job id can equal, so a waiting
    job is dropped when claimed and a running one at its next check (every
    frame it describes, and around its stills and faces). Without this a
    purge mid-preparation was undone by the worker: it went on to write the
    video's stills and to index its faces again after the purge removed
    them. An upload of the same name later writes a fresh marker. Returns
    how many names had a job marker."""
    count = 0
    for name in doc_names:
        marker = _current_marker(name, root)
        if marker.is_file():
            _atomic_write(marker, b"withdrawn")
            count += 1
    return count


def job_state(doc_name: str, root: Path | None = None) -> str | None:
    """Where this document's video job is: ``"queued"`` (waiting its turn,
    or waiting to retry), ``"preparing"`` (the worker has it), or None (no
    job: done, failed, or never a video).

    Deliberately a STATE, never a position or a count. "2 videos ahead"
    would tell a user that other people uploaded videos, which may be
    documents they are not cleared to know exist (D4). Callers answer only
    for a document the caller can already see."""
    try:
        job_id = _current_marker(doc_name, root).read_text(encoding="ascii").strip()
    except (FileNotFoundError, OSError):
        return None
    if not job_id:
        return None
    if (_dir("processing", root) / f"{job_id}.json").is_file():
        return "preparing"
    if (_dir("pending", root) / f"{job_id}.json").is_file():
        return "queued"
    return None


def recover(root: Path | None = None) -> int:
    pending, processing = _dir("pending", root), _dir("processing", root)
    restored = 0
    for job in processing.glob("*.json"):
        job.replace(pending / job.name)
        restored += 1
    return restored


def claim(root: Path | None = None, now: float | None = None) -> dict | None:
    """The oldest job that is due, moved to processing/."""
    pending, processing = _dir("pending", root), _dir("processing", root)
    now = time.time() if now is None else now
    for path in sorted(pending.glob("*.json")):
        try:
            body = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if float(body.get("not_before") or 0) > now:
            continue
        try:
            path.replace(processing / path.name)
        except FileNotFoundError:
            continue
        body["_job_id"] = path.stem
        body["_path"] = str(processing / path.name)
        return body
    return None


def _requeue(job: dict, *, delay: float, count_attempt: bool, root: Path | None = None) -> None:
    body = {k: v for k, v in job.items() if not k.startswith("_")}
    if count_attempt:
        body["attempts"] = int(body.get("attempts") or 0) + 1
    body["not_before"] = time.time() + delay
    target = _dir("pending", root) / f"{job['_job_id']}.json"
    _atomic_write(target, json.dumps(body).encode("utf-8"))
    Path(job["_path"]).unlink(missing_ok=True)


def _finish(job: dict, folder: str, record: dict, root: Path | None = None) -> None:
    out = _dir(folder, root)
    _atomic_write(out / f"{job['_job_id']}.json", json.dumps(record).encode("utf-8"))
    Path(job["_path"]).unlink(missing_ok=True)
    cutoff = time.time() - _DONE_RETENTION_S
    for old in out.glob("*.json"):
        try:
            if old.stat().st_mtime < cutoff:
                old.unlink(missing_ok=True)
        except OSError:
            pass


# ── The steps ───────────────────────────────────────────────────────────────

def _current_profile_hash() -> str:
    from .routers.prep import profile_hash

    return profile_hash()


async def _desktop_document(job: dict, root: Path | None) -> tuple[bytes, dict] | None:
    docs = documents_dir(root)
    raw_path = docs / f"{job['source_sha256']}.json"
    meta_path = docs / f"{job['source_sha256']}.meta.json"
    if not raw_path.is_file() or not meta_path.is_file():
        # Said out loud: without this line, a video the workstation had
        # prepared was re-prepared here in silence - minutes of the video
        # service with nothing in the log to say why.
        missing = " and ".join(name for name, p in (("document", raw_path), ("record", meta_path))
                               if not p.is_file())
        log.info("video %s: no desktop %s for this upload; the appliance prepares the "
                 "whole video", job["doc_name"], missing)
        return None
    try:
        record = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if record.get("profile_hash") != _current_profile_hash():
        log.info("video %s: desktop document made under another profile; not used",
                 job["doc_name"])
        return None
    return await asyncio.to_thread(raw_path.read_bytes), record


async def _container_document(job: dict) -> tuple[bytes, dict]:
    from .config import get_settings

    settings = get_settings()
    path = _pending_file(job["doc_name"])
    actual = await asyncio.to_thread(sha256_file, path)
    if actual != job["source_sha256"]:
        raise VideoJobError("the file waiting in the pipeline is not the one uploaded")
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(
                settings.video_worker_timeout_seconds, connect=10.0)) as client:
            resp = await client.post(f"{settings.video_worker_url.rstrip('/')}/v1/convert",
                                     json={"path": f"{SHARED_PENDING}/{job['doc_name']}",
                                           "video": VIDEO_PROFILE})
    except httpx.HTTPError as exc:
        raise VideoJobError(f"the video service is unavailable ({type(exc).__name__})",
                            retry=True) from exc
    if resp.status_code >= 500:
        raise VideoJobError(f"the video service failed ({resp.status_code})", retry=True)
    if resp.status_code != 200:
        detail = ""
        try:
            detail = str(resp.json().get("detail") or "")
        except ValueError:
            pass
        raise VideoJobError(f"the video service refused the video: {detail or resp.status_code}")
    if len(resp.content) > settings.video_max_extraction_bytes:
        raise VideoJobError("the video's document is too large for this appliance")
    record = {"docling_version": resp.headers.get("x-docling-version"),
              "kuloko_video_version": resp.headers.get("x-kuloko-video-version")}
    if str(record["kuloko_video_version"]) != str(VIDEO_PROFILE["version"]):
        raise VideoJobError(
            f"the video service runs video profile v{record['kuloko_video_version']}, "
            f"this appliance publishes v{VIDEO_PROFILE['version']}")
    return resp.content, record


#: pre-ingest's answers that mean "not now" rather than "never": it describes
#: one image at a time and answers "busy" after one second in its queue, so a
#: photo import running alongside turns every frame of a video into "busy".
_DESCRIBE_RETRY = frozenset({"busy", "timeout", "model_unavailable"})


async def _describe_once(client: httpx.AsyncClient, url: str,
                         image: bytes) -> tuple[str | None, bool]:
    """(description, worth retrying)."""
    try:
        resp = await client.post(url, content=image,
                                 headers={"Content-Type": "application/octet-stream"})
        if resp.status_code != 200:
            return None, resp.status_code >= 500
        body = resp.json()
    except httpx.HTTPError:
        return None, True    # pre-ingest restarting or unreachable
    except ValueError:
        return None, False
    if body.get("ok") and isinstance(body.get("description"), str):
        return body["description"].strip() or None, False
    return None, body.get("reason") in _DESCRIBE_RETRY


async def _describe(client: httpx.AsyncClient, url: str, image: bytes,
                    deadline: float | None = None) -> str | None:
    """One frame's description, waiting out a busy describer until
    ``deadline`` (monotonic). None when there is none to be had: the frame is
    then rendered "(no description available)" and the video still goes in."""
    delay = 2.0
    while True:
        description, retry = await _describe_once(client, url, image)
        if description is not None or not retry:
            return description
        if deadline is None or time.monotonic() + delay > deadline:
            return None
        await asyncio.sleep(delay)
        delay = min(delay * 2, 30.0)


async def _index_faces(job: dict, items) -> tuple[int, int]:
    """(crops indexed, crops not indexed). Never fails the video."""
    from .faces import index_image

    indexed = skipped = 0
    for item in items:
        if item.kind != "face":
            continue
        try:
            await index_image(
                item.image_bytes(), filename=job["doc_name"], content_type=item.mimetype,
                classification=job["classification"],
                compartment_id=job.get("compartment_id") or None,
                subject_from_filename=False,
                extra_payload={"media_kind": "video", "offset_s": round(item.start, 3)},
            )
            indexed += 1
        except HTTPException as exc:   # 422: the service found no face in the crop
            skipped += 1
            if exc.status_code != 422:
                log.warning("video %s: face at %.1fs not indexed (%s)",
                            job["doc_name"], item.start, exc.status_code)
        except Exception:
            skipped += 1
            log.exception("video %s: face at %.1fs not indexed", job["doc_name"], item.start)
    return indexed, skipped


async def _write_stills(doc_name: str, items) -> int:
    """WP-OR1: a small still of each frame, at its moment, so a video result
    shows the picture its description was written from - with or without the
    original. Never fails the video: a frame with no still keeps its icon."""
    from .originals import drop_previews, make_preview, write_still

    drop_previews(doc_name)
    written = 0
    for item in items:
        if item.kind not in FRAME_KINDS:
            continue
        try:
            made = await make_preview(item.image_bytes())
            if made is not None:
                write_still(doc_name, item.start, made[0])
                written += 1
        except Exception:  # noqa: BLE001
            log.exception("still not written for %s at %s", doc_name, item.start)
    return written


async def prepare(job: dict, root: Path | None = None) -> dict:
    """Steps 1-4 for one job. Returns the audit summary; raises VideoJobError."""
    from .config import get_settings
    from .faces import remove_document_faces

    settings = get_settings()
    started = time.monotonic()
    found = await _desktop_document(job, root)
    if found is not None:
        raw, record = found
        parser = "prep-video"
    else:
        raw, record = await _container_document(job)
        parser = "appliance-video"
    log.info("video %s: document from %s in %.1fs", job["doc_name"],
             "the desktop" if parser == "prep-video" else "the appliance's video service",
             time.monotonic() - started)
    try:
        items = await asyncio.to_thread(parse_video_document, raw)
    except VideoDocumentError as exc:
        raise VideoJobError(f"the video's document is not usable: {exc}") from exc
    del raw

    descriptions: dict[int, str | None] = {}
    url = f"{settings.pre_ingest_url.rstrip('/')}/v1/describe-image"
    # One waiting budget for the whole video, not per frame: a describer that
    # stays busy costs this video at most the budget, then it goes in with
    # whatever descriptions it got.
    deadline = time.monotonic() + settings.video_describe_wait_seconds
    # v3: frames the workstation already described (its document's
    # captions, checked by parse_video_document) are not described again.
    # Only a desktop document's: the container never writes them.
    from_desktop = 0
    if parser == "prep-video":
        for n, item in enumerate(items):
            if item.kind in FRAME_KINDS and item.caption:
                descriptions[n] = item.caption
                from_desktop += 1
    total = sum(1 for n, i in enumerate(items) if i.kind in FRAME_KINDS and n not in descriptions)
    log.info("video %s: %d frames described on the workstation; describing %d here",
             job["doc_name"], from_desktop, total)
    t_describe = time.monotonic()
    done = 0
    async with httpx.AsyncClient(timeout=settings.video_describe_timeout_seconds) as client:
        for n, item in enumerate(items):
            if item.kind in FRAME_KINDS and n not in descriptions:
                # Purged or replaced mid-way: stop describing now, not after
                # the last frame (minutes of the vision model for nothing).
                if not is_current(job, root):
                    raise Superseded
                descriptions[n] = await _describe(client, url, item.image_bytes(), deadline)
                done += 1
                # Every tenth frame and the last: enough to see it moving.
                if done % 10 == 0 or done == total:
                    log.info("video %s: %d of %d frames described (%.1fs)",
                             job["doc_name"], done, total, time.monotonic() - t_describe)

    if not is_current(job, root):
        raise Superseded
    stills = await _write_stills(job["doc_name"], items)
    # A re-upload replaces the faces seen in the earlier one.
    await remove_document_faces([job["doc_name"]])
    faces_indexed = faces_skipped = 0
    if settings.video_face_index:
        faces_indexed, faces_skipped = await _index_faces(job, items)
    if not is_current(job, root):
        # Purged (or replaced) while the stills and faces were written: take
        # them back out, or a purged video's faces stay searchable.
        await remove_document_faces([job["doc_name"]])
        from .originals import drop_previews
        drop_previews(job["doc_name"])
        raise Superseded

    md = render(job["doc_name"], items, descriptions)
    if not is_current(job, root):
        raise Superseded
    _write_sidecar(job["doc_name"], {
        "md_content": md,
        "source_sha256": job["source_sha256"],
        # Final, as the chunker's own OCR pass is: a short video's text must
        # never be "retried" by sending the video to docling-serve.
        "ocr_pass": True,
        "parser": parser,
        "docling_version": record.get("docling_version"),
        "profile_hash": _current_profile_hash(),
        "submission_id": record.get("submission_id"),
        "received_at": datetime.now(timezone.utc).isoformat(),
    })
    drop_desktop_document(job["source_sha256"], root)
    frames = [i for i in items if i.kind in FRAME_KINDS]
    return {
        "filename": job["doc_name"], "parser": parser, "sha256": job["source_sha256"],
        "speech": sum(1 for i in items if i.kind == "speech"),
        "on_screen_text": sum(1 for i in items if i.kind == "text"),
        "frames": len(frames),
        "motion_frames": sum(1 for i in frames if i.kind == "motion"),
        "described": sum(1 for v in descriptions.values() if v),
        "described_on_workstation": from_desktop,
        "face_moments": sum(1 for i in items if i.kind == "face"),
        "faces_indexed": faces_indexed, "faces_not_indexed": faces_skipped,
        "stills": stills,
        "classification": job["classification"]["code"],
        "compartment": job.get("compartment_id"),
        "seconds": round(time.monotonic() - started, 1),
    }


async def process_one(root: Path | None = None) -> bool:
    """Prepare one due video. Returns False when nothing is due."""
    from .audit import audit

    job = claim(root)
    if job is None:
        return False
    doc_name = job["doc_name"]

    async def audited(success: bool, detail: dict) -> None:
        await audit("video.prepare", actor_user_id=job.get("actor_user_id"), ip=job.get("ip"),
                    user_agent=job.get("user_agent"), success=success,
                    target_type="document", target_id=doc_name, detail=detail)

    def superseded() -> bool:
        _finish(job, "superseded", {"filename": doc_name}, root)
        log.info("video %s: purged or replaced by a newer upload; dropped", doc_name)
        return True

    async def failed(reason: str) -> bool:
        # The failure marker and the desktop document belong to the newest
        # upload of this name; an older job's failure must not touch them.
        if is_current(job, root):
            _write_failure(doc_name, reason)
            drop_desktop_document(job["source_sha256"], root)
        _finish(job, "failed", {"filename": doc_name, "reason": reason}, root)
        await audited(False, {"filename": doc_name, "reason": reason})
        return True

    if not is_current(job, root):
        return superseded()

    if not _pending_file(doc_name).is_file():
        waited = time.time() - float(job.get("enqueued_at") or 0)
        if waited < _PENDING_WAIT_S:
            _requeue(job, delay=5.0, count_attempt=False, root=root)
            return True
        return await failed("the uploaded video never reached the pipeline")

    try:
        summary = await prepare(job, root)
    except Superseded:
        return superseded()
    except VideoJobError as exc:
        attempts = int(job.get("attempts") or 0) + 1
        if exc.retry and attempts < _MAX_ATTEMPTS:
            log.warning("video %s: %s; retrying (attempt %s)", doc_name, exc.reason, attempts)
            _requeue(job, delay=_RETRY_DELAY_S, count_attempt=True, root=root)
            return True
        log.info("video %s failed: %s", doc_name, exc.reason)
        return await failed(exc.reason)
    except Exception:
        log.exception("video %s: unexpected failure", doc_name)
        attempts = int(job.get("attempts") or 0) + 1
        if attempts < _MAX_ATTEMPTS:
            _requeue(job, delay=_RETRY_DELAY_S, count_attempt=True, root=root)
            return True
        return await failed("the video could not be prepared")

    _finish(job, "done", summary, root)
    await audited(True, summary)
    log.info("video %s prepared: %s", doc_name, summary)
    return True


async def worker_loop(stop: asyncio.Event) -> None:
    restored = recover()
    log.info("video worker up (%s, recovered=%s)", queue_root(), restored)
    while not stop.is_set():
        try:
            worked = await process_one()
        except Exception:
            log.exception("video worker pass failed")
            worked = False
        if worked:
            continue
        try:
            await asyncio.wait_for(stop.wait(), timeout=2.0)
        except asyncio.TimeoutError:
            pass
    log.info("video worker stopped")
