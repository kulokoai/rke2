"""Sidecar tests — the risky parts, proven.

Exercises the sidecar the way the Rust parent will: spawn it, write framed
requests to stdin, read framed responses from stdout, assert nothing reached
the disk.

    ./.venv/Scripts/python -m pytest test_sidecar.py -v -s

The parse tests need the spike's canary corpus (C:\\kuloko-spike\\docs). They
skip themselves if it is absent; set KPREP_CORPUS to point elsewhere.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import tempfile
import uuid
import zipfile
from pathlib import Path

import pytest

SIDECAR = Path(__file__).parent / "kuloko_prep_sidecar.py"
WRITE_AUDIT = Path(__file__).parent / "test_support_write_audit.py"
PYTHON = os.environ.get("KPREP_PYTHON", r"C:\kuloko-spike\venv\Scripts\python.exe")
CORPUS = Path(os.environ.get("KPREP_CORPUS", r"C:\kuloko-spike\docs"))

PROFILE = {
    "ocr_enabled": True,
    "ocr_engine": "rapidocr",
    "table_mode": "accurate",
    "image_mode": "placeholder",
    "generate_page_images": False,
    "generate_picture_images": False,
}

# The canary string baked into every document in the spike corpus. If it shows
# up in a file on disk, we have spilled document content.
CANARY = b"KULOKOCANARY"

# Audio fixtures carry a SPOKEN canary instead — "Kuloko canary" as two words.
# The run-together marker does not survive being said out loud and transcribed
# back, so the audio corpus is checked for the words rather than the marker.
_AUDIO_SUFFIXES = {".wav", ".mp3", ".m4a", ".aac", ".ogg", ".flac"}
_VIDEO_SUFFIXES = {".mp4", ".avi", ".mov", ".mkv", ".webm"}
# The canary sweep converts every DOCUMENT in the corpus. tools/make_testdata.py
# also writes containers (expanded, never converted - their own tests below)
# and fixtures that must NOT convert or hold no canary by design.
_NOT_SWEPT_SUFFIXES = {".zip", ".pst"}
_NOT_SWEPT_NAMES = {"corrupt.pdf", "blank.pdf"}

# Transcription enabled. Defined here rather than beside its tests because the
# no-content-on-disk sweep needs it too — audio is the newest way content could
# reach the disk and belongs in the load-bearing test, not only in its own.
ASR_PROFILE_FIELDS = {
    "asr_enabled": True,
    "asr_model": "whisper_turbo",
    "asr_language": None,
}


class Sidecar:
    """Drive a sidecar process the way the Rust parent will.

    Deliberately mirrors the parent's obligations: set the private temp
    directory and the offline flags before spawn, read the header line, then
    read EXACTLY payload_bytes. The parent must never scan for a delimiter
    inside content.
    """

    def __init__(
        self,
        temp_dir: Path,
        extra_env: dict[str, str] | None = None,
        cwd: Path | None = None,
        write_log: Path | None = None,
    ):
        _OPEN_SIDECARS.append(self)
        env = dict(os.environ)
        env.update({
            "KULOKO_PREP_TEMP": str(temp_dir),
            "TEMP": str(temp_dir),
            "TMP": str(temp_dir),
            "TMPDIR": str(temp_dir),
            "HF_HUB_OFFLINE": "1",
            "TRANSFORMERS_OFFLINE": "1",
            "HF_DATASETS_OFFLINE": "1",
            # The parent sets these before spawn, so the tests must too —
            # otherwise the suite exercises a sidecar with different resource
            # behaviour from the real one. See `process.rs`: each numeric
            # library sizes a thread pool from the CPU count and reserves a
            # per-thread arena, and a full suite run hit
            # `OpenBLAS error: Memory allocation still failed` on a container
            # walk that touches no numeric code at all.
            "OPENBLAS_NUM_THREADS": "4",
            "OMP_NUM_THREADS": "4",
            "MKL_NUM_THREADS": "4",
            "PYTHONIOENCODING": "utf-8",
        })
        # Frame captions only where a test asks for them (KPREP_VISION): the
        # rest of the suite runs the runtime without a vision piece.
        env.pop("KULOKO_PREP_VISION", None)
        env.update(extra_env or {})
        # `write_log`: run under test_support_write_audit, which records every
        # file the sidecar opens for WRITING — including ones it deletes again,
        # which the leftover checks cannot see.
        argv = (
            [PYTHON, str(WRITE_AUDIT), str(SIDECAR), str(write_log)]
            if write_log is not None
            else [PYTHON, str(SIDECAR)]
        )
        self.proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=str(cwd or temp_dir),
            env=env,
        )
        self._start_stderr_pump()

    def _start_stderr_pump(self) -> None:
        """Drain stderr continuously on a background thread.

        NOT optional, and the Rust parent must do the same. The sidecar
        redirects fd 1 to stderr so library chatter cannot corrupt the protocol
        framing — which means ALL of Docling's, torch's and transformers'
        output lands on stderr. A single conversion easily exceeds the pipe
        buffer, and a child blocked writing stderr never gets round to
        answering on stdout. The parent then waits forever for a response the
        child is unable to send.

        This is the second of two deadlocks this protocol has to dodge. The
        first is read-ahead buffering on stdin — see the sidecar's main loop.
        """
        self._stderr_chunks: list[bytes] = []

        def pump():
            for line in iter(self.proc.stderr.readline, b""):
                self._stderr_chunks.append(line)

        self._stderr_thread = threading.Thread(target=pump, daemon=True)
        self._stderr_thread.start()

    def request(self, **fields) -> tuple[dict, bytes | None]:
        """Send one request and return its RESPONSE.

        Progress frames are consumed here, exactly as
        `Sidecar::request_reporting` consumes them in Rust: they are extra
        header lines on the same pipe, arriving before the response, and a
        caller that mistook one for the response would read garbage from then
        on. `_expand_collecting_progress` is the one helper that deliberately
        looks at them instead.
        """
        fields.setdefault("id", uuid.uuid4().hex[:8])
        line = json.dumps(fields).encode("utf-8") + b"\n"
        self.proc.stdin.write(line)
        self.proc.stdin.flush()
        while True:
            header, payload = self.read()
            if not header.get("progress"):
                return header, payload

    def read(self, timeout: float = 120.0) -> tuple[dict, bytes | None]:
        # A read that never returns must fail the test, not hang the suite.
        # The Rust parent has the same obligation and solves it the same way —
        # a watchdog that kills the child (see sidecar/process.rs). A sidecar
        # that is alive but silent is indistinguishable from one that is wedged.
        result: list = []

        def do_read():
            try:
                result.append(self.proc.stdout.readline())
            except Exception as e:  # noqa: BLE001
                result.append(e)

        reader = threading.Thread(target=do_read, daemon=True)
        reader.start()
        reader.join(timeout)
        if reader.is_alive():
            self.proc.kill()
            self._stderr_thread.join(timeout=2)
            stderr = b"".join(self._stderr_chunks).decode("utf-8", "replace")
            raise AssertionError(
                f"sidecar did not respond within {timeout}s — killed.\nstderr:\n{stderr}"
            )
        header_line = result[0]
        if isinstance(header_line, Exception):
            raise header_line
        if not header_line:
            self._stderr_thread.join(timeout=2)
            stderr = b"".join(self._stderr_chunks).decode("utf-8", "replace")
            raise AssertionError(f"sidecar produced no response.\nstderr:\n{stderr}")
        header = json.loads(header_line)
        payload = None
        n = header.get("payload_bytes")
        if n:
            # readinto a preallocated buffer, exactly n bytes — the parent does
            # the same. A short read here would mean the framing is broken.
            payload = self.proc.stdout.read(n)
            assert len(payload) == n, f"short read: got {len(payload)} of {n}"
        return header, payload

    def close(self):
        try:
            self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()

    def stderr_text(self) -> str:
        self.close()
        self._stderr_thread.join(timeout=5)
        return b"".join(self._stderr_chunks).decode("utf-8", "replace")


#: Every Sidecar a test starts. Many tests start one directly rather than via
#: the fixture, and never closed it: each kept a worker - Whisper loaded, for
#: the video tests - alive until the session ended, and a full run ran out of
#: memory (MemoryError) partway through the video tests.
_OPEN_SIDECARS: list = []


@pytest.fixture(autouse=True)
def _close_every_sidecar():
    yield
    while _OPEN_SIDECARS:
        _OPEN_SIDECARS.pop().close()


@pytest.fixture
def temp_dir(tmp_path):
    d = tmp_path / "prep-temp"
    d.mkdir()
    return d


@pytest.fixture
def sidecar(temp_dir):
    s = Sidecar(temp_dir)
    yield s
    s.close()


def _snapshot(root: Path) -> dict[Path, int]:
    return {p: p.stat().st_size for p in root.rglob("*") if p.is_file()}


def _find_canary(root: Path) -> list[Path]:
    hits = []
    for p in root.rglob("*"):
        if not p.is_file():
            continue
        try:
            if CANARY in p.read_bytes():
                hits.append(p)
        except OSError:
            pass
    return hits


# ==========================================================================
# Protocol
# ==========================================================================

def test_probe_reports_version_and_hardening(sidecar):
    header, _ = sidecar.request(op="probe", profile=PROFILE)
    assert header["ok"] is True
    assert header["docling_version"] == "2.127.0"
    # 2 since progress frames: an older parent would mistake the first one
    # for the response, so the addition is breaking and announces itself.
    assert header["protocol_version"] == 2
    assert header["profile_hash"] and len(header["profile_hash"]) == 64
    assert header["profile_refusal"] is None
    for check in (
        "docling_debug_visualisation_off",
        "docling_debug_output_path_unwritable",
        "temp_redirected_to_private_directory",
        "offline_flags_set",
    ):
        assert check in header["hardening"], f"missing hardening check {check}"


def test_profile_hash_matches_the_appliances():
    """The client and the appliance must compute the same hash from the same
    options, or the handshake fails for a reason nobody can diagnose."""
    sys.path.insert(0, str(Path(__file__).parent))
    sys.path.insert(0, str(Path(__file__).parent.parent / "mock-appliance"))
    import hashlib

    import extraction_profile as client

    appliance = hashlib.sha256(
        json.dumps(PROFILE, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    ).hexdigest()
    assert client.profile_hash(PROFILE) == appliance


def test_unknown_op_is_an_error_not_a_crash(sidecar):
    header, _ = sidecar.request(op="nonsense")
    assert header["ok"] is False
    assert header["error_kind"] == "bad_request"
    # Still alive
    header, _ = sidecar.request(op="probe")
    assert header["ok"] is True


def test_malformed_json_is_an_error_not_a_crash(sidecar):
    sidecar.proc.stdin.write(b"{not json\n")
    sidecar.proc.stdin.flush()
    header, _ = sidecar.read()
    assert header["ok"] is False
    assert header["error_kind"] == "bad_request"
    header, _ = sidecar.request(op="probe")
    assert header["ok"] is True


def test_shutdown_exits_cleanly(sidecar):
    header, _ = sidecar.request(op="shutdown")
    assert header["ok"] is True
    assert sidecar.proc.wait(timeout=10) == 0


def test_library_chatter_cannot_corrupt_the_framing(temp_dir):
    """Docling, torch and transformers all print to stdout under some
    conditions. The sidecar duplicates fd 1 to a private handle and points fd
    1 at stderr, so a stray print lands in diagnostics rather than in the
    middle of a payload."""
    s = Sidecar(temp_dir, extra_env={"PYTHONWARNINGS": "always"})
    try:
        header, _ = s.request(op="probe", profile=PROFILE)
        assert header["ok"] is True
        # Anything a library printed must have gone to stderr.
        header, payload = s.request(op="probe", profile=PROFILE)
        assert header["ok"] is True
    finally:
        s.close()


# ==========================================================================
# Hardening — the sidecar refuses to start without containment
# ==========================================================================

@pytest.mark.parametrize("missing", ["KULOKO_PREP_TEMP", "HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE"])
def test_sidecar_refuses_to_start_without_containment(tmp_path, missing):
    d = tmp_path / "t"
    d.mkdir()
    s = Sidecar(d, extra_env={missing: ""})
    header, _ = s.read()
    assert header["ok"] is False
    assert header["error_kind"] == "hardening_failed"
    assert s.proc.wait(timeout=10) == 2


@pytest.mark.parametrize("partial", [
    # Python's tempfile checks TMPDIR, then TEMP, then TMP — in that order —
    # so overriding only some of them leaves the sidecar using a directory the
    # parent did not intend. Each of these is a partial override that must be
    # caught. This is not hypothetical: the first version of this test set
    # TEMP and TMP but not TMPDIR, and the sidecar happily started on the
    # private directory, making the test pass for the wrong reason.
    {"TMPDIR": None},
    {"TEMP": None, "TMP": None, "TMPDIR": None},
])
def test_sidecar_refuses_when_temp_is_not_the_private_directory(tmp_path, partial):
    """Setting KULOKO_PREP_TEMP but leaving any of TMPDIR/TEMP/TMP pointing at
    the shared %TEMP% must fail — otherwise the containment is decorative."""
    private = tmp_path / "private"
    private.mkdir()
    shared = tempfile.gettempdir()
    s = Sidecar(private, extra_env={k: shared for k in partial})
    try:
        header, _ = s.read(timeout=60)
    finally:
        s.close()
    assert header["ok"] is False
    assert header["error_kind"] == "hardening_failed"
    assert "temp" in header["error"].lower()


# ==========================================================================
# Profile refusal — "apply verbatim" vs "nothing on disk"
# ==========================================================================

@pytest.mark.parametrize(
    "bad_profile,why",
    [
        ({**PROFILE, "ocr_engine": "tesseract_cli"}, "tesseract CLI writes page images to temp"),
        ({**PROFILE, "image_mode": "referenced"}, "REFERENCED writes PNG files"),
    ],
)
def test_disk_writing_profile_is_refused_not_silently_overridden(sidecar, bad_profile, why):
    header, _ = sidecar.request(op="probe", profile=bad_profile)
    assert header["ok"] is True, "probe still answers — it reports the refusal, it is not an error"
    assert header["profile_refusal"] is not None, why
    assert header["profile_refusal"]["message"], "the refusal must be explainable to a user"
    # The hash is still computed, so the parent can report exactly which
    # profile it refused.
    assert header["profile_hash"]


def test_refused_profile_cannot_be_used_to_convert(sidecar):
    doc = CORPUS / "native_text.pdf"
    if not doc.exists():
        pytest.skip("canary corpus not present")
    header, _ = sidecar.request(
        op="convert", path=str(doc), profile={**PROFILE, "ocr_engine": "tesseract_cli"}
    )
    assert header["ok"] is False, "a refused profile must not parse anything"


def test_unknown_profile_option_changes_the_hash():
    """An appliance that adds an option must not have it silently ignored. An
    unknown field changes the hash, the handshake fails, and the user is told
    to update — silence is the failure mode we are buying out of."""
    sys.path.insert(0, str(Path(__file__).parent))
    import extraction_profile as client

    assert client.profile_hash(PROFILE) != client.profile_hash({**PROFILE, "future_option": True})


# ==========================================================================
# Conversion — the actual work
# ==========================================================================

@pytest.mark.parametrize(
    "filename",
    ["native_text.pdf", "report.docx", "briefing.pptx", "evidence.xlsx", "scanned_ocr.pdf"],
)
def test_converts_and_returns_docling_native_output(sidecar, filename):
    doc = CORPUS / filename
    if not doc.exists():
        pytest.skip("canary corpus not present")
    header, payload = sidecar.request(op="convert", path=str(doc), profile=PROFILE)
    assert header["ok"] is True, header.get("error")
    assert header["payload_media_type"] == "application/json"
    assert header["docling_version"] == "2.127.0"

    body = json.loads(payload.decode("utf-8"))
    assert body["schema_name"] == "DoclingDocument"
    for required in ("version", "body", "texts"):
        assert required in body
    # The canary proves the parse genuinely ran on this document — including
    # the OCR path for scanned_ocr.pdf, which has no text layer at all.
    assert CANARY.decode() in payload.decode("utf-8"), "extracted text is missing the canary"


def test_large_payload_drains_without_deadlock(sidecar, tmp_path):
    """The naive-read deadlock: a child blocks writing to a full pipe buffer
    while the parent blocks waiting for it to finish. Length-prefixed framing
    plus an incremental read is what makes a large payload safe.

    The input is generated rather than taken from the corpus. The obvious
    candidate, big_images.pdf, produces only ~4 KB of JSON — images are
    placeholders in the shipped profile, so a visually heavy document is not a
    textually heavy one. Proving the drain needs a document that genuinely
    produces megabytes of extraction, which means a lot of *text*.
    """
    big = tmp_path / "bulky.md"
    paragraph = (
        "KULOKOCANARY Lorem ipsum dolor sit amet, consectetur adipiscing elit, "
        "sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.\n\n"
    )
    big.write_text(paragraph * 20000, encoding="utf-8")
    assert big.stat().st_size > 2 * 1024 * 1024

    header, payload = sidecar.request(op="convert", path=str(big), profile=PROFILE)
    assert header["ok"] is True, header.get("error")
    assert len(payload) == header["payload_bytes"], "framing desynchronised"
    assert len(payload) > 1024 * 1024, (
        f"expected a multi-megabyte payload, got {len(payload)} bytes"
    )
    # The payload is JSON and therefore full of newlines. A parent that
    # scanned for a delimiter instead of reading exactly payload_bytes would
    # have desynchronised long before here — which is the point of the test.
    assert b"\n" in payload or payload.count(b"}") > 1000
    assert json.loads(payload.decode("utf-8"))["schema_name"] == "DoclingDocument"


def test_a_corrupt_file_fails_only_that_file(sidecar, tmp_path):
    """Per-document failure must not kill the worker — the Phase 2 pool
    depends on it. (An allocator ABORT still kills the process; that is
    precisely why this runs as a child the parent can lose.)"""
    corrupt = tmp_path / "corrupt.pdf"
    corrupt.write_bytes(b"%PDF-1.7\n" + os.urandom(4096))
    header, _ = sidecar.request(op="convert", path=str(corrupt), profile=PROFILE)
    assert header["ok"] is False
    assert header["error_kind"] == "parse_failed"
    # Worker survives and still works.
    doc = CORPUS / "native_text.pdf"
    if doc.exists():
        header, payload = sidecar.request(op="convert", path=str(doc), profile=PROFILE)
        assert header["ok"] is True


def test_a_missing_file_fails_only_that_file(sidecar):
    header, _ = sidecar.request(op="convert", path=r"C:\does\not\exist.pdf", profile=PROFILE)
    assert header["ok"] is False
    assert header["error_kind"] == "parse_failed"


def test_one_worker_converts_many_documents(sidecar):
    """Phase 2's whole premise: the ~7 s interpreter and model-load cost is
    paid once, not per document."""
    docs = [CORPUS / n for n in ("native_text.pdf", "report.docx", "evidence.xlsx")]
    if not all(d.exists() for d in docs):
        pytest.skip("canary corpus not present")
    for doc in docs:
        header, payload = sidecar.request(op="convert", path=str(doc), profile=PROFILE)
        assert header["ok"] is True, header.get("error")
        assert CANARY.decode() in payload.decode("utf-8")


# ==========================================================================
# THE claim: no document content reaches the disk
# ==========================================================================

def test_conversion_writes_no_document_content_to_disk(tmp_path):
    """The load-bearing test for constraint 5.

    Give the sidecar a private temp directory and a private working directory
    with nowhere else to write, convert every document type, then check both
    for the canary. The spike proved this at the kernel level with Process
    Monitor; this is the cheap regression guard that runs in CI.
    """
    if not CORPUS.exists():
        pytest.skip("canary corpus not present")

    temp_dir = tmp_path / "prep-temp"
    temp_dir.mkdir()
    cwd = tmp_path / "cwd"
    cwd.mkdir()

    # Run from the private cwd — this is where `<cwd>/debug` would land if the
    # visualisation landmine were ever tripped.
    # Transcription ON for the sweep. Audio is the newest way document content
    # could reach the disk and therefore the one this test most needs to
    # cover — and with `asr_enabled: False` the registry would (correctly)
    # refuse the audio fixture outright and quietly narrow the sweep.
    # WP-PV1: video ON as well, for the same reason — with it off the video
    # fixtures would be skipped by Docling and narrow the sweep.
    driver = Sidecar(temp_dir, cwd=cwd)
    try:
        for doc in sorted(CORPUS.glob("*")):
            if not doc.is_file() or doc.suffix.lower() in _NOT_SWEPT_SUFFIXES \
                    or doc.name in _NOT_SWEPT_NAMES:
                continue
            header, payload = driver.request(
                op="convert", path=str(doc), profile=VIDEO_PROFILE
            )
            assert header["ok"] is True, f"{doc.name}: {header.get('error')}"
            text = payload.decode("utf-8")
            if doc.name in ("silent_clip.mp4", "face_clip.mp4", "cctv_clip.mp4"):
                # No soundtrack, so no canary to hear: its frames are the proof.
                assert json.loads(text)["pictures"], f"{doc.name}: no frames"
                continue
            # Audio and video carry a SPOKEN canary — "Kuloko canary" as two
            # words, because the run-together marker does not survive being
            # said out loud and transcribed back.
            spoken = doc.suffix.lower() in _AUDIO_SUFFIXES | _VIDEO_SUFFIXES
            expected = "canary" if spoken else CANARY.decode()
            assert (
                expected.lower() in text.lower()
            ), f"{doc.name}: extraction is missing its canary"
    finally:
        driver.close()

    temp_hits = _find_canary(temp_dir)
    cwd_hits = _find_canary(cwd)
    assert not temp_hits, f"document content found in the temp directory: {temp_hits}"
    assert not cwd_hits, f"document content found in the working directory: {cwd_hits}"

    # The visualisation landmine specifically: `<cwd>/debug/debug_<source name>/`
    assert not (cwd / "debug").exists(), "docling wrote a debug directory"

    # Nothing content-derived should survive. Report what DID appear so a
    # future upstream change is visible rather than silently tolerated.
    leftovers = sorted(p.name for p in temp_dir.rglob("*") if p.is_file())
    print(f"\n  temp leftovers (none may contain content): {leftovers or 'none'}")


def test_sidecar_never_writes_document_content_to_stderr(tmp_path):
    """stderr is logged by the parent verbatim, so it must never carry
    content, a filename, a compartment or a classification."""
    if not (CORPUS / "native_text.pdf").exists():
        pytest.skip("canary corpus not present")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    s = Sidecar(temp_dir)
    s.request(op="convert", path=str(CORPUS / "native_text.pdf"), profile=PROFILE)
    # Force a failure too — the error path is where content most often leaks.
    corrupt = tmp_path / "c.pdf"
    corrupt.write_bytes(b"%PDF-1.7\n" + os.urandom(2048))
    s.request(op="convert", path=str(corrupt), profile=PROFILE)
    err = s.stderr_text()
    assert CANARY.decode() not in err, "document content reached stderr"


# ==========================================================================
# The format registry
# ==========================================================================
#
# Added with the registry that replaced `build()`'s single hard-coded
# `{InputFormat.PDF: PdfFormatOption(...)}`. Each of these pins one of the
# three things that wiring got wrong.

def test_the_profile_applies_to_images_not_only_to_pdfs():
    """The parity defect the registry exists to fix.

    `format_options` used to name PDF alone, so every image — the type that is
    ALWAYS OCR'd — went through Docling's DEFAULT pipeline with Docling's
    default OCR engine. The client reported a profile_hash asserting
    byte-parity with the appliance while running a different OCR engine than
    the profile named. An image and a scanned PDF page must be OCR'd
    identically or the profile means nothing.
    """
    import extraction_profile as ep
    from docling.datamodel.base_models import InputFormat

    applied = ep.build({**PROFILE, "ocr_engine": "rapidocr"})
    options = applied.converter.format_to_options
    assert InputFormat.IMAGE in options, "images must be registered explicitly"
    assert (
        type(options[InputFormat.IMAGE].pipeline_options.ocr_options).__name__
        == type(options[InputFormat.PDF].pipeline_options.ocr_options).__name__
    ), "image and PDF must run the same OCR engine"


@pytest.mark.parametrize("fmt", ["PDF", "IMAGE"])
def test_no_egress_is_asserted_on_every_pipeline_not_just_pdf(fmt):
    """`enable_remote_services` / `allow_external_plugins` default False, so
    nothing leaks today. The entire point of asserting them is to survive a
    future upstream default change — which they did, for one format out of
    thirty, until the registry applied them to all of them."""
    import extraction_profile as ep
    from docling.datamodel.base_models import InputFormat

    pipeline = ep.build(PROFILE).converter.format_to_options[
        getattr(InputFormat, fmt)
    ].pipeline_options
    assert pipeline.enable_remote_services is False
    assert pipeline.allow_external_plugins is False


def test_an_unregistered_format_is_not_parsed_under_unknown_options():
    """`allowed_formats` is pinned to the registry. A format outside it must
    raise — falling back to the appliance — rather than being parsed under
    options nobody chose."""
    import extraction_profile as ep
    from docling.datamodel.base_models import InputFormat

    allowed = set(ep.build(PROFILE).converter.allowed_formats)
    assert InputFormat.PDF in allowed
    assert InputFormat.VIDEO not in allowed
    assert InputFormat.JSON_DOCLING not in allowed, (
        "accepting a pre-built DoclingDocument as a SOURCE is what the "
        "verify-then-bypass path exists to prevent"
    )


def test_defaults_are_applied_once_and_do_not_change_the_hash():
    """`check()` and `build()` used to re-derive every default independently.
    A refusal that validates a different value than the one the converter is
    built from protects nothing."""
    import extraction_profile as ep

    sparse = {"ocr_enabled": True}
    assert ep.normalise(sparse)["ocr_engine"] == ep.PROFILE_DEFAULTS["ocr_engine"]
    # The hash is over what the APPLIANCE sent, never over our normalisation —
    # otherwise adding a default here would silently break every handshake.
    assert ep.profile_hash(sparse) != ep.profile_hash(ep.normalise(sparse))


# ==========================================================================
# Video: Docling's own VideoPipeline, memory-only (WP-PV1)
# ==========================================================================
#
# Stock VideoPipeline writes the whole decoded soundtrack to a WAV for the
# length of the transcription (ADR-004). `memory_video` replaces exactly that
# step: Whisper decodes the video's audio over a pipe. These tests prove the
# three things that make that acceptable — the samples are IDENTICAL to the
# stock route's, the document is the stock document, and nothing is written.

VIDEO_PROFILE = {
    **PROFILE,
    **ASR_PROFILE_FIELDS,
    # WP-D127: Kuloko's video profile (kuloko_video), defaults except the
    # floor - short clips need a frame every 2 s to give several to check.
    "video": {"floor_seconds": 2.0},
}

_NO_VIDEO_FIXTURE = "no video fixture in the corpus — run tools/make_testdata.py"


def test_video_audio_matches_docling_bit_for_bit(tmp_path):
    """THE parity test.

    Stock: ffmpeg writes a 16 kHz mono s16le WAV, then Whisper decodes the
    WAV. Ours: Whisper decodes the video directly. Same samples or this whole
    approach is an imitation, not parity. (The stock half writes its WAV here,
    under pytest's tmp_path — the test may; the sidecar may not.)
    """
    clip = CORPUS / "canary_clip.mp4"
    if not clip.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    import numpy as np
    from docling.pipeline.video_pipeline import _extract_audio
    from whisper.audio import load_audio

    wav = tmp_path / "stock.wav"
    assert _extract_audio(clip, wav), "stock audio extraction failed"
    stock = load_audio(str(wav))
    ours = load_audio(str(clip))
    assert stock.shape == ours.shape and np.array_equal(stock, ours)


def test_video_is_prepared_in_memory_with_transcript_and_frames(tmp_path):
    clip = CORPUS / "canary_clip.mp4"
    if not clip.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    write_log = tmp_path / "writes.log"
    s = Sidecar(temp_dir, write_log=write_log)
    header, payload = s.request(op="convert", path=str(clip), profile=VIDEO_PROFILE)
    assert header["ok"] is True, header.get("error")

    doc = json.loads(payload)
    # The soundtrack, transcribed — positive control that this is not an
    # empty document passing a no-spill check vacuously.
    transcript = " ".join(t["text"] for t in doc["texts"]).lower()
    assert "canary" in transcript, "the spoken canary is missing from the transcript"
    # And the frames, embedded as pictures.
    assert len(doc["pictures"]) >= 2, "expected sampled frames as pictures"

    assert not [p for p in temp_dir.rglob("*") if p.is_file()]
    _assert_nothing_written_under(write_log, temp_dir, tmp_path)


def test_video_document_is_the_stock_pipelines_document(tmp_path):
    """Same transcript, same frames, same timestamps as unmodified Docling.

    The memory-only copy against stock Docling, with the SAME plain
    VideoPipelineOptions (no Kuloko profile, so KULOKO (3) does not run): the
    two changes it makes for stock options change nothing in the document.
    Each runs in its own process, so the patch cannot reach the stock run;
    stock is allowed its WAV in a temp directory of its own.
    """
    clip = CORPUS / "canary_clip.mp4"
    if not clip.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    script = tmp_path / "pipeline.py"
    script.write_text(
        "import json, os, sys\n"
        "from pathlib import Path\n"
        f"sys.path.insert(0, {str(SIDECAR.parent)!r})\n"
        "import extraction_profile as ep\n"
        "if sys.argv[2] == 'memory':\n"
        "    import memory_video\n"
        "    assert memory_video.install()\n"
        "from docling.datamodel.base_models import InputFormat\n"
        "from docling.datamodel.pipeline_options import VideoPipelineOptions\n"
        "from docling.document_converter import DocumentConverter, VideoFormatOption\n"
        "opts = VideoPipelineOptions(\n"
        "    asr_options=ep._asr_spec({'asr_model': 'whisper_turbo', 'asr_language': None}),\n"
        "    frame_interval_seconds=2.0, artifacts_path=os.environ['KULOKO_PREP_MODELS'])\n"
        "conv = DocumentConverter(allowed_formats=[InputFormat.VIDEO],\n"
        "    format_options={InputFormat.VIDEO: VideoFormatOption(pipeline_options=opts)})\n"
        "doc = conv.convert(Path(sys.argv[1])).document.export_to_dict()\n"
        # A file, not stdout: Whisper and Docling chatter on stdout.
        "Path(sys.argv[3]).write_text(json.dumps(doc), encoding='utf-8')\n",
        encoding="utf-8",
    )

    def run(kind):
        out = tmp_path / f"{kind}.json"
        temp = tmp_path / f"{kind}-temp"
        temp.mkdir()
        env = {**os.environ, "TEMP": str(temp), "TMP": str(temp), "TMPDIR": str(temp),
               "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
               "PYTHONIOENCODING": "utf-8",
               # Software decode on both sides. memory_video.install() also
               # adds ffmpeg's GPU decode (ffmpeg_hwaccel.patch_docling), and
               # a GPU-decoded frame differs from a CPU-decoded one in its
               # pixels (same moments, same picture to the eye). This test is
               # about the memory-only copy changing nothing; GPU decode is a
               # deliberate difference of its own (test_ffmpeg_hwaccel.py).
               # With it on, this failed on every GPU machine (2026-11-08).
               "KULOKO_FFMPEG_HWACCEL": "none"}
        done = subprocess.run([PYTHON, str(script), str(clip), kind, str(out)],
                              capture_output=True, env=env, timeout=1200)
        assert done.returncode == 0, done.stderr.decode("utf-8", "replace")[-2000:]
        return json.loads(out.read_text(encoding="utf-8"))

    ours = run("memory")
    stock = run("stock")

    def timed_texts(doc):
        return [(t["text"], t.get("source")) for t in doc["texts"]]

    def frames(doc):
        return [(p.get("source"), p["image"]["uri"]) for p in doc["pictures"]]

    # Positive control: equal because both have content, not because both are empty.
    assert timed_texts(stock) and frames(stock)
    assert timed_texts(ours) == timed_texts(stock)
    assert frames(ours) == frames(stock)


def test_a_silent_video_still_yields_its_frames(tmp_path):
    """No audio track is not a failure — the original pipeline's "frames
    only" case, decided here by ffprobe instead of an empty WAV."""
    clip = CORPUS / "silent_clip.mp4"
    if not clip.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    s = Sidecar(temp_dir)
    header, payload = s.request(op="convert", path=str(clip), profile=VIDEO_PROFILE)
    assert header["ok"] is True, header.get("error")
    doc = json.loads(payload)
    # No speech. (The test pattern's own on-screen numbers are read by frame
    # OCR, WP-V5 - those are text items of their own, identified "ocr".)
    speech = [t for t in doc["texts"]
              if (t.get("source") or [{}])[0].get("identifier") != "ocr"]
    assert speech == []
    assert len(doc["pictures"]) >= 5  # 25 s with a frame at least every 2 s


def _with_silent_track(tmp_path):
    """silent_clip.mp4 with a digitally silent AAC track added: the shape of
    stock footage and many CCTV exports."""
    clip = CORPUS / "silent_clip.mp4"
    if not clip.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    out = tmp_path / "silent_track.mp4"
    subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-i", str(clip),
         "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-shortest",
         "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", str(out)],
        check=True,
    )
    return out


def test_audio_is_silent_tells_a_silent_track_from_speech(tmp_path):
    """KULOKO (5)'s test, with its positive control: speech is not silence."""
    import memory_video

    speech = CORPUS / "canary_clip.mp4"
    if not speech.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    silent = _with_silent_track(tmp_path)
    assert memory_video.has_audio_stream(silent)
    assert memory_video.audio_is_silent(silent) is True
    assert memory_video.has_audio_stream(speech)
    assert memory_video.audio_is_silent(speech) is False
    # No audio track at all: "not silent" - has_audio_stream decides that case.
    assert memory_video.audio_is_silent(CORPUS / "silent_clip.mp4") is False


def test_a_silent_audio_track_is_frames_only(tmp_path):
    """A video whose audio track is silent converts like one with no track:
    no speech, frames kept."""
    clip = _with_silent_track(tmp_path)
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    header, payload = Sidecar(temp_dir).request(op="convert", path=str(clip), profile=VIDEO_PROFILE)
    assert header["ok"] is True, header.get("error")
    doc = json.loads(payload)
    speech = [t for t in doc["texts"]
              if (t.get("source") or [{}])[0].get("identifier") != "ocr"]
    assert speech == []
    assert len(doc["pictures"]) >= 5


def _picture_times(doc, identifier=None):
    """(start_time, identifier) of each picture, optionally of one kind."""
    out = []
    for p in doc["pictures"]:
        src = (p.get("source") or [{}])[0]
        ident = src.get("identifier")
        if identifier is None or ident == identifier:
            out.append((src.get("start_time"), ident))
    return out


def test_a_face_is_a_moment_at_its_time_and_only_once(tmp_path):
    """WP-D127's face check, once a second, with the appliance's own detector.

    face_clip.mp4 holds a real face from 4 s to 10 s between blank grey. One
    face moment, at 4 s (sampled once a second, so within a second of it) -
    not one per second while it stays (refresh is 10 s), and none in the
    blank lead-in. Nothing written.
    """
    clip = CORPUS / "face_clip.mp4"
    if not clip.exists():
        pytest.skip("no face_clip.mp4 - run tools/make_testdata.py (needs scikit-image)")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    write_log = tmp_path / "writes.log"
    s = Sidecar(temp_dir, write_log=write_log)
    header, payload = s.request(op="convert", path=str(clip), profile=VIDEO_PROFILE)
    assert header["ok"] is True, header.get("error")
    doc = json.loads(payload)

    faces = _picture_times(doc, "face")
    assert len(faces) == 1, f"expected one face moment, got {faces}"
    assert 4.0 <= faces[0][0] <= 5.0, f"face moment at {faces[0][0]} s, on screen from 4 s"
    # The scene frames are still there alongside it.
    assert [t for t, i in _picture_times(doc) if i != "face"]
    assert not [p for p in temp_dir.rglob("*") if p.is_file()]
    _assert_nothing_written_under(write_log, temp_dir, tmp_path)


def test_a_video_without_faces_has_no_face_moments(tmp_path):
    """The negative control for the test above: a test pattern, no face."""
    clip = CORPUS / "silent_clip.mp4"
    if not clip.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    header, payload = Sidecar(temp_dir).request(
        op="convert", path=str(clip), profile=VIDEO_PROFILE)
    assert header["ok"] is True, header.get("error")
    doc = json.loads(payload)
    assert _picture_times(doc) and not _picture_times(doc, "face")


def test_the_floor_leaves_no_gap_longer_than_itself(tmp_path):
    """Scene frames plus the floor: whatever the scenes do, no stretch longer
    than `floor_seconds` goes without a frame, and floor frames are labelled."""
    clip = CORPUS / "silent_clip.mp4"
    if not clip.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    floor = 6.0
    profile = {**VIDEO_PROFILE, "video": {"floor_seconds": floor}}
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    header, payload = Sidecar(temp_dir).request(op="convert", path=str(clip), profile=profile)
    assert header["ok"] is True, header.get("error")
    frames = [(t, i) for t, i in _picture_times(json.loads(payload)) if i != "face"]
    times = [0.0] + sorted(t for t, _ in frames) + [25.0]
    assert max(b - a for a, b in zip(times, times[1:])) <= floor + 1e-6, times
    assert all(i in ("interval", "motion") or (i or "").startswith("scene:") for _, i in frames)


def test_frames_are_scaled_to_what_description_reads(tmp_path):
    """No frame larger than `frame_max_edge` on its long side."""
    clip = CORPUS / "face_clip.mp4"
    if not clip.exists():
        pytest.skip("no face_clip.mp4 - run tools/make_testdata.py (needs scikit-image)")
    profile = {**VIDEO_PROFILE, "video": {"floor_seconds": 2.0, "frame_max_edge": 256}}
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    header, payload = Sidecar(temp_dir).request(op="convert", path=str(clip), profile=profile)
    assert header["ok"] is True, header.get("error")
    scene = [p for p in json.loads(payload)["pictures"]
             if (p.get("source") or [{}])[0].get("identifier") != "face"]
    assert scene
    for p in scene:
        size = p["image"]["size"]
        assert max(size["width"], size["height"]) <= 256, size


#: tools/make_testdata.py CCTV_VAN_FROM / CCTV_VAN_TO: when the van is in view.
CCTV_VAN_FROM, CCTV_VAN_TO = 37.0, 41.0


def _ocr_texts(doc):
    """(start_time, text) of each on-screen text item (WP-V5)."""
    return [((t.get("source") or [{}])[0].get("start_time"), t["text"]) for t in doc["texts"]
            if (t.get("source") or [{}])[0].get("identifier") == "ocr"]


def test_a_van_crossing_a_fixed_camera_is_kept_and_its_plate_read(tmp_path):
    """WP-V5. cctv_clip.mp4 is 60 s of a fixed camera - a sign reading KULOKO
    DINER - with a yellow van, plate VAN 4471, crossing only from 37 s to 41 s.
    No scene frame and no 30-second floor frame lands on it: a motion frame
    does, at the van's peak, and frame OCR reads the plate there. With Kuloko's
    real defaults (30 s floor), not a test floor."""
    clip = CORPUS / "cctv_clip.mp4"
    if not clip.exists():
        pytest.skip("no cctv_clip.mp4 - run tools/make_testdata.py")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    write_log = tmp_path / "writes.log"
    profile = {**VIDEO_PROFILE, "video": {}}
    header, payload = Sidecar(temp_dir, write_log=write_log).request(
        op="convert", path=str(clip), profile=profile)
    assert header["ok"] is True, header.get("error")
    doc = json.loads(payload)

    motion = [t for t, i in _picture_times(doc) if i == "motion"]
    assert motion and all(CCTV_VAN_FROM <= t <= CCTV_VAN_TO for t in motion), \
        _picture_times(doc)
    read = _ocr_texts(doc)
    assert any("VAN 4471" in text and CCTV_VAN_FROM <= t <= CCTV_VAN_TO for t, text in read), read
    assert all("KULOKO DINER" in text for _t, text in read), read
    assert not [p for p in temp_dir.rglob("*") if p.is_file()]
    _assert_nothing_written_under(write_log, temp_dir, tmp_path)


def test_a_video_too_large_for_the_appliance_shrinks_its_frames_then_says_so(tmp_path):
    """v3: over max_document_bytes the frames go up small; if even that is
    too large, the conversion fails with the sizes - never a document the
    appliance would turn away."""
    clip = CORPUS / "cctv_clip.mp4"
    if not clip.exists():
        pytest.skip("no cctv_clip.mp4 - run tools/make_testdata.py")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    side = Sidecar(temp_dir)
    header, payload = side.request(op="convert", path=str(clip),
                                   profile={**VIDEO_PROFILE, "video": {}})
    assert header["ok"] is True, header.get("error")
    full = len(payload)
    # Just under the full size: the frames shrink and it fits.
    header, payload = side.request(op="convert", path=str(clip), profile={
        **VIDEO_PROFILE, "video": {"max_document_bytes": full - 1}})
    assert header["ok"] is True, header.get("error")
    assert len(payload) < full
    frames = [p for p in json.loads(payload)["pictures"]
              if (p.get("source") or [{}])[0].get("identifier") != "face"]
    assert frames and all(max(p["image"]["size"].values()) <= 640 for p in frames)
    # Nothing could fit: said, with the cap.
    header, _ = side.request(op="convert", path=str(clip), profile={
        **VIDEO_PROFILE, "video": {"max_document_bytes": 2048}})
    assert header["ok"] is False
    assert "this appliance accepts 2 KB" in header["error"], header


def test_frames_are_described_on_this_computer_when_it_can(tmp_path):
    """v3: with the vision piece (KPREP_VISION) and a GPU, every frame carries
    its caption from the profile's model, shrunk to the still's size, and the
    response says how it went. Skipped without them."""
    vision = os.environ.get("KPREP_VISION")
    clip = CORPUS / "cctv_clip.mp4"
    if not vision or not clip.exists():
        pytest.skip("set KPREP_VISION to a vision piece folder (ollama\\ + models\\)")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    header, payload = Sidecar(temp_dir, extra_env={"KULOKO_PREP_VISION": vision}).request(
        op="convert", path=str(clip), profile={**VIDEO_PROFILE, "video": {}})
    assert header["ok"] is True, header.get("error")
    captions = header["compute"].get("captions")
    if captions.get("skipped") == "no usable NVIDIA GPU":
        pytest.skip("no usable NVIDIA GPU")
    frames = [p for p in json.loads(payload)["pictures"]
              if (p.get("source") or [{}])[0].get("identifier") != "face"]
    model = VIDEO_PROFILE["video"].get("caption_model") or "qwen3-vl:4b-instruct"
    # Every frame sent was described; a frame that repeats one sent shortly
    # before (kuloko_video.REPEAT_MAX_CHANGE) takes that frame's caption.
    assert captions["described"] == captions["frames"], captions
    assert captions["frames"] + captions.get("repeats", 0) == len(frames), captions
    for p in frames:
        assert p["meta"]["description"]["created_by"] == model
        assert p["meta"]["description"]["text"].strip()
        assert max(p["image"]["size"].values()) <= 640
    assert captions["vram_mb"] and captions["vram_mb"] > 0, captions
    # The sign is in every frame: the model saw the picture.
    assert any("KULOKO" in p["meta"]["description"]["text"].upper() for p in frames)


def test_an_avi_converts_whatever_windows_calls_its_type(tmp_path):
    """An .avi is prepared here, not handed to the appliance. Docling names it
    video/x-msvideo and DocumentOrigin refuses a type missing from Python's
    mimetypes table - which on Windows comes from the registry, where other
    software may have made .avi "video/avi" (2026-11-09: every .avi went to
    the appliance with "'video/x-msvideo' is not a valid MIME type")."""
    import shutil

    clip = CORPUS / "cctv_clip.mp4"
    if not clip.exists() or not shutil.which("ffmpeg"):
        pytest.skip("needs cctv_clip.mp4 and ffmpeg")
    avi = tmp_path / "clip.avi"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(clip), "-c:v", "mpeg4", "-q:v", "4",
                    "-c:a", "pcm_s16le", str(avi)], check=True)
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    # The registry as found on the failing workstation, whatever this one says.
    reg = tmp_path / "reg"
    reg.mkdir()
    (reg / "sitecustomize.py").write_text(
        "import mimetypes\nmimetypes.init()\nmimetypes.add_type('video/avi', '.avi')\n",
        encoding="utf-8")
    header, payload = Sidecar(temp_dir, extra_env={"PYTHONPATH": str(reg)}).request(
        op="convert", path=str(avi), profile={**VIDEO_PROFILE, "video": {}})
    assert header["ok"] is True, header.get("error")
    doc = json.loads(payload)
    assert doc["origin"]["mimetype"] == "video/x-msvideo"
    assert doc["pictures"], "no frames"


def _make(kind: str, tmp_path: Path) -> tuple[Path, dict] | None:
    """A small real file of ``kind``, and the profile that converts it."""
    import shutil

    if kind in (".m4a", ".flac", ".ogg", ".mkv") and not shutil.which("ffmpeg"):
        return None
    out = tmp_path / f"sample{kind}"
    if kind in (".m4a", ".flac", ".ogg"):
        src = CORPUS / "canary_clip.wav"
        if not src.exists():
            return None
        codec = {".m4a": ["-c:a", "aac"], ".flac": ["-c:a", "flac"], ".ogg": ["-c:a", "libvorbis"]}[kind]
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), *codec, str(out)], check=True)
        return out, ASR_PROFILE
    if kind == ".mkv":
        src = CORPUS / "cctv_clip.mp4"
        if not src.exists():
            return None
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-c", "copy", str(out)], check=True)
        return out, {**VIDEO_PROFILE, "video": {}}
    raise AssertionError(kind)


# .rtf needs LibreOffice, which the runtime does not ship (it goes to the
# appliance either way); test_mime_types covers its type, and Linux's.
@pytest.mark.parametrize("kind", [".m4a", ".flac", ".ogg", ".mkv"])
def test_a_file_whose_type_python_does_not_list_still_converts(kind, tmp_path):
    """Docling writes MIME types its own DocumentOrigin check refuses when
    Python's mimetypes table lacks them: audio/m4a and audio/flac everywhere;
    video/x-matroska and audio/ogg on Linux. Each such file failed after all
    its work was done (extraction_profile.accept_doclings_own_mime_types)."""
    made = _make(kind, tmp_path)
    if made is None:
        pytest.skip("needs ffmpeg and the corpus clips")
    path, profile = made
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    header, payload = Sidecar(temp_dir).request(op="convert", path=str(path), profile=profile)
    assert header["ok"] is True, header.get("error")
    text = payload.decode("utf-8", "replace").lower()
    if kind in (".m4a", ".flac", ".ogg"):
        assert "canary" in text, "the spoken canary is missing from the transcript"
    else:
        assert json.loads(payload)["pictures"], "no frames"


def test_a_video_reports_its_steps_in_order(tmp_path):
    """While a video converts, the progress frames name its step
    (kuloko_video.PHASES), in order, so the row reads "Reading on-screen
    text..." rather than a minute of "Transcribing". Names and counts only:
    a frame carries nothing else."""
    import kuloko_video

    clip = CORPUS / "cctv_clip.mp4"
    if not clip.exists():
        pytest.skip("no cctv_clip.mp4 - run tools/make_testdata.py")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    sidecar = Sidecar(temp_dir)
    line = json.dumps({"id": "steps", "op": "convert", "path": str(clip),
                       "profile": {**VIDEO_PROFILE, "video": {}}}).encode("utf-8") + b"\n"
    sidecar.proc.stdin.write(line)
    sidecar.proc.stdin.flush()
    frames = []
    while True:
        header, _payload = sidecar.read()
        if not header.get("progress"):
            break
        frames.append(header)
    assert header["ok"] is True, header.get("error")

    assert frames, "a 60 s video must report progress"
    assert all(set(f) <= {"id", "progress", "done", "total", "stage"} for f in frames), frames
    steps = [f["stage"] for f in frames]
    assert set(steps) <= set(kuloko_video.PHASES), steps
    order = [kuloko_video.PHASES.index(s) for s in steps]
    assert order == sorted(order), steps
    assert steps[0] == "transcribing" and len(set(steps)) > 1, steps
    assert frames[-1]["total"] == 60, frames[-1]


def test_without_motion_frames_the_van_is_missed(tmp_path):
    """The control for the test above: the same clip with motion switched off
    (no change can cover the whole picture) keeps no frame while the van is in
    view. The gap the motion frame closes is real."""
    clip = CORPUS / "cctv_clip.mp4"
    if not clip.exists():
        pytest.skip("no cctv_clip.mp4 - run tools/make_testdata.py")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    profile = {**VIDEO_PROFILE, "video": {"motion_min_area": 1.0}}
    header, payload = Sidecar(temp_dir).request(op="convert", path=str(clip), profile=profile)
    assert header["ok"] is True, header.get("error")
    doc = json.loads(payload)
    frames = _picture_times(doc)
    assert frames, "positive control: the clip still yields its frames"
    assert not [t for t, _i in frames if CCTV_VAN_FROM <= t <= CCTV_VAN_TO], frames
    assert not [text for _t, text in _ocr_texts(doc) if "VAN" in text]


def test_pictures_are_jpeg(tmp_path):
    """Frames and face crops are embedded as JPEG (WP-V5), and decode."""
    import base64
    import io

    from PIL import Image

    clip = CORPUS / "face_clip.mp4"
    if not clip.exists():
        pytest.skip("no face_clip.mp4 - run tools/make_testdata.py (needs scikit-image)")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    header, payload = Sidecar(temp_dir).request(op="convert", path=str(clip), profile=VIDEO_PROFILE)
    assert header["ok"] is True, header.get("error")
    pictures = json.loads(payload)["pictures"]
    assert any((p["source"][0].get("identifier") == "face") for p in pictures)
    for p in pictures:
        assert p["image"]["mimetype"] == "image/jpeg"
        head, data = p["image"]["uri"].split(",", 1)
        assert head == "data:image/jpeg;base64"
        assert Image.open(io.BytesIO(base64.b64decode(data))).format == "JPEG"


def test_without_the_ocr_models_video_is_refused_not_the_profile(monkeypatch, tmp_path):
    """Frame OCR on, and no usable RapidOCR models: video cannot run here.
    WP-V5: that refuses VIDEO (per file, and in the probe), never the whole
    profile - documents are still prepared, videos go up as they are."""
    import extraction_profile as ep
    import kuloko_video

    monkeypatch.setenv("KULOKO_PREP_DOCLING_ARTIFACTS", str(tmp_path))
    monkeypatch.setattr(kuloko_video, "_OCR_READERS", {})
    ep.check(VIDEO_PROFILE, deep=False)          # the profile stands
    assert "frame OCR" in kuloko_video.unavailable_reason(VIDEO_PROFILE["video"]).reason
    (tmp_path / "RapidOcr").mkdir()              # the folder, but not the models
    with pytest.raises(kuloko_video.VideoRefused) as refused:
        kuloko_video.check(VIDEO_PROFILE["video"])
    assert "frame OCR" in refused.value.reason
    # Frame OCR switched off by the appliance: the models are not needed.
    kuloko_video.check({**VIDEO_PROFILE["video"], "frame_ocr": False})


@pytest.mark.parametrize("video, why", [
    ({"frame_rate": 5}, "unknown video settings"),
    ({"face_detector": "insightface"}, "face detector"),
    ({"engine": "docling-serve"}, "video engine"),
    ({"version": 1}, "video engine"),
    ({"floor_seconds": 0}, "floor_seconds"),
    ({"motion_min_area": 0}, "motion"),
    ({"motion_pixel_delta": 300}, "motion"),
    ({"frame_ocr": "yes"}, "frame OCR"),
    ({"image_jpeg_quality": 10}, "image quality"),
    ({"version": 2}, "video engine"),
    ({"caption_num_ctx": 0}, "caption_num_ctx"),
    ({"max_document_bytes": True}, "max_document_bytes"),
    ({"caption_model": "qwen3-vl:4b-instruct:cloud"}, "caption settings"),
    ({"caption_prompt": " "}, "caption settings"),
])
def test_video_settings_this_build_cannot_run_exactly_refuse_video_not_the_profile(video, why):
    import extraction_profile as ep
    import kuloko_video

    ep.check({**PROFILE, "video": video}, deep=False)   # documents unaffected
    refused = kuloko_video.unavailable_reason(video)
    assert refused is not None and why in refused.reason
    assert refused.message


def test_without_the_face_detector_video_is_refused_not_the_profile(monkeypatch, tmp_path):
    """No pinned YuNet file, or the wrong one: no video is prepared here
    without its faces looked for - and documents still are."""
    import extraction_profile as ep
    import kuloko_video

    monkeypatch.setenv("KULOKO_PREP_MODELS", str(tmp_path))
    # A profile without audio transcription, which would need Whisper from
    # the same (here empty) models folder.
    ep.check({**PROFILE, "video": {}}, deep=False)
    assert "detector" in kuloko_video.unavailable_reason(VIDEO_PROFILE["video"]).reason
    (tmp_path / "opencv").mkdir()
    (tmp_path / "opencv" / "face_detection_yunet_2023mar.onnx").write_bytes(b"not the model")
    with pytest.raises(kuloko_video.VideoRefused) as refused:
        kuloko_video.check(VIDEO_PROFILE["video"])
    assert "checksum" in refused.value.reason


def test_without_the_memory_pipeline_video_is_refused_not_the_profile(monkeypatch):
    """Where the memory-only copy cannot be installed (another Docling
    version) the stock pipeline would spill: no video here, documents fine."""
    import extraction_profile as ep
    import kuloko_video
    import memory_video

    monkeypatch.setattr(memory_video, "install", lambda: False)
    monkeypatch.setattr(memory_video, "available", lambda: False)
    ep.check(VIDEO_PROFILE, deep=False)
    assert "memory-only" in kuloko_video.unavailable_reason(VIDEO_PROFILE["video"]).reason
    with pytest.raises(kuloko_video.VideoRefused) as refused:
        kuloko_video.check(VIDEO_PROFILE["video"])
    assert "memory-only VideoPipeline" in refused.value.reason


def test_a_computer_that_cannot_run_video_still_takes_the_profile(tmp_path):
    """End to end through the sidecar (WP-V5): the probe accepts the profile,
    reports VIDEO refused with the reason, and a video convert is a per-file
    refusal - the source goes up alone - while the worker survives."""
    clip = CORPUS / "silent_clip.mp4"
    if not clip.exists():
        pytest.skip(_NO_VIDEO_FIXTURE)
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    no_models = tmp_path / "no-models"
    no_models.mkdir()
    s = Sidecar(temp_dir, extra_env={"KULOKO_PREP_MODELS": str(no_models)})
    profile = {**PROFILE, "video": {}}   # no audio transcription: no Whisper needed
    header, _ = s.request(op="probe", profile=profile)
    assert header["ok"] is True
    assert header["profile_refusal"] is None
    assert "VIDEO" in header["formats_refused"] and "VIDEO" not in header["formats_supported"]
    assert "detector" in header["video_refusal"]["reason"]
    header, _ = s.request(op="convert", path=str(clip), profile=profile)
    assert header["ok"] is False
    header, _ = s.request(op="probe", profile=profile)
    assert header["ok"] is True, "the worker must survive"


def test_video_off_in_the_profile_leaves_video_to_the_appliance(sidecar, tmp_path):
    """A profile without video does not decode video: the file is a parse
    failure, the source goes up alone, and the appliance decides. The worker
    survives (Phase 2 pools these processes)."""
    fake = tmp_path / "clip.mov"
    fake.write_bytes(b"\x00\x00\x00\x14ftypqt  ")
    header, _ = sidecar.request(op="convert", path=str(fake), profile=PROFILE)
    assert header["ok"] is False
    header, _ = sidecar.request(op="probe", profile=PROFILE)
    assert header["ok"] is True, "the worker must survive"


def test_probe_reports_what_this_build_decodes_and_what_it_refuses(sidecar):
    import kuloko_video
    import memory_video

    header, _ = sidecar.request(op="probe", profile=PROFILE)
    assert "PDF" in header["formats_supported"]
    assert "IMAGE" in header["formats_supported"]
    # No video profile published: video is not decoded here at all.
    assert "VIDEO" not in header["formats_supported"]

    header, _ = sidecar.request(op="probe", profile=VIDEO_PROFILE)
    # Video only where Kuloko's video profile can run.
    if kuloko_video.available():
        assert "VIDEO" in header["formats_supported"]
        assert "VIDEO" not in header["formats_refused"]
    else:
        assert "VIDEO" not in header["formats_supported"]
    if not memory_video.available():
        assert "VIDEO" in header["formats_refused"]


# ==========================================================================
# Transcription deployment
# ==========================================================================
#
# All three of these exist because of one real failure. The mock published
# `asr_enabled: True`, the spike venv had no Whisper installed, `check()`
# looked only for ffmpeg and passed, the handshake said "ok", Process stayed
# enabled — and then every MP3 raised ImportError inside the converter, became
# a parse failure, and fell back. The user saw "Ingested", the document was
# safe, and the bypass had silently never run. Fallback is never failure, but
# a bypass that is not installed is not a fallback, it is a broken install
# wearing a fallback's clothes.

ASR_PROFILE = {**PROFILE, **ASR_PROFILE_FIELDS}


def test_a_missing_transcription_backend_refuses_the_profile(monkeypatch):
    """Loud at handshake beats silent per file."""
    import extraction_profile as ep

    monkeypatch.setitem(sys.modules, "whisper", None)  # import whisper -> ImportError
    with pytest.raises(ep.ProfileRefused) as refused:
        ep.check(ASR_PROFILE)
    assert "backend is not installed" in refused.value.reason
    assert refused.value.message, "the user needs a sentence, not a stack trace"


def test_an_unseeded_checkpoint_refuses_rather_than_downloading(monkeypatch, tmp_path):
    """Constraint 4.

    `whisper.load_model` has no `local_files_only` on the non-distil path: a
    missing checkpoint is DOWNLOADED, from openaipublic.azureedge.net, which
    HF_HUB_OFFLINE does not cover. Asserting the file exists first is the only
    thing standing between an unseeded install and an outbound connection.
    """
    import extraction_profile as ep

    monkeypatch.setenv(ep.MODELS_ENV_VAR, str(tmp_path))  # exists, but empty
    with pytest.raises(ep.ProfileRefused) as refused:
        ep.check(ASR_PROFILE)
    assert "not pre-seeded" in refused.value.reason


def test_transcription_off_does_not_require_any_of_it(monkeypatch):
    """A profile without transcription must not be refused for missing a
    transcription dependency — that would disable Process for every customer
    who does not use it."""
    import extraction_profile as ep

    monkeypatch.delenv(ep.MODELS_ENV_VAR, raising=False)
    monkeypatch.setitem(sys.modules, "whisper", None)
    ep.check({**PROFILE, "asr_enabled": False})


def test_audio_leaves_no_temp_file_behind(tmp_path):
    """The tripwire ADR-004 names.

    `AsrPipeline` writes a NamedTemporaryFile ONLY when handed a BytesIO;
    given a Path it transcribes in place. The sidecar passes a Path, which is
    the entire reason audio is accepted and video is not. If a future refactor
    starts handing Docling streams instead of paths — which is exactly what
    container ingestion needs — audio begins spilling decoded speech to disk.
    This test is what notices.
    """
    clip = CORPUS / "canary_clip.wav"
    if not clip.exists():
        pytest.skip("no audio fixture in the corpus — run tools/make_testdata.py")
    temp_dir = tmp_path / "t"
    temp_dir.mkdir()
    write_log = tmp_path / "writes.log"
    s = Sidecar(temp_dir, write_log=write_log)
    header, payload = s.request(op="convert", path=str(clip), profile=ASR_PROFILE)
    assert header["ok"] is True, header.get("error")

    # Transcription genuinely ran. Without this the test would also pass if
    # audio silently produced an empty document, which is the failure this
    # whole section exists because of.
    transcript = payload.decode("utf-8").lower()
    assert "canary" in transcript, "the spoken canary is missing from the transcript"

    # And nothing reached the private temp directory. `TEMP`, `TMP` and
    # `TMPDIR` all point here, so a NamedTemporaryFile anywhere in the stack
    # lands in this tree.
    leftovers = [p for p in temp_dir.rglob("*") if p.is_file()]
    assert not leftovers, f"transcription left files behind: {leftovers}"

    # Nor was anything written there and deleted again — the leftover check
    # above cannot see that, and it is the actual hazard: Docling 2.127 read a
    # STRING path into a BytesIO, and AsrPipeline spooled the BytesIO to a
    # NamedTemporaryFile for the whole transcription (WP-PV1 found it; the
    # sidecar now passes a Path).
    _assert_nothing_written_under(write_log, temp_dir)


def _written_paths(write_log: Path) -> list[str]:
    if not write_log.exists():
        return []
    return [line for line in write_log.read_text(encoding="utf-8").splitlines() if line]


#: Writes that carry no document content, by what makes them, and nothing
#: else. Anything not matched here fails the assertion.
_BENIGN_WRITES = (
    # Python's tempfile.gettempdir() proves the directory is writable by
    # writing b"blat" to an 8-character random name and deleting it.
    re.compile(r"^[a-z0-9_]{8}$"),
    # filelock's hard-link capability probe: an EMPTY file, touched, linked
    # and removed inside its own TemporaryDirectory.
    re.compile(r"^probe-(source|link)$"),
)


def _assert_nothing_written_under(write_log: Path, *roots: Path) -> None:
    """No CONTENT file under any of `roots` was opened for writing, even
    briefly. Infrastructure probes that write no document bytes
    (`_BENIGN_WRITES`) and opens of a root directory itself are allowed."""
    resolved = [r.resolve() for r in roots]
    hits = []
    for written in _written_paths(write_log):
        path = Path(written).resolve()
        if path in resolved:
            continue
        if not any(str(path).lower().startswith(str(r).lower()) for r in resolved):
            continue
        if any(p.match(path.name) for p in _BENIGN_WRITES):
            continue
        hits.append(written)
    assert not hits, f"the sidecar wrote (and may have deleted) content files: {hits}"


# ==========================================================================
# Containers
# ==========================================================================
#
# A container is a file the user selects that is really many documents. The
# contract used to refuse them outright (§6.3) for a reason that has not
# changed: every document inside needs its OWN classification decision, and
# filing a whole archive at one classification is the judgement this product
# must never make. So expanding is not ingesting — it produces rows a human
# still classifies one by one.

def _zip_at(path, entries: dict[str, bytes]) -> Path:
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return path


def test_a_member_extracts_byte_identically_to_the_same_file_loose(sidecar, tmp_path):
    """THE container test.

    The appliance verifies a client's extraction by re-deriving it and
    comparing. If a document parsed from inside a zip differed in any byte
    from the same document selected directly, the parity check would be
    comparing two different things while believing it compared one — and the
    bypass would fail for exactly the files that came from archives.
    """
    content = (
        b"# KULOKOCANARY\n\nA heading, a body, and a table.\n\n"
        b"| a | b |\n|---|---|\n| 1 | 2 |\n"
    )
    loose = tmp_path / "report.md"
    loose.write_bytes(content)  # binary, so no newline translation skews the bytes
    archive = _zip_at(tmp_path / "evidence.zip", {"report.md": content})

    _, direct = sidecar.request(op="convert", path=str(loose), profile=PROFILE)
    _, member = sidecar.request(
        op="convert-member", path=str(archive), entry="report.md", profile=PROFILE
    )
    assert direct == member, "a zipped document must extract identically to a loose one"


def test_expand_lists_members_without_decoding_them(sidecar, tmp_path):
    archive = _zip_at(
        tmp_path / "c.zip",
        {
            "notes.txt": b"KULOKOCANARY note",
            "sub/report.md": b"# KULOKOCANARY",
            "empty/": b"",
        },
    )
    header, payload = sidecar.request(op="expand", path=str(archive))
    assert header["ok"] is True
    members = json.loads(payload)["members"]
    assert header["member_count"] == len(members) == 2, "directories are not members"
    assert {m["name"] for m in members} == {"notes.txt", "report.md"}


def test_a_member_name_cannot_carry_a_path(sidecar, tmp_path):
    """Nothing here writes, so a traversal sequence is inert by construction.

    It is sanitised anyway, because the name travels to the appliance as a
    filename claim and to the UI as a row label, and a name like
    "../../Windows/System32/warrant.pdf" is a lie in both places. The raw name
    is kept alongside it — the appliance should record what the container
    actually said.
    """
    archive = _zip_at(tmp_path / "c.zip", {"../../escape.txt": b"KULOKOCANARY"})
    _, payload = sidecar.request(op="expand", path=str(archive))
    member = json.loads(payload)["members"][0]
    assert member["name"] == "escape.txt"
    assert member["raw_name"] == "../../escape.txt"


def test_audio_inside_a_container_is_refused_not_spilled(sidecar, tmp_path):
    """The BytesIO hazard ADR-004 warned about, arriving exactly as predicted.

    Docling's AsrPipeline writes a NamedTemporaryFile when handed a BytesIO
    and writes nothing when handed a Path. A container member has no path. So
    audio that is perfectly safe selected directly would spill decoded speech
    to disk if it arrived inside a zip.
    """
    archive = _zip_at(tmp_path / "c.zip", {"interview.mp3": b"not really audio"})

    _, payload = sidecar.request(op="expand", path=str(archive))
    member = json.loads(payload)["members"][0]
    assert member["blocked"], "an audio member must be flagged before anyone tries it"

    # And refused again at the point of use, because a check that lives only
    # in the caller is a check that does not exist.
    header, _ = sidecar.request(
        op="convert-member", path=str(archive), entry="interview.mp3",
        profile={**PROFILE, **ASR_PROFILE_FIELDS},
    )
    assert header["ok"] is False
    assert header["error_kind"] == "input_refused"


def test_a_nested_container_is_not_recursed(sidecar, tmp_path):
    """Not a technical limit — the classification argument, one layer down.

    A nested archive multiplies the set of documents a single user gesture
    commits to, and there is no depth at which that stops being true.
    """
    inner = _zip_at(tmp_path / "inner.zip", {"a.txt": b"KULOKOCANARY"})
    archive = _zip_at(tmp_path / "outer.zip", {"inner.zip": inner.read_bytes()})
    _, payload = sidecar.request(op="expand", path=str(archive))
    member = json.loads(payload)["members"][0]
    assert "another container" in (member["blocked"] or "")


def test_a_zip_bomb_is_refused_rather_than_expanded(sidecar, tmp_path):
    """One selected file decides how much work the client does, which makes a
    container attacker-controlled input in a way a document is not."""
    archive = tmp_path / "bomb.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("bomb", b"\0" * (64 * 1024 * 1024))
    header, _ = sidecar.request(op="expand", path=str(archive))
    assert header["ok"] is False
    assert "hostile" in (header.get("error") or "") or "expands to far more" in (
        header.get("user_message") or ""
    )


def test_an_encrypted_archive_is_refused_with_something_to_do(sidecar, tmp_path):
    """Prompting for a password would have the app holding a secret it has
    nowhere to put."""
    archive = tmp_path / "locked.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("a.txt", b"KULOKOCANARY")
    # Flip the encrypted bit rather than shipping a real encrypted archive:
    # `zipfile` cannot write one, and the refusal is on the flag anyway.
    #
    # Both headers, because `infolist()` reads `flag_bits` from the CENTRAL
    # DIRECTORY, not from the local file header. Patching only the local one
    # produces an archive that still reads as unencrypted — which is how this
    # test first passed while asserting nothing.
    data = bytearray(archive.read_bytes())
    data[6] |= 0x01  # local file header: PK\x03\x04, flags at offset 6
    central = data.find(b"PK\x01\x02")
    assert central != -1, "no central directory in the fixture"
    data[central + 8] |= 0x01  # central directory header: flags at offset 8
    archive.write_bytes(bytes(data))
    header, _ = sidecar.request(op="expand", path=str(archive))
    assert header["ok"] is False
    assert "password" in (header.get("user_message") or "").lower()


def test_a_damaged_container_fails_only_that_container(sidecar, tmp_path):
    bad = tmp_path / "torn.zip"
    bad.write_bytes(b"PK\x03\x04" + os.urandom(256))
    header, _ = sidecar.request(op="expand", path=str(bad))
    assert header["ok"] is False
    # The worker survives, because Phase 2 pools these and one bad archive
    # must not stall a batch.
    header, _ = sidecar.request(op="probe", profile=PROFILE)
    assert header["ok"] is True


def test_expanding_a_container_writes_nothing_to_disk(tmp_path):
    """Constraint 5, for the path that most obviously threatens it.

    There is no extract-to-temp step and there must never be one: a 2 GB
    mailbox exploded to a temp directory is precisely the spill the whole
    product exists to avoid. Members are read one at a time and dropped.
    """
    archive = _zip_at(
        tmp_path / "c.zip",
        {"a.txt": b"KULOKOCANARY one", "b.md": b"# KULOKOCANARY two"},
    )
    temp_dir = tmp_path / "prep-temp"
    temp_dir.mkdir()
    cwd = tmp_path / "cwd"
    cwd.mkdir()

    driver = Sidecar(temp_dir, cwd=cwd)
    try:
        _, payload = driver.request(op="expand", path=str(archive))
        for member in json.loads(payload)["members"]:
            header, body = driver.request(
                op="convert-member", path=str(archive),
                entry=member["entry"], profile=PROFILE,
            )
            assert header["ok"] is True, header.get("error")
            assert CANARY.decode() in body.decode("utf-8")
    finally:
        driver.close()

    assert not _find_canary(temp_dir), "a member's content reached the temp directory"
    assert not _find_canary(cwd), "a member's content reached the working directory"


# --- Outlook mailboxes ----------------------------------------------------
#
# Skipped without a fixture, because a PST cannot be synthesised from the
# standard library. `tools/make_testdata.py` builds one through Outlook COM;
# see the note there about why that can fail.

MAILBOX = CORPUS / "mailbox_real.pst"
_NO_MAILBOX = "no PST fixture — run tools/make_testdata.py with Outlook closed"


@pytest.mark.skipif(not MAILBOX.exists(), reason=_NO_MAILBOX)
def test_a_mailbox_expands_to_one_member_per_message(sidecar):
    _, payload = sidecar.request(op="expand", path=str(MAILBOX))
    members = json.loads(payload)["members"]
    assert members, "the mailbox produced no members"
    assert any(m["name"].endswith(".eml") for m in members)
    # Folder provenance is carried, not flattened: "Inbox" and "Deleted Items"
    # are not the same finding to an investigator.
    assert any("/" in m["raw_name"] for m in members)


@pytest.mark.skipif(not MAILBOX.exists(), reason=_NO_MAILBOX)
def test_an_attachment_is_its_own_member(sidecar):
    """An attachment is a document in its own right and may warrant a
    different classification from the mail that carried it. Filing a warrant
    PDF at the classification of its covering email is the §6.3 judgement, one
    level down."""
    _, payload = sidecar.request(op="expand", path=str(MAILBOX))
    members = json.loads(payload)["members"]
    attachments = [m for m in members if m["entry"].startswith("att:")]
    assert attachments, "the fixture's attachment did not become its own member"
    assert " :: " in attachments[0]["raw_name"], "attachment provenance is missing"


@pytest.mark.skipif(not MAILBOX.exists(), reason=_NO_MAILBOX)
def test_a_message_parses_through_doclings_email_backend(sidecar):
    _, payload = sidecar.request(op="expand", path=str(MAILBOX))
    message = next(
        m for m in json.loads(payload)["members"] if m["entry"].startswith("msg:")
    )
    header, body = sidecar.request(
        op="convert-member", path=str(MAILBOX),
        entry=message["entry"], profile=PROFILE,
    )
    assert header["ok"] is True, header.get("error")
    assert CANARY.decode() in body.decode("utf-8")


# --- partial failure ------------------------------------------------------
#
# From a real 38 MB mailbox: 2,556 messages, every subject and body readable,
# and 1,443 of them (56%) failing on attachment enumeration because libpff
# could not resolve their local descriptors. The first version of this reader
# aborted the whole expansion on the first one, losing 2,556 readable messages
# to a problem with attachments.

def test_one_unreadable_item_does_not_lose_the_container():
    """A per-item failure must not kill the batch.

    The same rule the sidecar's main loop follows for a failed parse, applied
    one level down. A mailbox is not a clean data structure and libpff fails
    on nodes other readers handle; losing the other 2,555 messages to that is
    not an acceptable answer.
    """
    import containers

    class Hostile:
        """A folder whose third message cannot be read at all."""

        def get_number_of_sub_folders(self): return 0
        def get_number_of_sub_messages(self): return 4

        def get_sub_message(self, i):
            if i == 2:
                raise OSError("libpff_item_get_sub_item: unable to retrieve item")
            return _FakeMessage(identifier=i, attachments_fail=False)

    reader = containers.PstReader.__new__(containers.PstReader)
    # Through the real initialiser, so a field added to the reader cannot
    # silently bypass these tests.
    reader._reset_state()
    reader._pff = _FakeFile(Hostile())

    members = list(reader.members())
    assert len(members) == 3, "the readable messages must survive the broken one"
    assert reader.unreadable_messages == 1
    assert any("could not be read at all" in w for w in reader.warnings())


def test_an_unreadable_attachment_list_is_reported_not_swallowed():
    """The failure that actually happened, and the one that matters most.

    The message reads fine and is ingested. What cannot be read is its
    ATTACHMENT LIST — so any attachments are silently absent from the member
    list. A user shown a complete-looking list would conclude the message
    carried none.

    That is a false negative in evidence, which is worse than a visible
    failure: a failure is something you know about.
    """
    import containers

    class Folder:
        def get_number_of_sub_folders(self): return 0
        def get_number_of_sub_messages(self): return 2
        def get_sub_message(self, i):
            return _FakeMessage(identifier=i, attachments_fail=True)

    reader = containers.PstReader.__new__(containers.PstReader)
    # Through the real initialiser, so a field added to the reader cannot
    # silently bypass these tests.
    reader._reset_state()
    reader._pff = _FakeFile(Folder())

    members = list(reader.members())
    assert len(members) == 2, "the messages themselves are fine and must be listed"
    for m in members:
        assert m.note, "a message whose attachments could not be read must say so"
        assert "attachments" in m.note.lower()
        assert m.blocked is None, "the message itself is sendable"

    warnings = reader.warnings()
    assert warnings, "an incomplete listing must warn"
    assert "2 messages" in warnings[0]


def test_diagnostics_are_deduplicated_and_capped():
    """1,443 copies of one libpff message tell you nothing 1 copy does not,
    and the count is tracked separately anyway."""
    import containers

    diagnostics: list[str] = []
    for _ in range(5000):
        containers._log_unreadable(diagnostics, "attachments: the same failure")
    assert diagnostics == ["attachments: the same failure"]

    for i in range(5000):
        containers._log_unreadable(diagnostics, f"distinct failure {i}")
    assert len(diagnostics) <= containers.MAX_DIAGNOSTICS


class _FakeFile:
    def __init__(self, root): self._root = root
    def get_root_folder(self): return self._root
    def close(self): pass


class _FakeMessage:
    def __init__(self, identifier, attachments_fail):
        self._id = identifier
        self._fail = attachments_fail

    def get_identifier(self): return self._id
    def get_subject(self): return f"KULOKOCANARY subject {self._id}"
    def get_plain_text_body(self): return b"KULOKOCANARY body"

    def get_number_of_attachments(self):
        if self._fail:
            raise OSError(
                "pypff_message_get_number_of_attachments: unable to retrieve "
                "number of attachments. libpff_local_descriptors_node_get_entry_data: "
                "invalid local descriptors node."
            )
        return 0


# ==========================================================================
# Progress frames
# ==========================================================================
#
# A protocol addition, hence SIDECAR_PROTOCOL_VERSION 2. Expanding a large
# mailbox is minutes of apparent hang otherwise, and a user who believes the
# app has frozen kills it — which on a batch of evidence is a worse outcome
# than the wait.

def test_progress_frames_do_not_corrupt_the_response(sidecar, tmp_path):
    """The risk a mid-stream frame introduces.

    Progress frames are extra header lines arriving BEFORE the response on the
    same pipe. If the parent mistook one for the response, or lost its place
    in the stream, every expansion would return garbage — and the framing is
    the one thing in this protocol that has to be exactly right, because a
    misframed payload is indistinguishable from a corrupt document.
    """
    entries = {f"doc{i}.txt": b"KULOKOCANARY " + str(i).encode() for i in range(60)}
    archive = _zip_at(tmp_path / "many.zip", entries)

    frames, header, payload = _expand_collecting_progress(sidecar, archive)

    assert header["ok"] is True
    members = json.loads(payload)["members"]
    assert len(members) == 60, "the response survived the progress frames intact"
    assert frames, "60 members at PROGRESS_EVERY=25 must produce frames"


def test_progress_reports_a_real_total_when_one_is_knowable(sidecar, tmp_path):
    """A zip's central directory is already parsed, so the total is free."""
    archive = _zip_at(
        tmp_path / "c.zip",
        {f"d{i}.txt": b"KULOKOCANARY" for i in range(30)},
    )
    frames, _, _ = _expand_collecting_progress(sidecar, archive)
    assert frames
    assert all(f["total"] == 30 for f in frames), frames
    assert frames[-1]["done"] == 30


def test_progress_carries_counts_and_nothing_else(sidecar, tmp_path):
    """Progress crosses the same boundary a response does and is forwarded to
    the frontend AND the log, so it is held to the same rule as stderr: no
    subject, no filename, no folder name, no content."""
    archive = _zip_at(
        tmp_path / "c.zip",
        {f"KULOKOCANARY-secret-{i}.txt": b"KULOKOCANARY body" for i in range(30)},
    )
    frames, _, _ = _expand_collecting_progress(sidecar, archive)
    assert frames
    for frame in frames:
        rendered = json.dumps(frame)
        assert CANARY.decode() not in rendered, f"a progress frame leaked content: {frame}"
        assert set(frame) <= {"id", "progress", "done", "total", "stage"}, frame


def test_the_protocol_version_reflects_the_addition(sidecar):
    """An older parent would mistake the first progress frame for the response,
    so this is a breaking change and has to announce itself."""
    header, _ = sidecar.request(op="probe", profile=PROFILE)
    assert header["protocol_version"] >= 2


def _expand_collecting_progress(driver, archive):
    """Drive `expand`, separating progress frames from the response.

    Mirrors what `Sidecar::request_reporting` does in Rust: read header lines,
    dispatch the ones marked `progress`, keep reading until a real response.
    """
    driver.proc.stdin.write(
        json.dumps({"id": "x", "op": "expand", "path": str(archive)}).encode() + b"\n"
    )
    driver.proc.stdin.flush()

    frames = []
    while True:
        header, payload = driver.read()
        if header.get("progress"):
            frames.append(header)
            continue
        return frames, header, payload


# --- attachment naming ----------------------------------------------------
#
# `pypff.attachment` exposes no name getter at all. An earlier version tried
# `get_name`, `get_long_filename` and `get_filename`, caught the AttributeError
# from each, and fell back to "attachment-0" with no extension — so the
# appliance refused every attachment in a real mailbox for having no type, and
# 124 KB invoice PDFs were reported as an unsupported file type and dropped.

class _FakeEntry:
    def __init__(self, tag, value):
        self._tag, self._value = tag, value

    def get_entry_type(self): return self._tag
    def get_data_as_string(self): return self._value


class _FakeRecordSet:
    def __init__(self, entries): self._entries = entries
    def get_number_of_entries(self): return len(self._entries)
    def get_entry(self, i): return self._entries[i]


class _FakeAttachment:
    """Shaped like pypff's: record sets and NO name getter."""

    def __init__(self, entries): self._sets = [_FakeRecordSet(entries)]
    def get_number_of_record_sets(self): return len(self._sets)
    def get_record_set(self, i): return self._sets[i]
    def get_size(self): return 1234


def test_an_attachment_is_named_from_its_mapi_properties():
    import containers

    attachment = _FakeAttachment([
        _FakeEntry(0x3704, "INVOIC~1.PDF"),          # 8.3 name
        _FakeEntry(containers._ATTACH_LONG_FILENAME, "invoice-G157910632.pdf"),
    ])
    assert containers._attachment_name(attachment, 0) == "invoice-G157910632.pdf"


def test_the_short_filename_is_used_when_there_is_no_long_one():
    import containers

    attachment = _FakeAttachment([_FakeEntry(containers._ATTACH_FILENAME, "SCAN01.PDF")])
    assert containers._attachment_name(attachment, 0) == "SCAN01.PDF"


def test_a_nameless_attachment_keeps_its_extension():
    """The extension is what `accepted_types` is matched against, so losing it
    does not merely produce an ugly label — it gets the document refused."""
    import containers

    attachment = _FakeAttachment([_FakeEntry(containers._ATTACH_EXTENSION, ".pdf")])
    assert containers._attachment_name(attachment, 3) == "attachment-3.pdf"

    bare = _FakeAttachment([_FakeEntry(containers._ATTACH_EXTENSION, "pdf")])
    assert containers._attachment_name(bare, 1) == "attachment-1.pdf", "a missing dot is added"


def test_an_attachment_with_nothing_at_all_still_gets_a_name():
    import containers

    assert containers._attachment_name(_FakeAttachment([]), 2) == "attachment-2"


def test_a_locked_mailbox_is_not_reported_as_damaged(monkeypatch, tmp_path):
    """Outlook holds byte-range locks on an open PST.

    "It may be damaged" sent the user to check their evidence for corruption
    when the fix was to close Outlook. A diagnosis that points at the wrong
    problem is worse than none.
    """
    import containers

    class LockedFile:
        def open(self, _path):
            raise OSError(
                "pypff_file_open: unable to open file. The process cannot "
                "access the file because another process has locked a portion "
                "of the file."
            )

    fake_pypff = type("M", (), {"file": staticmethod(lambda: LockedFile())})
    monkeypatch.setitem(sys.modules, "pypff", fake_pypff)

    mailbox = tmp_path / "m.pst"
    mailbox.write_bytes(b"!BDN")
    with pytest.raises(containers.ContainerRefused) as refused:
        containers.PstReader(mailbox)
    assert "another program" in refused.value.message
    assert "damaged" not in refused.value.message.lower()
