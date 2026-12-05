"""Frame captions keep going: no fixed budget, a bad frame is skipped.

Until 2026-11-08 a video's captions stopped after 10 minutes and at the first
frame without a usable description, so a feature film left hundreds of frames
for the appliance to describe, one at a time for every user. Now every frame
is tried; only three failures in a row, a dead server, or the desktop app's own
time limit for the video stop the rest.

No GPU, no Ollama: the server and the per-frame call are stubbed.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

import frame_captions
import kuloko_video

S = dict(kuloko_video.DEFAULTS)


class FakeServer:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.dead = False

    def call(self, method, path, payload, timeout):
        self.calls.append(path)
        return {}

    def alive(self) -> bool:
        return not self.dead


@pytest.fixture
def run(monkeypatch):
    """caption_frames over ``n`` frames, where ``results[i]`` is frame i's
    caption (a string), None (no usable description) or an exception."""
    clock = {"t": 1000.0}
    monkeypatch.setattr(frame_captions.time, "monotonic", lambda: clock["t"])
    monkeypatch.setattr(frame_captions, "unavailable_reason", lambda s: None)
    server = FakeServer()
    monkeypatch.setattr(frame_captions, "_get_server", lambda root: server)
    monkeypatch.setattr(frame_captions, "_root", lambda: Path("."))
    monkeypatch.setattr(frame_captions, "_vram_mb", lambda srv, model: 3365)

    def go(results, seconds_per_frame=3.0, deadline=None):
        frames = [str(i).encode() for i in range(len(results))]

        def caption(srv, s, jpeg):
            clock["t"] += seconds_per_frame
            r = results[int(jpeg)]
            if isinstance(r, BaseException):
                raise r
            return r

        monkeypatch.setattr(frame_captions, "_caption", caption)
        return frame_captions.caption_frames(frames, S, deadline=deadline), server

    return go


def test_every_frame_is_described_however_long_it_takes(run):
    """Positive control, and the old 10-minute cap gone: 400 frames at 3 s
    each is 20 minutes, and every one is described here."""
    out, server = run([f"frame {i}" for i in range(400)])
    assert out == [f"frame {i}" for i in range(400)]
    assert frame_captions.LAST["described"] == 400
    assert frame_captions.LAST["failed"] == 0
    assert "stopped" not in frame_captions.LAST
    assert frame_captions.LAST["seconds"] >= 20 * 60
    # Loaded once, unloaded once, around the frames.
    assert server.calls == ["/api/generate", "/api/generate"]


def test_a_frame_without_a_description_is_skipped_not_the_end(run):
    out, _ = run(["a", None, "c", None, "e"])
    assert out == ["a", None, "c", None, "e"]
    assert frame_captions.LAST["described"] == 3
    assert frame_captions.LAST["failed"] == 2
    assert "stopped" not in frame_captions.LAST


def test_one_frame_timing_out_is_skipped_while_the_server_lives(run):
    out, _ = run(["a", TimeoutError("timed out"), "c"])
    assert out == ["a", None, "c"]
    assert frame_captions.LAST["failed"] == 1
    assert frame_captions.LAST["last_error"].startswith("TimeoutError")


def test_three_failures_in_a_row_leave_the_rest_to_the_appliance(run):
    out, _ = run(["a", None, None, None, "e", "f"])
    assert out == ["a", None, None, None, None, None]
    assert frame_captions.LAST["described"] == 1
    assert "3 frames in a row" in frame_captions.LAST["stopped"]


def test_a_dead_server_ends_the_run(run, monkeypatch):
    holder = {}

    def die(srv, s, jpeg):
        holder["server"].dead = True
        raise ConnectionResetError("gone")

    out, server = run(["a", "b"])        # first run only to get the server
    holder["server"] = server
    server.dead = False
    monkeypatch.setattr(frame_captions, "_caption", die)
    out = frame_captions.caption_frames([b"\x00", b"\x01"], S)
    assert out == [None, None]
    assert frame_captions.LAST["stopped"].startswith("ConnectionResetError")


def test_the_deadline_stops_describing_before_the_app_would_kill_it(run):
    # Frames 0-3 start before 1010 (each takes 3 s from 1000); frame 4 does not.
    out, _ = run([f"f{i}" for i in range(10)], deadline=1010.0)
    assert out[:4] == ["f0", "f1", "f2", "f3"]
    assert out[4:] == [None] * 6
    assert "time limit" in frame_captions.LAST["stopped"]


def test_the_deadline_sits_inside_the_apps_limit_for_the_file():
    mb = 2**20
    # A small file: the 20-minute floor, less five minutes to finish and send.
    assert kuloko_video.caption_deadline(0.0, 10 * mb) == 20 * 60 + 10 * 30 - 5 * 60
    # The 1.9 GB film: the 6-hour ceiling, less 10% (36 minutes).
    assert kuloko_video.caption_deadline(0.0, 1945 * mb) == 6 * 3600 - 0.1 * 6 * 3600
    for size in (0, 50 * mb, 225 * mb, 4000 * mb):
        limit = min(20 * 60 + 30 * (size // mb), 6 * 3600)
        assert 0 < kuloko_video.caption_deadline(0.0, size) < limit


def test_the_app_limits_mirrored_here_equal_the_desktop_apps():
    """kuloko_video.caption_deadline copies three constants from the Rust
    side. If they drift, describing could outlast the app's limit and the
    whole video would go to the appliance."""
    rs = (Path(__file__).resolve().parent.parent / "app" / "src-tauri" / "src" / "sidecar"
          / "process.rs").read_text(encoding="utf-8")

    def seconds(name: str) -> int:
        m = re.search(rf"const {name}: Duration = Duration::from_secs\(([\d\s*]+)\);", rs)
        assert m, name
        return eval(m.group(1))  # noqa: S307 - digits and '*' only, by the regex

    assert seconds("CONVERT_TIMEOUT") == kuloko_video.APP_CONVERT_TIMEOUT_S
    assert seconds("VIDEO_TIMEOUT_PER_MB") == kuloko_video.APP_VIDEO_TIMEOUT_PER_MB_S
    assert seconds("CONVERT_TIMEOUT_MAX") == kuloko_video.APP_CONVERT_TIMEOUT_MAX_S
