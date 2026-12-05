# ADR-001 — Streaming, memory-only. No staging area.

**Status:** Accepted, 2026-09-16 · Confirmed with Michael
**Supersedes:** Requirements v1.1 §5.3, §5.4, FR-T1–T6, §9.4

## Context

Requirements v1.1 was built around a staging area: parse each document, write a
sealed `.kprep` package (manifest + original + extraction) to disk, send later.
That design needed a whole apparatus to be safe — an ACL'd default location, a
policy flag for network shares, a marker file naming the classification present
in the folder, a purge-after-send setting, an "unsent prepared documents"
count, and a **preparation receipt** registered with the appliance so it could
detect whether a staged file had been altered between processing and sending.

Michael pushed back on the staging default itself (§5.3): police agencies keep
their data on network shares and do not save to workstations.

## Decision

Process one document at a time and send it immediately. Read the original from
wherever it already lives, run Docling, hold the extraction in memory, upload
original + extraction + manifest as one multipart request, discard, next file.

No staging folder. No temp files. No `.kprep` container. No local database of
document content. The queue is a list of paths.

## Consequences

**The argument dissolves rather than being resolved.** There is no folder, so
there is no question of where it should be, whether it may be on a share, or
whether the user remembered to purge it. The strongest version of "classified
extraction text must not sit on disk" is that it never does.

**Peak memory is one document's extraction**, whether the batch is 20 files or
5,000. Specifically the *extraction*, not the document: the source is streamed
from disk into the multipart body rather than buffered, and hashed in a separate
streaming pass. A 500 MB scanned PDF costs a constant-size buffer, not 500 MB.
Two passes over the file rather than one is the deliberate trade.

**The preparation receipt is deleted from the contract.** It existed solely to
detect tampering across the gap between "prepared" and "sent". With no gap,
there is nothing to detect. Its integrity properties are covered by `submit`
comparing the received source and extraction hashes against the token — see
`APPLIANCE-CONTRACT.md` §6.1.

**"Prepare now, send later" is gone as a product capability.** A user can no
longer process 500 files overnight and send in the morning; the appliance must
be reachable for the whole batch. Confirmed acceptable. Two things follow that
the UI must state plainly rather than let the user discover:

  * A crash, a sign-out, or a session expiry loses the queue.
  * On resume the user re-confirms their classification. The choice is
    deliberately not persisted — a new session means freshly fetched
    permissions, and reusing the old choice would be the app making a security
    decision.

**Administrative visibility of "prepared but not sent" is lost.** The state no
longer exists, so nothing is missing operationally — but if administrators
wanted that view for its own sake it needs a different mechanism. Flagged in
`APPLIANCE-CONTRACT.md` §6.6.

**A send failure mid-batch keeps the remaining paths in memory and retries.**
They are never written anywhere.

## What enforces this

  * `pipeline/` never opens a file for writing.
  * `sidecar/temp.rs` gives the parser a private, ACL'd, per-run directory that
    is swept at startup and removed at exit — defence in depth against a future
    Docling regression, not a staging area.
  * `sidecar/test_sidecar.py::test_conversion_writes_no_document_content_to_disk`
    converts every document type with nowhere to write but a private temp and
    cwd, then greps both for the canary.
