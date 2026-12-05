"""Every MIME type Docling writes into a document's origin passes Docling's
own check - with Python's own mimetypes table only, as on the appliance's
Linux image, and whatever a Windows registry says (2026-11-09: .avi, .rtf,
.m4a, .flac failed here; .mkv and .ogg on Linux)."""
from __future__ import annotations

import mimetypes

import pytest

import extraction_profile
import kuloko_prep_sidecar


def _written_types() -> list[str]:
    from docling.datamodel.base_models import FormatToMimeType
    from docling.pipeline.asr_transcriber import _AUDIO_SUFFIX_TO_MIMETYPE
    from docling.pipeline.video_pipeline import _VIDEO_SUFFIX_TO_MIMETYPE

    names = {ms[0] for ms in FormatToMimeType.values() if ms}
    names |= set(_VIDEO_SUFFIX_TO_MIMETYPE.values()) | set(_AUDIO_SUFFIX_TO_MIMETYPE.values())
    return sorted(names | {"video/mp4", "audio/x-wav"})


@pytest.fixture
def python_table_only(monkeypatch):
    """mimetypes as on a Linux image with no /etc/mime.types."""
    table = dict(mimetypes._types_map_default)
    monkeypatch.setattr(mimetypes, "types_map", table)
    return table


@pytest.mark.parametrize("mime", _written_types())
def test_docling_accepts_every_type_it_writes(mime, python_table_only):
    from docling_core.types.doc.common.origin import DocumentOrigin

    extraction_profile.accept_doclings_own_mime_types()
    DocumentOrigin(mimetype=mime, binary_hash=1, filename="x")


def test_the_fix_is_needed_without_it(python_table_only):
    """Positive control: at least one written type fails Python's table
    alone, so the test above is testing something."""
    from docling_core.types.doc.common.origin import DocumentOrigin

    base = set(DocumentOrigin._extra_mimetypes) - set(_written_types())
    refused = [m for m in _written_types() if m not in python_table_only.values() and m not in base]
    assert {"audio/m4a", "audio/flac", "application/rtf", "video/x-matroska"} <= set(refused)


def test_the_sidecar_names_types_as_python_does_not_as_the_registry():
    mimetypes.init()
    mimetypes.add_type("video/avi", ".avi")   # as one Windows registry has it
    kuloko_prep_sidecar._standard_mime_types()
    assert mimetypes.types_map[".avi"] == "video/x-msvideo"
    assert mimetypes.guess_type("clip.avi")[0] == "video/x-msvideo"
