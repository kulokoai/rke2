# Ingestion Pipeline

## Goal

Convert files from `pending/` into indexed Qdrant points, then move processed files out of `pending/`.

## Flow Stages

## 1) Discover Pending Files

- `inject` repeats every 30 seconds (tuned by `patch-flows-ingest-tuning.cjs`).
- `exec` runs:
  - `ls -1 /mnt/data/shared/rag-files/pending`
- Function parses newline output into `msg.files`, capped at `INGEST_MAX_FILES_PER_POLL` (default 64) per cycle so huge `pending/` backlogs drain gradually.
- `split` emits one filename per message.
- Rate limiter: `2 files / 1s` (tuned by deploy patch).
- Validate step enforces `INGEST_MAX_INFLIGHT` (default 32): when full, files stay in `pending/` and retry on the next poll (backpressure).

### Inputs

- File names present in `pending/`.

### Outputs

- One message per filename.

## 2) Validate + Lock + Build Paths

Function checks filename safety:

- Rejects empty names, `/`, and `..`.
- Uses flow context lock key: `_ingestInflight_<filename>`.
- 25-minute in-flight lock timeout.

Adds:

- `msg.filename`
- `msg.filepath` = `pending/<filename>`
- `msg.processed` = `processed/<filename>`
- `msg._ingestLockKey`

## 2.5) Per-MediaKind Router (post `Read file`)

After `7d318716ea34ab0f` (file in) reads the binary, `rt_set_strategy_pending`
re-derives `msg.chunk_strategy` from the filename extension. The
`rt_kind_switch_pending` switch then dispatches:

| `chunk_strategy` | Branch wired to                            | What it does                                        |
|------------------|--------------------------------------------|-----------------------------------------------------|
| `tabular`        | `rt_tabular_chunker` → `aaa001splitchunks` | Parses CSV/TSV in-process; produces `tabular-schema` + `tabular-full` (if ≤ 8K chars) + `tabular-row` chunks (5-row batches). Bypasses Docling. |
| `text`           | `rt_text_chunker` → `aaa001splitchunks`    | Sliding-window chunker (MAX=1800, OVERLAP=200). Bypasses Docling. |
| (default)        | `51bbf359af917365` (Docling multipart)     | Existing PDF/Docling path (unchanged).              |

Both new chunkers set `msg.source_file` (the bare filename) so downstream
nodes see the same field shape the Docling path produces in `0ef066d25335f7f2`.

Chunk objects produced by the new chunkers carry an extra `type` field
(`tabular-schema` / `tabular-full` / `tabular-row`). The patched
`aaa002buildembedreq` honors this field and passes it through to Qdrant
`payload.chunk_type`, so retrieval can filter by tabular semantics later.

## 3) Read and Submit to Docling

(PDF and any other unrouted extensions only — see §2.5.)

- `file in` reads binary content from `msg.filepath`.
- Function creates multipart body:
  - field `files` with binary
  - field `options` from `patch-flows-docling-hybrid.cjs`:
    - **Two-pass** (`DOCLING_TWO_PASS_OCR=1`, default): fast pass `do_ocr:false`, then OCR retry if text is empty or below `DOCLING_OCR_RETRY_MIN_CHARS`
    - **OCR pass** uses hybrid settings: `do_ocr:true`, `force_ocr:false`, `table_mode:fast`, `pdf_backend:dlparse_v2`
- HTTP POST:
  - `http://docling.rag.svc.cluster.local:5001/v1/convert/file/async`

Expected response:

- JSON with `task_id`.

If `task_id` missing:

- Route to failure handler.

## 4) Poll Docling Status

- Delay 5s between polls.
- GET:
  - `http://docling.rag.svc.cluster.local:5001/v1/status/poll/{{task_id}}`
- Switch on `payload.task_status`:
  - `success` -> fetch result
  - `failure` -> failure handler
  - else (`pending`) -> delay/poll again

Retry handler for poll network errors:

- Retries up to 6 times for `ECONNREFUSED`/`ECONNRESET`.
- Non-retryable or exhausted -> failure handler.

## 5) Fetch Result + Prepare Text

- GET:
  - `http://docling.rag.svc.cluster.local:5001/v1/result/{{task_id}}`
- Text extraction fallbacks:
  - `document.md_content`
  - `document.text`
  - `document.content`
- Strips embedded base64 image blobs.
- Normalizes line breaks and paragraph spacing.

Chunking strategy:

- Constants:
  - `MAX=1800 chars`
  - `OVERLAP=200 chars`
- For docs <= 8000 chars:
  - index one `full` chunk + multiple `fragment` chunks
- For longer docs:
  - index only fragments

Payload shape after chunking:

- Array of objects:
  - `{ t: "<chunk text>", full: true|false }`

## 6) Embed + Upsert

- Split array into one message per chunk.
- Rate limit embedding to 5 chunks/second.
- Build embedding request:
  - model `nomic-embed-text`
  - prompt `chunk text`
  - truncate long chunk text to 6000 chars
- POST `http://ollama:11434/api/embeddings`
- Build Qdrant upsert request:
  - collection `rag-docs`
  - point vector = embedding
  - payload:
    - `text`
    - `source`
    - `chunk_index`
    - `chunk_type` (`full` or `fragment`)
- PUT `http://qdrant:6333/collections/rag-docs/points`

## 7) Finalize File State

On last chunk only:

- Build shell command to:
  - `mkdir -p processed/`
  - `mv pending file -> processed`
- Execute via `bash -lc`.
- Clear in-flight lock.

On failure anywhere:

- Build shell command to:
  - `mkdir -p failed/`
  - `mv pending file -> failed`
- Execute via `bash -lc`.
- Clear in-flight lock.

## Message Fields Used Across Stages

- `msg.filename`
- `msg.filepath`
- `msg.processed`
- `msg.source_file`
- `msg.parts` (split metadata)
- `msg.chunk_text`
- `msg.chunk_type`
- `msg._ingestLockKey`
- `msg.task_id`
- `msg.task_status`

## Document-State Callbacks

Five integration points emit Server-to-Server callbacks to the BFF
(`POST /api/ingestion/events/internal`) so the Document table reflects
real-time pipeline state. Each emit point is a small bridge function
(`cb_set_<stage>`) wired in PARALLEL to the existing flow — never
replacing existing wires, only adding to them — that sets `msg.callback`
then forwards to the master `cb_emit` function.

| Stage        | Bridge node             | Wired in parallel to existing output of |
|--------------|-------------------------|------------------------------------------|
| `queued`     | `cb_set_queued`         | `f6ccd67155eac7a5` (Validate + Lock)     |
| `extracting` | `cb_set_extracting`     | `0c52117d087235f8` (set Docling URL)     |
| `embedding`  | `cb_set_embedding`      | `0ef066d25335f7f2` (chunk text), success branch only |
| `indexed`    | `cb_set_indexed`        | `eee005movedmsg` (file moved to processed) |
| `failed`     | `cb_set_failed`         | `eee101prepfailed` (failure handler)     |

`cb_emit` HMAC-signs the body using `INGESTION_CALLBACK_SECRET` and POSTs
to `BFF_CALLBACK_URL/api/ingestion/events/internal` with 5-attempt
exponential backoff (0, 1s, 2s, 5s, 15s). Final-failure drops the event
with a `node.warn`; the next stage transition will still reconcile state
on the BFF side. See
`knowledge-repo/contracts/document-state-tracking.md` for the full envelope
and idempotency contract.

Note: `extracting` only fires for the Docling path (it lives between
`set Docling URL` and the Docling POST). The tabular and text branches do
not currently emit `extracting` because their conversion step is in-process
and short-lived; they go directly from `queued` to `embedding`. The state
machine handles out-of-order forward stages cleanly.

## Upgrade Opportunities

- Persist ingest locks in Redis to survive restarts.
- Add embed and upsert retry/backoff logic.
- Add deterministic document ID hashing for idempotent upserts.
- ~~Track per-file ingest status in a durable store~~ — done; see Document model.
- Have the tabular/text branches also emit `extracting` callbacks for
  symmetry with the Docling path. Currently they jump straight to
  `embedding`.
- Wire dead-letter logging in `cb_emit` (write dropped callbacks to a
  local file the BFF can replay).
