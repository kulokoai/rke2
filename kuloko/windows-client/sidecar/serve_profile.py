"""The `docling-serve` extraction profile: convert EXACTLY as the appliance does.

WP-P1 (docs/WP-P1_PrepBypass_Kickoff.md, P1-ε; WP-P1_Assumptions_Confirmed.md
A13/A14). The appliance publishes the request its docling-serve actually runs
— not the options its flow appears to send, which the service ignores — plus
the Markdown export recipe and the chunker's thin-text floor:

    {"engine": "docling-serve", "engine_version": "1.22.0",
     "request": {<ConvertDocumentsOptions, resolved>},
     "export": "jobkit-md", "ocr_retry_min_chars": 80}

Parity comes from SHARED CODE, not imitation. This module drives the same
`docling-jobkit` the service uses (DoclingConverterManager.convert_documents)
with `request` validated by the same class the service validates it with
(`docling.datamodel.service.options.ConvertDocumentsOptions` — one class,
serve and jobkit alike), and exports Markdown with the two calls from
`docling_jobkit/convert/results.py::_export_document_as_content`. The
environment is pinned to the image's `pip freeze`; the model weights are the
image's own, copied out to KULOKO_PREP_DOCLING_ARTIFACTS.

Nothing here writes document content to disk. `convert_documents` holds the
result in memory; `export_to_markdown` returns a string. `image_export_mode`
REFERENCED — the one mode that writes PNG files — is refused at `check`.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

ENGINE = "docling-serve"
EXPORT = "jobkit-md"
ARTIFACTS_ENV_VAR = "KULOKO_PREP_DOCLING_ARTIFACTS"


class _Refused(Exception):
    def __init__(self, reason: str, message: str) -> None:
        super().__init__(reason)
        self.reason = reason
        self.message = message


_UPDATE = ("This appliance uses extraction settings this version of Kuloko Prep "
           "does not support. Update from the appliance.")


def is_serve_profile(options: dict[str, Any]) -> bool:
    return isinstance(options, dict) and options.get("engine") == ENGINE


def docling_version() -> str:
    """The engine version to report. docling-slim is the distribution present
    in BOTH the server image and this environment; the `docling` meta-package
    exists only on some installs, so it is a fallback, never the source."""
    import importlib.metadata as md

    for dist in ("docling-slim", "docling"):
        try:
            return md.version(dist)
        except md.PackageNotFoundError:
            continue
    return "unknown"


def _artifacts() -> Path:
    raw = os.environ.get(ARTIFACTS_ENV_VAR, "")
    path = Path(raw) if raw else None
    if path is None or not path.is_dir():
        raise _Refused(
            f"{ARTIFACTS_ENV_VAR} is not a directory ({raw!r})",
            "Kuloko Prep's document models are not installed on this computer. "
            "Reinstall from the appliance.",
        )
    return path


def _request(options: dict[str, Any]):
    from docling.datamodel.service.options import ConvertDocumentsOptions

    return ConvertDocumentsOptions.model_validate(options.get("request") or {})


class _RawRequest:
    """The two request fields the safety checks read, from the plain dict.

    Defaults are docling-serve's own (``image_export_mode`` embedded,
    ``pipeline`` standard), so an omitted field reads as the service would
    resolve it.
    """

    def __init__(self, raw: dict[str, Any]) -> None:
        self.image_export_mode = raw.get("image_export_mode", "embedded")
        self.pipeline = raw.get("pipeline", "standard")


def check(options: dict[str, Any], refused_cls: type[Exception] = _Refused,
          deep: bool = True) -> None:
    """Raise if this client cannot run the profile safely AND faithfully.

    ``deep=False`` is the PROBE's check. Validating the request with
    ``ConvertDocumentsOptions`` imports docling's pipeline options, which
    import the ASR/VLM model specs, which import ``transformers`` and
    ``torch``: measured at ~25 s of a ~27 s probe, for a yes/no answer. And at
    probe time it is redundant: the appliance's handshake accepts only an
    EXACT profile-hash and Docling-version match, and a request produced by
    that same docling-serve version validates by construction. So the probe
    reads the same safety-relevant fields from the plain dict - the export,
    ``image_export_mode`` (``referenced`` writes picture files to disk),
    ``pipeline``, and the weights being present - without importing docling.

    ``deep=True`` (the default) is unchanged and still runs before every
    conversion: a request this build cannot express is refused there, and the
    document goes to the appliance alone - the safe direction.
    """
    try:
        if options.get("export") != EXPORT:
            raise _Refused(f"unknown export {options.get('export')!r}", _UPDATE)
        if deep:
            try:
                req = _request(options)
            except Exception as e:  # validation: a field this build cannot express
                raise _Refused(f"request does not validate: {e.__class__.__name__}", _UPDATE)
        else:
            raw = options.get("request")
            if not isinstance(raw, dict):
                raise _Refused("request is not an object", _UPDATE)
            # Same attribute shape as the validated model, for the checks below.
            req = _RawRequest(raw)
        if str(getattr(req.image_export_mode, "value", req.image_export_mode)) == "referenced":
            raise _Refused(
                "image_export_mode=referenced writes picture files to disk",
                "This appliance's extraction settings require writing document content "
                "to this computer, which Kuloko Prep is not permitted to do. Upload these "
                "files through the web app instead, or ask your administrator.",
            )
        if str(getattr(req.pipeline, "value", req.pipeline)) != "standard":
            raise _Refused(f"pipeline {req.pipeline!r} not supported", _UPDATE)
        _artifacts()
    except _Refused as e:
        if refused_cls is _Refused:
            raise
        raise refused_cls(e.reason, e.message) from None


_MANAGER: Any = None


def _manager():
    global _MANAGER
    if _MANAGER is None:
        from docling_jobkit.convert.manager import (DoclingConverterManager,
                                                     DoclingConverterManagerConfig)

        # Batch sizes of 1: measured, docling-parse 6.2.0's Windows build
        # intermittently fails the threaded preprocess stage with
        # std::bad_alloc (1 run in 3 on a 25-page PDF, a different page each
        # time, with 17 GB free; every page converts alone). Sequential
        # processing was 3/3. These are runtime settings, not request options:
        # they are outside the profile and do not change what is extracted.
        _MANAGER = DoclingConverterManager(
            DoclingConverterManagerConfig(
                artifacts_path=_artifacts(),
                queue_max_size=1, ocr_batch_size=1,
                layout_batch_size=1, table_batch_size=1,
            )
        )
    return _MANAGER


def warm(options: dict[str, Any]) -> None:
    """Load docling and this profile's PDF pipeline models, without a document.

    The exact first half of ``DoclingConverterManager.convert_documents``:
    build the pipeline options, get the converter (cached by the manager, keyed
    on those options) and ``initialize_pipeline`` - the layout, table and OCR
    model load. The first real ``convert`` then finds the converter cached and
    initialised, so it pays only for the parse. Reads no document and writes
    nothing.
    """
    import io

    from docling.datamodel.base_models import InputFormat
    from docling_core.types.io import DocumentStream
    from PIL import Image, ImageDraw

    manager = _manager()
    fmt = manager.get_pdf_pipeline_opts(_request(options))
    converter = manager.get_converter(fmt)
    with manager._cache_lock:
        converter.initialize_pipeline(format=InputFormat.PDF)

    # initialize_pipeline builds the models, but several parts still
    # initialise on first USE - the PDF backend, the OCR engine's sessions,
    # torch's first inference - measured as a first document at ~14 s against
    # ~5 s once warm. So convert one tiny SYNTHETIC page: a picture of a line
    # of text, generated here, in memory. It is not user content, nothing is
    # written to disk (the PDF lives in a BytesIO, as a DocumentStream), and
    # the result is discarded. Failure is harmless: the real first document
    # then just finishes the warm-up itself.
    page = Image.new("RGB", (850, 1100), "white")
    ImageDraw.Draw(page).text((80, 120), "Kuloko warm-up page 0123456789", fill="black")
    pdf = io.BytesIO()
    page.save(pdf, "PDF", resolution=100.0)
    pdf.seek(0)
    try:
        converter.convert(DocumentStream(name="kuloko-warmup.pdf", stream=pdf),
                          raises_on_error=False)
    except Exception:  # noqa: BLE001 - a warm-up must never fail the worker
        pass


def convert(path: str, options: dict[str, Any]) -> tuple[str, bool]:
    """Convert one file as the appliance would. Returns (markdown, ocr_pass).

    `ocr_pass` is True when the conversion ran with OCR enabled — which, for the
    service's default request, is always: the chunker then treats the result as
    final, the same end state its own two-pass retry reaches.
    """
    from docling.datamodel.base_models import ConversionStatus
    from docling_core.types.doc import ImageRefMode

    req = _request(options)
    result = next(iter(_manager().convert_documents([Path(path)], req)))
    # SUCCESS only. PARTIAL_SUCCESS means pages were dropped — measured: under
    # memory pressure, preprocess failed with std::bad_alloc on 3 of 25 pages
    # and the "document" silently lost them. The appliance cannot detect a
    # missing page from the text it receives, so a partial extraction must
    # never be submitted: fail here, the source goes up alone, and the
    # appliance parses the whole document itself. (The error count is
    # reported, with WHERE each happened; the messages themselves can name
    # content, so they are not - see failure_reason.py.)
    if result.status is not ConversionStatus.SUCCESS or result.document is None:
        from failure_reason import page_reasons
        where = page_reasons(result.errors)
        raise RuntimeError(
            f"conversion status {getattr(result.status, 'value', result.status)}"
            f" ({len(result.errors or [])} page/stage errors{' in ' + where if where else ''});"
            " not submitted")

    # docling_jobkit/convert/results.py::_export_document_as_content, verbatim.
    # jobkit 3.x (docling-serve >= 1.33) also passes compact_tables; its request
    # model is the one that carries `md_compact_tables`, so the field's presence
    # is what says which recipe this environment's service uses.
    mode = ImageRefMode(getattr(req.image_export_mode, "value", req.image_export_mode))
    new_doc = result.document._make_copy_with_refmode(Path(), mode, page_no=None)
    extra = ({"compact_tables": req.md_compact_tables}
             if hasattr(req, "md_compact_tables") else {})
    md = new_doc.export_to_markdown(
        image_mode=mode,
        page_break_placeholder=req.md_page_break_placeholder or None,
        **extra,
    )
    return md, bool(req.do_ocr)
