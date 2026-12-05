"""Turn the appliance's extraction profile into Docling options — or refuse.

CONFIDENTIAL. Patent application in preparation.

The appliance publishes one extraction profile and the client applies it
verbatim, because any divergence in options produces different text and
therefore different chunks. That is the whole basis of the bypass.

But "verbatim" runs into a hard wall. Some Docling options and some INPUT
FORMATS write document-derived bytes to the workstation's filesystem:

  * ``ocr_engine: tesseract_cli`` — the Tesseract CLI backend must, by
    construction, render each page to a temp image file to hand to
    ``tesseract.exe``. Those files contain legible classified page images.
  * ``image_mode: referenced`` — writes PNG files next to the output.
  * **video input** — ``VideoPipeline`` extracts the entire decoded audio
    track to a ``NamedTemporaryFile(suffix=".wav", delete=False)`` and holds
    it on disk for the whole transcription. See ``REFUSED_INPUT_FORMATS``.

Kuloko Prep is contractually forbidden from putting document content on disk.
So when the profile names one of these, we do NOT silently substitute an
in-memory equivalent: that would make our output differ from the appliance's
without anyone knowing, which is a parity defect worse than the refusal.
Instead the profile is declared unsupported, the handshake fails, Process is
disabled, and the user is told to use the web app. The appliance still decides
the profile; we only report that we cannot run it.

See docs/ADR-003-profile-refusal.md and docs/ADR-004-format-registry.md.

ADDING A FORMAT
---------------
One entry in ``FORMAT_REGISTRY``. Nothing else in this client changes — not
the Rust parent, not the UI, not the wire protocol. Which extensions are
actually offered to the user remains the appliance's decision, published in
``bootstrap.policy.accepted_types``; this registry says only what this client
knows how to run faithfully.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

# ==========================================================================
# The profile's shape, in one place
# ==========================================================================
#
# Defaults live here and NOWHERE else. They used to be repeated as
# `options.get(field, default)` in both `check()` and `build()`, which meant
# the value the refusal check validated and the value the converter was built
# from could drift apart — a refusal that protects a different object than the
# one constructed protects nothing. `normalise()` is now the only reader of
# raw profile options; everything downstream sees a complete dict.
#
# NOTE these defaults do NOT affect `profile_hash`. The hash is computed over
# exactly what the appliance sent, before normalisation, so adding a field
# here is backward compatible: an older appliance's profile hashes as it
# always did. When the appliance starts publishing a new field, the hash
# changes, the handshake fails, and the user is told to update — which is the
# designed behaviour, not a regression.

PROFILE_DEFAULTS: dict[str, Any] = {
    "ocr_enabled": True,
    "ocr_engine": "rapidocr",
    "table_mode": "accurate",
    "image_mode": "placeholder",
    "generate_page_images": False,
    "generate_picture_images": False,
    # --- Transcription (audio) ------------------------------------------
    # Off unless the appliance asks. An appliance that does not publish these
    # gets byte-identical behaviour to before this field existed.
    "asr_enabled": False,
    "asr_model": "whisper_turbo",
    # None means Whisper auto-detects per file, which is what a multilingual
    # intake needs. A pinned language is FORCED, not preferred: pinning "en"
    # and feeding it Spanish does not error, it produces phonetic mush. The
    # appliance decides; we only refuse what we cannot construct.
    "asr_language": None,
    # --- Video ------------------------------------------------------------
    # Not a field here. WP-D127: video is set by the profile's `video` object
    # (kuloko_video), under this profile style and docling-serve's alike, and
    # is off when the appliance publishes none.
}

_STRING_FIELDS = ("ocr_engine", "table_mode", "image_mode", "asr_model")
_BOOL_FIELDS = (
    "ocr_enabled",
    "generate_page_images",
    "generate_picture_images",
    "asr_enabled",
)


def normalise(options: dict[str, Any]) -> dict[str, Any]:
    """Apply defaults and canonical casing once, for every reader.

    Never call this before `profile_hash()` — the hash must be over the
    appliance's bytes, not our interpretation of them.
    """
    merged = dict(PROFILE_DEFAULTS)
    merged.update(options)
    merged.pop("video", None)  # kuloko_video's, validated there
    for name in _STRING_FIELDS:
        if merged.get(name) is not None:
            merged[name] = str(merged[name]).lower()
    for name in _BOOL_FIELDS:
        merged[name] = bool(merged.get(name))
    if merged.get("asr_language") is not None:
        merged["asr_language"] = str(merged["asr_language"]).lower()
    return merged


# ==========================================================================
# Validation rules, as data
# ==========================================================================


class ProfileRefused(Exception):
    """The profile is valid but this client will not run it.

    Carries a message written for the end user, because it surfaces in the
    handshake result and then in the UI verbatim.
    """

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(reason)
        self.reason = reason
        self.message = message


class InputRefused(ProfileRefused):
    """This client will not decode this input FORMAT, whatever the profile.

    Separate from ProfileRefused because it is per-document, not per-session:
    the handshake succeeds, Process stays enabled, and only this one file is
    refused. The Rust parent turns it into a parse failure, so the source is
    still submitted and the appliance still decides. A refused format is never
    a lost document.
    """


@dataclass(frozen=True)
class OptionRule:
    """One profile field, and what this client will accept in it.

    `refused` is checked before `allowed` because the two carry different
    meanings to the user: a refused value is one Docling supports and we
    decline on principle (it writes content to disk); a value outside
    `allowed` is one this build does not know how to construct, which means
    the client is out of date.
    """

    field: str
    allowed: frozenset[str]
    message: str
    refused: frozenset[str] = frozenset()
    refusal_message: str = (
        "This appliance's extraction settings require writing document "
        "content to this computer, which Kuloko Prep is not permitted to "
        "do. Upload these files through the web app instead, or ask your "
        "administrator about the appliance's extraction profile."
    )
    # Only enforce when this predicate holds — `ocr_engine` is irrelevant
    # when OCR is off, and refusing on it would disable Process for a profile
    # that never reaches the OCR code path.
    applies_when: Callable[[dict[str, Any]], bool] = lambda _opts: True


# OCR engines this sidecar knows how to construct. An engine outside this set
# is refused rather than guessed at — running the wrong OCR engine silently
# would break parity in exactly the way the profile hash exists to prevent.
SUPPORTED_OCR_ENGINES = frozenset({"rapidocr", "easyocr", "tesseract"})

# Whisper checkpoints this build can construct, by the name the appliance
# publishes. Names ending `_en` and every `distil_*` are ENGLISH-ONLY models
# — they are listed because an appliance may legitimately choose one, not
# because they are appropriate for a multilingual intake. `whisper_large` is
# the accuracy choice; `whisper_turbo` trades tail-language accuracy for
# roughly 5-8x throughput.
SUPPORTED_ASR_MODELS = frozenset({
    "whisper_tiny", "whisper_base", "whisper_small", "whisper_medium",
    "whisper_large", "whisper_turbo",
    "whisper_tiny_en", "whisper_base_en", "whisper_small_en", "whisper_medium_en",
    "whisper_distil_large_v3", "whisper_distil_medium_en", "whisper_distil_small_en",
})

_OUT_OF_DATE = (
    "This appliance uses {what} settings this version of Kuloko Prep does "
    "not support. Update from the appliance."
)

PROFILE_RULES: tuple[OptionRule, ...] = (
    OptionRule(
        field="ocr_engine",
        allowed=SUPPORTED_OCR_ENGINES,
        # The Tesseract CLI backend must render each page to a temp image file
        # to hand to tesseract.exe. Those files are legible page images.
        refused=frozenset({"tesseract_cli", "tesseract-cli"}),
        message=_OUT_OF_DATE.format(what="text-recognition"),
        applies_when=lambda opts: opts["ocr_enabled"],
    ),
    OptionRule(
        field="table_mode",
        allowed=frozenset({"fast", "accurate"}),
        message=_OUT_OF_DATE.format(what="table"),
    ),
    OptionRule(
        field="image_mode",
        allowed=frozenset({"placeholder", "embedded"}),
        # `referenced` writes PNG files next to the output.
        refused=frozenset({"referenced"}),
        message=_OUT_OF_DATE.format(what="image"),
    ),
    OptionRule(
        field="asr_model",
        allowed=SUPPORTED_ASR_MODELS,
        message=_OUT_OF_DATE.format(what="transcription"),
        applies_when=lambda opts: opts["asr_enabled"],
    ),
)


def profile_hash(options: dict[str, Any]) -> str:
    """Hash the profile's options.

    The serialisation is pinned and must match the appliance's byte for byte:
    JSON, sorted keys, no whitespace, UTF-8, SHA-256, lowercase hex. See
    ``mock-appliance/main.py::_profile_hash`` for the other half.

    Hashing the options rather than comparing them field by field means a
    future appliance can add an option without the client silently ignoring
    it — an unknown field changes the hash, the handshake fails, and the user
    is told to update. Silence is the failure mode we are buying out of.

    Takes RAW options, never `normalise()`d ones.
    """
    canonical = json.dumps(
        options, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def check(options: dict[str, Any], deep: bool = True) -> None:
    """Raise ProfileRefused if this profile cannot be run safely or faithfully.

    Called before any Docling object is constructed, and independently by the
    handshake path, so the app can refuse a profile without ever having tried
    to parse a document with it.

    ``deep=False`` is for the probe: for a docling-serve profile it skips the
    model validation that imports transformers/torch (serve_profile.check
    explains why that is redundant at probe time). The conversion path always
    runs the deep check.
    """
    # WP-P1: the real appliance publishes a docling-serve profile, applied by
    # serve_profile through the service's own docling-jobkit. The option rules
    # below remain for the legacy per-option profile.
    import serve_profile

    # WP-D127 refused the WHOLE profile here when this computer could not run
    # Kuloko's video profile. WP-V5 changes that: the appliance now prepares
    # any video the desktop cannot (the kuloko-video container, the same
    # code), and an installed app without the video models (the installer
    # does not ship them yet) must keep preparing documents. So the `video`
    # object is NOT checked here. The probe reports VIDEO as refused
    # (`video_refusal`), and each video is refused per file at convert time:
    # the source goes up alone and the appliance prepares it, which the user
    # sees as "accepted-fallback" with the reason. Never a silent local result.
    if serve_profile.is_serve_profile(options):
        serve_profile.check(options, refused_cls=ProfileRefused, deep=deep)
        return
    opts = normalise(options)
    for rule in PROFILE_RULES:
        if not rule.applies_when(opts):
            continue
        value = opts.get(rule.field)
        if value in rule.refused:
            raise ProfileRefused(
                reason=f"profile option {rule.field}={value} writes document content to disk",
                message=rule.refusal_message,
            )
        if value not in rule.allowed:
            raise ProfileRefused(
                reason=f"unsupported {rule.field} {value!r}",
                message=rule.message,
            )

    if opts["asr_enabled"]:
        _check_asr_deployment(opts)


# Whisper checkpoint filenames, by the `repo_id` Docling passes to
# `whisper.load_model`. Needed because the non-distil load path has no
# `local_files_only` equivalent: given a missing checkpoint it DOWNLOADS,
# from openaipublic.azureedge.net, which HF_HUB_OFFLINE does not cover.
# Asserting the file exists first is what keeps constraint 4 intact.
_WHISPER_CHECKPOINTS = {
    "tiny": "tiny.pt", "base": "base.pt", "small": "small.pt",
    "medium": "medium.pt", "large": "large-v3.pt", "turbo": "large-v3-turbo.pt",
    "tiny.en": "tiny.en.pt", "base.en": "base.en.pt",
    "small.en": "small.en.pt", "medium.en": "medium.en.pt",
}

#: Where the installer pre-seeds Whisper checkpoints. Set by the Rust parent,
#: exactly like KULOKO_PREP_TEMP — the sidecar verifies, it does not choose.
MODELS_ENV_VAR = "KULOKO_PREP_MODELS"


def _asr_deployment_problem(opts: dict[str, Any]) -> str | None:
    """Return why transcription cannot run here, or None if it can.

    Split out and returning rather than raising so `probe` can report it and
    the tests can assert on it without catching.
    """
    if shutil.which("ffmpeg") is None:
        return "ffmpeg is not on PATH"

    try:
        import whisper  # noqa: F401
    except ImportError as e:
        # The failure that made every MP3 fall back silently: the profile said
        # asr_enabled, `check()` passed, the handshake said "ok", and then the
        # converter raised ImportError per document. Loud at handshake beats
        # silent per file — a user watching every recording come back
        # "the appliance processed this one itself" has no way to know the
        # bypass is simply not installed.
        return f"the transcription backend is not installed ({e})"

    models_dir = os.environ.get(MODELS_ENV_VAR)
    if not models_dir:
        return f"{MODELS_ENV_VAR} is not set"

    spec_name = _asr_spec_name(opts["asr_model"])
    checkpoint = _WHISPER_CHECKPOINTS.get(spec_name)
    if checkpoint is None:
        # A distil checkpoint, resolved through the HF cache instead. Docling
        # passes local_files_only=True on that path, so a missing model is
        # already a loud FileNotFoundError rather than a download.
        return None
    if not Path(models_dir, checkpoint).is_file():
        return (
            f"the {opts['asr_model']} checkpoint is not pre-seeded "
            f"({checkpoint} missing)"
        )
    return None


def _check_asr_deployment(opts: dict[str, Any]) -> None:
    problem = _asr_deployment_problem(opts)
    if problem is None:
        return
    # Not a profile defect — a deployment one. Worth its own message because
    # "transcription is unavailable" sends an administrator to the wrong place
    # entirely, and because the alternative is what actually happened once:
    # every audio file quietly falling back with nothing to point at.
    raise ProfileRefused(
        reason=f"asr_enabled but {problem}",
        message=(
            "This appliance's settings require audio transcription, which is "
            "not fully installed on this computer. Ask your administrator to "
            "reinstall Kuloko Prep, or upload these files through the web app."
        ),
    )



def _asr_spec_name(asr_model: str) -> str:
    """The `repo_id` Docling will use for a profile's `asr_model`.

    Read off the spec rather than re-derived, so this cannot drift from what
    `_audio_format()` actually constructs.
    """
    from docling.datamodel import asr_model_specs

    return getattr(asr_model_specs, asr_model.upper()).repo_id


# ==========================================================================
# The format registry
# ==========================================================================
#
# Before this existed, `build()` registered exactly one FormatOption (PDF) and
# every other accepted type — every image, every .docx, every .eml — silently
# fell through to Docling's DEFAULTS. Three things were wrong with that:
#
#   1. The profile's OCR engine was applied to PDFs and not to images, even
#      though images are the type that is ALWAYS OCR'd. The appliance was told
#      the client ran its profile; for images the client did not.
#   2. `profile_hash` asserted byte-parity with the appliance. For every
#      non-PDF type that assertion was false.
#   3. `enable_remote_services=False` / `allow_external_plugins=False` — the
#      no-egress belt-and-braces — were set on the PDF pipeline only. They
#      default False today, so nothing leaked; the entire point of asserting
#      them is to survive a future default change, and they survived it for
#      one format out of thirty.
#
# So: every format this client runs is declared here, with the options it
# runs under, and `allowed_formats` is pinned to exactly this set. A format
# that is not here fails loudly and falls back to the appliance rather than
# being parsed under options nobody chose.


@dataclass(frozen=True)
class FormatSpec:
    """One input format this client knows how to run faithfully.

    `option_factory` receives the normalised profile and returns a Docling
    FormatOption, or None to register the format with Docling's own defaults
    (correct for formats the profile has nothing to say about — a .docx has
    no OCR engine and no table mode).
    """

    name: str
    option_factory: Callable[[dict[str, Any]], Any] | None = None
    # Enforced per-format at build time. `asr_enabled` gates AUDIO so a
    # profile without transcription does not pay Whisper's model load.
    enabled_when: Callable[[dict[str, Any]], bool] = lambda _opts: True


# Belt and braces for constraint 4 (no egress), applied to EVERY pipeline this
# registry builds rather than to one of them. Docling will not reach out to a
# remote inference service or load a third-party plugin that might. Both
# already default False; asserted here so a future default change cannot open
# a hole silently.
_NO_EGRESS = {"enable_remote_services": False, "allow_external_plugins": False}


def _pdf_pipeline(opts: dict[str, Any]) -> Any:
    """The options both PDF and IMAGE run under.

    Shared deliberately: `ImageFormatOption` drives `StandardPdfPipeline`, the
    same pipeline PDFs use, so an image and a scanned PDF page must be OCR'd
    identically or the profile means nothing.
    """
    from docling.datamodel.pipeline_options import (
        EasyOcrOptions,
        PdfPipelineOptions,
        RapidOcrOptions,
        TableFormerMode,
        TableStructureOptions,
        TesseractOcrOptions,
    )

    ocr_options = {
        # In-process ONNX. The default, and the only engine confirmed by the
        # disk-spill spike to keep every page image in memory.
        "rapidocr": RapidOcrOptions,
        "easyocr": EasyOcrOptions,
        # The in-process Tesseract *binding* (not the CLI backend, which is
        # refused above). Kept available because an appliance may legitimately
        # prefer Tesseract's accuracy without needing the CLI.
        "tesseract": TesseractOcrOptions,
    }[opts["ocr_engine"]]()

    return PdfPipelineOptions(
        do_ocr=opts["ocr_enabled"],
        ocr_options=ocr_options,
        do_table_structure=True,
        table_structure_options=TableStructureOptions(
            mode=TableFormerMode.ACCURATE
            if opts["table_mode"] == "accurate"
            else TableFormerMode.FAST,
        ),
        # These retain rendered images on the result object IN MEMORY. The
        # spike confirmed they cause no disk writes, but they cost significant
        # memory on a large document, so they are off unless the appliance
        # explicitly asks.
        generate_page_images=opts["generate_page_images"],
        generate_picture_images=opts["generate_picture_images"],
        **_NO_EGRESS,
    )


def _pdf_format(opts: dict[str, Any]) -> Any:
    from docling.document_converter import PdfFormatOption

    return PdfFormatOption(pipeline_options=_pdf_pipeline(opts))


def _image_format(opts: dict[str, Any]) -> Any:
    from docling.document_converter import ImageFormatOption

    return ImageFormatOption(pipeline_options=_pdf_pipeline(opts))


def _asr_spec(opts: dict[str, Any]) -> Any:
    """The Whisper spec the profile names, for audio and video alike."""
    from docling.datamodel import asr_model_specs

    spec = getattr(asr_model_specs, opts["asr_model"].upper())
    # `language=None` means auto-detect. Pinning a language does not prefer
    # it, it FORCES it — a pinned "en" fed Spanish audio produces phonetic
    # mush rather than an error. The appliance owns that choice; `check()`
    # has already confirmed we can construct whatever it asked for.
    if opts["asr_language"] is not None and hasattr(spec, "language"):
        spec = spec.model_copy(update={"language": opts["asr_language"]})
    return spec


def _audio_format(opts: dict[str, Any]) -> Any:
    """Transcription, in memory.

    Safe for constraint 5, but only by a detail worth writing down.
    `AsrPipeline._build_document` writes a `NamedTemporaryFile` ONLY when
    handed a `BytesIO`; given a `Path` it transcribes the original in place.
    The sidecar's `convert` op passes an absolute path, so we take the second
    branch and nothing is written. If a future refactor starts streaming bytes
    to Docling instead of paths, THIS BREAKS SILENTLY and audio begins spilling
    decoded speech to disk. `tests/test_sidecar.py::test_audio_leaves_no_temp`
    is the tripwire.
    """
    from docling.datamodel.pipeline_options import AsrPipelineOptions
    from docling.document_converter import AudioFormatOption
    from docling.pipeline.asr_pipeline import AsrPipeline

    return AudioFormatOption(
        pipeline_cls=AsrPipeline,
        pipeline_options=AsrPipelineOptions(
            asr_options=_asr_spec(opts),
            # Pins whisper.load_model's download_root at the installer's
            # pre-seeded directory. `check()` has already confirmed the
            # checkpoint is there, which is the part that matters: the
            # non-distil load path has no local_files_only, so a missing
            # checkpoint DOWNLOADS rather than failing, and it downloads from
            # openaipublic.azureedge.net — which HF_HUB_OFFLINE does not
            # cover. Constraint 4 depends on that check, not on this argument.
            artifacts_path=os.environ[MODELS_ENV_VAR],
            **_NO_EGRESS,
        ),
    )


# Formats this client will NOT decode, and why. Distinct from "not in the
# appliance's accepted_types": that is the appliance's product decision and
# may change per customer. This is ours, and it is a containment decision.
#
# VIDEO is refused only when the memory-only copy of `_process_video` is NOT
# installed (`memory_video`). Stock Docling's VideoPipeline is still exactly
# as dangerous as this text says; WP-PV1 made video safe by never running the
# stock method, not by deciding the WAV was acceptable. See `check_input`.
REFUSED_INPUT_FORMATS: dict[str, str] = {
    "VIDEO": (
        "VideoPipeline._process_video extracts the entire decoded audio track "
        "to NamedTemporaryFile(suffix='.wav', delete=False) and holds it on "
        "disk for the whole transcription. It is unlinked in a `finally`, "
        "which does NOT run when the parent kills the child — and killing the "
        "child on CONVERT_TIMEOUT is this sidecar's containment mechanism. So "
        "the timeout path guarantees an orphaned, legible WAV of classified "
        "audio. Same class of defect as ocr_engine=tesseract_cli; same answer."
    ),
}

#: Formats in REFUSED_INPUT_FORMATS that become safe once a memory-only
#: replacement is installed in this process: (install it now — asked per
#: file, only for a file of that format; is it available — asked by the
#: probe, which must not import Docling).
_MADE_SAFE_BY: dict[str, tuple[Callable[[], bool], Callable[[], bool]]] = {
    "VIDEO": (
        lambda: __import__("memory_video").install(),
        lambda: __import__("memory_video").available(),
    ),
}


def refused_formats() -> list[str]:
    """The formats this build will not decode, as the probe reports them."""
    return sorted(
        name for name in REFUSED_INPUT_FORMATS
        if not (name in _MADE_SAFE_BY and _MADE_SAFE_BY[name][1]())
    )

FORMAT_REGISTRY: dict[str, FormatSpec] = {
    # Formats the profile genuinely configures.
    "PDF": FormatSpec("PDF", _pdf_format),
    "IMAGE": FormatSpec("IMAGE", _image_format),
    "AUDIO": FormatSpec(
        "AUDIO", _audio_format, enabled_when=lambda opts: opts["asr_enabled"]
    ),
    # VIDEO is deliberately absent: a video never goes through this profile's
    # converter. WP-D127 sends it through kuloko_video when the appliance
    # publishes a `video` object, and otherwise it is not decoded here at all.
    # Formats with nothing for the profile to say. Registered explicitly
    # anyway, so `allowed_formats` can be pinned and an unregistered format
    # fails loudly instead of parsing under unknown options.
    **{
        name: FormatSpec(name)
        for name in (
            "DOCX", "DOC", "RTF", "PPTX", "PPT", "XLSX", "XLS", "CSV",
            "ODT", "ODS", "ODP", "MD", "HTML", "MHTML", "ASCIIDOC", "LATEX",
            "EMAIL", "EPUB",
        )
    },
}


def check_input(path: str | os.PathLike[str]) -> None:
    """Raise InputRefused if this client will not decode this file's format.

    Per-document, and deliberately not part of `check()`: a refused format
    must not disable Process for the whole session. The one file becomes a
    parse failure, the source goes up alone, and the appliance decides.
    """
    from docling.datamodel.base_models import FormatToExtensions

    suffix = Path(path).suffix.lstrip(".").lower()
    for format_name, reason in REFUSED_INPUT_FORMATS.items():
        if suffix not in FormatToExtensions.get(format_name.lower(), []):
            continue
        made_safe = _MADE_SAFE_BY.get(format_name)
        # Installing the memory-only replacement is what makes the file safe;
        # if it cannot be installed, the stock pipeline would spill. Refuse.
        if made_safe is not None and made_safe[0]():
            continue
        raise InputRefused(
            reason=f"input format {format_name} is refused: {reason}",
            message=(
                "Kuloko Prep cannot prepare this kind of file on your "
                "computer without writing its contents to disk, which it "
                "is not permitted to do. Upload it through the web app "
                "instead."
            ),
        )


# ==========================================================================
# Building
# ==========================================================================


@dataclass(frozen=True)
class AppliedProfile:
    """A profile that has been checked and converted to Docling objects."""

    converter: Any  # docling.document_converter.DocumentConverter
    profile_hash: str
    options: dict[str, Any]
    #: The formats this converter will actually run, for the probe to report.
    formats: tuple[str, ...] = field(default_factory=tuple)


def accept_doclings_own_mime_types() -> None:
    """Let DocumentOrigin accept every MIME type Docling itself writes.

    DocumentOrigin accepts a type only when Python's ``mimetypes`` table, or
    its own short extra list, has it. Docling writes types that table lacks:
    on every machine "application/rtf" (.rtf), "text/x-tex" (LaTeX),
    "audio/m4a" and "audio/flac"; on Linux, the appliance, also
    "video/x-matroska" (.mkv) and "audio/ogg"; on a Windows registry like the
    one found 2026-11-09, "video/x-msvideo" (.avi). Each such file failed its
    conversion with "'...' is not a valid MIME type" after all the work was
    done. Every type in Docling's own tables goes on that extra list. The
    document is unchanged: the type is only recorded in its origin.
    """
    from docling.datamodel.base_models import FormatToMimeType
    from docling_core.types.doc.common.origin import DocumentOrigin

    names = {m for ms in FormatToMimeType.values() for m in ms}
    names |= {"video/mp4", "audio/x-wav"}   # the two pipelines' fallbacks
    for module, table in (("docling.pipeline.video_pipeline", "_VIDEO_SUFFIX_TO_MIMETYPE"),
                          ("docling.pipeline.asr_transcriber", "_AUDIO_SUFFIX_TO_MIMETYPE")):
        try:
            import importlib

            names |= set(getattr(importlib.import_module(module), table, {}).values())
        except ImportError:
            pass
    have = set(DocumentOrigin._extra_mimetypes)
    DocumentOrigin._extra_mimetypes.extend(sorted(names - have))


def build(options: dict[str, Any]) -> AppliedProfile:
    """Check the profile, then construct the DocumentConverter it describes.

    Deliberately NOT cached across profiles: a session gets exactly one
    profile from bootstrap, and a converter built from a different one must
    never be reachable.
    """
    check(options)
    opts = normalise(options)

    # Imported here rather than at module scope so `check()`, `normalise()`
    # and `profile_hash()` stay importable without paying Docling's ~7 s
    # import — `tools/extract.py` and the handshake path both depend on that.
    from docling.datamodel.base_models import InputFormat
    from docling.document_converter import DocumentConverter

    accept_doclings_own_mime_types()
    format_options: dict[Any, Any] = {}
    enabled: list[str] = []
    for name, spec in FORMAT_REGISTRY.items():
        if not spec.enabled_when(opts):
            continue
        input_format = getattr(InputFormat, name, None)
        if input_format is None:
            # This build of Docling does not have the format. Skipping is
            # correct and must not be fatal: the file falls back to the
            # appliance, which is a supported outcome, and a client that
            # refuses to start because a format vanished upstream is worse
            # than one that ingests slightly less.
            continue
        enabled.append(name)
        if spec.option_factory is not None:
            format_options[input_format] = spec.option_factory(opts)

    converter = DocumentConverter(
        # Pinned to the registry. A format outside it raises rather than
        # parsing under Docling's defaults — see the comment above the
        # registry for the three ways the old PDF-only wiring was wrong.
        allowed_formats=[getattr(InputFormat, name) for name in enabled],
        format_options=format_options,
    )

    return AppliedProfile(
        converter=converter,
        profile_hash=profile_hash(options),
        options=dict(options),
        formats=tuple(sorted(enabled)),
    )
