"""Search results show what matched: a video at its moment, a face outlined."""

import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
# The routers read settings at import; these are test-only placeholders.
os.environ.setdefault("KULOKO_PG_APP_PASSWORD", "test-only")
os.environ.setdefault("KULOKO_REDIS_PASSWORD", "test-only")
os.environ.setdefault("PG_APP_PASSWORD", "test-only")
os.environ.setdefault("REDIS_PASSWORD", "test-only")

from kuloko_api import faces  # noqa: E402
from kuloko_api.routers import documents, gateway  # noqa: E402

CCTV = (
    "Video: cctv_clip.mp4 [00:00:11] Scene (AI-written description, verify against "
    "the video): KULOKO DINER [00:00:11] Text on screen: KULOKO DINER [00:00:39] "
    "Movement (AI-written description, verify against the video): a yellow van "
    "[00:00:39] Text on screen: KULOKO DINER VAN 4471 [00:00:51] Scene: KULOKO DINER"
)


def test_a_video_excerpt_is_the_moment_that_matched():
    moment = gateway._video_moment([CCTV], "VAN 4471")
    assert moment == {"excerpt": "[00:00:39] Text on screen: KULOKO DINER VAN 4471",
                      "moment": 39}


def test_with_no_word_in_common_the_first_moment_is_used():
    # Positive control for the fallback: still a moment, the earliest.
    moment = gateway._video_moment([CCTV], "zzqx")
    assert moment["moment"] == 11


def test_a_document_without_times_has_no_moment():
    assert gateway._video_moment(["Use of force policy, section 3."], "force") is None


def test_source_excerpts_give_a_video_its_moment_and_leave_documents_alone():
    points = [
        {"payload": {"source": "policy.pdf", "text": "Section 3 notification."}},
        {"payload": {"source": "cctv_clip.mp4", "text": CCTV}},
    ]
    out = gateway._source_excerpts(points, "yellow van")
    assert out["policy.pdf"] == {"excerpt": "Section 3 notification.", "page": None}
    assert out["cctv_clip.mp4"]["moment"] == 39
    assert "yellow van" in out["cctv_clip.mp4"]["excerpt"]


@pytest.mark.parametrize("name,head,expected", [
    ("clip.mp4", b"\x00\x00\x00\x18ftypmp42", "video/mp4"),
    ("clip.mov", b"\x00\x00\x00\x14ftypqt  ", "video/quicktime"),
    ("clip.webm", b"\x1a\x45\xdf\xa3\x00\x00\x00\x00", "video/webm"),
    ("clip.mp4", b"<html><script>", None),
    ("page.html", b"<html>", None),
    ("photo.jpg", b"\xff\xd8\xff\xe0", "image/jpeg"),
])
def test_only_real_videos_and_photos_play_in_place(tmp_path, name, head, expected):
    path = tmp_path / name
    path.write_bytes(head + b"\x00" * 32)
    assert documents._inline_image_type(path) == expected


def test_a_face_match_carries_its_box_for_the_outline():
    match = faces._match({"id": "p1", "score": 0.7, "payload": {
        "image_id": "11111111-1111-1111-1111-111111111111", "source": "group.jpg",
        "box": {"x_min": 10, "y_min": 20, "x_max": 110, "y_max": 140, "probability": 0.9}}})
    assert match["box"] == {"x_min": 10, "y_min": 20, "x_max": 110, "y_max": 140}
    bad = faces._match({"id": "p2", "payload": {
        "image_id": "11111111-1111-1111-1111-111111111111", "box": {"x_min": 5}}})
    assert bad["box"] is None
