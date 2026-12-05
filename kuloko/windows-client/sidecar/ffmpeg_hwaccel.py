"""ffmpeg hardware decode for Prep video (NVDEC / D3D11).

CONFIDENTIAL. Patent application in preparation.

Whisper already uses the GPU for ASR. Scene sampling and the face/motion
probe were software decode only, so Task Manager showed Video Decode at 0%
and the CPU burning for the whole file after transcription. This module
picks a working ``-hwaccel`` once per process and prefixes every Prep
ffmpeg video decode with it. Filters (fps/scale) still run on the CPU;
only the bitstream decode moves to the GPU.

Order when ``KULOKO_FFMPEG_HWACCEL`` is ``auto`` (default): ``cuda``, then
``d3d11va``, then software. Set the env to a name to force it, or to
``none`` / ``off`` / ``0`` to stay on software.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Any

_log = logging.getLogger(__name__)

#: Preferred auto order on Windows workstations with an NVIDIA GPU.
_AUTO_ORDER = ("cuda", "d3d11va")

#: False = not yet resolved; None = software; str = hwaccel name.
_resolved: str | None | bool = False


def reset() -> None:
    """Clear the cached choice (tests)."""
    global _resolved
    _resolved = False
    _list_hwaccels.cache_clear()


def _ffmpeg() -> str | None:
    return shutil.which("ffmpeg")


@lru_cache(maxsize=1)
def _list_hwaccels() -> frozenset[str]:
    ffmpeg = _ffmpeg()
    if ffmpeg is None:
        return frozenset()
    try:
        out = subprocess.run(
            [ffmpeg, "-hide_banner", "-hwaccels"],
            capture_output=True, text=True, timeout=30, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return frozenset()
    names: set[str] = set()
    for line in (out.stdout or "").splitlines():
        name = line.strip().lower()
        if not name or name.startswith("hardware"):
            continue
        names.add(name)
    return frozenset(names)


def _probe_hwaccel(name: str) -> bool:
    """True when ffmpeg can open a tiny synthetic source with this hwaccel."""
    ffmpeg = _ffmpeg()
    if ffmpeg is None:
        return False
    try:
        out = subprocess.run(
            [ffmpeg, "-nostdin", "-v", "error",
             "-hwaccel", name,
             "-f", "lavfi", "-i", "color=c=black:s=64x64:d=0.05",
             "-frames:v", "1", "-f", "null", "-"],
            capture_output=True, text=True, timeout=60, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    if out.returncode == 0:
        return True
    _log.info("ffmpeg -hwaccel %s probe failed: %s",
              name, (out.stderr or out.stdout or "")[-200:])
    return False


def _env_choice() -> str:
    return os.environ.get("KULOKO_FFMPEG_HWACCEL", "auto").strip().lower() or "auto"


def resolve() -> str | None:
    """The hwaccel name for this process, or None for software decode."""
    global _resolved
    if _resolved is not False:
        return _resolved  # type: ignore[return-value]

    choice = _env_choice()
    if choice in ("0", "none", "off", "software", "false"):
        _resolved = None
        return None

    available = _list_hwaccels()
    if choice == "auto":
        candidates = [n for n in _AUTO_ORDER if n in available]
    elif choice in available:
        candidates = [choice]
    else:
        _log.info("KULOKO_FFMPEG_HWACCEL=%s not in ffmpeg -hwaccels; software decode",
                  choice)
        _resolved = None
        return None

    for name in candidates:
        if _probe_hwaccel(name):
            _log.info("ffmpeg video decode: -hwaccel %s", name)
            _resolved = name
            return name

    _log.info("ffmpeg video decode: software (no working hwaccel)")
    _resolved = None
    return None


def prefix() -> list[str]:
    """Args to insert before ``-i``: ``['-hwaccel', name]`` or ``[]``."""
    name = resolve()
    return ["-hwaccel", name] if name else []


def inject(argv: list[str]) -> list[str]:
    """Return ``argv`` with ``-hwaccel`` inserted before the first ``-i``.

    No-op when software decode is selected, when ``-hwaccel`` is already
    present, or when there is no ``-i``.
    """
    hw = prefix()
    if not hw or "-hwaccel" in argv:
        return list(argv)
    out = list(argv)
    try:
        i = out.index("-i")
    except ValueError:
        return out
    return out[:i] + hw + out[i:]


def patch_docling(vfs: Any) -> None:
    """Wrap Docling's ffmpeg frame helpers so every spawn gets hwaccel."""
    if getattr(vfs, "_kuloko_hwaccel", False):
        return

    def extract_frame(video_path: Path, timestamp: float):
        from io import BytesIO

        from PIL import Image

        proc = subprocess.run(
            inject([
                "ffmpeg", "-nostdin",
                "-ss", f"{timestamp:.3f}",
                "-i", str(video_path),
                "-frames:v", "1",
                "-f", "image2pipe", "-vcodec", "png", "-",
            ]),
            capture_output=True, check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            return None
        try:
            return Image.open(BytesIO(proc.stdout)).convert("RGB")
        except Exception:  # noqa: BLE001 - Docling returns None on decode miss
            return None

    def extract_frames_range(video_path: Path, start: float, duration: float, fps: float):
        from io import BytesIO

        from PIL import Image

        proc = subprocess.run(
            inject([
                "ffmpeg", "-nostdin",
                "-ss", f"{start:.3f}",
                "-i", str(video_path),
                "-t", f"{duration:.3f}",
                "-vf", f"fps={fps}",
                "-f", "image2pipe", "-vcodec", "png", "-",
            ]),
            capture_output=True, check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            return []
        frames: list[tuple[float, Any]] = []
        buf = proc.stdout
        sig = b"\x89PNG\r\n\x1a\n"
        offsets = [i for i in range(len(buf)) if buf.startswith(sig, i)]
        for idx, off in enumerate(offsets):
            end = offsets[idx + 1] if idx + 1 < len(offsets) else len(buf)
            try:
                img = Image.open(BytesIO(buf[off:end])).convert("RGB")
            except Exception:  # noqa: BLE001
                continue
            frames.append((start + idx / fps, img))
        return frames

    def extract_frames_grid(video_path: Path, fps: float, size: int):
        from PIL import Image

        proc = subprocess.run(
            inject([
                "ffmpeg", "-nostdin",
                "-i", str(video_path),
                "-vf", f"fps={fps},scale={size}:{size}",
                "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
            ]),
            capture_output=True, check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            return []
        frame_bytes = size * size * 3
        buf = proc.stdout
        count = len(buf) // frame_bytes
        return [
            (i / fps, Image.frombytes("RGB", (size, size),
                                      buf[i * frame_bytes:(i + 1) * frame_bytes]))
            for i in range(count)
        ]

    vfs._extract_frame = extract_frame
    vfs._extract_frames_range = extract_frames_range
    vfs._extract_frames_grid = extract_frames_grid
    vfs._kuloko_hwaccel = True
    # Resolve once at patch time so the first video does not pay the probe
    # mid-conversion (and so compute.runtime_info can report it).
    resolve()
