"""What this computer transcribes on - GPU or CPU - in words a log can carry.

Release builds drop the sidecar's stderr (process.rs, spawn_stderr_pump), so
Docling's own "Available device for Whisper: cpu" line never reached a log.
Nobody could tell whether a workstation's transcription used its GPU. These
facts travel in the sidecar's responses instead, and the app logs them at
INFO. Hardware and versions only: never a path, a file or a user.

* build_info()   - cheap, no torch import: for the probe at sign-in.
* runtime_info() - imports torch: what a conversion can actually use.
* LAST_ASR_DEVICE - the device Whisper was loaded on, set by memory_video.
"""

from __future__ import annotations

import importlib.util
import re
from importlib import metadata
from pathlib import Path
from typing import Any

LAST_ASR_DEVICE: str | None = None


def _torch_cuda_build() -> str | None:
    """The CUDA version torch was built for, read from torch/version.py
    without importing torch (that takes seconds). None = a CPU-only build."""
    spec = importlib.util.find_spec("torch")
    if spec is None or not spec.origin:
        return None
    try:
        text = (Path(spec.origin).parent / "version.py").read_text(encoding="utf-8")
    except OSError:
        return None
    m = re.search(r"^cuda\s*(?::\s*\w+[^=]*)?=\s*['\"]([^'\"]+)['\"]", text, re.M)
    return m.group(1) if m else None


def build_info() -> dict[str, Any]:
    try:
        torch_version = metadata.version("torch")
    except metadata.PackageNotFoundError:
        torch_version = None
    cuda = _torch_cuda_build()
    return {
        "torch": torch_version,
        "torch_cuda": cuda,
        "gpu_capable_build": cuda is not None,
    }


def runtime_info() -> dict[str, Any]:
    info = build_info()
    try:
        import torch

        available = bool(torch.backends.cuda.is_built() and torch.cuda.is_available())
        info["cuda_available"] = available
        if available:
            # Properties only: no CUDA context is created, so a report never
            # reserves GPU memory of its own.
            props = torch.cuda.get_device_properties(0)
            info["gpu"] = props.name
            info["gpu_count"] = torch.cuda.device_count()
            info["gpu_memory_mb"] = int(props.total_memory // (1024 * 1024))
    except Exception as e:  # noqa: BLE001 - a report, never a failure
        info["cuda_error"] = type(e).__name__
    if LAST_ASR_DEVICE is not None:
        info["asr_device"] = LAST_ASR_DEVICE
    # v3: the last video's frame captions - how many, how fast, how much of
    # the model was on the GPU, or why none were written here.
    import sys

    captions = getattr(sys.modules.get("frame_captions"), "LAST", None)
    if captions is not None:
        info["captions"] = captions
    # Scene / face / motion ffmpeg decode: cuda, d3d11va, or None (software).
    try:
        import ffmpeg_hwaccel

        info["ffmpeg_hwaccel"] = ffmpeg_hwaccel.resolve()
    except Exception as e:  # noqa: BLE001 - a report, never a failure
        info["ffmpeg_hwaccel_error"] = type(e).__name__
    # WP-VPERF: where frame OCR ran (cuda / cpu), once a video has used it.
    video = sys.modules.get("kuloko_video")
    if video is not None and getattr(video, "_OCR_READERS", None):
        info["ocr_device"] = video.OCR_DEVICE
    return info
