"""WP-V5 — video moments on the appliance (docs/WP-V5_VideoMoments_Kickoff.md).

The fixtures in fixtures/video/ are REAL output of the desktop's video code
(windows-client/sidecar/kuloko_video.py, Docling 2.127, Kuloko's defaults) on
the generated test clips: cctv_clip (a van crossing a fixed camera at 37-41 s,
a sign and a plate on screen), face_clip (a face from 4 s) and canary_clip
(spoken canary).
"""

import asyncio
import base64
import importlib.util
import json
import sys
import time
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api import faces, video_queue, video_render
from levels_fixture import upto  # WP-AC3a: a held set, not a rank
from kuloko_api.config import Settings
from kuloko_api.video_profile import (VIDEO_PROFILE, VideoDocumentError, VideoItem,
                                      parse_video_document)

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "video"
SIDECAR = Path(__file__).resolve().parents[2] / "windows-client" / "sidecar"
CLS = {"code": "PB", "rank": 50, "display_label": "Protected B"}
SHA = "a" * 64


def fixture(name: str) -> bytes:
    return (FIXTURES / f"{name}.json").read_bytes()


def settings(**overrides):
    return Settings(pg_app_password="test-only", redis_password="test-only", _env_file=None,
                    **overrides)


# ── The published profile is the desktop's ──────────────────────────────────

def test_the_published_video_profile_is_exactly_the_desktop_modules_defaults():
    """The appliance cannot import the sidecar (it needs Docling); this keeps
    the two copies from drifting. A difference changes nothing silently: the
    desktop would refuse or the hash would differ - but it must not ship."""
    spec = importlib.util.spec_from_file_location("kuloko_video_for_test",
                                                  SIDECAR / "kuloko_video.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert VIDEO_PROFILE == module.DEFAULTS
    assert module.settings(VIDEO_PROFILE) == VIDEO_PROFILE


# ── The document check ──────────────────────────────────────────────────────

def test_the_desktops_real_documents_parse_into_timed_items():
    cctv = parse_video_document(fixture("cctv_clip"))
    kinds = [(i.kind, round(i.start)) for i in cctv]
    assert ("motion", 39) in kinds
    assert any(i.kind == "text" and "VAN 4471" in i.text and 37 <= i.start <= 41 for i in cctv)
    face = parse_video_document(fixture("face_clip"))
    assert [round(i.start) for i in face if i.kind == "face"] == [4]
    canary = parse_video_document(fixture("canary_clip"))
    assert any(i.kind == "speech" and "canary" in i.text.lower() for i in canary)
    # Time order, and every picture's bytes are the image it claims.
    for items in (cctv, face, canary):
        assert [i.start for i in items] == sorted(i.start for i in items)
        for i in items:
            if i.image_b64:
                assert i.mimetype == "image/jpeg"
                assert i.image_bytes().startswith(b"\xff\xd8\xff")


def _doc() -> dict:
    return json.loads(fixture("face_clip"))


def _mutated(change) -> bytes:
    doc = _doc()
    change(doc)
    return json.dumps(doc).encode()


@pytest.mark.parametrize("raw, why", [
    (b"not json", "not JSON"),
    (json.dumps({"schema_name": "Other"}).encode(), "not a Docling document"),
    (_mutated(lambda d: d["pictures"][0]["source"][0].update(identifier="frame")), "unknown kind"),
    (_mutated(lambda d: d["pictures"][0]["source"][0].update(start_time=-1)), "invalid time"),
    (_mutated(lambda d: d["pictures"][0]["source"][0].update(kind="page")), "not timed"),
    (_mutated(lambda d: d["pictures"][0].update(source=[])), "has no time"),
    (_mutated(lambda d: d["pictures"][0]["image"].update(
        uri="data:image/png;base64," + base64.b64encode(b"\xff\xd8\xffjpeg").decode())),
     "not the image type it claims"),
    (_mutated(lambda d: d["pictures"][0]["image"].update(uri="data:image/jpeg;base64,!!!")),
     "not valid base64"),
    (_mutated(lambda d: d["pictures"][0]["image"].update(uri="https://example.invalid/x.jpg")),
     "not an embedded PNG or JPEG"),
    (_mutated(lambda d: d.update(tables=[{"x": 1}])), "cannot"),
])
def test_a_document_that_is_not_a_trustworthy_video_document_is_refused(raw, why):
    with pytest.raises(VideoDocumentError) as refused:
        parse_video_document(raw)
    assert why in str(refused.value)


# ── Timed text ──────────────────────────────────────────────────────────────

def test_the_rendered_text_carries_every_time_and_says_what_each_entry_is():
    items = parse_video_document(fixture("cctv_clip")) + [
        VideoItem("face", 4.0, 4.001, mimetype="image/jpeg", image_b64="")]
    items.sort(key=lambda i: i.start)
    descriptions = {n: ("a yellow van passing a diner" if i.kind == "motion" else None)
                    for n, i in enumerate(items) if i.kind in ("scene", "interval", "motion")}
    md = video_render.render("cctv_clip.mp4", items, descriptions)
    assert md.startswith("Video: cctv_clip.mp4\n\n")
    # The frame's description, then the text read off that frame.
    assert ("[00:00:39] Movement (AI-written description, verify against the video): "
            "a yellow van passing a diner\n\n"
            "[00:00:39] Text on screen: KULOKO DINER VAN 4471") in md
    assert "[00:00:11] Scene (no description available)" in md
    assert "[00:00:39] Text on screen: KULOKO DINER VAN 4471" in md
    assert "[00:00:04] A face is visible." in md
    # The sign is said each time what is read CHANGES (11 s; 39 s with the
    # plate; 51 s without it again) - and an unchanged reading is not repeated.
    assert md.count("Text on screen:") == 3
    same = [VideoItem("text", float(t), float(t), text="KULOKO DINER") for t in range(0, 300, 30)]
    assert video_render.render("x.mp4", same, {}).count("Text on screen:") == 1
    # Deterministic: the desktop path and the container path compare byte for byte.
    assert md == video_render.render("cctv_clip.mp4", items, dict(descriptions))


def test_every_entry_fits_inside_one_chunk_and_keeps_its_time():
    long_speech = " ".join(f"Sentence number {n} about the van on Elm Street." for n in range(200))
    items = [VideoItem("speech", 65.0, 300.0, text=long_speech)]
    md = video_render.render("long.mp4", items, {})
    entries = md.strip().split("\n\n")[1:]
    assert len(entries) > 3
    for entry in entries:
        assert len(entry) <= video_render.MAX_ENTRY
        assert entry.startswith("[00:01:05-00:05:00] Speech: ")
    assert " ".join(e.split("Speech: ", 1)[1] for e in entries) == long_speech


# ── The worker ──────────────────────────────────────────────────────────────

@pytest.fixture
def appliance(tmp_path, monkeypatch):
    """A shared volume in tmp_path, the profile hash fixed, the describer and
    the audit stubbed. Returns a small namespace of handles."""
    rag = tmp_path / "rag-files"
    (rag / "pending").mkdir(parents=True)
    (rag / "meta").mkdir()
    monkeypatch.setattr(video_queue, "RAG_FILES", rag)
    s = settings(video_queue_dir=str(tmp_path / "vq"), face_store_dir=str(rag / "faces"))
    monkeypatch.setattr("kuloko_api.config.get_settings", lambda: s)
    monkeypatch.setattr(video_queue, "_current_profile_hash", lambda: "profile-hash")
    described = []

    async def describe(_client, _url, image, _deadline=None):
        described.append(image[:3])
        return "a yellow van passing a diner"

    monkeypatch.setattr(video_queue, "_describe", describe)
    removed = AsyncMock(return_value=0)
    monkeypatch.setattr(faces, "remove_document_faces", removed)
    audits = []

    async def audit(action, **kw):
        audits.append((action, kw))

    monkeypatch.setattr("kuloko_api.audit.audit", audit)

    class Handles:
        pass

    h = Handles()
    h.rag, h.settings, h.described, h.audits, h.removed = rag, s, described, audits, removed
    h.root = tmp_path / "vq"
    return h


def _enqueue(h, name="cctv_clip.mp4", sha=SHA):
    return video_queue.enqueue(doc_name=name, source_sha256=sha, classification=CLS,
                               compartment_id=None, document_id="doc-1",
                               actor_user_id="u-1", ip=None, user_agent=None, root=h.root)


def _desktop_document(h, name="cctv_clip", sha=SHA, profile="profile-hash"):
    tmp = video_queue.documents_dir(h.root) / ".incoming.tmp"
    tmp.write_bytes(fixture(name))
    video_queue.commit_desktop_document(tmp, source_sha256=sha, record={
        "profile_hash": profile, "docling_version": "2.127.0", "submission_id": "s-1"},
        root=h.root)


def test_a_verified_desktop_document_becomes_the_flows_sidecar(appliance):
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_document(h)
    _enqueue(h)
    assert asyncio.run(video_queue.process_one(h.root)) is True

    sidecar = json.loads((h.rag / "meta" / "cctv_clip.mp4.prep.json").read_text())
    assert sidecar["parser"] == "prep-video"
    assert sidecar["ocr_pass"] is True
    assert sidecar["source_sha256"] == SHA
    assert sidecar["docling_version"] == "2.127.0"
    assert "[00:00:39] Movement (AI-written description" in sidecar["md_content"]
    assert "VAN 4471" in sidecar["md_content"]
    assert len(h.described) == 3   # two scene frames and the motion frame; not the text
    # The document is gone once used; the job is done and audited.
    assert not list(video_queue.documents_dir(h.root).glob("*.json"))
    assert list((h.root / "done").glob("*.json"))
    action, kw = h.audits[-1]
    assert action == "video.prepare" and kw["success"] is True
    assert kw["detail"]["motion_frames"] == 1 and kw["detail"]["parser"] == "prep-video"
    h.removed.assert_awaited_once_with(["cctv_clip.mp4"])


def test_a_document_made_under_another_profile_is_not_used(appliance, monkeypatch):
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_document(h, profile="older-profile")
    container = AsyncMock(return_value=(fixture("cctv_clip"), {"docling_version": "2.127.0"}))
    monkeypatch.setattr(video_queue, "_container_document", container)
    _enqueue(h)
    asyncio.run(video_queue.process_one(h.root))
    container.assert_awaited_once()
    sidecar = json.loads((h.rag / "meta" / "cctv_clip.mp4.prep.json").read_text())
    assert sidecar["parser"] == "appliance-video"


def test_the_container_path_rehashes_the_pending_file_first(appliance):
    """Without a desktop document the container prepares the pending file -
    but only if it is the file that was uploaded."""
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"some other bytes")
    _enqueue(h)
    asyncio.run(video_queue.process_one(h.root))
    failed = json.loads((h.rag / "meta" / "cctv_clip.mp4.video-failed").read_text())
    assert "not the one uploaded" in failed["reason"]
    assert not (h.rag / "meta" / "cctv_clip.mp4.prep.json").exists()
    assert h.audits[-1][1]["success"] is False


def test_an_unreachable_video_service_is_retried_then_fails_with_its_reason(appliance,
                                                                          monkeypatch):
    h = appliance
    data = b"the uploaded video"
    import hashlib
    sha = hashlib.sha256(data).hexdigest()
    (h.rag / "pending" / "clip.mp4").write_bytes(data)
    monkeypatch.setattr(h.settings, "video_worker_url", "http://127.0.0.1:9")
    _enqueue(h, "clip.mp4", sha)
    for _ in range(video_queue._MAX_ATTEMPTS):
        job = next((h.root / "pending").glob("*.json"))
        body = json.loads(job.read_text())
        body["not_before"] = 0
        job.write_text(json.dumps(body))
        asyncio.run(video_queue.process_one(h.root))
    failed = json.loads((h.rag / "meta" / "clip.mp4.video-failed").read_text())
    assert "video service is unavailable" in failed["reason"]
    assert not list((h.root / "pending").glob("*.json"))


def test_the_worker_waits_for_the_upload_to_reach_pending_then_gives_up(appliance,
                                                                      monkeypatch):
    h = appliance
    _enqueue(h)
    asyncio.run(video_queue.process_one(h.root))
    assert list((h.root / "pending").glob("*.json")), "still waiting, not failed"
    assert not (h.rag / "meta" / "cctv_clip.mp4.video-failed").exists()
    job = next((h.root / "pending").glob("*.json"))
    body = json.loads(job.read_text())
    body["enqueued_at"] = time.time() - video_queue._PENDING_WAIT_S - 1
    body["not_before"] = 0
    job.write_text(json.dumps(body))
    asyncio.run(video_queue.process_one(h.root))
    assert (h.rag / "meta" / "cctv_clip.mp4.video-failed").exists()


def test_faces_are_indexed_only_when_the_agency_turned_it_on(appliance, monkeypatch):
    h = appliance
    index = AsyncMock(return_value={"image_id": "x", "faces": []})
    monkeypatch.setattr(faces, "index_image", index)
    for switch in (False, True):
        monkeypatch.setattr(h.settings, "video_face_index", switch)
        (h.rag / "pending" / "face_clip.mp4").write_bytes(b"video bytes")
        _desktop_document(h, "face_clip")
        _enqueue(h, "face_clip.mp4")
        asyncio.run(video_queue.process_one(h.root))
        md = json.loads((h.rag / "meta" / "face_clip.mp4.prep.json").read_text())["md_content"]
        assert "[00:00:04] A face is visible." in md   # recorded either way
    index.assert_awaited_once()
    kwargs = index.await_args.kwargs
    assert kwargs["filename"] == "face_clip.mp4"
    assert kwargs["subject_from_filename"] is False          # a video names no one
    assert kwargs["extra_payload"] == {"media_kind": "video", "offset_s": 4.0}
    assert kwargs["classification"] == CLS
    assert index.await_args.args[0].startswith(b"\xff\xd8\xff")


def test_clearing_markers_leaves_nothing_from_an_earlier_upload(appliance):
    h = appliance
    for suffix in (".prep.json", ".video-failed"):
        (h.rag / "meta" / f"clip.mp4{suffix}").write_text("{}")
    (h.rag / "meta" / "clip.mp4.json").write_text("{}")   # the upload's own meta: kept
    video_queue.clear_markers("clip.mp4")
    assert sorted(p.name for p in (h.rag / "meta").iterdir()) == ["clip.mp4.json"]


# ── Faces from a video follow their video ───────────────────────────────────

def test_a_video_face_the_caller_cannot_see_now_is_dropped(monkeypatch):
    visible = {"seen.mp4": True, "hidden.mp4": False}
    calls = []

    async def document_source_visible(source, rank, comps):
        calls.append(source)
        return visible[source]

    monkeypatch.setattr(faces, "document_source_visible", document_source_visible)
    matches = [
        {"id": "1", "source": "photo.jpg"},
        {"id": "2", "source": "seen.mp4", "media_kind": "video"},
        {"id": "3", "source": "hidden.mp4", "media_kind": "video"},
        {"id": "4", "source": "hidden.mp4", "media_kind": "video"},
    ]
    kept = asyncio.run(faces.drop_unseen_document_faces(matches, 50, frozenset()))
    assert [m["id"] for m in kept] == ["1", "2"]
    assert sorted(calls) == ["hidden.mp4", "seen.mp4"]   # once per video


def test_a_video_face_crop_is_served_only_while_its_video_is_visible(monkeypatch):
    s = settings()
    monkeypatch.setattr(faces, "get_settings", lambda: s)
    image_id = "11111111-1111-1111-1111-111111111111"
    point = {"payload": {"image_name": f"{image_id}.jpg", "media_kind": "video",
                         "source": "clip.mp4"}}

    class Client:
        async def post(self, url, json):
            import httpx
            return httpx.Response(200, json={"result": {"points": [point]}},
                                  request=httpx.Request("POST", url))

    monkeypatch.setattr(faces, "get_retrieval_client", lambda: Client())
    qfilter = faces.access_filter(upto(50), frozenset())
    # No clearance to check the video with: not visible.
    assert asyncio.run(faces.image_visible(image_id, qfilter)) is None
    monkeypatch.setattr(faces, "document_source_visible", AsyncMock(return_value=False))
    assert asyncio.run(faces.image_visible(image_id, qfilter, levels=upto(50),
                                           compartment_ids=frozenset())) is None
    monkeypatch.setattr(faces, "document_source_visible", AsyncMock(return_value=True))
    assert asyncio.run(faces.image_visible(image_id, qfilter, levels=upto(50),
                                           compartment_ids=frozenset())) == f"{image_id}.jpg"


def test_a_video_face_match_says_which_moment():
    point = {"id": "p", "score": 0.5, "payload": {
        "image_id": "11111111-1111-1111-1111-111111111111", "source": "clip.mp4",
        "media_kind": "video", "offset_s": 4.0}}
    match = faces._match(point)
    assert match["media_kind"] == "video" and match["offset_s"] == 4.0
    photo = faces._match({"id": "q", "score": 0.5, "payload": {
        "image_id": "11111111-1111-1111-1111-111111111111", "source": "a.jpg"}})
    assert "media_kind" not in photo and "offset_s" not in photo


# ── Faces from an image uploaded as a document follow that document ─────────

def test_an_image_face_match_says_it_came_from_a_document():
    match = faces._match({"id": "p", "score": 0.5, "payload": {
        "image_id": "11111111-1111-1111-1111-111111111111", "source": "scene.jpg",
        "media_kind": "image"}})
    assert match["media_kind"] == "image" and "offset_s" not in match
    assert match["mugshot"] is False


def test_every_match_says_mugshot_or_unknown_face():
    iid = "11111111-1111-1111-1111-111111111111"
    mugshot = faces._match({"id": "m", "score": 0.5, "payload": {"image_id": iid, "source": "Doe_Jane.jpg"}})
    video = faces._match({"id": "v", "score": 0.5, "payload": {
        "image_id": iid, "source": "clip.mp4", "media_kind": "video", "offset_s": 1.0}})
    assert mugshot["mugshot"] is True and "media_kind" not in mugshot
    assert video["mugshot"] is False


def test_an_image_face_the_caller_cannot_see_now_is_dropped(monkeypatch):
    visible = {"seen.jpg": True, "hidden.jpg": False}
    monkeypatch.setattr(faces, "document_source_visible",
                        AsyncMock(side_effect=lambda s, r, c: visible[s]))
    matches = [
        {"id": "1", "source": "mugshot.jpg"},                       # a face import: own labels
        {"id": "2", "source": "seen.jpg", "media_kind": "image"},
        {"id": "3", "source": "hidden.jpg", "media_kind": "image"},
    ]
    kept = asyncio.run(faces.drop_unseen_document_faces(matches, 50, frozenset()))
    assert [m["id"] for m in kept] == ["1", "2"]


def test_an_image_face_is_left_out_of_the_answers_face_records(monkeypatch):
    # The image is already read into the register under its own access.
    point = {"id": "p", "payload": {"image_id": "i", "source": "booking.jpg",
                                    "media_kind": "image", "name": "Jane Doe",
                                    "tombstone": "NAME: Jane Doe"}}
    imported = {"id": "q", "payload": {"image_id": "j", "source": "Doe_Jane.jpg",
                                       "name": "Jane Doe", "tombstone": "NAME: Jane Doe"}}
    monkeypatch.setattr(faces, "_named_points", AsyncMock(return_value=[point, imported]))
    got = asyncio.run(faces.face_records_for_answer(
        "Who is Jane Doe", levels=upto(50), compartment_ids=frozenset()))
    assert [r["payload"]["source"] for r in got] == [faces.FACE_RECORD_PREFIX + "Doe_Jane.jpg"]


# ── Prep's verdict on a video ───────────────────────────────────────────────

def test_preps_video_verdict(monkeypatch, tmp_path):
    from kuloko_api.routers import prep

    monkeypatch.setattr(prep, "profile_hash", lambda: "profile-hash")
    doc = tmp_path / "doc.json"
    doc.write_bytes(fixture("face_clip"))
    import hashlib
    doc_sha = hashlib.sha256(doc.read_bytes()).hexdigest()
    man = {"docling_version": prep.DOCLING_VERSION, "profile_hash": "profile-hash",
           "extraction_sha256": doc_sha}
    claims = {"source_sha256": SHA}
    assert prep._video_verdict(man, claims, SHA, doc, doc_sha) is None
    assert "outside policy" in prep._video_verdict({**man, "docling_version": "2.99.0"},
                                                   claims, SHA, doc, doc_sha)
    assert "profile" in prep._video_verdict({**man, "profile_hash": "x"},
                                            claims, SHA, doc, doc_sha)
    assert "changed" in prep._video_verdict(man, claims, "b" * 64, doc, doc_sha)
    assert "manifest hash" in prep._video_verdict(man, claims, SHA, doc, "c" * 64)
    doc.write_bytes(b"[]")
    bad_sha = hashlib.sha256(b"[]").hexdigest()
    assert "Structural check failed" in prep._video_verdict(
        {**man, "extraction_sha256": bad_sha}, claims, SHA, doc, bad_sha)


def test_a_busy_describer_is_waited_out(monkeypatch):
    """pre-ingest answers "busy" after one second in its queue. A photo import
    running alongside must delay a video's descriptions, not erase them."""
    import httpx

    answers = iter([{"ok": False, "reason": "busy"}, {"ok": False, "reason": "busy"},
                    {"ok": True, "description": "a yellow van passing a diner"}])
    calls = []

    def handler(request):
        calls.append(1)
        return httpx.Response(200, json=next(answers))

    async def no_sleep(_s):
        return None

    monkeypatch.setattr(video_queue.asyncio, "sleep", no_sleep)

    async def run(deadline):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await video_queue._describe(client, "http://pre-ingest/v1/describe-image",
                                               b"jpg", deadline)

    assert asyncio.run(run(video_queue.time.monotonic() + 600)) == \
        "a yellow van passing a diner"
    assert len(calls) == 3


def test_a_refused_image_is_not_retried_and_the_budget_ends_the_wait(monkeypatch):
    """invalid_image is final: one call. And past the budget a busy describer
    gives up, so the video still goes in."""
    import httpx

    calls = []

    def handler(request):
        calls.append(1)
        return httpx.Response(200, json={"ok": False, "reason": calls and (
            "invalid_image" if len(calls) == 1 else "busy")})

    async def run(deadline):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await video_queue._describe(client, "http://x", b"jpg", deadline)

    assert asyncio.run(run(video_queue.time.monotonic() + 600)) is None
    assert len(calls) == 1
    assert asyncio.run(run(video_queue.time.monotonic())) is None   # busy, no budget left
    assert len(calls) == 2


def test_an_orphaned_older_job_cannot_fail_a_newer_upload(appliance):
    """QA, 2026-10-30: kuloko-api queued face_clip.mp4, then went down before
    forwarding it; after the restart that orphaned job gave up ("never reached
    the pipeline"). By then the same file had been uploaded again. The old job
    must not write the failure marker the new upload's flow waits on, nor
    delete the new upload's desktop document (same file, same hash), and the
    new job still prepares it."""
    h = appliance
    old = _enqueue(h)
    new = _enqueue(h)
    assert old < new
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_document(h)

    # The old job, claimed first (oldest), is dropped without a trace.
    assert asyncio.run(video_queue.process_one(h.root)) is True
    assert list((h.root / "superseded").glob("*.json"))
    assert not (h.rag / "meta" / "cctv_clip.mp4.video-failed").exists()
    assert list(video_queue.documents_dir(h.root).glob("*.json")), "the new upload's document"
    assert not h.audits

    # Positive control: the newest job prepares the video.
    assert asyncio.run(video_queue.process_one(h.root)) is True
    assert (h.rag / "meta" / "cctv_clip.mp4.prep.json").exists()
    assert h.audits[-1][1]["success"] is True


def test_a_videos_queue_state_follows_its_job(appliance, monkeypatch):
    """Queued while it waits its turn, preparing while the worker has it,
    nothing once it is done - so a screen can say why a video has no chunks
    yet instead of showing an empty document."""
    h = appliance
    # Positive control: nothing queued, no state (never a video, or done).
    assert video_queue.job_state("cctv_clip.mp4", h.root) is None
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_document(h)
    _enqueue(h)
    assert video_queue.job_state("cctv_clip.mp4", h.root) == "queued"
    assert video_queue.job_state("other.mp4", h.root) is None

    seen = []

    async def describe(_client, _url, _image, _deadline=None):
        seen.append(video_queue.job_state("cctv_clip.mp4", h.root))
        return "a yellow van"

    monkeypatch.setattr(video_queue, "_describe", describe)
    assert asyncio.run(video_queue.process_one(h.root)) is True
    assert seen and set(seen) == {"preparing"}
    assert video_queue.job_state("cctv_clip.mp4", h.root) is None


def test_a_reupload_reports_the_newest_jobs_state(appliance):
    h = appliance
    _enqueue(h)
    new = _enqueue(h)
    video_queue.claim(h.root)          # the OLDER job is claimed first
    # The marker names the newest job, which is still waiting.
    assert video_queue.job_state("cctv_clip.mp4", h.root) == "queued"
    assert new


def test_a_job_superseded_mid_run_writes_nothing(appliance, monkeypatch):
    """A newer upload queued WHILE a job is preparing: the running job stops
    before it writes the sidecar, so it cannot overwrite the newer one's."""
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_document(h)
    _enqueue(h)

    async def describe_then_reupload(_client, _url, _image, _deadline=None):
        _enqueue(h)
        return "a yellow van"

    monkeypatch.setattr(video_queue, "_describe", describe_then_reupload)
    assert asyncio.run(video_queue.process_one(h.root)) is True
    assert not (h.rag / "meta" / "cctv_clip.mp4.prep.json").exists()
    assert not (h.rag / "meta" / "cctv_clip.mp4.video-failed").exists()
    assert list((h.root / "superseded").glob("*.json"))
    h.removed.assert_not_awaited()


def test_a_purge_mid_description_stops_the_job_and_writes_nothing(appliance, monkeypatch):
    """A video purged while its frames are being described: the worker stops
    at the next frame, writes no stills or sidecar, and indexes no faces -
    before this, it finished and re-indexed the faces the purge removed."""
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_document(h)
    _enqueue(h)
    calls = []

    async def describe_then_purge(_client, _url, _image, _deadline=None):
        calls.append(1)
        assert video_queue.withdraw(["cctv_clip.mp4"], h.root) == 1
        return "a yellow van"

    indexed = AsyncMock(return_value=(0, 0))
    monkeypatch.setattr(video_queue, "_index_faces", indexed)
    monkeypatch.setattr(video_queue, "_describe", describe_then_purge)
    assert asyncio.run(video_queue.process_one(h.root)) is True
    assert len(calls) == 1, "stopped at the next frame, not after the last"
    assert not (h.rag / "meta" / "cctv_clip.mp4.prep.json").exists()
    assert not (h.rag / "meta" / "cctv_clip.mp4.video-failed").exists()
    assert list((h.root / "superseded").glob("*.json"))
    indexed.assert_not_awaited()
    assert video_queue.job_state("cctv_clip.mp4", h.root) is None


def test_a_purge_while_faces_are_indexed_takes_them_back_out(appliance, monkeypatch):
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_document(h)
    _enqueue(h)

    async def index_then_purge(job, items):
        video_queue.withdraw([job["doc_name"]], h.root)
        return (3, 0)

    monkeypatch.setattr(h.settings, "video_face_index", True)
    monkeypatch.setattr(video_queue, "_index_faces", index_then_purge)
    assert asyncio.run(video_queue.process_one(h.root)) is True
    assert not (h.rag / "meta" / "cctv_clip.mp4.prep.json").exists()
    # Once before indexing (the re-upload rule), once to take them back out.
    assert h.removed.await_count == 2
    h.removed.assert_awaited_with(["cctv_clip.mp4"])


def test_a_purged_videos_waiting_job_is_dropped_and_a_new_upload_still_runs(appliance):
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_document(h)
    _enqueue(h)
    assert video_queue.withdraw(["cctv_clip.mp4", "never-queued.mp4"], h.root) == 1
    assert asyncio.run(video_queue.process_one(h.root)) is True
    assert not (h.rag / "meta" / "cctv_clip.mp4.prep.json").exists()
    assert not h.audits

    # Positive control: the same name uploaded again prepares normally.
    _enqueue(h)
    assert asyncio.run(video_queue.process_one(h.root)) is True
    assert (h.rag / "meta" / "cctv_clip.mp4.prep.json").exists()


# ── Profile v3: frame captions written on the workstation ───────────────────

def _captioned(model="qwen3-vl:4b-instruct", frames=2) -> bytes:
    """cctv_clip with its first ``frames`` frames described by ``model``."""
    doc = json.loads(fixture("cctv_clip"))
    done = 0
    for p in doc["pictures"]:
        ident = p["source"][0].get("identifier") or ""
        if ident != "face" and done < frames:
            p["meta"] = {"description": {"text": f"  desk caption {done}: a yellow van  ",
                                         "created_by": model}}
            done += 1
    return json.dumps(doc).encode()


def _desktop_raw(h, raw: bytes, sha=SHA):
    tmp = video_queue.documents_dir(h.root) / ".incoming.tmp"
    tmp.write_bytes(raw)
    video_queue.commit_desktop_document(tmp, source_sha256=sha, record={
        "profile_hash": "profile-hash", "docling_version": "2.127.0", "submission_id": "s-1"},
        root=h.root)


def test_the_caption_prompt_is_the_appliance_describers_own():
    """A caption written on the workstation must be the one pre-ingest would
    write: same prompt, word for word, and the same model by default."""
    import ast
    source = (Path(__file__).resolve().parents[2] / "pre-ingest" / "images.py").read_text(
        encoding="utf-8")
    tree = ast.parse(source)
    prompt = next(n.value.value for n in tree.body if isinstance(n, ast.Assign)
                  and any(getattr(t, "id", None) == "PROMPT" for t in n.targets))
    assert VIDEO_PROFILE["caption_prompt"] == prompt
    assert f'model: str = "{VIDEO_PROFILE["caption_model"]}"' in source
    assert VIDEO_PROFILE["max_document_bytes"] == settings().video_max_extraction_bytes


def test_captions_parse_only_from_the_profiles_model():
    items = parse_video_document(_captioned())
    frames = [i for i in items if i.kind in ("scene", "interval", "motion")]
    assert [i.caption for i in frames[:2]] == ["desk caption 0: a yellow van",
                                               "desk caption 1: a yellow van"]
    assert all(i.caption == "" for i in frames[2:])
    # Another model's caption is not taken: those frames are described here.
    other = parse_video_document(_captioned(model="qwen2.5vl:3b"))
    assert all(i.caption == "" for i in other)


@pytest.mark.parametrize("meta, why", [
    ("text", "malformed meta"),
    ({"description": "text"}, "malformed description"),
    ({"description": {"text": 5, "created_by": "qwen3-vl:4b-instruct"}}, "malformed description"),
    ({"description": {"text": "x" * 6001, "created_by": "qwen3-vl:4b-instruct"}}, "too long"),
])
def test_a_malformed_caption_refuses_the_document(meta, why):
    doc = json.loads(fixture("cctv_clip"))
    doc["pictures"][0]["meta"] = meta
    with pytest.raises(VideoDocumentError) as refused:
        parse_video_document(json.dumps(doc).encode())
    assert why in str(refused.value)


def test_frames_the_workstation_described_are_not_described_again(appliance):
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_raw(h, _captioned(frames=2))
    _enqueue(h)
    assert asyncio.run(video_queue.process_one(h.root)) is True
    md = json.loads((h.rag / "meta" / "cctv_clip.mp4.prep.json").read_text())["md_content"]
    assert "desk caption 0: a yellow van" in md and "desk caption 1: a yellow van" in md
    assert len(h.described) == 1          # the one frame without a caption
    detail = h.audits[-1][1]["detail"]
    assert detail["described_on_workstation"] == 2 and detail["described"] == 3


def test_positive_control_an_uncaptioned_desktop_document_is_described_here(appliance):
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    _desktop_raw(h, _captioned(frames=0))
    _enqueue(h)
    asyncio.run(video_queue.process_one(h.root))
    assert len(h.described) == 3
    assert h.audits[-1][1]["detail"]["described_on_workstation"] == 0


def test_a_container_documents_captions_are_never_trusted(appliance, monkeypatch):
    """Only a desktop document - verified by Prep - may skip the describer."""
    h = appliance
    (h.rag / "pending" / "cctv_clip.mp4").write_bytes(b"video bytes")
    container = AsyncMock(return_value=(_captioned(frames=3), {"docling_version": "2.127.0"}))
    monkeypatch.setattr(video_queue, "_container_document", container)
    _enqueue(h)
    asyncio.run(video_queue.process_one(h.root))
    container.assert_awaited_once()
    assert len(h.described) == 3
