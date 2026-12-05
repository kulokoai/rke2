"""Kuloko Prep — Docling sidecar.

CONFIDENTIAL. Patent application in preparation.

This process is the ONLY place Docling runs, and the only place document
content is ever decoded. It is deliberately small and deliberately boring:
requests arrive on stdin, responses leave on stdout, nothing touches disk,
nothing touches the network.

PROCESS MODEL
-------------
Phase 1 runs one sidecar process per document, because a parser given
malformed input can request an allocation so large the global allocator
ABORTS the process — an abort is uncatchable in-process, so the only robust
containment is a separate process the OS can reclaim. (MyButler hit this for
real: a corrupt .xls asked for ~592 GB.)

But the protocol below is a request/response loop, not a one-shot, because
the startup cost is not small. Measured on a developer workstation:

    spawn + probe        :   0.3 s
    FIRST convert        :  13.4 s   (docling import + model load)
    warm converts (mean) :   3.2 s   (the actual parse)
    -> per-process overhead: 10.5 s, paid per file

On a folder of 22 real documents needing 287 s of genuine parsing, one process
per file was 518 s of wall-clock — more than half of it startup, paid over and
over.

So the Rust parent now keeps a small pool of these processes alive and recycles
each after N documents (`sidecar/worker.rs`). The containment property is
preserved — a runaway still kills only one worker, at most the in-flight
document is lost, and losing it means it falls back to the appliance — and the
startup cost is amortised to well under a second per document.

THIS FILE holds per-process state across requests, and that is now load-bearing
rather than incidental:

  * ``_CONVERTER_CACHE`` — one DocumentConverter per profile hash, so the
    model load happens once rather than once per document.
  * ``containers._OPEN_CONTAINERS`` — one open reader per container, so a
    mailbox is walked once rather than once per member. Released on
    ``shutdown``, because a PST left open keeps a lock on the user's mailbox.

WIRE PROTOCOL
-------------
stdin: one JSON object per line, UTF-8.

    {"id": "<opaque>", "op": "probe"}
    {"id": "<opaque>", "op": "convert", "path": "<absolute path>",
     "profile": {<extraction profile options>}}
    {"id": "<opaque>", "op": "shutdown"}

stdout: one JSON header line, UTF-8, followed by exactly ``payload_bytes``
raw bytes when ``payload_bytes`` is present and non-zero.

    {"id":"...","ok":true,"payload_bytes":41238,"payload_media_type":"application/json"}\n
    <41238 bytes of DoclingDocument JSON>
    {"id":"...","ok":false,"error_kind":"parse_failed","error":"..."}\n

Length-prefixed rather than JSON-encoded because an extraction can be tens of
megabytes and escaping it into a JSON string would double the cost for no
benefit. The parent reads exactly ``payload_bytes`` and never has to scan for
a delimiter inside content.

stderr carries diagnostics ONLY. It must never carry document content, a
filename, a compartment, or a classification. The parent logs it verbatim.

WHY STDOUT IS HIJACKED AT STARTUP
---------------------------------
Docling, torch, transformers and friends all print to stdout under various
conditions. A single stray line corrupts the framing. So the real fd 1 is
duplicated to a private handle used only by this protocol, and ``sys.stdout``
is then pointed at stderr — any library that prints ends up in the
diagnostic stream where it belongs.
"""

from __future__ import annotations

import contextlib
import json
import os
import sys
import time
import traceback
from pathlib import Path
from typing import Any, BinaryIO, Callable

SIDECAR_PROTOCOL_VERSION = 2


# ==========================================================================
# stdout hijack — must happen before anything else imports a noisy library
# ==========================================================================

def _claim_stdout() -> BinaryIO:
    """Take exclusive ownership of fd 1 and redirect sys.stdout to stderr."""
    private_fd = os.dup(1)
    if os.name == "nt":
        import msvcrt

        # Without this, Windows text mode rewrites every 0x0A in the payload
        # to 0x0D 0x0A and the byte count stops matching the content.
        msvcrt.setmode(private_fd, os.O_BINARY)
    channel = os.fdopen(private_fd, "wb", buffering=0)
    os.dup2(2, 1)  # anything that still writes to fd 1 lands on stderr
    sys.stdout = sys.stderr
    return channel


_OUT = _claim_stdout()


def _write(header: dict[str, Any], payload: bytes | None = None) -> None:
    if payload:
        header["payload_bytes"] = len(payload)
    line = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    _OUT.write(line + b"\n")
    if payload:
        _OUT.write(payload)
    _OUT.flush()


def _write_progress(request_id: str, done: int, total: int | None, stage: str) -> None:
    """Emit one progress frame for an operation still in flight.

    A header line like any other, marked `"progress": true` and carrying no
    payload. The parent consumes and dispatches these, then keeps reading for
    the real response — so the framing is unchanged and an older parent that
    did not know about them would simply mistake the first one for the
    response, which is why `SIDECAR_PROTOCOL_VERSION` goes up with this.

    COUNTS ONLY. Never a subject, a filename, a folder name, a sender, or a
    byte of content. A progress frame crosses the same boundary the response
    does and is logged by the parent; it is held to the same rule as stderr.
    """
    _write({
        "id": request_id,
        "progress": True,
        "done": done,
        "total": total,
        "stage": stage,
    })


def _diag(message: str) -> None:
    """Diagnostics only. NEVER pass document content, a filename, a
    compartment key or label, or a classification through here."""
    sys.stderr.write(f"[sidecar] {message}\n")
    sys.stderr.flush()


# ==========================================================================
# Startup hardening
# ==========================================================================

class HardeningFailure(Exception):
    """A containment precondition is not met. The sidecar refuses to run."""


def _harden() -> list[str]:
    """Enforce, at startup, everything the disk-spill spike identified.

    Returns the list of checks that passed, which the `probe` op reports so
    the Rust parent can surface them and the acceptance test can assert them.

    Raises HardeningFailure if a precondition cannot be met. Refusing to start
    is correct: a sidecar that runs without these is a sidecar that can write
    classified page images to the user's disk.
    """
    passed: list[str] = []

    # --- 1. The debug-visualisation landmine -----------------------------
    #
    # `settings.debug.visualize_*` default to False, but they are plain
    # mutable module-level attributes. Any dependency, any copy-pasted
    # troubleshooting snippet, any future default change can turn them on
    # process-wide. When on, Docling writes FULLY RENDERED, HUMAN-READABLE
    # page images to `debug_output_path` — which defaults to `<cwd>/debug` —
    # DURING convert(), and they persist after exit. The directory name embeds
    # the source document's filename, so it leaks document identity even to
    # someone who never opens the PNGs.
    #
    # Two defences: assert them off, and point the output path somewhere that
    # cannot be written, so an accidental enable fails loudly instead of
    # silently spilling.
    from docling.datamodel.settings import settings

    visualize = [
        name for name in dir(settings.debug)
        if name.startswith("visualize_") and getattr(settings.debug, name)
    ]
    if visualize:
        raise HardeningFailure(
            f"docling debug visualisation is enabled ({', '.join(sorted(visualize))}); "
            "this would write rendered page images to disk"
        )
    passed.append("docling_debug_visualisation_off")

    # A path that cannot exist as a directory: a NUL-device child. Any attempt
    # to create it raises rather than succeeding quietly.
    settings.debug.debug_output_path = os.path.join(
        os.devnull if os.name != "nt" else "NUL", "kuloko-refuses-debug-output"
    )
    settings.debug.profile_pipeline_timings = False
    passed.append("docling_debug_output_path_unwritable")

    # --- 2. Temp containment ---------------------------------------------
    #
    # The spike found zero content-derived writes to temp, but temp is where a
    # future upstream regression would land. The parent creates a per-run,
    # ACL'd, app-owned directory and points TEMP/TMP/TMPDIR at it before spawn;
    # Python's `tempfile` resolves these at first use, so they must be set
    # before the process starts, not here. We verify rather than set.
    import tempfile

    expected = os.environ.get("KULOKO_PREP_TEMP")
    if not expected:
        raise HardeningFailure(
            "KULOKO_PREP_TEMP is not set; the parent must provide a private temp directory"
        )
    expected_real = os.path.realpath(expected)

    # Check all three by name, not just `gettempdir()`. Python resolves TMPDIR,
    # then TEMP, then TMP, and stops at the first one set — so a partial
    # override passes `gettempdir()` while leaving a stale value that some
    # other library (or a subprocess, or native code) may prefer. Containment
    # that depends on resolution order is not containment.
    for var in ("TMPDIR", "TEMP", "TMP"):
        value = os.environ.get(var)
        if not value:
            raise HardeningFailure(f"{var} is not set; the parent must redirect all three")
        if os.path.realpath(value) != expected_real:
            raise HardeningFailure(
                f"{var} does not point at the parent's private temp directory"
            )

    actual = os.path.realpath(tempfile.gettempdir())
    if actual != expected_real:
        raise HardeningFailure(
            f"resolved temp directory is {actual!r}, expected the parent's private directory"
        )
    passed.append("temp_redirected_to_private_directory")

    # --- 3. No egress ----------------------------------------------------
    #
    # Docling fetches layout/table models from Hugging Face and RapidOCR
    # fetches OCR weights from modelscope.cn on first use. Constraint 4
    # forbids ANY outbound connection except the configured appliance. Models
    # must be pre-seeded by the installer; these flags make a missing model an
    # immediate, loud failure rather than a silent download attempt.
    for var in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE"):
        if os.environ.get(var) != "1":
            raise HardeningFailure(f"{var} must be set to 1; the sidecar must not reach the network")
    passed.append("offline_flags_set")

    return passed


# ==========================================================================
# Operations
# ==========================================================================

def _op_warm(request: dict[str, Any]) -> None:
    """Load docling and the profile's models ahead of the first document.

    Sent by the parent to a spare worker right after a successful handshake,
    so the user's first document does not wait for the layout/table/OCR model
    load. Runs the FULL profile check first, exactly as ``convert`` does.
    Touches no document. A non-serve (legacy) profile is acknowledged without
    loading anything - its converter is built on first use, as before.
    """
    import extraction_profile as profile_mod
    import serve_profile

    options = request.get("profile") or {}
    t0 = time.monotonic()
    warmed = False
    if serve_profile.is_serve_profile(options):
        serve_profile.check(options, refused_cls=profile_mod.ProfileRefused)
        serve_profile.warm(options)
        warmed = True
    # What a video's transcription will run on - shown in Add documents and
    # logged (compute.py). torch is already loaded by the warm-up above.
    _write({"id": request["id"], "ok": True, "warmed": warmed,
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
            "compute": __import__("compute").runtime_info()})


def _op_probe(request: dict[str, Any], hardening: list[str]) -> None:
    """Report identity and capability. Used for the version handshake.

    Note what this does NOT do: it does not decide whether the client is
    acceptable. It reports facts; the appliance decides.
    """
    import extraction_profile as profile_mod

    import serve_profile

    options = request.get("profile")
    computed_hash = None
    refusal = None
    if options is not None:
        computed_hash = profile_mod.profile_hash(options)
        try:
            # Quick form: no docling import. The probe answers in well under a
            # second instead of ~25 s spent importing transformers/torch to
            # validate a request the handshake verifies by exact hash anyway.
            profile_mod.check(options, deep=False)
        except profile_mod.ProfileRefused as e:
            # Reported, not raised: the parent needs the hash AND the refusal
            # together to explain the handshake result to the user.
            refusal = {"reason": e.reason, "message": e.message}

    # WP-V5: video is reported on its own. A computer that cannot run the
    # published video profile still prepares documents; its videos go up as
    # they are and the appliance prepares them.
    video_refusal = None
    video_ok = False
    if isinstance(options, dict) and "video" in options:
        import kuloko_video

        why = kuloko_video.unavailable_reason(options["video"])
        if why is not None:
            video_refusal = {"reason": why.reason, "message": why.message}
        else:
            video_ok = refusal is None
    refused = profile_mod.refused_formats()
    if video_refusal is not None and "VIDEO" not in refused:
        refused = sorted(refused + ["VIDEO"])

    _write({
        "id": request["id"],
        "ok": True,
        "protocol_version": SIDECAR_PROTOCOL_VERSION,
        # docling-slim's version: the one distribution present in both the
        # appliance image and this install (serve_profile.docling_version).
        "docling_version": serve_profile.docling_version(),
        "python_version": sys.version.split()[0],
        "profile_hash": computed_hash,
        "profile_refusal": refusal,
        "hardening": hardening,
        # Whether this runtime's torch can use a GPU at all (no torch import:
        # the probe stays fast). Logged by the app at sign-in.
        "compute": __import__("compute").build_info(),
        # What this build will actually decode, and what it will not. Reported
        # as facts, not as a negotiation: the appliance still decides which
        # extensions it accepts. A type the appliance accepts and this list
        # omits is not an error — it falls back and the appliance parses it.
        # VIDEO is supported only through Kuloko's video profile (kuloko_video,
        # over the memory-only VideoPipeline): listed when the appliance
        # publishes one and this computer can run it; when it publishes one
        # this computer cannot run, VIDEO is refused and `video_refusal` says
        # why.
        "formats_supported": sorted(
            [name for name in profile_mod.FORMAT_REGISTRY if name not in refused]
            + (["VIDEO"] if video_ok else [])
        ),
        "formats_refused": refused,
        "video_refusal": video_refusal,
    })


def _op_expand(request: dict[str, Any]) -> None:
    """List what is inside a container. Decides nothing about any of it.

    Separate from `convert` because expanding is not parsing: no member's
    content is decoded here, no classification is implied, and the result is
    a list of rows a human still has to classify one by one. See
    `containers.py` and APPLIANCE-CONTRACT.md §6.3.
    """
    import containers

    request_id = request["id"]
    listing = containers.expand(
        request["path"],
        on_progress=lambda done, total, stage: _write_progress(
            request_id, done, total, stage
        ),
    )
    payload = json.dumps(
        listing, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")

    # Diagnostics name a failure mode, never a subject, a sender or a body —
    # the same rule stderr follows. They are the difference between "some
    # attachments were unreadable" and a support engineer knowing why.
    for line in listing["diagnostics"]:
        _diag(f"expand: {line}")

    _write(
        {
            "id": request["id"],
            "ok": True,
            "payload_media_type": "application/json",
            "member_count": len(listing["members"]),
            "incomplete": bool(listing["warnings"]),
        },
        payload,
    )


def _op_read_member(request: dict[str, Any]) -> None:
    """Hand one member's raw bytes to the parent.

    The parent needs them for the source hash and for the upload; it cannot
    read the container itself without becoming a second place that understands
    zip and PST. Returned as a length-prefixed payload like any extraction, so
    the framing is unchanged.

    These bytes are the SOURCE, not an extraction — the appliance stores them
    as the retained original for that member, and the member's own hash is
    computed over exactly this.
    """
    import containers

    name, data = containers.read_member(request["path"], request["entry"])
    _write(
        {
            "id": request["id"],
            "ok": True,
            "payload_media_type": "application/octet-stream",
            "member_name": name,
        },
        data,
    )


_CONVERTER_CACHE: dict[str, Any] = {}


def _op_convert(request: dict[str, Any]) -> None:
    """Parse one document and return Docling's native output.

    The output is ``DoclingDocument.export_to_dict()`` serialised as UTF-8
    JSON. That is the lossless native representation; markdown is a lossy
    render of it and would throw away exactly the structure the appliance's
    chunker needs.

    Nothing here post-processes, trims, cleans, or inspects the result. The
    app makes no judgement about the document — not even "this one is empty".
    An empty extraction is submitted like any other and the appliance decides
    what it means.
    """
    import extraction_profile as profile_mod

    path = request["path"]
    options = request["profile"]

    # Refuse formats this client will not decode, BEFORE anything opens the
    # file. Per-document and not fatal: the parent turns this into a parse
    # failure, the source is submitted alone, and the appliance decides. See
    # `extraction_profile.REFUSED_INPUT_FORMATS` for what is refused and why —
    # currently video, because Docling's VideoPipeline holds the decoded audio
    # track on disk for the length of the transcription.
    profile_mod.check_input(path)

    # WP-D127: a video goes through Kuloko's own video profile whenever the
    # appliance publishes one (its `video` key), under either profile style.
    # docling-serve cannot set frame sampling or the speech model, so video
    # never goes through it (kuloko_video's docstring). Docling JSON, never
    # Markdown: Markdown drops every timestamp.
    if isinstance(options, dict) and "video" in options and _is_video(path):
        import kuloko_video

        try:
            kuloko_video.check(options["video"])
        except kuloko_video.VideoRefused as e:
            # WP-V5: per video, not fatal - the source goes up alone and the
            # appliance's video service prepares it.
            raise profile_mod.InputRefused(reason=e.reason, message=(
                "This computer cannot prepare videos, so the video is uploaded as it is "
                "and the appliance prepares it.")) from None
        import compute

        import frame_captions

        compute.LAST_ASR_DEVICE = None
        frame_captions.LAST = None
        with _reporting_progress(request, path, phase=kuloko_video.current_phase):
            payload = kuloko_video.convert(path, options["video"])
        _write(
            {
                "id": request["id"],
                "ok": True,
                # GPU or CPU, and which GPU: the app logs it (compute.py).
                "compute": compute.runtime_info(),
                "payload_media_type": "application/json",
                "docling_version": __import__("serve_profile").docling_version(),
                "profile_hash": profile_mod.profile_hash(options),
                # WP-GPU1: Whisper's device and seconds per phase, for the
                # app's log. Numbers and a GPU model only, no content.
                "timing": kuloko_video.timing(),
            },
            payload,
        )
        return
    if _is_video(path):
        # No video profile published: this computer does not decode video at
        # all (under a docling-serve profile jobkit would otherwise run it with
        # Docling's defaults - Whisper tiny, a frame every 10 s). The source
        # goes up alone and the appliance decides.
        raise profile_mod.InputRefused(
            reason="video without a published video profile",
            message=("This appliance does not have Kuloko Prep prepare videos. "
                     "The video is uploaded as it is."),
        )

    # WP-P1: the appliance's real profile. Markdown exactly as docling-serve
    # produces md_content, plus which pass produced it — the chunker treats an
    # OCR-enabled pass as final.
    import serve_profile

    if serve_profile.is_serve_profile(options):
        # The FULL check, before anything is parsed. The probe only runs the
        # quick, import-free form (see serve_profile.check); this is where a
        # request this build cannot express, a disk-writing image mode or a
        # non-standard pipeline is refused for real. Docling is being loaded
        # for the conversion anyway, so the validation costs nothing extra.
        serve_profile.check(options, refused_cls=profile_mod.ProfileRefused)
        md, ocr_pass = serve_profile.convert(path, options)
        _write(
            {
                "id": request["id"],
                "ok": True,
                "payload_media_type": "text/markdown; charset=utf-8",
                "docling_version": serve_profile.docling_version(),
                "profile_hash": profile_mod.profile_hash(options),
                "ocr_pass": ocr_pass,
            },
            md.encode("utf-8"),
        )
        return

    # One converter per distinct profile. A session gets exactly one profile,
    # so in practice this caches once and pays the model load once — which is
    # the whole point of the persistent-worker Phase 2.
    key = profile_mod.profile_hash(options)
    applied = _CONVERTER_CACHE.get(key)
    if applied is None:
        applied = profile_mod.build(options)
        _CONVERTER_CACHE[key] = applied

    # Transcription is the one conversion long enough to look like a hang.
    # Measured: 237 s of audio took 192 s — 1.24x realtime — so a four-minute
    # recording is four minutes of silence from the UI's point of view, which
    # is indistinguishable from a frozen app. A user who believes the app has
    # frozen kills it, and on a batch of evidence that is worse than the wait.
    # A Path, NEVER the string. Docling 2.127 treats a str as a "source" and
    # resolves it through docling_core's resolve_source_to_stream, which reads
    # the whole file into a BytesIO — and AsrPipeline then spools a BytesIO to
    # NamedTemporaryFile(delete=False) for the length of the transcription.
    # Found by WP-PV1's write audit; `test_audio_leaves_no_temp_file_behind`
    # now fails if this regresses. (serve_profile already passes a Path.)
    with _reporting_progress(request, path):
        _emit_conversion(request, applied, applied.converter.convert(Path(path)))


def _audio_seconds(path: str) -> float | None:
    """The recording's duration, via ffprobe, or None.

    ffprobe ships with the ffmpeg the ASR path already requires, so this adds
    no dependency. Metadata only — it does not decode the audio.
    """
    import subprocess

    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=nw=1:nk=1", path],
            capture_output=True, text=True, timeout=30,
        )
        return float(out.stdout.strip())
    except Exception:  # noqa: BLE001 — no duration is not a failure
        return None


@contextlib.contextmanager
def _reporting_progress(request: dict[str, Any], path: str,
                        phase: Callable[[], str] = lambda: "transcribing"):
    """Emit elapsed-time progress frames while a long conversion runs.

    ELAPSED against an ESTIMATE, never a fabricated percentage. Whisper offers
    no progress callback, so the honest options were a bar that invents a
    number or one that admits it does not know. This reports seconds elapsed
    and the audio's real duration, and the UI says "2:10 elapsed of 3:57 of
    audio" — true, useful, and not a promise about when it will finish.

    ``phase`` names the step each frame reports: a video moves through
    ``kuloko_video.PHASES``; audio is transcription throughout.
    """
    import threading

    if _is_audio(path) is False:
        yield
        return

    duration = _audio_seconds(path)
    stop = threading.Event()

    def tick() -> None:
        started = time.monotonic()
        while not stop.wait(1.0):
            _write_progress(
                request["id"],
                int(time.monotonic() - started),
                int(duration) if duration else None,
                phase(),
            )

    thread = threading.Thread(target=tick, daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=2)


#: Extensions the ASR path handles. Mirrors `extraction_profile`'s AUDIO
#: format and the parent's `MediaKind::of`; kept tiny and local because a
#: progress decision must never be able to fail a conversion.
_AUDIO_EXTENSIONS = (".wav", ".mp3", ".m4a", ".aac", ".ogg", ".flac")
#: WP-PV1: a video is transcribed too (its soundtrack), and is as long a wait.
_VIDEO_EXTENSIONS = (".mp4", ".avi", ".mov", ".mkv", ".webm")


def _is_audio(path: str) -> bool:
    return str(path).lower().endswith(_AUDIO_EXTENSIONS + _VIDEO_EXTENSIONS)


def _is_video(path: str) -> bool:
    return str(path).lower().endswith(_VIDEO_EXTENSIONS)


def _op_convert_member(request: dict[str, Any]) -> None:
    """Parse one member of a container, from memory.

    The member's bytes never touch the disk: `containers.read_member` returns
    them and `stream_for` wraps them, so this is the same convert with a
    different source. Everything downstream — the hash, the manifest, the
    token, the appliance's verification — treats the member as the ordinary
    single document it is, because that is what it is.

    Refused members never reach here: the parent reads `blocked` from the
    expand result and sends them to the appliance directly. This re-checks
    anyway, because a check that lives only in the caller is a check that does
    not exist.
    """
    import containers
    import extraction_profile as profile_mod

    path = request["path"]
    entry = request["entry"]
    options = request["profile"]

    name, data = containers.read_member(path, entry)
    blocked = containers._block_reason(name)
    if blocked is not None:
        raise profile_mod.InputRefused(
            reason=f"member {name!r} cannot be prepared from memory", message=blocked
        )

    # The docling-serve profile converts from a path, as the service does, and
    # the real appliance accepts no container types. Refuse per-member rather
    # than write a member to disk to give it a path: the source still goes up
    # and the appliance parses it.
    import serve_profile

    if serve_profile.is_serve_profile(options):
        raise profile_mod.InputRefused(
            reason="container members are not prepared under the docling-serve profile",
            message="This item is sent to the appliance, which prepares it.",
        )

    key = profile_mod.profile_hash(options)
    applied = _CONVERTER_CACHE.get(key)
    if applied is None:
        applied = profile_mod.build(options)
        _CONVERTER_CACHE[key] = applied

    source = containers.stream_for(name, data)
    _emit_conversion(request, applied, applied.converter.convert(source))


def _emit_conversion(request: dict[str, Any], applied: Any, result: Any) -> None:
    """Serialise one conversion result and write it to the parent.

    Shared by `convert` and `convert_member` so a member and a file produce
    byte-identical output for identical content. If these two diverged, a
    document would hash differently depending on whether it arrived loose or
    inside a zip — and the appliance's parity check would be comparing two
    different things while believing it compared one.
    """
    # export_to_dict() returns the document graph; it writes nothing. The
    # save_as_* family is what writes files (and `image_mode=REFERENCED`
    # writes PNGs) — we never call it. This is the single most important line
    # in the file for constraint 5.
    payload = json.dumps(
        result.document.export_to_dict(), separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")

    _write(
        {
            "id": request["id"],
            "ok": True,
            "payload_media_type": "application/json",
            "docling_version": __import__("serve_profile").docling_version(),
            "profile_hash": applied.profile_hash,
        },
        payload,
    )


# ==========================================================================
# Main loop
# ==========================================================================

def _standard_mime_types() -> None:
    """File types named as Python's own table names them - as on the appliance.

    On Windows, ``mimetypes`` fills its table from the registry, which other
    software rewrites: one workstation had .avi as "video/avi", .ts as
    "text/plain", .aac as "audio/vnd.dlna.adts". Docling names an .avi
    "video/x-msvideo", and its DocumentOrigin refuses any type missing from
    that table ("'video/x-msvideo' is not a valid MIME type"), so every .avi
    went to the appliance (2026-11-09). The appliance's Linux image has only
    Python's own table. Python's entries go back over the registry's;
    extensions only the registry knows are kept.
    """
    import mimetypes

    mimetypes.init()
    for ext, mime in getattr(mimetypes, "_types_map_default", {}).items():
        mimetypes.add_type(mime, ext)


def main() -> int:
    try:
        hardening = _harden()
    except HardeningFailure as e:
        _write({"id": None, "ok": False, "error_kind": "hardening_failed", "error": str(e)})
        _diag(f"hardening failed: {e}")
        return 2
    except Exception as e:  # noqa: BLE001 — startup must fail loudly, not crash silently
        _write({"id": None, "ok": False, "error_kind": "startup_failed", "error": repr(e)})
        _diag(f"startup failed: {traceback.format_exc()}")
        return 2

    # The workstation runtime ships ffmpeg/ffprobe beside python.exe; video
    # and audio find them with shutil.which, so that folder must be on PATH.
    # A developer's own ffmpeg on PATH still works when none is bundled.
    _bundled_bin = os.path.dirname(sys.executable)
    if os.path.isfile(os.path.join(_bundled_bin, "ffmpeg.exe")):
        os.environ["PATH"] = _bundled_bin + os.pathsep + os.environ.get("PATH", "")

    _standard_mime_types()

    # Cheap and quiet — `extraction_profile` imports nothing from Docling at
    # module scope, which is what keeps `check()` and `profile_hash()` usable
    # without paying the ~7 s model-stack import.
    import containers
    import extraction_profile as profile_mod

    # Refusals that are about THIS INPUT rather than about the session: a
    # format we will not decode, a container we will not expand. All of them
    # are per-document and none of them may kill the worker — Phase 2 pools
    # these processes, and one skipped file must not stall a batch. Every one
    # ends the same way: the source goes to the appliance and the appliance
    # decides.
    _REFUSALS = (profile_mod.InputRefused, containers.ContainerRefused)

    _diag(f"ready (protocol v{SIDECAR_PROTOCOL_VERSION}; {', '.join(hardening)})")

    # `readline()` in a loop, NOT `for line in stdin`. Iterating a buffered
    # reader engages read-ahead: it blocks until the internal buffer fills or
    # stdin reaches EOF, so the first request would sit unanswered until the
    # parent closed the pipe. That deadlocks the request/response model.
    stdin = sys.stdin.buffer
    while True:
        raw = stdin.readline()
        if not raw:
            break
        raw = raw.strip()
        if not raw:
            continue
        try:
            request = json.loads(raw)
        except json.JSONDecodeError as e:
            _write({"id": None, "ok": False, "error_kind": "bad_request", "error": str(e)})
            continue

        op = request.get("op")
        try:
            if op == "probe":
                _op_probe(request, hardening)
            elif op == "warm":
                _op_warm(request)
            elif op == "convert":
                _op_convert(request)
            elif op == "expand":
                _op_expand(request)
            elif op == "convert-member":
                _op_convert_member(request)
            elif op == "read-member":
                _op_read_member(request)
            elif op == "shutdown":
                # Release container file handles before answering. A PST held
                # open keeps a lock on the user's mailbox, and the whole point
                # of holding one open across a container's members is that it
                # is then let go deliberately rather than at process death.
                containers.close_containers()
                _write({"id": request.get("id"), "ok": True})
                return 0
            else:
                _write({
                    "id": request.get("id"), "ok": False,
                    "error_kind": "bad_request", "error": f"unknown op {op!r}",
                })
        except _REFUSALS as e:
            # A format this client will not decode. Distinct from a parse
            # failure because the reason is ours, not Docling's, and it
            # carries a message written for the user. Same consequence
            # though: the source goes up alone and the appliance decides.
            _write({
                "id": request.get("id"), "ok": False,
                "error_kind": "input_refused", "error": e.reason,
                "user_message": e.message,
            })
            _diag(f"op {op} refused: {e.reason}")
        except Exception as e:  # noqa: BLE001
            # A parse failure is per-document and must not kill the worker —
            # the Phase 2 pool depends on that. What CANNOT be caught here is
            # an allocator abort, which is exactly why this runs as a child
            # process the parent can lose without consequence.
            #
            # The exception text is echoed to the parent because Docling's
            # errors name the failure mode, not the content. The traceback goes
            # only to stderr.
            kind = type(e).__name__
            _write({
                "id": request.get("id"), "ok": False,
                "error_kind": "parse_failed", "error": f"{kind}: {e}",
            })
            _diag(f"op {op} failed: {traceback.format_exc()}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
