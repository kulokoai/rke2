"""ffmpeg -hwaccel selection and argv injection for Prep video decode."""

from __future__ import annotations

import types

import ffmpeg_hwaccel


def test_inject_inserts_hwaccel_before_dash_i(monkeypatch):
    ffmpeg_hwaccel.reset()
    monkeypatch.setattr(ffmpeg_hwaccel, "resolve", lambda: "cuda")
    assert ffmpeg_hwaccel.inject(
        ["ffmpeg", "-nostdin", "-i", "v.mp4", "-f", "null", "-"]
    ) == ["ffmpeg", "-nostdin", "-hwaccel", "cuda", "-i", "v.mp4", "-f", "null", "-"]


def test_inject_is_noop_without_hwaccel(monkeypatch):
    ffmpeg_hwaccel.reset()
    monkeypatch.setattr(ffmpeg_hwaccel, "resolve", lambda: None)
    argv = ["ffmpeg", "-i", "v.mp4", "-"]
    assert ffmpeg_hwaccel.inject(argv) == argv


def test_inject_does_not_double_hwaccel(monkeypatch):
    ffmpeg_hwaccel.reset()
    monkeypatch.setattr(ffmpeg_hwaccel, "resolve", lambda: "cuda")
    argv = ["ffmpeg", "-hwaccel", "d3d11va", "-i", "v.mp4"]
    assert ffmpeg_hwaccel.inject(argv) == argv


def test_env_none_forces_software(monkeypatch):
    ffmpeg_hwaccel.reset()
    monkeypatch.setenv("KULOKO_FFMPEG_HWACCEL", "none")
    monkeypatch.setattr(ffmpeg_hwaccel, "_list_hwaccels", lambda: frozenset({"cuda"}))
    monkeypatch.setattr(ffmpeg_hwaccel, "_probe_hwaccel", lambda name: True)
    assert ffmpeg_hwaccel.resolve() is None
    assert ffmpeg_hwaccel.prefix() == []


def test_auto_prefers_cuda_then_d3d11va(monkeypatch):
    ffmpeg_hwaccel.reset()
    monkeypatch.setenv("KULOKO_FFMPEG_HWACCEL", "auto")
    monkeypatch.setattr(
        ffmpeg_hwaccel, "_list_hwaccels",
        lambda: frozenset({"d3d11va", "cuda", "opencl"}),
    )
    seen: list[str] = []

    def probe(name: str) -> bool:
        seen.append(name)
        return name == "cuda"

    monkeypatch.setattr(ffmpeg_hwaccel, "_probe_hwaccel", probe)
    assert ffmpeg_hwaccel.resolve() == "cuda"
    assert seen == ["cuda"]


def test_auto_falls_back_to_d3d11va(monkeypatch):
    ffmpeg_hwaccel.reset()
    monkeypatch.setenv("KULOKO_FFMPEG_HWACCEL", "auto")
    monkeypatch.setattr(
        ffmpeg_hwaccel, "_list_hwaccels",
        lambda: frozenset({"d3d11va", "cuda"}),
    )
    monkeypatch.setattr(
        ffmpeg_hwaccel, "_probe_hwaccel",
        lambda name: name == "d3d11va",
    )
    assert ffmpeg_hwaccel.resolve() == "d3d11va"
    assert ffmpeg_hwaccel.prefix() == ["-hwaccel", "d3d11va"]


def test_patch_docling_replaces_extract_helpers(monkeypatch):
    ffmpeg_hwaccel.reset()
    monkeypatch.setattr(ffmpeg_hwaccel, "resolve", lambda: "cuda")
    vfs = types.SimpleNamespace(
        _extract_frame=lambda *a, **k: "orig",
        _extract_frames_range=lambda *a, **k: "orig",
        _extract_frames_grid=lambda *a, **k: "orig",
    )
    ffmpeg_hwaccel.patch_docling(vfs)
    assert vfs._kuloko_hwaccel is True
    assert vfs._extract_frame is not None
    # Second patch is a no-op (idempotent).
    first = vfs._extract_frame
    ffmpeg_hwaccel.patch_docling(vfs)
    assert vfs._extract_frame is first
