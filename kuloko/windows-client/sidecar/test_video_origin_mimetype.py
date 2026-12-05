"""AVI (and other) video MIME types must be accepted by DocumentOrigin.

Docling emits video/x-msvideo for .avi; DocumentOrigin used to reject it on
Python builds whose mimetypes.types_map omits that alias (appliance image).
"""

from __future__ import annotations

import pytest

docling_core = pytest.importorskip("docling_core")

import memory_video  # noqa: E402


def test_avi_x_msvideo_is_a_valid_document_origin_mimetype():
    memory_video._register_video_origin_mimetypes()
    from docling_core.types.doc import DocumentOrigin

    origin = DocumentOrigin(
        filename="clip.avi",
        mimetype="video/x-msvideo",
        binary_hash=1,
    )
    assert origin.mimetype == "video/x-msvideo"


def test_register_is_idempotent():
    memory_video._register_video_origin_mimetypes()
    memory_video._register_video_origin_mimetypes()
    from docling_core.types.doc import DocumentOrigin

    assert DocumentOrigin._extra_mimetypes.count("video/x-msvideo") == 1
