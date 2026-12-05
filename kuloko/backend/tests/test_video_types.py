"""WP-PV1 — the upload gate's video half: extension and bytes must agree.
Pure checks. No stack."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api.video_types import (  # noqa: E402
    VIDEO_EXTENSIONS,
    sniff_video,
    video_signature_matches,
)

MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"
MOV = b"\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00qt  "
AVI = b"RIFF\x24\x00\x10\x00AVI LIST"
MKV = b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81\x01"
PDF = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3"
JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF"


def test_each_container_is_recognised_by_its_own_header():
    assert video_signature_matches(".mp4", MP4)
    assert video_signature_matches(".MOV", MOV)  # case-insensitive
    assert video_signature_matches(".avi", AVI)
    assert video_signature_matches(".mkv", MKV)
    assert video_signature_matches(".webm", MKV)  # WebM is Matroska


def test_a_renamed_file_is_refused():
    # Positive control above; here the same extensions with other bytes.
    assert not video_signature_matches(".mp4", PDF)
    assert not video_signature_matches(".mp4", AVI)
    assert not video_signature_matches(".avi", MP4)
    assert not video_signature_matches(".mkv", JPEG)
    assert not video_signature_matches(".mp4", b"")
    assert not video_signature_matches(".mp4", b"\x00\x00\x00\x18ftyp")  # truncated


def test_sniffing_names_the_container_for_the_rejection_message():
    assert sniff_video(MP4) == "mp4/mov video"
    assert sniff_video(AVI) == "avi video"
    assert sniff_video(MKV) == "matroska/webm video"
    assert sniff_video(PDF) is None


def test_only_the_extensions_the_pipeline_can_take():
    assert set(VIDEO_EXTENSIONS) == {".mp4", ".mov", ".avi", ".mkv", ".webm"}
    # Not a not-a-real-type: nothing here a non-video could be confused with.
    assert ".pdf" not in VIDEO_EXTENSIONS
