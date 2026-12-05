"""WP-V5 follow-up: a video's failure marker makes its failure final.

POST /internal/ingestion/report against a stand-in for ingest_files that
honours the failure branch's SQL as written. The pacing window applies only
when the statement carries it. The shared volume is tmp_path.
"""

import asyncio
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api.config import Settings
from kuloko_api.routers import finalize

SECRET = "test-secret"


class _Result:
    def __init__(self, row=None):
        self._row = row

    def first(self):
        return self._row

    def scalar(self):
        return None if self._row is None else self._row[0]


class FakeDB:
    """One ingest_files row, as the failure branch sees it."""

    def __init__(self, *, last_error=None, recent=False):
        self.row = {"id": 7, "status": "accumulating", "attempts": 0,
                    "last_error": last_error, "recent": recent}
        self.events: list[dict] = []
        self.sql: list[str] = []

    async def execute(self, stmt, params=None):
        sql = " ".join(str(stmt).split())
        self.sql.append(sql)
        r = self.row
        if sql.startswith("SELECT id, status, chunk_count FROM ingest_files"):
            return _Result((r["id"], r["status"], None))
        if "SET attempts = attempts + 1" in sql:
            if r["status"] != "accumulating":
                return _Result()
            if ("interval '4 minutes'" in sql and r["last_error"] is not None
                    and r["recent"]):
                return _Result()   # inside the pacing window
            r["attempts"] += 1
            r["last_error"], r["recent"] = params["e"], True
            return _Result((r["attempts"],))
        if sql.startswith("UPDATE ingest_files SET status = :st"):
            if r["status"] != "accumulating":
                return _Result()
            r["status"] = params["st"]
            return _Result((r["id"],))
        if sql.startswith("INSERT INTO ingestion_events"):
            self.events.append({"stage": params["s"], "detail": json.loads(params["x"])})
            return _Result()
        if sql.startswith("UPDATE ingest_files SET last_error"):
            return _Result()
        raise AssertionError(f"unexpected SQL: {sql}")


class FakeEngine:
    def __init__(self, db: FakeDB):
        self.db = db

    def begin(self):
        db = self.db

        class Tx:
            async def __aenter__(self):
                return db

            async def __aexit__(self, *exc):
                return False

        return Tx()


@pytest.fixture
def volume(tmp_path, monkeypatch):
    base = tmp_path / "rag-files"
    for sub in ("pending", "processed", "failed", "meta"):
        (base / sub).mkdir(parents=True)
    monkeypatch.setattr(finalize, "_BASE", base)
    monkeypatch.setattr(finalize, "_PENDING", base / "pending")
    monkeypatch.setattr(finalize, "_PROCESSED", base / "processed")
    monkeypatch.setattr(finalize, "_FAILED", base / "failed")
    monkeypatch.setattr(finalize, "_META", base / "meta")
    s = Settings(pg_app_password="test-only", redis_password="test-only", _env_file=None,
                 ingestion_callback_secret=SECRET)
    monkeypatch.setattr(finalize, "get_settings", lambda: s)
    return base


def report(volume, monkeypatch, db, name, outcome="extract_failed"):
    monkeypatch.setattr(finalize, "get_engine", lambda: FakeEngine(db))
    body = finalize.ReportBody(items=[finalize.ReportItem(
        filepath=str(volume / "pending" / name), outcome=outcome,
        source_file=name, document_id="doc-1")])
    return asyncio.run(finalize.ingest_report(body, x_ingestion_secret=SECRET))


def marker(volume, name, reason="the video service is unavailable (ConnectError)"):
    (volume / "meta" / f"{name}.video-failed").write_text(
        json.dumps({"reason": reason, "at": 0}), encoding="utf-8")


def test_a_video_with_a_failure_marker_fails_terminally_on_its_first_report(volume, monkeypatch):
    (volume / "pending" / "clip.mp4").write_bytes(b"video")
    marker(volume, "clip.mp4")
    db = FakeDB()
    out = report(volume, monkeypatch, db, "clip.mp4")
    fp = str(volume / "pending" / "clip.mp4")
    assert out["failed"] == 1 and out["retried"] == 0
    assert out["terminal_paths"] == [fp] and out["retry_paths"] == []
    assert db.row["status"] == "failed" and db.row["attempts"] == 1
    assert (volume / "failed" / "clip.mp4").exists()
    assert not (volume / "pending" / "clip.mp4").exists()
    # One event, carrying the specific reason; the marker is used up.
    assert db.events == [{"stage": "failed", "detail": {
        "finalizedBy": "kuloko-api", "status": "failed", "outcome": "extract_failed",
        "reason": "the video service is unavailable (ConnectError)"}}]
    assert not (volume / "meta" / "clip.mp4.video-failed").exists()


def test_the_pacing_window_does_not_delay_a_final_failure(volume, monkeypatch):
    """An earlier pass (the unpatched flow's loop) left last_error inside the
    4-minute window: a marker still ends it on this report."""
    (volume / "pending" / "clip.mp4").write_bytes(b"video")
    marker(volume, "clip.mp4")
    db = FakeDB(last_error="extract_failed", recent=True)
    out = report(volume, monkeypatch, db, "clip.mp4")
    assert out["failed"] == 1
    attempts_sql = next(s for s in db.sql if "SET attempts = attempts + 1" in s)
    assert "interval '4 minutes'" not in attempts_sql


def test_without_a_marker_extract_failed_is_still_a_paced_transient_retry(volume, monkeypatch):
    """Positive control: documents (and a video with no verdict) are unchanged."""
    (volume / "pending" / "report.pdf").write_bytes(b"pdf")
    db = FakeDB()
    out = report(volume, monkeypatch, db, "report.pdf")
    fp = str(volume / "pending" / "report.pdf")
    assert out["retried"] == 1 and out["failed"] == 0
    assert out["retry_paths"] == [fp] and out["terminal_paths"] == []
    assert (volume / "pending" / "report.pdf").exists()
    assert db.events == []
    # A second failure inside the window counts as nothing.
    out = report(volume, monkeypatch, db, "report.pdf")
    assert out["retried"] == 0 and out["failed"] == 0 and db.row["attempts"] == 1
    attempts_sql = next(s for s in db.sql if "SET attempts = attempts + 1" in s)
    assert "interval '4 minutes'" in attempts_sql


def test_only_an_extraction_failure_reads_the_marker(volume, monkeypatch):
    (volume / "pending" / "clip.mp4").write_bytes(b"video")
    marker(volume, "clip.mp4")
    db = FakeDB()
    out = report(volume, monkeypatch, db, "clip.mp4", outcome="upsert_failed")
    assert out["retried"] == 1 and out["failed"] == 0
    assert (volume / "meta" / "clip.mp4.video-failed").exists()


def test_an_unreadable_marker_still_fails_with_the_plain_reason(volume):
    (volume / "meta" / "clip.mp4.video-failed").write_text("{not json", encoding="utf-8")
    assert finalize._video_failure("/x/pending/clip.mp4") == "the video could not be prepared"
    assert finalize._video_failure("/x/pending/other.mp4") is None
