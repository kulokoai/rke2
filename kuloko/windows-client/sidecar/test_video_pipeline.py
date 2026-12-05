"""WP-VPERF: the frame pipeline's rules on timestamps, and describing as frames
arrive. No GPU, no video, no Ollama: the server and the per-frame call are
stubbed, as in test_frame_captions.py.
"""
from __future__ import annotations

import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

import frame_captions
import kuloko_video

S = dict(kuloko_video.DEFAULTS)


# --------------------------------------------------------------------------
# Which moments become frames
# --------------------------------------------------------------------------

def test_a_scene_gets_its_sharpest_moment_from_the_middle_of_the_scene():
    sharp = [(float(t), v) for t, v in enumerate([5, 1, 9, 2, 3, 8, 4, 1, 50, 2])]
    # Scene 0-10 s: the middle 40% is 3-7 s; the sharpest there is 5 s (8),
    # not 8 s (50, outside the window) nor 2 s (9, outside).
    assert kuloko_video.scene_pick(0.0, 10.0, sharp) == 5.0


def test_a_scene_too_short_for_a_sample_gets_its_middle():
    assert kuloko_video.scene_pick(3.2, 3.8, [(3.0, 1.0), (4.0, 1.0)]) == pytest.approx(3.5)


def test_motion_moments_follow_add_motion_frames_rule():
    # 15 s apart from each other; never within one probe sample of a taken frame.
    picks = kuloko_video.motion_picks([10.0, 12.0, 30.0, 40.5, 60.0], taken=[40.0], s=S)
    assert picks == [10.0, 30.0, 60.0]


def _floor_the_old_way(marks: list[float], duration: float, floor: float) -> list[float]:
    """add_floor_frames' own walk, with every extract succeeding."""
    frames = sorted(marks)
    ends = frames + ([duration] if duration > 0 else [])
    out, cursor = [], 0.0
    for mark in ends:
        while mark - cursor > floor:
            cursor += floor
            out.append(cursor)
        cursor = max(cursor, mark)
    return out


@pytest.mark.parametrize("marks,duration", [
    ([], 95.0), ([12.0, 80.0], 200.0), ([29.0, 31.0, 100.0], 101.0), ([5.0], 0.0),
])
def test_floor_moments_are_add_floor_frames_walk(marks, duration):
    got = kuloko_video.floor_picks(marks, duration, 30.0)
    assert got == _floor_the_old_way(marks, duration, 30.0)
    # And the promise itself: no stretch longer than the floor without a frame.
    every = sorted(marks + got + [0.0] + ([duration] if duration else []))
    assert all(b - a <= 30.0 + 1e-9 for a, b in zip(every, every[1:]))


def test_frame_size_never_enlarges():
    assert kuloko_video.frame_size((1920, 1080), 1280) == (1280, 720)
    assert kuloko_video.frame_size((640, 360), 1280) == (640, 360)


# --------------------------------------------------------------------------
# Describing as frames arrive
# --------------------------------------------------------------------------

class FakeServer:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def call(self, method, path, payload, timeout):
        self.calls.append(path)
        return {}

    def alive(self) -> bool:
        return True


@pytest.fixture
def stub(monkeypatch):
    server = FakeServer()
    monkeypatch.setattr(frame_captions, "unavailable_reason", lambda s: None)
    monkeypatch.setattr(frame_captions, "_get_server", lambda root: server)
    monkeypatch.setattr(frame_captions, "_root", lambda: Path("."))
    monkeypatch.setattr(frame_captions, "_vram_mb", lambda srv, model: 3365)
    return server


def test_on_a_small_gpu_nothing_reaches_it_until_whisper_is_done(stub, monkeypatch):
    monkeypatch.setattr(frame_captions, "gpu_total_mb", lambda: 6 * 1024)
    seen: list[bytes] = []
    monkeypatch.setattr(frame_captions, "_caption", lambda srv, s, jpeg: seen.append(jpeg) or "ok")
    begin = threading.Event()
    stream = frame_captions.CaptionStream(S, begin=begin, workers=1)
    for n in range(3):
        stream.submit(n, str(n).encode())
    time.sleep(0.2)
    assert stub.calls == [] and seen == [], "the model was loaded or used before Whisper finished"
    begin.set()
    assert stream.close() == {0: "ok", 1: "ok", 2: "ok"}
    assert stub.calls[0] == "/api/generate"   # loaded once Whisper was done
    assert stub.calls[-1] == "/api/generate"  # and unloaded after the video


def test_on_a_big_gpu_the_model_loads_beside_whisper_but_describes_nothing(stub, monkeypatch):
    monkeypatch.setattr(frame_captions, "gpu_total_mb", lambda: 12 * 1024)
    seen: list[bytes] = []
    monkeypatch.setattr(frame_captions, "_caption", lambda srv, s, jpeg: seen.append(jpeg) or "ok")
    begin = threading.Event()
    stream = frame_captions.CaptionStream(S, begin=begin)
    stream.submit(0, b"0")
    time.sleep(0.2)
    assert stub.calls == ["/api/generate"], "the model should load while Whisper runs"
    assert seen == [], "a frame was described beside Whisper"
    begin.set()
    assert stream.close() == {0: "ok"}
    assert stub.calls == ["/api/generate"], "the model stays loaded for the next video"


def test_a_conversion_that_ends_early_never_loads_the_model(stub, monkeypatch):
    monkeypatch.setattr(frame_captions, "gpu_total_mb", lambda: 6 * 1024)
    monkeypatch.setattr(frame_captions, "_caption", lambda srv, s, jpeg: "ok")
    stream = frame_captions.CaptionStream(S, begin=threading.Event(), workers=1)
    stream.submit(0, b"0")
    stream.abort()
    assert stream.close() == {}
    assert stub.calls == []
    assert frame_captions.LAST["stopped"] == "the conversion ended"


def test_two_in_flight_describes_every_frame_once(stub, monkeypatch):
    lock = threading.Lock()
    running = {"now": 0, "most": 0}

    def caption(srv, s, jpeg):
        with lock:
            running["now"] += 1
            running["most"] = max(running["most"], running["now"])
        time.sleep(0.02)
        with lock:
            running["now"] -= 1
        return "frame " + jpeg.decode()

    monkeypatch.setattr(frame_captions, "_caption", caption)
    stream = frame_captions.CaptionStream(S)
    for n in range(20):
        stream.submit(n, str(n).encode())
    out = stream.close()
    assert out == {n: f"frame {n}" for n in range(20)}
    assert running["most"] == frame_captions.IN_FLIGHT == 2
    assert frame_captions.LAST["described"] == 20 and frame_captions.LAST["in_flight"] == 2


def test_ollama_runs_one_frame_at_a_time_with_flash_attention(monkeypatch, tmp_path):
    seen = {}

    class Proc:
        returncode = None

        def poll(self):
            return None

    def popen(args, env=None, **kw):
        seen.update(env)
        return Proc()

    monkeypatch.setattr(frame_captions.subprocess, "Popen", popen)
    monkeypatch.setattr(frame_captions, "_kill_with_this_process", lambda p: None)
    monkeypatch.setattr(frame_captions._Server, "call", lambda self, *a: {})
    frame_captions._Server(tmp_path)
    assert seen["OLLAMA_NUM_PARALLEL"] == "1" and seen["OLLAMA_FLASH_ATTENTION"] == "1"
    # The runner keeps no prompt cache in system memory (it grew to 13.9 GB).
    assert seen["LLAMA_ARG_CACHE_RAM"] == "0"


# --------------------------------------------------------------------------
# A frame that repeats one just sent takes its text and description
# --------------------------------------------------------------------------

def _work(monkeypatch):
    sent: list[str] = []
    read: list[int] = []

    class Stream:
        workers: list = []

        def __init__(self, *a, **k):
            pass

        def submit(self, key, jpeg):
            sent.append(key)

        def close(self):
            return {k: f"caption {n}" for n, k in enumerate(sent)}

        def busy_seconds(self):
            return None

        def abort(self):
            pass

    monkeypatch.setattr(frame_captions, "CaptionStream", Stream)
    monkeypatch.setattr(kuloko_video, "ocr_workers", lambda: 1)
    monkeypatch.setattr(kuloko_video, "read_text", lambda image, score: read.append(1) or "TEXT")
    return kuloko_video.FrameWork(S, None, threading.Event()), sent, read


def _picture(seed: int, patch: int = 0):
    import numpy as np
    from PIL import Image

    rng = np.random.default_rng(seed)
    a = rng.integers(0, 255, (360, 640, 3), dtype=np.uint8)
    if patch:
        a[100:100 + patch, 100:100 + patch] = 255 - a[100:100 + patch, 100:100 + patch]
    return Image.fromarray(a)


def _smooth(seed: int, patch: int = 0):
    """A photo-like picture: smooth, with large light and dark areas."""
    import numpy as np
    from PIL import Image

    rng = np.random.default_rng(seed)
    image = Image.fromarray(rng.integers(0, 255, (9, 16, 3), dtype=np.uint8)).resize(
        (640, 360), Image.BICUBIC)
    if patch:
        a = np.asarray(image).copy()
        a[100:100 + patch, 100:100 + patch] = np.where(a[100:100 + patch, 100:100 + patch] > 127, 0, 255)
        image = Image.fromarray(a)
    return image


def test_a_repeat_frame_takes_the_text_and_caption_of_the_frame_it_repeats(monkeypatch):
    import hashlib

    import numpy as np
    from PIL import Image

    work, sent, read = _work(monkeypatch)
    first = _smooth(1)
    grain = np.asarray(first).astype(np.int16) + np.random.default_rng(9).integers(-6, 7, (360, 640, 3))
    again = Image.fromarray(np.clip(grain, 0, 255).astype(np.uint8))   # film grain, nothing moved
    j1, j2 = work.add(first), work.add(again)
    assert j1 != j2 and len(sent) == 1 and len(read) == 1
    done = work.close()
    k1, k2 = (hashlib.sha256(j).hexdigest() for j in (j1, j2))
    assert done[k2] == done[k1] == ("TEXT", "caption 0")


def test_anything_that_changes_is_described_on_its_own(monkeypatch):
    work, sent, read = _work(monkeypatch)
    work.add(_smooth(1))
    work.add(_smooth(1, patch=16))   # a 16-pixel patch of a 640-wide frame changed
    work.add(_smooth(2))             # another picture altogether
    work.close()
    assert len(sent) == 3 and len(read) == 3


def test_the_same_jpeg_twice_is_described_once(monkeypatch):
    work, sent, read = _work(monkeypatch)
    image = _smooth(3)
    assert work.add(image) == work.add(image)
    work.close()
    assert len(sent) == 1 and len(read) == 1


# --------------------------------------------------------------------------
# finish() uses what the frames job already did
# --------------------------------------------------------------------------

def test_finish_takes_text_and_captions_from_the_job_by_the_frames_own_jpeg(monkeypatch):
    import hashlib

    from docling_core.types.doc import DoclingDocument, TrackSource
    from PIL import Image

    image = Image.new("RGB", (64, 36), (200, 30, 30))
    import io

    buf = io.BytesIO()
    image.save(buf, format="JPEG", quality=S["image_jpeg_quality"])
    jpeg = buf.getvalue()
    doc = DoclingDocument(name="v")
    doc.add_picture(image=kuloko_video.jpeg_ref(jpeg, (64, 36)),
                    source=TrackSource(start_time=1.0, end_time=1.001, identifier="interval"))
    key = hashlib.sha256(jpeg).hexdigest()
    fake_work = SimpleNamespace(close=lambda: {key: ("PLATE AB12 CDE", "A red frame.")})
    monkeypatch.setattr(kuloko_video, "_job", SimpleNamespace(work=fake_work))
    monkeypatch.setattr(kuloko_video, "read_text",
                        lambda *a: pytest.fail("a job's frame was read again"))
    kuloko_video.finish(doc, S)
    texts = [t.text for t in doc.texts]
    assert texts == ["PLATE AB12 CDE"]
    assert doc.pictures[0].meta.description.text == "A red frame."


# --------------------------------------------------------------------------
# Whisper's weights: half precision on the GPU, resting off a small card
# --------------------------------------------------------------------------

def _tiny_whisper():
    torch = pytest.importorskip("torch")
    if not torch.cuda.is_available():
        pytest.skip("needs a CUDA GPU")
    net = torch.nn.Sequential(torch.nn.Conv1d(4, 8, 3), torch.nn.LayerNorm(6),
                              torch.nn.Linear(6, 6)).to("cuda")
    return torch, SimpleNamespace(model=net, device="cuda")


def test_whisper_ready_halves_linear_and_conv_only(monkeypatch):
    torch, asr = _tiny_whisper()
    kuloko_video.whisper_ready(asr)
    conv, norm, lin = asr.model
    assert conv.weight.dtype == lin.weight.dtype == torch.float16
    assert norm.weight.dtype == torch.float32   # whisper's LayerNorm runs in float32
    kuloko_video.whisper_ready(asr)              # idempotent
    assert lin.weight.dtype == torch.float16


def test_whisper_rests_off_a_small_card_and_comes_back(monkeypatch):
    torch, asr = _tiny_whisper()
    kuloko_video.whisper_ready(asr)
    monkeypatch.setattr(frame_captions, "gpu_total_mb", lambda: 6 * 1024)
    kuloko_video.whisper_rest(asr)
    assert next(asr.model.parameters()).device.type == "cpu"
    kuloko_video.whisper_ready(asr)
    assert next(asr.model.parameters()).device.type == "cuda"
    assert asr.model[2].weight.dtype == torch.float16


def test_whisper_stays_on_a_large_card(monkeypatch):
    torch, asr = _tiny_whisper()
    monkeypatch.setattr(frame_captions, "gpu_total_mb", lambda: 12 * 1024)
    kuloko_video.whisper_rest(asr)
    assert next(asr.model.parameters()).device.type == "cuda"


def test_a_cpu_whisper_is_left_alone():
    torch = pytest.importorskip("torch")
    net = torch.nn.Sequential(torch.nn.Linear(4, 4))
    asr = SimpleNamespace(model=net, device="cpu")
    kuloko_video.whisper_ready(asr)
    kuloko_video.whisper_rest(asr)
    assert net[0].weight.dtype == torch.float32


def test_video_whisper_runs_without_word_timings(monkeypatch, tmp_path):
    monkeypatch.setenv("KULOKO_PREP_DOCLING_ARTIFACTS", str(tmp_path))
    import extraction_profile

    monkeypatch.setenv(extraction_profile.MODELS_ENV_VAR, str(tmp_path))
    conv = kuloko_video._converter(dict(S), "cpu") if "device" in kuloko_video._converter.__code__.co_varnames \
        else kuloko_video._converter(dict(S))
    from docling.datamodel.base_models import InputFormat

    asr = conv.format_to_options[InputFormat.VIDEO].pipeline_options.asr_options
    assert asr.word_timestamps is False
