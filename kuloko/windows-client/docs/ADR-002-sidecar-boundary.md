# ADR-002 — The Docling sidecar boundary

**Status:** Accepted, 2026-09-16 · Confirmed with Michael

## Context

Docling is Python; the app is Rust. Two things had to be decided together: how
the parser is invoked, and how narrow the seam is.

The seam matters because Phase 1 invokes a virtual environment's `python.exe`
directly, and a later spike will replace that with a packaged single executable
bundled into the installer. Nothing above the boundary should know or care.

The process model matters because two measurements point in opposite
directions:

- A parser given malformed input can request an allocation so large the global
  allocator **aborts the process**. An abort is uncatchable in-process.
  MyButler hit this in production: a corrupt `.xls` asked for ~592 GB. This
  argues for one process per document.
- The disk-spill spike measured **~7 s of interpreter and model-load overhead
  per process**. At one process per file that is roughly ten hours of pure
  startup on a 5,000-file batch. This argues for long-lived workers.

## Decision

**Phase 1 ships one process per document, exactly as briefed.** Containment
first; a walking skeleton does not need throughput.

**But the wire protocol is a request/response loop, not a one-shot.** Requests
arrive as one JSON object per line on stdin; responses are a JSON header line
followed by exactly `payload_bytes` raw bytes. `probe`, `convert` and
`shutdown` are the three operations.

Phase 2 keeps a small pool of these processes alive and recycles each after N
documents — MyButler's `document_indexer/walker.rs` already does exactly this
for its embedding workers, for the same reason (ONNX Runtime leaks memory that
only a process exit reclaims). Containment survives: a runaway still kills only
one worker. The change is a policy change in the Rust parent; the sidecar
already supports it.

## Consequences

### Length-prefixed framing, not JSON-encoded payloads

An extraction is tens of megabytes of JSON. Escaping it into a JSON string
field would double the cost for no benefit. The parent reads exactly
`payload_bytes` and never scans for a delimiter inside content — which matters
because the payload is JSON and therefore full of newlines.

### Three deadlocks the protocol has to dodge

All three are silent, and two were hit while building this:

1. **stdin read-ahead.** Iterating `sys.stdin.buffer` in Python engages
   read-ahead buffering: it blocks until the buffer fills or stdin reaches EOF,
   so the first request sits unanswered until the parent closes the pipe. Must
   be `readline()` in a loop.

2. **stderr backpressure.** The sidecar redirects its fd 1 to stderr so library
   chatter cannot corrupt the framing — which means every line Docling, torch
   and transformers print lands on stderr. A single conversion exceeds the pipe
   buffer, and a child blocked writing stderr never gets round to answering on
   stdout. **stderr must be drained continuously, on its own task, for the
   whole life of the child.**

3. **A silent child.** A sidecar that is alive but wedged is indistinguishable
   from one still working. Every request has a timeout and kills the child on
   expiry.

### stdout is hijacked at startup

Docling and its dependencies print to stdout under various conditions, and one
stray line corrupts the framing. The sidecar duplicates fd 1 to a private handle
used only by the protocol, sets it to binary mode (Windows text mode would
rewrite every `0x0A` in the payload and break the byte count), then points fd 1
at stderr.

### A parse failure is never swallowed

MyButler's `subprocess.rs` returns an empty string on failure so the indexer
treats the file as "no extractable text". **This app must not do that.** An
empty extraction and a failed extraction mean completely different things to the
appliance, and pretending a crash produced an empty document would submit a lie.
A failure propagates, the file is marked `extraction failed`, and the source is
sent alone for the appliance to parse. Fallback is never failure — but it must
be an *honest* fallback.

### Startup hardening is a precondition, not a courtesy

The sidecar refuses to start unless `TMPDIR`, `TEMP` and `TMP` all point at the
parent's private directory and the offline flags are set. All three temp
variables, because Python resolves them in that order and stops at the first one
set — a partial override leaves a stale value that some other library may
prefer. Containment that depends on resolution order is not containment. (The
first version of that test set only `TEMP` and `TMP`, and passed for the wrong
reason.)

### Docling's native output is the wire format

`DoclingDocument.export_to_dict()` serialised as UTF-8 JSON — the lossless
native representation. Markdown is a lossy render of it and would throw away
exactly the structure the appliance's chunker needs. Nothing between the sidecar
and the multipart body touches those bytes: no trimming, no re-serialising, no
normalising. The appliance's hash comparison and the parity bar both assume
byte-for-byte fidelity.
