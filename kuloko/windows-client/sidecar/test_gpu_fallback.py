"""WP-GPU1: Whisper on the workstation GPU - device report, phase timing and
the CPU fallback on a CUDA out-of-memory.

Runs without Docling or torch: kuloko_video imports only the standard library
at module level, and the few Docling names convert() touches are stubbed.
"""

from __future__ import annotations

import enum
import sys
import types

import pytest

import kuloko_video


class _Status(enum.Enum):
    SUCCESS = "success"
    FAILURE = "failure"


class _Result:
    def __init__(self, status=_Status.SUCCESS, errors=None):
        self.status = status
        self.errors = errors or []
        self.document = types.SimpleNamespace(export_to_dict=lambda: {"ok": True})


class _Err:
    def __init__(self, message):
        self.error_message = message


@pytest.fixture
def video(monkeypatch):
    """convert() with Docling stubbed; returns the list of devices tried."""
    base_models = types.ModuleType("docling.datamodel.base_models")
    base_models.ConversionStatus = _Status
    for name in ("docling", "docling.datamodel"):
        monkeypatch.setitem(sys.modules, name, sys.modules.get(name) or types.ModuleType(name))
    monkeypatch.setitem(sys.modules, "docling.datamodel.base_models", base_models)
    monkeypatch.setattr(kuloko_video, "check", lambda raw: dict(raw))
    monkeypatch.setattr(kuloko_video, "finish", lambda doc, s: kuloko_video.set_phase("reading-text"))
    monkeypatch.setattr(kuloko_video, "_gpu_name", lambda d: "Test GPU" if d.startswith("cuda") else None)
    monkeypatch.setattr(kuloko_video, "_FORCE_CPU", False)
    monkeypatch.setattr(kuloko_video, "_CONVERTERS", {})
    return []


def test_gpu_used_when_docling_picks_cuda(video, monkeypatch):
    monkeypatch.setattr(kuloko_video, "whisper_device", lambda requested="auto": "cuda:0")
    monkeypatch.setattr(kuloko_video, "_convert_on",
                        lambda s, path, device: (video.append(device), _Result())[1])
    kuloko_video.convert("v.mp4", dict(kuloko_video.DEFAULTS))
    t = kuloko_video.timing()
    assert video == ["cuda:0"]
    assert t["device"] == "cuda:0" and t["gpu"] == "Test GPU" and t["cpu_fallback"] is None


def test_cuda_oom_exception_retries_on_cpu_and_stays_there(video, monkeypatch):
    class OutOfMemoryError(RuntimeError):
        pass

    monkeypatch.setattr(kuloko_video, "whisper_device", lambda requested="auto": "cuda:0")

    def run(s, path, device):
        video.append(device)
        if device.startswith("cuda"):
            raise OutOfMemoryError("CUDA out of memory. Tried to allocate 20.00 MiB")
        return _Result()

    monkeypatch.setattr(kuloko_video, "_convert_on", run)
    kuloko_video.convert("v.mp4", dict(kuloko_video.DEFAULTS))
    assert video == ["cuda:0", "cpu"]
    assert kuloko_video.timing()["device"] == "cpu"
    assert kuloko_video.timing()["cpu_fallback"] == "cuda out of memory"
    # The next video goes straight to the CPU.
    kuloko_video.convert("w.mp4", dict(kuloko_video.DEFAULTS))
    assert video == ["cuda:0", "cpu", "cpu"]
    assert kuloko_video.timing()["cpu_fallback"] is None


def test_cuda_oom_reported_as_failed_result_also_falls_back(video, monkeypatch):
    monkeypatch.setattr(kuloko_video, "whisper_device", lambda requested="auto": "cuda:0")

    def run(s, path, device):
        video.append(device)
        if device.startswith("cuda"):
            return _Result(_Status.FAILURE, [_Err("CUDA out of memory. Tried to allocate 1 GiB")])
        return _Result()

    monkeypatch.setattr(kuloko_video, "_convert_on", run)
    kuloko_video.convert("v.mp4", dict(kuloko_video.DEFAULTS))
    assert video == ["cuda:0", "cpu"]


def test_other_gpu_errors_are_not_hidden(video, monkeypatch):
    monkeypatch.setattr(kuloko_video, "whisper_device", lambda requested="auto": "cuda:0")

    def run(s, path, device):
        video.append(device)
        raise RuntimeError("CUDA error: an illegal memory access was encountered")

    monkeypatch.setattr(kuloko_video, "_convert_on", run)
    with pytest.raises(RuntimeError, match="illegal memory access"):
        kuloko_video.convert("v.mp4", dict(kuloko_video.DEFAULTS))
    assert video == ["cuda:0"]


def test_cpu_failure_is_never_retried(video, monkeypatch):
    monkeypatch.setattr(kuloko_video, "whisper_device", lambda requested="auto": "cpu")
    monkeypatch.setattr(kuloko_video, "_convert_on",
                        lambda s, path, device: (video.append(device), _Result(_Status.FAILURE))[1])
    with pytest.raises(RuntimeError, match="not submitted"):
        kuloko_video.convert("v.mp4", dict(kuloko_video.DEFAULTS))
    assert video == ["cpu"]


def test_phase_seconds_cover_every_phase_that_ran(monkeypatch):
    clock = iter([0.0, 10.0, 11.0, 13.0, 13.5, 15.0])
    monkeypatch.setattr(kuloko_video.time, "monotonic", lambda: next(clock))
    kuloko_video._reset_phases()
    for p in kuloko_video.PHASES:
        kuloko_video.set_phase(p)
    kuloko_video._close_phases()
    assert kuloko_video._phase_seconds == {
        "transcribing": 10.0, "scenes": 1.0, "scanning": 2.0, "reading-text": 0.5,
        "describing": 1.5}


def test_timing_carries_numbers_and_a_gpu_model_only(monkeypatch):
    import ffmpeg_hwaccel

    monkeypatch.setattr(ffmpeg_hwaccel, "resolve", lambda: "cuda")
    t = kuloko_video.timing()
    assert set(t) == {"device", "gpu", "cpu_fallback", "ffmpeg_hwaccel", "ocr_device", "phase_seconds"}
    assert t["ffmpeg_hwaccel"] == "cuda"
    assert all(isinstance(v, float) for v in t["phase_seconds"].values())
