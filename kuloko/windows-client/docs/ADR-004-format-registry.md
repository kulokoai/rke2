# ADR-004 — One registry decides what this client decodes

**CONFIDENTIAL — Kuloko AI Foundry Inc.**

Status: accepted (2026-09-16)
Supersedes nothing. Extends ADR-003 from *profile options* to *input formats*.

## Context

`extraction_profile.build()` constructed its converter like this:

```python
converter = DocumentConverter(
    format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline)}
)
```

One format named; every other accepted type — every image, every `.docx`,
every `.eml` — fell through to Docling's defaults. That was wrong three ways,
and the third is the one that matters:

1. **The profile did not reach images.** Images are the type that is *always*
   OCR'd, and they were OCR'd with Docling's default engine rather than the
   `rapidocr` the appliance published.

2. **`profile_hash` asserted a parity that did not hold.** The hash is the
   basis of the bypass: it says *this client ran exactly what you published*.
   For every non-PDF type that statement was false. Not because anyone
   overrode anything — because nobody applied anything.

3. **The no-egress assertions covered one format out of thirty.**
   `enable_remote_services=False` and `allow_external_plugins=False` default
   False, so nothing leaked. The entire reason to assert a default is to
   survive a future change to it, and they would have survived it for PDFs
   only.

None of these were live defects. All three were the *shape* of a defect, and
the shape was about to get worse: audio, and then containers, each needing
their own pipeline configuration.

## Decision

Every format this client runs is declared in `FORMAT_REGISTRY`, with the
options it runs under, and `allowed_formats` is pinned to exactly that set.

Adding a format is one entry. Nothing else in the client changes — not the
Rust parent, not the UI, not the wire protocol.

A format outside the registry raises rather than parsing under Docling's
defaults. That is a parse failure, which means fallback, which means the
appliance parses it and the document still lands (G-3). **Falling back is a
supported outcome; parsing under options nobody chose is not.**

Which extensions are actually offered to the user remains the appliance's
decision, published in `bootstrap.policy.accepted_types`. The registry says
only what this client knows how to run *faithfully*. The two lists are allowed
to differ, and where they do, the appliance wins and the file falls back.

## Video is refused, and this is the same decision as `tesseract_cli`

`REFUSED_INPUT_FORMATS` is the input-format half of ADR-003's option-level
refusals. It currently holds one entry.

`VideoPipeline._process_video` does this, unconditionally:

```python
with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as wf:
    wav_path = Path(wf.name)
```

The entire decoded audio track of the video, written to disk, held there for
the length of the transcription — minutes to hours for a bodycam file. It is
unlinked in a `finally`.

**That `finally` does not run when the parent kills the child.** And killing
the child is this sidecar's containment mechanism: `Sidecar::request` calls
`child.kill()` on `CONVERT_TIMEOUT`, and an allocator abort — the documented
reason the sidecar is a separate process at all — bypasses it too. So the two
mechanisms that exist to contain a runaway parse are the two mechanisms that
guarantee an orphaned, legible WAV of classified audio on the user's
workstation.

It lands in the parent's private ACL'd temp directory, so it is contained.
Constraint 5 does not say *contained*. It says no document content on disk.

Refused per-document rather than per-profile, which is the one way this
differs from ADR-003: a refused *option* means the session cannot run and
Process is disabled; a refused *format* means this one file falls back. The
handshake succeeds, Process stays enabled, the source goes up alone, and the
appliance decides. A refused format is never a lost document.

Revisit if upstream streams the audio instead of staging it.

## Audio is accepted, by a margin worth writing down

`AsrPipeline._build_document` writes a `NamedTemporaryFile` **only** when
handed a `BytesIO`. Given a `Path` it transcribes the original in place and
writes nothing. The sidecar's `convert` op passes an absolute path, so audio
takes the second branch.

This is a narrow escape and a fragile one. **If a future refactor starts
handing Docling `DocumentStream` objects instead of paths — which is exactly
what container ingestion needs — audio begins spilling decoded speech to disk
and no test currently in the suite would notice.**
`test_audio_leaves_no_temp_file_behind` is the tripwire; do not delete it, and
extend it before wiring audio through any streaming path.

## Consequences

- Adding a format is one registry entry plus, if the appliance wants it
  offered, one extension in `accepted_types`.
- `probe` now reports `formats_supported` and `formats_refused`, so the
  handshake can surface the gap rather than leaving it to be discovered per
  file.
- `check()` is rule-driven (`PROFILE_RULES`), so a new profile field is one
  entry rather than a twelve-line near-duplicate block.
- `normalise()` is the single place defaults are applied. `check()` and
  `build()` can no longer disagree about what the profile said — a refusal
  that validates a different value than the converter is built from protects
  nothing.
- `profile_hash` is still computed over the appliance's **raw** options.
  Adding a default here does not change any existing profile's hash, so this
  refactor is backward compatible with a deployed appliance.
