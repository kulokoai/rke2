"""WP-PV1 — video uploads: which extensions, and whether the bytes agree.

Pure and dependency-free, so the type gate's video half can be tested without
the stack. The upload gate (routers/gateway.py) consults this only while
``KULOKO_VIDEO_INGEST_ENABLED`` is on — off by default, because accepting a
video is only honest once this appliance's pipeline can process one (see
docs/WP-PV1_Video_Appliance_Steps.md). While off, video is rejected exactly
as before, as an unsupported type.

The signatures are the containers' own headers, checked against the first
bytes like PDF / PNG / JPEG already are — never the extension alone:

  * MP4 and QuickTime (.mp4, .mov): an ISO base media ``ftyp`` box at offset 4.
  * AVI: a RIFF header whose form type is ``AVI ``.
  * Matroska and WebM (.mkv, .webm): the EBML magic ``1A 45 DF A3``.
"""

from __future__ import annotations

VIDEO_EXTENSIONS: tuple[str, ...] = (".mp4", ".mov", ".avi", ".mkv", ".webm")
VIDEO_LABEL = "MP4, MOV, AVI, MKV, WEBM"

_EBML = b"\x1a\x45\xdf\xa3"


def sniff_video(head: bytes) -> str | None:
    """A container name for the first bytes, for clearer rejection messages."""
    if len(head) >= 12 and head[4:8] == b"ftyp":
        return "mp4/mov video"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"AVI ":
        return "avi video"
    if head.startswith(_EBML):
        return "matroska/webm video"
    return None


def video_signature_matches(ext: str, head: bytes) -> bool:
    """Whether the first bytes are the container the extension names."""
    ext = ext.lower()
    detected = sniff_video(head)
    if ext in (".mp4", ".mov"):
        return detected == "mp4/mov video"
    if ext == ".avi":
        return detected == "avi video"
    if ext in (".mkv", ".webm"):
        return detected == "matroska/webm video"
    return False
