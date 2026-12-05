"""GET /api/prep/status for a video still with the video worker.

A video waits its turn (one at a time) before it reaches the pipeline, so it
has no ingest_files row for as long as the queue ahead of it takes - 94
minutes behind a feature film on 2026-11-06. Past the stall horizon (45
minutes) the status said "stalled" for a video that was simply queued. Now it
stays "accumulating" and says where it is ("queued" / "preparing"), and the
answer is a state, never a count of anyone else's videos (D4).
"""

import asyncio
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api.routers import prep

SUB = "a" * 32
USER = "11111111-1111-1111-1111-111111111111"


class _Redis:
    def __init__(self, record):
        self.record = record

    async def get(self, _key):
        return json.dumps(self.record)


class _Rows:
    def mappings(self):
        return self

    def all(self):
        return []   # the pipeline has not seen this generation yet


class _Conn:
    async def execute(self, *_a, **_k):
        return _Rows()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False


class _Engine:
    def connect(self):
        return _Conn()


def _call(monkeypatch, *, filename, minutes_ago, video_state):
    submitted = (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).isoformat()
    record = {"user_id": USER, "filename": filename, "outcome": "accepted-fallback",
              "reason": "No pre-extraction was supplied.", "submitted_at": submitted}
    monkeypatch.setattr(prep, "get_redis", lambda: _Redis(record))
    monkeypatch.setattr(prep, "get_engine", lambda: _Engine())
    monkeypatch.setattr(prep, "_VIDEO_ON", True)
    monkeypatch.setattr("kuloko_api.video_queue.job_state", lambda _name, root=None: video_state)
    ctx = SimpleNamespace(user={"id": USER})
    return asyncio.run(prep.status(SUB, ctx))


def test_a_queued_video_past_the_stall_horizon_is_still_waiting(monkeypatch):
    out = _call(monkeypatch, filename="coda.mp4", minutes_ago=90, video_state="queued")
    assert out["status"] == "accumulating"
    assert out["video"] == "queued"


def test_a_video_being_prepared_says_so(monkeypatch):
    out = _call(monkeypatch, filename="coda.mp4", minutes_ago=5, video_state="preparing")
    assert out == {**out, "status": "accumulating", "video": "preparing"}


def test_with_no_video_job_the_stall_horizon_still_applies(monkeypatch):
    # Positive control for the horizon itself: no job, no row, 90 minutes on.
    out = _call(monkeypatch, filename="coda.mp4", minutes_ago=90, video_state=None)
    assert out["status"] == "stalled"
    assert "video" not in out


def test_a_document_never_carries_a_video_state(monkeypatch):
    out = _call(monkeypatch, filename="report.pdf", minutes_ago=5, video_state="queued")
    assert out["status"] == "accumulating"
    assert "video" not in out


def test_the_state_is_a_word_never_a_count(monkeypatch):
    out = _call(monkeypatch, filename="coda.mp4", minutes_ago=5, video_state="queued")
    assert isinstance(out["video"], str) and not any(ch.isdigit() for ch in out["video"])
