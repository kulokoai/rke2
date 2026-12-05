"""Per-photo face-import status (GET /api/faces/jobs) and the scoped queue.

The uploader's screen follows each photo from copied to its outcome. Only the
caller's OWN jobs are ever described; anyone else's job, a pruned record and a
made-up id all read {"state": "unknown"} (D4)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from kuloko_api import face_queue as fq

CLS = {"code": "unclassified", "rank": 0, "display_label": "Unclassified"}


def _enqueue(root: Path, name: str, actor: str) -> str:
    return fq.enqueue(
        b"\xff\xd8\xffphoto", filename=name, content_type="image/jpeg",
        classification=CLS, compartment_id=None, actor_user_id=actor,
        ip="127.0.0.1", user_agent="test", root=root,
    )


def _process(root: Path, outcome) -> None:
    """Run one worker pass with index_image mocked to `outcome`."""
    mock = AsyncMock(side_effect=outcome) if isinstance(outcome, Exception) else \
        AsyncMock(return_value=outcome)
    with patch("kuloko_api.faces.index_image", mock), \
         patch("kuloko_api.audit.audit", AsyncMock()):
        assert asyncio.run(fq.process_one(root)) is True


def test_enqueue_returns_a_trackable_job_id(tmp_path: Path):
    job_id = _enqueue(tmp_path, "a.jpg", "u1")
    assert fq.JOB_ID_RE.match(job_id)
    assert fq.job_status([job_id], "u1", tmp_path)[job_id] == {"state": "waiting"}


def test_each_state_from_start_to_end(tmp_path: Path):
    # Positive control: every state is reachable and described for the owner.
    ok, noface, broken = (_enqueue(tmp_path, n, "u1") for n in ("ok.jpg", "computer.jpg", "bad.jpg"))

    job = fq.claim(tmp_path)  # oldest first = ok.jpg, now processing
    assert fq.job_status([ok], "u1", tmp_path)[ok] == {"state": "processing"}
    fq.requeue(job, 1, tmp_path)
    assert fq.job_status([ok], "u1", tmp_path)[ok] == {"state": "retrying"}

    _process(tmp_path, {"image_id": "x", "faces": [{"description_source": "vision"}] * 2})
    assert fq.job_status([ok], "u1", tmp_path)[ok] == {"state": "indexed", "faces": 2}

    _process(tmp_path, HTTPException(status_code=422, detail="no face found in this image"))
    assert fq.job_status([noface], "u1", tmp_path)[noface] == {
        "state": "no-face", "message": "no face found in this image"}

    for _ in range(fq._MAX_ATTEMPTS):  # transient failure until it gives up
        _process(tmp_path, HTTPException(status_code=503, detail="faces collection is not ready"))
    assert fq.job_status([broken], "u1", tmp_path)[broken] == {
        "state": "failed", "message": "faces collection is not ready"}


def test_other_users_jobs_look_exactly_like_unknown(tmp_path: Path):
    theirs = _enqueue(tmp_path, "Doe_Jane_0003.jpg", "u2")
    mine = _enqueue(tmp_path, "mine.jpg", "u1")
    got = fq.job_status([theirs, mine, "00000000000000000001-" + "0" * 32, "../etc"], "u1", tmp_path)
    assert got[mine] == {"state": "waiting"}            # positive control
    assert got[theirs] == {"state": "unknown"}
    assert got["00000000000000000001-" + "0" * 32] == {"state": "unknown"}
    assert got["../etc"] == {"state": "unknown"}
    assert got[theirs] == got["00000000000000000001-" + "0" * 32]


def test_queue_status_counts_and_names_only_the_callers_jobs(tmp_path: Path):
    _enqueue(tmp_path, "Doe_Jane_0003.jpg", "u2")
    _enqueue(tmp_path, "mine.jpg", "u1")
    _process(tmp_path, HTTPException(status_code=422, detail="no face found in this image"))  # u2's
    mine = fq.queue_status(tmp_path, actor_user_id="u1")
    assert mine == {"pending": 1, "processing": None, "failed": 0, "recent_failures": []}
    theirs = fq.queue_status(tmp_path, actor_user_id="u2")
    assert theirs["failed"] == 1 and theirs["recent_failures"][0]["filename"] == "Doe_Jane_0003.jpg"
    # The worker's unscoped view still sees everything.
    assert fq.queue_status(tmp_path)["pending"] == 1


# ── An image uploaded as a document: its faces follow the document ──────────

def _enqueue_document_image(root: Path, name: str) -> str:
    return fq.enqueue(
        b"\xff\xd8\xffphoto", filename=name, content_type="image/jpeg",
        classification=CLS, compartment_id=None, actor_user_id="u1",
        ip="127.0.0.1", user_agent="test", media_kind="image", root=root,
    )


def _process_document_image(root: Path, outcome):
    index = AsyncMock(side_effect=outcome) if isinstance(outcome, Exception) else \
        AsyncMock(return_value=outcome)
    remove = AsyncMock(return_value=0)
    with patch("kuloko_api.faces.index_image", index), \
         patch("kuloko_api.faces.remove_document_faces", remove), \
         patch("kuloko_api.audit.audit", AsyncMock()):
        assert asyncio.run(fq.process_one(root)) is True
    return index, remove


def test_a_document_image_is_indexed_as_part_of_its_document(tmp_path: Path):
    job = _enqueue_document_image(tmp_path, "scene.jpg")
    index, remove = _process_document_image(
        tmp_path, {"image_id": "x", "faces": [{"description_source": "vision"}]})
    # A re-upload replaces the faces found before, then the face carries its kind.
    remove.assert_awaited_once_with(["scene.jpg"])
    assert index.await_args.kwargs["extra_payload"] == {"media_kind": "image"}
    assert index.await_args.kwargs["compartment_id"] is None
    # An unknown face: no printed record is read, so it is never given a name.
    assert index.await_args.kwargs["subject_from_filename"] is False
    assert fq.job_status([job], "u1", tmp_path)[job] == {"state": "indexed", "faces": 1}


def test_a_document_image_with_no_face_is_done_not_rejected(tmp_path: Path):
    job = _enqueue_document_image(tmp_path, "invoice.png")
    _process_document_image(tmp_path, HTTPException(status_code=422, detail="no face found in this image"))
    assert fq.job_status([job], "u1", tmp_path)[job] == {"state": "indexed", "faces": 0}
    assert fq.queue_status(tmp_path, actor_user_id="u1")["failed"] == 0


def test_an_official_mugshot_is_unchanged(tmp_path: Path):
    # Positive control for the branch above: no media_kind, no removal, no extra payload.
    _enqueue(tmp_path, "mugshot.jpg", "u1")
    index, remove = _process_document_image(
        tmp_path, {"image_id": "x", "faces": [{"description_source": "vision"}]})
    remove.assert_not_awaited()
    assert index.await_args.kwargs["extra_payload"] is None
    assert index.await_args.kwargs["subject_from_filename"] is True   # the booking record is read


def test_the_upload_queues_an_image_only_when_the_switch_is_on(monkeypatch):
    import io
    from types import SimpleNamespace

    from fastapi import UploadFile

    from kuloko_api.routers import gateway

    queued = []
    monkeypatch.setattr(fq, "enqueue", lambda data, **kw: queued.append((data, kw)) or "id")
    ctx = SimpleNamespace(user={"id": 7}, ip="127.0.0.1", user_agent="test")

    def run(name: str, on: bool) -> None:
        monkeypatch.setattr(gateway, "get_settings", lambda: SimpleNamespace(video_face_index=on))
        file = UploadFile(io.BytesIO(b"\xff\xd8\xffphoto"), filename=name)
        asyncio.run(file.read())   # the pipeline already read it once
        asyncio.run(gateway._queue_document_image_faces(
            file, doc_name=name, classification=CLS, ctx=ctx))

    run("scene.jpg", on=False)
    assert queued == []                      # off: nothing biometric is computed
    run("report.pdf", on=True)
    assert queued == []                      # not an image
    run("scene.jpg", on=True)                # positive control
    data, kw = queued[0]
    assert data == b"\xff\xd8\xffphoto"
    assert kw["media_kind"] == "image" and kw["filename"] == "scene.jpg"
    assert kw["content_type"] == "image/jpeg" and kw["compartment_id"] is None
