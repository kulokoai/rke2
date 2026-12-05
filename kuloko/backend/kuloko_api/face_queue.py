"""Durable face-ingest queue.

The browser's only job is to copy each photo onto the appliance. OpenCV face recognition,
the English description, and both Qdrant writes run here, one photo at a
time, and they keep running when the browser tab is closed, frozen, or
the login has expired. Jobs are files on the shared volume, so an API
restart continues the queue instead of dropping it.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
import uuid
from pathlib import Path

from fastapi import HTTPException

log = logging.getLogger("kuloko.faces.queue")

_MAX_ATTEMPTS = 3
# Outcome records for finished jobs, so the uploader's screen can follow
# each photo to the end. Small JSON files; pruned after this many seconds.
_DONE_RETENTION_S = 7 * 24 * 3600
JOB_ID_RE = re.compile(r"^\d{20}-[0-9a-f]{32}$")


def queue_root() -> Path:
    from .config import get_settings

    settings = get_settings()
    if settings.face_queue_dir:
        return Path(settings.face_queue_dir)
    return Path(settings.face_store_dir).parent / "face-queue"


def _dirs(root: Path | None = None) -> tuple[Path, Path, Path]:
    base = root or queue_root()
    pending, processing, failed = base / "pending", base / "processing", base / "failed"
    for directory in (pending, processing, failed):
        directory.mkdir(parents=True, exist_ok=True)
    return pending, processing, failed


def enqueue(
    data: bytes,
    *,
    filename: str,
    content_type: str,
    classification: dict,
    compartment_id: str | None,
    actor_user_id: str,
    ip: str | None,
    user_agent: str | None,
    media_kind: str | None = None,
    keep_original: bool = True,
    root: Path | None = None,
) -> str:
    """Write one photo and return. Indexing happens in the worker.

    ``media_kind="image"``: the photo is a document uploaded to the register
    (``filename`` is its document name). Its faces then follow that document
    (faces.drop_unseen_document_faces), a re-upload replaces them, and a photo
    with no face in it is simply done, not a rejection.

    WP-OR1: ``keep_original=False`` (the appliance does not keep the
    document's original) stores the photo at preview size in the face store,
    so the face store never becomes a second copy of the original."""
    pending, _, _ = _dirs(root)
    job_id = f"{time.time_ns():020d}-{uuid.uuid4().hex}"
    body = {
        "filename": filename,
        "content_type": content_type,
        "classification": {
            "code": classification["code"],
            "rank": int(classification["rank"]),
            "display_label": classification["display_label"],
        },
        "compartment_id": compartment_id,
        "actor_user_id": actor_user_id,
        "ip": ip,
        "user_agent": user_agent,
        "attempts": 0,
    }
    if media_kind:
        body["media_kind"] = media_kind
    if not keep_original:
        body["keep_original"] = False
    partial_img = pending / f".{job_id}.img.partial"
    partial_img.write_bytes(data)
    partial_img.replace(pending / f"{job_id}.img")
    partial_meta = pending / f".{job_id}.json.partial"
    partial_meta.write_text(json.dumps(body), encoding="utf-8")
    partial_meta.replace(pending / f"{job_id}.json")
    return job_id


def recover(root: Path | None = None) -> int:
    """Put jobs interrupted by a crash back on the queue."""
    pending, processing, _ = _dirs(root)
    restored = 0
    for meta in list(processing.glob("*.json")):
        job_id = meta.stem
        img = processing / f"{job_id}.img"
        if img.is_file():
            img.replace(pending / img.name)
        meta.replace(pending / meta.name)
        restored += 1
    return restored


def _read_job(meta: Path, img: Path) -> dict:
    body = json.loads(meta.read_text(encoding="utf-8"))
    body["_job_id"] = meta.stem
    body["_meta"] = str(meta)
    body["_img"] = str(img)
    return body


def claim(root: Path | None = None) -> dict | None:
    """Take the oldest complete job. Incomplete writes (no .json yet) are skipped."""
    pending, processing, _ = _dirs(root)
    for meta in sorted(pending.glob("*.json")):
        img = pending / f"{meta.stem}.img"
        if not img.is_file():
            continue
        try:
            meta.replace(processing / meta.name)
        except FileNotFoundError:
            continue
        img.replace(processing / img.name)
        return _read_job(processing / meta.name, processing / img.name)
    return None


def requeue(job: dict, attempts: int, root: Path | None = None) -> None:
    pending, _, _ = _dirs(root)
    meta = Path(job["_meta"])
    img = Path(job["_img"])
    body = {key: value for key, value in job.items() if not key.startswith("_")}
    body["attempts"] = attempts
    meta.write_text(json.dumps(body), encoding="utf-8")
    img.replace(pending / img.name)
    meta.replace(pending / meta.name)


def fail_job(job: dict, error: str, root: Path | None = None) -> None:
    _, _, failed = _dirs(root)
    body = {key: value for key, value in job.items() if not key.startswith("_")}
    body["error"] = error
    (failed / f"{job['_job_id']}.json").write_text(json.dumps(body), encoding="utf-8")
    Path(job["_img"]).unlink(missing_ok=True)
    Path(job["_meta"]).unlink(missing_ok=True)


def discard_job(job: dict) -> None:
    Path(job["_img"]).unlink(missing_ok=True)
    Path(job["_meta"]).unlink(missing_ok=True)


def _done_dir(root: Path | None = None) -> Path:
    done = (root or queue_root()) / "done"
    done.mkdir(parents=True, exist_ok=True)
    return done


def complete_job(job: dict, faces: int, root: Path | None = None) -> None:
    """Leave an outcome record (no image, no access labels) for the uploader."""
    done = _done_dir(root)
    record = {
        "filename": job.get("filename") or "",
        "actor_user_id": job.get("actor_user_id"),
        "faces": faces,
        "finished_at": time.time(),
    }
    partial = done / f".{job['_job_id']}.json.partial"
    partial.write_text(json.dumps(record), encoding="utf-8")
    partial.replace(done / f"{job['_job_id']}.json")
    cutoff = time.time() - _DONE_RETENTION_S
    for old in done.glob("*.json"):
        try:
            if old.stat().st_mtime < cutoff:
                old.unlink(missing_ok=True)
        except OSError:
            pass


def _load(meta: Path) -> dict | None:
    try:
        return json.loads(meta.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _rejection_reason(error: str) -> tuple[str, str]:
    """("no-face" | "failed", plain message) from a stored "422: …" error."""
    code, _, text = error.partition(": ")
    if code == "422":
        return "no-face", text or "no face found in this image"
    return "failed", text or error or "face ingest failed"


def job_status(job_ids: list[str], actor_user_id: str, root: Path | None = None) -> dict:
    """Per-job state for the CALLER's own jobs only.

    A job that does not exist, was pruned, or belongs to someone else is
    reported as {"state": "unknown"} — one indistinguishable answer, so this
    endpoint cannot be used to probe other users' uploads (D4)."""
    pending, processing, failed = _dirs(root)
    done = _done_dir(root)
    out: dict[str, dict] = {}
    for job_id in job_ids:
        state: dict = {"state": "unknown"}
        if JOB_ID_RE.match(job_id):
            for where, label in ((processing, "processing"), (pending, "waiting"),
                                 (done, "indexed"), (failed, "rejected")):
                body = _load(where / f"{job_id}.json")
                if body is None:
                    continue
                if str(body.get("actor_user_id")) != str(actor_user_id):
                    break
                if label == "waiting" and int(body.get("attempts") or 0) > 0:
                    state = {"state": "retrying"}
                elif label == "indexed":
                    state = {"state": "indexed", "faces": int(body.get("faces") or 0)}
                elif label == "rejected":
                    kind, message = _rejection_reason(str(body.get("error") or ""))
                    state = {"state": kind, "message": message}
                else:
                    state = {"state": label}
                break
        out[job_id] = state
    return out


def queue_status(root: Path | None = None, actor_user_id: str | None = None) -> dict:
    """Queue summary. With actor_user_id, only THAT user's jobs are counted or
    named (what the API serves); without it, the whole queue (worker log)."""
    pending, processing, failed = _dirs(root)

    def mine(body: dict | None) -> bool:
        return body is not None and (
            actor_user_id is None or str(body.get("actor_user_id")) == str(actor_user_id))

    current = None
    for meta in sorted(processing.glob("*.json")):
        body = _load(meta)
        if mine(body):
            current = body.get("filename")
            break
    recent: list[dict] = []
    failed_count = 0
    for meta in sorted(failed.glob("*.json"), reverse=True):
        body = _load(meta)
        if not mine(body):
            continue
        failed_count += 1
        if len(recent) < 5:
            recent.append({
                "filename": body.get("filename") or "",
                "detail": body.get("error") or "",
            })
    return {
        "pending": sum(1 for m in pending.glob("*.json") if mine(_load(m))),
        "processing": current,
        "failed": failed_count,
        "recent_failures": recent,
    }


def _http_detail(exc: HTTPException) -> str:
    detail = exc.detail
    return detail if isinstance(detail, str) else str(detail)


async def process_one(root: Path | None = None) -> bool:
    """Index one queued photo. Returns False when the queue is empty."""
    from .audit import audit
    from .faces import index_image, remove_document_faces

    job = claim(root)
    if job is None:
        return False
    attempts = int(job.get("attempts") or 0) + 1
    filename = str(job.get("filename") or "")
    media_kind = job.get("media_kind") or None
    try:
        image = Path(job["_img"]).read_bytes()
        stored = None
        if media_kind and job.get("keep_original") is False:
            from .originals import make_preview
            stored = await make_preview(image)
            if stored is None:
                # Faces are found on the original, but only a preview may be
                # kept: with no preview, the job waits rather than keep a copy.
                raise RuntimeError("no preview for the face store")
        if media_kind:
            # A re-upload of this document replaces the faces found before.
            await remove_document_faces([filename])
        result = await index_image(
            image,
            filename=filename,
            content_type=str(job["content_type"]),
            classification=job["classification"],
            compartment_id=job.get("compartment_id") or None,
            extra_payload={"media_kind": media_kind} if media_kind else None,
            # Only an official mugshot is read for its printed record (name,
            # DOB, booking). A face found in a document is an unknown face:
            # never given a name.
            subject_from_filename=not media_kind,
            stored=stored,
        )
    except HTTPException as exc:
        if media_kind and exc.status_code == 422:
            # Most document images have no face in them: nothing to index.
            complete_job(job, 0, root)
            discard_job(job)
            return True
        give_up = exc.status_code == 422 or attempts >= _MAX_ATTEMPTS
        if give_up:
            fail_job(job, f"{exc.status_code}: {_http_detail(exc)}", root)
            await audit(
                "face.ingest",
                actor_user_id=job.get("actor_user_id"),
                ip=job.get("ip"),
                user_agent=job.get("user_agent"),
                success=False,
                target_type="face",
                target_id=filename,
                detail={"filename": filename, "status": exc.status_code},
            )
            log.info("face queue rejected %s (%s)", filename, exc.status_code)
        else:
            requeue(job, attempts, root)
            log.warning("face queue will retry %s (attempt %s)", filename, attempts)
        return True
    except Exception:
        log.exception("face queue job failed for %s", filename)
        if attempts >= _MAX_ATTEMPTS:
            fail_job(job, "face ingest failed", root)
            await audit(
                "face.ingest",
                actor_user_id=job.get("actor_user_id"),
                ip=job.get("ip"),
                user_agent=job.get("user_agent"),
                success=False,
                target_type="face",
                target_id=filename,
                detail={"filename": filename, "status": 503},
            )
        else:
            requeue(job, attempts, root)
        return True

    await audit(
        "face.ingest",
        actor_user_id=job.get("actor_user_id"),
        ip=job.get("ip"),
        user_agent=job.get("user_agent"),
        target_type="face",
        target_id=result["image_id"],
        detail={
            "filename": filename,
            "faces": len(result["faces"]),
            "classification": job["classification"]["code"],
            "compartment": job.get("compartment_id"),
            "sha256": hashlib.sha256(image).hexdigest(),
            "description_sources": sorted({f["description_source"] for f in result["faces"]}),
            **({"media_kind": media_kind} if media_kind else {}),
        },
    )
    complete_job(job, len(result["faces"]), root)
    discard_job(job)
    log.info("face queue indexed %s (%s faces)", filename, len(result["faces"]))
    return True


async def worker_loop(stop: asyncio.Event) -> None:
    restored = recover()
    pending = queue_status()["pending"]
    log.info("face queue worker up (%s, pending=%s, recovered=%s)", queue_root(), pending, restored)
    while not stop.is_set():
        try:
            worked = await process_one()
        except Exception:
            log.exception("face queue pass failed")
            worked = False
        if worked:
            continue
        try:
            await asyncio.wait_for(stop.wait(), timeout=1.0)
        except asyncio.TimeoutError:
            pass
    log.info("face queue worker stopped")
