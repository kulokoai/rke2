# ADR-003 — A profile that would write to disk is refused, not overridden

**Status:** Accepted, 2026-09-16 · Confirmed with Michael

## Context

Two hard constraints collide.

**"Apply the extraction profile verbatim."** The appliance publishes one Docling
version and one set of options; the client applies them exactly. Any divergence
produces different text and therefore different chunks, which destroys the basis
of the bypass.

**"No document content on disk."** The app is forbidden from writing
document-derived bytes to the workstation's filesystem.

Two Docling options make these mutually exclusive:

| Option | What it writes |
|---|---|
| `ocr_engine: tesseract_cli` | The Tesseract CLI backend must render each page to a temp image file to hand to `tesseract.exe`. Those files contain legible classified page images. |
| `image_mode: referenced` | Writes PNG files alongside the output. |

The disk-spill spike flagged the first specifically: Docling's clean result was
"a consequence of the default engine choice", and *"if anyone ever switches the
OCR backend to the Tesseract CLI for accuracy reasons, this verdict flips."*

## Decision

**The client refuses the profile and reports `unsupported` at handshake.**
Processing and sending are disabled and the user is told to use the web app.

It does **not** silently substitute an in-memory equivalent.

## Rationale

Three options were on the table.

**Honour it and accept the disk writes** breaks a hard constraint and puts
legible classified page images on a police workstation. Rejected.

**Silently override to an in-memory equivalent** keeps the disk clean and keeps
the app working — and is the worst of the three. The client would produce text
differing from the appliance's, the appliance's structural check would likely
still pass, and the difference would surface, if ever, as an inexplicable
retrieval-quality problem months later. A parity defect nobody can see is worse
than a refusal everybody can.

**Refuse at handshake** is the only option that keeps both constraints and the
governing rule. Note what it does *not* do: it does not have the app deciding
policy. The appliance still chooses the profile. The client reports a fact about
itself — it cannot run this one — and the appliance's own version policy turns
that into `unsupported`.

## Consequences

A profile change on the appliance can disable every desktop client at once. That
is the correct blast radius: the alternative is every desktop client silently
producing non-parity output at once.

The refusal message is written for an end user and shown verbatim, because the
user's next action is to fall back to the web app — which still works, and which
is exactly the state the product was in before this app existed.

`sidecar/extraction_profile.py::check()` is the enforcement point, and it runs
before any Docling object is constructed, so the refusal costs nothing and
cannot be reached by a code path that has already started parsing.

The list of refused options is a **denylist**, which is the weaker choice — a
future Docling option that writes to disk will not be on it. Mitigated three
ways: the OCR engine and the table and image modes are also checked against an
**allowlist** of known-safe values, so an unrecognised value is refused rather
than passed through; the profile hash covers the whole options object, so any
unknown field fails the handshake anyway; and the sidecar refuses to start
unless its temp directory is the parent's private, ACL'd one, so even an
unforeseen write is contained and swept.
