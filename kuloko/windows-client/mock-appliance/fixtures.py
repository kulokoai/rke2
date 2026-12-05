"""Fixture data for the mock appliance.

This is the *only* file in the mock that a Kuloko engineer should expect to
throw away. Everything else in `main.py` is contract behaviour the real
appliance must reproduce; this file is just plausible data to drive it.

Two users exist deliberately, because the acceptance criteria require both:

  * ``analyst``   holds ``documents.compartment`` and has two compartments in
                  scope. Exercises the compartment picker.
  * ``constable`` holds no compartment capability and a lower clearance
                  ceiling. Exercises the *absence* of the picker, and the
                  narrower classification ladder that follows from a lower
                  ceiling.

The classification ladder is deliberately NOT "Protected A/B/C". Customer
deployments relabel it, and the desktop app must render whatever text arrives
rather than anything hard-coded — using recognisable-but-wrong labels here is
how we catch an app that hard-codes the familiar ones.
"""

from __future__ import annotations

# --- The classification ladder -------------------------------------------
#
# `rank` is the wire identity and the only thing that travels in a manifest or
# a token. `label` is display text and is customer-relabelable. The app must
# key on rank and display label, never the reverse.

LABELS = [
    {"rank": 10, "label": "Unrestricted"},
    {"rank": 20, "label": "Internal"},
    {"rank": 30, "label": "Sensitive"},
    {"rank": 40, "label": "Sensitive — Elevated"},
    {"rank": 50, "label": "Restricted"},
]

# --- Compartments ---------------------------------------------------------
#
# `key` is the wire identity; `label` is display text. BOTH are sensitive:
# the existence of a compartment is itself classified information, which is
# why `assignable_labels` is computed per-user and why a lookup for a
# compartment outside a user's scope must 404 rather than 403 (§ no-oracle).

#
# Contract v3 (WP-AC4a): these are LABELS — a document carries zero or more,
# and each is `open` (a department; named to anyone who may label) or
# `need_to_know` (an operation; named only to holders). Both gate access the
# same way. The analyst is offered the open `records` label alongside their
# two operations, so the desktop's multi-select has something of each kind.

COMPARTMENTS = {
    "op-northfield": {"key": "op-northfield", "label": "Operation Northfield",
                      "visibility": "need_to_know"},
    "op-quarry": {"key": "op-quarry", "label": "Operation Quarry",
                  "visibility": "need_to_know"},
    "op-selkirk": {"key": "op-selkirk", "label": "Operation Selkirk",
                   "visibility": "need_to_know"},
    "records": {"key": "records", "label": "Records Unit", "visibility": "open"},
}

# --- Users ----------------------------------------------------------------
#
# Passwords are plaintext here because this is a mock on loopback. The real
# appliance already has its own login path; the desktop app calls that, not
# this. See `POST /api/auth/login` in main.py.

USERS = {
    "analyst": {
        "password": "prep",
        "id": "u-1041",
        "username": "analyst",
        "display_name": "J. Okonjo",
        "clearance_rank": 50,
        "capabilities": ["documents.upload", "documents.compartment"],
        # Scoped assignable set: what THIS user may assign. The appliance
        # computes it; the app displays it and computes nothing.
        "assignable_ranks": [10, 20, 30, 40, 50],
        "assignable_compartment_keys": ["op-northfield", "op-quarry", "records"],
        "default_classification_rank": 50,  # the uploader's ceiling (G-10)
        "default_label_keys": [],  # no label by default (D8)
    },
    "constable": {
        "password": "prep",
        "id": "u-2277",
        "username": "constable",
        "display_name": "R. Baptiste",
        "clearance_rank": 30,
        "capabilities": ["documents.upload"],
        "assignable_ranks": [10, 20, 30],
        "assignable_compartment_keys": [],
        "default_classification_rank": 30,
        "default_label_keys": [],
    },
    # faces-contract/1: a signed-in user WITHOUT face.search, for the 403 path.
    # Nothing in the Prep contract uses this account.
    "clerk": {
        "password": "prep",
        "id": "u-3310",
        "username": "clerk",
        "display_name": "S. Tremblay",
        "clearance_rank": 20,
        "capabilities": [],
        "assignable_ranks": [10, 20],
        "assignable_compartment_keys": [],
        "default_classification_rank": 20,
        "default_label_keys": [],
    },
}

# --- Policy ---------------------------------------------------------------
#
# `allow_network_staging` is retained in the payload but is now inert: the
# desktop app streams memory-only and never stages to disk, so there is no
# folder for the flag to govern. It stays in the contract because the
# appliance's own policy store still carries it and removing a field is a
# breaking change; the app must ignore it. See docs/APPLIANCE-CONTRACT.md.

POLICY = {
    "allow_network_staging": False,
    "idle_timeout_minutes": 30,
    "max_file_bytes": 512 * 1024 * 1024,
    # PLACEHOLDER — the real list is the appliance's to publish, and the core
    # team must confirm it (see APPLIANCE-CONTRACT.md §12). It is here only so
    # the desktop app has something to render, and the app hard-codes nothing:
    # it badges files against whatever arrives in this field.
    #
    # Derived from what Docling 2.127.0 actually parses, checked against
    # `docling.datamodel.base_models.FormatToExtensions` rather than guessed.
    # An earlier version of this list omitted "txt" on the assumption Docling
    # had no plain-text format. It does — `txt` and `text` are handled by the
    # Markdown backend — and excluding them would have been a real product
    # defect, because police and government work is full of plain-text logs,
    # CAD exports and device dumps.
    "accepted_types": [
        # Documents
        "pdf", "docx", "doc", "dotx", "rtf", "odt",
        # Presentations
        "pptx", "ppt", "odp",
        # Spreadsheets and tabular data
        "xlsx", "xls", "ods", "csv",
        # Text and markup
        "txt", "text", "md", "html", "htm", "xhtml", "adoc", "asciidoc", "tex",
        # Mail
        "eml", "msg",
        # Books
        "epub",
        # Images (all go through OCR)
        "png", "jpg", "jpeg", "tif", "tiff", "bmp", "webp",
        # Audio (transcribed by Whisper in the desktop client's sidecar)
        "wav", "mp3", "m4a", "aac", "ogg", "flac",
        # Video (WP-PV1: Docling's VideoPipeline — soundtrack transcript plus
        # sampled frames — run memory-only in the sidecar)
        "mp4", "avi", "mov", "mkv", "webm",
        # Containers. NOT ingested as documents — expanded into their members,
        # each of which is classified individually by a human. See below.
        "zip", "pst", "ost",
    ],
    # Types that are expanded rather than ingested.
    #
    # A container is never itself a document and never carries a
    # classification: the appliance receives its MEMBERS, one submission each,
    # with its own token and its own human-chosen classification. The
    # container's own filename appears only as provenance on each member.
    #
    # This reverses the earlier exclusion of pst/ost/zip (Tery, 2026-09-16),
    # and it reverses it WITHOUT weakening the reason they were excluded.
    # §6.3's argument was never "archives are hard to parse" — it was that
    # unpacking an archive and filing everything inside it at one
    # classification is the system making a judgement it must not make. That
    # is still forbidden. What changed is that the client now enumerates a
    # container instead of ingesting it, so every document inside gets its own
    # decision from a person.
    "container_types": ["zip", "pst", "ost"],
    # NOT accepted, and each for a reason rather than an oversight:
    #
    #   7z, rar, tar — containers this client cannot expand. Unlike zip and
    #     pst they have no reader, so they would be ingested whole or not at
    #     all, and "not at all" is the right answer. Add a reader to
    #     containers.CONTAINER_REGISTRY and they can move up.
    #
    #   (historical) pst, ost — were excluded outright until 2026-09-16. See
    #     `container_types` above for why they are now expanded instead. The
    #     contrast that drove the original exclusion still holds: an individual
    #     message is a document, a mailbox is a container of thousands. See
    #     APPLIANCE-CONTRACT.md §6.3 for the workflow question that follows.
    #
    #     The rule that survived the reversal, and the one the expansion
    #     workflow is built to honour: a container holds an unknown set of
    #     documents, and every one of them needs its own classification
    #     decision. Silently unpacking an archive and filing everything inside
    #     it at the classification the user chose for the archive is exactly
    #     the kind of decision this product must never make on a user's
    #     behalf. It still does not. The archive is enumerated; a person
    #     classifies each member.
    #
    #   mp4, avi, mov, mkv, webm — VIDEO. Not a policy decision but a
    #     containment one, and the desktop client refuses them independently
    #     of this list (see extraction_profile.REFUSED_INPUT_FORMATS).
    #     Docling's VideoPipeline extracts the entire decoded audio track to a
    #     NamedTemporaryFile(delete=False) and holds it on disk for the whole
    #     transcription. It is unlinked in a `finally` — which does not run
    #     when the parent kills the child, and killing the child on timeout is
    #     the sidecar's containment mechanism. The timeout path therefore
    #     GUARANTEES an orphaned, legible WAV of classified audio on the
    #     user's workstation. Same class of defect as ocr_engine=tesseract_cli,
    #     same answer. Revisit if upstream streams the audio instead.
    #
    #     Note the contrast with the audio types above, which ARE accepted:
    #     AsrPipeline writes a temp file only when handed a BytesIO, and the
    #     sidecar hands it a Path. Audio transcribes in place; video does not.
    #
    #   json, dclx, dclg — Docling's own serialised document formats. Accepting
    #     a pre-built DoclingDocument as a *source* would let a client supply
    #     extraction output dressed as an original, which is precisely what the
    #     verify-then-bypass path exists to prevent.
}

# --- Extraction profile ---------------------------------------------------
#
# The exact Docling version and options the appliance runs. The desktop app
# applies these verbatim or refuses to process at all.
#
# NOTE for the core team: the desktop app will REFUSE a profile that names
# `tesseract_cli` as the OCR engine, or `REFERENCED` as the image mode.
# Both write document-derived bytes to the workstation's filesystem, which
# the desktop app is contractually forbidden to do. Such a profile is
# answered `unsupported` at handshake, not silently overridden — silently
# overriding would make client output differ from appliance output, which is
# a parity defect worse than the refusal. See ADR-003.

EXTRACTION_PROFILE = {
    "docling_version": "2.127.0",
    "options": {
        "ocr_enabled": True,
        "ocr_engine": "rapidocr",
        "table_mode": "accurate",
        "image_mode": "placeholder",
        "generate_page_images": False,
        "generate_picture_images": False,
        # --- Transcription ------------------------------------------------
        # `asr_language: None` means Whisper detects the language per file,
        # which is what a multilingual intake needs. Pinning a language does
        # not prefer it, it FORCES it: a profile pinned to "en" fed Spanish
        # audio produces phonetic mush rather than an error. Note also that
        # every `distil_*` and `*_en` checkpoint is English-only despite the
        # naming — `whisper_distil_large_v3` has no `.en` suffix and is still
        # English-only. `whisper_large` is the accuracy choice; `whisper_turbo`
        # trades tail-language accuracy for roughly 5-8x throughput and is
        # documented upstream as degrading on Thai and Cantonese.
        "asr_enabled": True,
        "asr_model": "whisper_turbo",
        "asr_language": None,
        # --- Video (WP-D127) -----------------------------------------------
        # Kuloko's video profile (sidecar/kuloko_video.py), its defaults:
        # Whisper large-v3-turbo; a frame on every scene change plus at least
        # one every 30 s, scaled to 1536 px; and a face check once a second
        # with the appliance's own detector (YuNet), each face kept as a crop
        # with its time. An empty object means "all defaults" - and its
        # presence is what turns video on.
        "video": {},
    },
    # profile_hash is computed over `options` by the appliance and recomputed
    # identically by the sidecar; see sidecar/profile.py for the canonical
    # serialisation (sorted keys, no whitespace, UTF-8, SHA-256 hex).
    "profile_hash": None,  # filled in at startup by main.py
}

# --- Client version policy ------------------------------------------------

CLIENT_POLICY = {
    "min_build": "0.1.0",
    "accepted_docling_versions": ["2.127.0"],
}

# --- The document register ------------------------------------------------
#
# Pre-seeded so the duplicate-filename check has something to find. Each entry
# records the compartment it sits in; `register-lookup` must return "not found"
# for a document the caller cannot see, identically to a true miss.

#
# Contract v2 (WP-AC2): each entry is a document IDENTITY with a display name.
# A new upload's identity is `<stem>__<12 lowercase hex>.<ext>`; a legacy
# document's identity is its own name (`quarterly-threat-assessment.pdf`).
# Matching is on the display name, case-insensitively, and a document above
# the caller's clearance or in a compartment they cannot see is absent.
#
# `case-notes.docx` exists twice on purpose (the "several matches" pick), and
# one of the two is under legal hold (the 409 path). `annual-review.pdf` sits
# at rank 50, above the constable's clearance.

REGISTER = [
    {"document": "quarterly-threat-assessment.pdf",
     "display_name": "quarterly-threat-assessment.pdf", "compartment_key": None,
     "rank": 30, "added_at": "2026-09-14T09:12:00+00:00", "added_by": "Analyst",
     "legal_hold": False},
    {"document": "northfield-surveillance-log.pdf",
     "display_name": "northfield-surveillance-log.pdf", "compartment_key": "op-northfield",
     "rank": 30, "added_at": None, "added_by": None, "legal_hold": False},
    {"document": "selkirk-warrant.docx",
     "display_name": "selkirk-warrant.docx", "compartment_key": "op-selkirk",
     "rank": 30, "added_at": None, "added_by": None, "legal_hold": False},
    {"document": "case-notes__3f9a0c1d2e4b.docx",
     "display_name": "case-notes.docx", "compartment_key": None,
     "rank": 20, "added_at": "2026-10-02T14:30:00+00:00", "added_by": "Analyst",
     "legal_hold": False},
    {"document": "case-notes__a1b2c3d4e5f6.docx",
     "display_name": "case-notes.docx", "compartment_key": None,
     "rank": 30, "added_at": "2026-10-20T08:05:00+00:00", "added_by": "Constable",
     "legal_hold": True},
    {"document": "annual-review__0123456789ab.pdf",
     "display_name": "annual-review.pdf", "compartment_key": None,
     "rank": 50, "added_at": "2026-08-01T12:00:00+00:00", "added_by": "Analyst",
     "legal_hold": False},
]
