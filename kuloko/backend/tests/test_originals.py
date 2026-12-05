"""WP-OR1 — originals stay home (docs/WP-OR1_OriginalsStayHome_Kickoff.md).

The location is checked fail-open; previews and stills are found by name and
moment; the sweep removes every copy of an original the pipeline leaves, and
only an indexed run's, never a newer upload's. The shared volume is tmp_path.
"""

import asyncio
import os
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path

import pytest

os.environ.setdefault("KULOKO_PG_APP_PASSWORD", "test-only")
os.environ.setdefault("KULOKO_REDIS_PASSWORD", "test-only")
os.environ.setdefault("PG_APP_PASSWORD", "test-only")
os.environ.setdefault("REDIS_PASSWORD", "test-only")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api import originals  # noqa: E402
from kuloko_api.faces import scale_box  # noqa: E402


@pytest.fixture()
def vol(tmp_path, monkeypatch):
    monkeypatch.setattr(originals, "RAG_FILES", tmp_path)
    for d in ("landing", "pending", "processed", "failed", "previews"):
        (tmp_path / d).mkdir()
    return tmp_path


def touch(path: Path, age_s: float = 3600, data: bytes = b"x") -> Path:
    path.write_bytes(data)
    t = time.time() - age_s
    os.utime(path, (t, t))
    return path


# ── The location ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("raw,kind,expected", [
    (None, None, (None, "none", None)),
    ("   ", "local", (None, "none", None)),
    (r"C:\Users\pat\van.png", "local", (r"C:\Users\pat\van.png", "local", None)),
    (r"\\fs01\evidence\van.png", "network", (r"\\fs01\evidence\van.png", "network", None)),
    # The client's word is checked against the text's shape.
    (r"evidence\van.png", "local", (r"evidence\van.png", "typed", None)),
    (r"C:\van.png", "network", (r"C:\van.png", "typed", None)),
    ("Shelf 4, box 12", "galaxy", ("Shelf 4, box 12", "typed", None)),
    ("bad\x00path", "typed", (None, "none", "control characters")),
    ("x" * 1025, "typed", (None, "none", "too long")),
])
def test_location_is_checked_fail_open(raw, kind, expected):
    assert originals.clean_location(raw, kind) == expected


# ── Previews and stills ─────────────────────────────────────────────────────

def test_preview_written_found_and_dropped(vol):
    originals.write_preview("van__ab12.png", b"\xff\xd8\xffjpeg", {"width": 640})
    assert originals.preview_path("van__ab12.png").read_bytes() == b"\xff\xd8\xffjpeg"
    assert originals.preview_size("van__ab12.png") == {"width": 640}
    originals.drop_previews("van__ab12.png")
    assert originals.preview_path("van__ab12.png") is None


def test_unsafe_names_find_nothing(vol):
    for bad in ("../x.png", ".hidden.png", "", "a/b.png"):
        assert originals.preview_path(bad) is None
        assert originals.still_for(bad, 1.0) is None
    with pytest.raises(ValueError):
        originals.write_preview("../x.png", b"j", {})


def test_still_is_the_last_one_at_or_before_the_moment(vol):
    for s in (0.0, 4.0, 81.0, 120.5):
        originals.write_still("clip__1.mp4", s, f"still {s}".encode())
    pick = lambda at: originals.still_for("clip__1.mp4", at).read_bytes()  # noqa: E731
    assert pick(81.0) == b"still 81.0"
    assert pick(90.0) == b"still 81.0"
    assert pick(3.9) == b"still 0.0"
    assert pick(9999) == b"still 120.5"
    assert originals.still_for("other.mp4", 5) is None
    originals.drop_previews("clip__1.mp4")
    assert originals.still_for("clip__1.mp4", 5) is None


# ── What counts as the original ─────────────────────────────────────────────

def test_every_copy_of_the_original_and_nothing_else(vol):
    mine = [touch(vol / "landing" / "report__1.pdf"),
            touch(vol / "processed" / "report__1-page-1.pdf"),
            touch(vol / "processed" / "report__1-page-12.pdf")]
    others = [touch(vol / "processed" / "report__1-x-page-1.pdf"),   # another document
              touch(vol / "failed" / "report__1.pdf"),               # failed/ is kept
              touch(vol / "pending" / "report__1.pdf")]               # in flight
    assert sorted(originals._original_files("report__1.pdf")) == sorted(mine)
    assert all(p.exists() for p in others)
    data = [touch(vol / "landing" / "rows__2.json"), touch(vol / "processed" / "rows__2.flow.txt")]
    assert sorted(originals._original_files("rows__2.json")) == sorted(data)


# ── The sweep ───────────────────────────────────────────────────────────────

class _Conn:
    pass


@asynccontextmanager
async def _connect():
    yield _Conn()


class _Engine:
    def connect(self):
        return _connect()


@pytest.fixture()
def sweep(vol, monkeypatch):
    audits = []

    async def fake_audit(action, **kw):
        audits.append((action, kw))

    import kuloko_api.audit as audit_mod
    import kuloko_api.db as db_mod
    monkeypatch.setattr(audit_mod, "audit", fake_audit)
    monkeypatch.setattr(db_mod, "get_engine", lambda: _Engine())
    state = {"due": [], "latest": {}}

    async def fake_due(conn):
        return state["due"]

    async def fake_latest(conn, name):
        return state["latest"].get(name)

    monkeypatch.setattr(originals, "_due", fake_due)
    monkeypatch.setattr(originals, "latest_origin", fake_latest)
    return state, audits


def test_sweep_removes_an_indexed_runs_copies_and_audits(vol, sweep):
    state, audits = sweep
    landing = touch(vol / "landing" / "van__1.png")
    processed = touch(vol / "processed" / "van__1.png")
    state["due"] = [{"document_name": "van__1.png", "document_id": "run-1"}]
    state["latest"]["van__1.png"] = {"document_id": "run-1", "original_kept": False}
    assert asyncio.run(originals.sweep_once()) == 1
    assert not landing.exists() and not processed.exists()
    action, kw = audits[0]
    assert action == "document.original.removed"
    assert sorted(kw["detail"]["files"]) == ["landing/van__1.png", "processed/van__1.png"]


def test_sweep_never_touches_a_newer_upload(vol, sweep):
    state, audits = sweep
    old = touch(vol / "processed" / "van__1.png")
    state["due"] = [{"document_name": "van__1.png", "document_id": "run-1"}]
    # A replace has written its origin row: run-2 is the latest, not run-1.
    state["latest"]["van__1.png"] = {"document_id": "run-2", "original_kept": False}
    assert asyncio.run(originals.sweep_once()) == 0
    assert old.exists() and audits == []
    # Same run, but the replace's file has just landed: only the old copy goes.
    state["latest"]["van__1.png"] = {"document_id": "run-1", "original_kept": False}
    fresh = touch(vol / "landing" / "van__1.png", age_s=0)
    asyncio.run(originals.sweep_once())
    assert not old.exists() and fresh.exists()


def test_sweep_keeps_what_the_setting_said_to_keep(vol, sweep):
    state, audits = sweep
    kept = touch(vol / "processed" / "van__1.png")
    state["due"] = [{"document_name": "van__1.png", "document_id": "run-1"}]
    state["latest"]["van__1.png"] = {"document_id": "run-1", "original_kept": True}
    assert asyncio.run(originals.sweep_once()) == 0
    assert kept.exists()


# ── The face store's preview ────────────────────────────────────────────────

def test_a_face_box_is_scaled_to_the_stored_preview():
    box = {"x_min": 400, "y_min": 200, "x_max": 800, "y_max": 600}
    assert scale_box(box, 0.4) == {"x_min": 160.0, "y_min": 80.0, "x_max": 320.0, "y_max": 240.0}
    assert scale_box(box, 1.0) is box
    assert scale_box(None, 0.4) == {}


def test_origin_public_before_and_after(vol):
    assert originals.origin_public(None, "old.pdf") == {
        "recorded": False, "location": None, "location_kind": "none",
        "sha256": None, "size_bytes": None, "on_appliance": False}
    touch(vol / "processed" / "old.pdf")
    assert originals.origin_public(None, "old.pdf")["on_appliance"] is True
    row = {"location": r"\\fs01\e\van.png", "location_kind": "network", "sha256": "ab" * 32,
           "size_bytes": 12, "original_kept": False}
    out = originals.origin_public(row, "van.png")
    assert out["recorded"] and out["location"] == r"\\fs01\e\van.png"
    assert out["on_appliance"] is False and out["original_kept"] is False
