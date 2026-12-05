# Upload Pipeline

## Goal

Accept user file uploads and stage documents for ingestion.

## Endpoint

- Method: `POST`
- Path: `/upload`
- `http in` node has upload enabled.

## Processing Steps

1. Parse uploaded files from `msg.req.files`.
2. Normalize file list shape (array/object variations).
3. Select first file in the list.
4. Write file buffer to:
   - `/mnt/data/shared/rag-files/landing/<originalname>`
5. Respond immediately with:
   - `{ ok: true, filename, size }`

## PDF Split Path (conditional)

After write success, PDF files go through `ppp001splitpdf` (conditional route):

- Env `PDF_PAGE_SPLIT` (`conditional` | `always` | `never`), `PDF_SPLIT_MIN_PAGES` (default `80`), optional `PDF_SPLIT_MAX_MB`.
- **`conditional` (default):** `qpdf --show-npages` inspects the landing file. If pages ≤ threshold and size is within `PDF_SPLIT_MAX_MB` (when set), the whole PDF is copied to `pending/` (one ingest job). Otherwise:
  - `qpdf --split-pages "<landing/file.pdf>" "<pending/base-page-%d.pdf>"` via `bash -lc`.
- **`always`:** always page-split (legacy behavior).
- **`never`:** always copy whole PDF to `pending/`.
- Original PDF remains in `landing/` in all cases.
- Ingestion loop later processes files from `pending/`.

Non-PDF files:

- Split step is skipped.

## Per-MediaKind Router (post `save to landing`)

After `ooo003writefile` (save to landing), the file fans out to:

1. `ooo004response` — HTTP 200 reply (unchanged).
2. `rt_set_strategy_upload` → `rt_kind_switch_upload` (NEW, see below).

The router function `rt_set_strategy_upload` derives `msg.chunk_strategy` from
the file extension using the table in `scripts/patch-flows-document-tracking.cjs`
(synced with `ui/src/lib/ingestion/mediaKind.ts`). The switch then dispatches:

| `chunk_strategy`     | Branch wired to                            | Behavior                                 |
|----------------------|--------------------------------------------|------------------------------------------|
| `docling-pdf`        | `ppp001splitpdf` → pending or `ppp002execsplit` | Conditional whole-file queue or qpdf page-split |
| `tabular`            | `rt_copy_to_pending_cmd` → exec → debug    | `cp landing/file → pending/file`         |
| `text`               | `rt_copy_to_pending_cmd` → exec → debug    | `cp landing/file → pending/file`         |
| `scaffolded-reject`  | `cb_set_rejected_kind` → `cb_emit`         | Emits `failed` callback to BFF; file stays in `landing/` |
| (no match)           | (drop)                                     | BFF guard should have already rejected   |

Adding a new MediaKind:

1. Add the extension → strategy mapping to `EXTENSION_STRATEGY` in
   `scripts/patch-flows-document-tracking.cjs` and to `mediaKind.ts`.
2. Add a switch case to `rt_kind_switch_upload`.
3. Add a downstream branch (chunker / converter / etc.).
4. Re-run `node scripts/patch-flows-document-tracking.cjs` (idempotent).

## Document-State Callback (post save-to-landing)

The upload pipeline does NOT emit a `landed` callback — the BFF persists the
`Document` row at upload time before forwarding bytes to Node-RED. The first
Node-RED-emitted callback for a file is `queued` (see ingestion-pipeline.md).

For scaffolded media kinds the router emits a `failed` callback immediately
via `cb_set_rejected_kind` → `cb_emit` so the BFF marks the document
`state=rejected` with a clear `errorMessage`.

## Failure Behaviors

- Missing files:
  - responds with 400 and JSON error.
- Empty file list:
  - responds with 400 and JSON error.
- qpdf failures:
  - logged via debug/status messages; upload HTTP response is already returned as success once file write completed.
- Unsupported extension:
  - BFF guard rejects at upload time (415); file never reaches Node-RED.
  - If somehow a file with an unknown extension lands here, the router drops
    it with a node.warn — no downstream processing occurs.

## Operational Notes

- Upload endpoint currently reports success before split success is guaranteed.
- File-type validation is done at the BFF (extension allowlist + MIME sniff
  + size cap), and re-derived in the router for defense-in-depth.
- Naming collisions overwrite existing file in `landing/` (`overwriteFile: true`).
- The Document table (BFF) keys on SHA-256 content hash so re-uploads dedupe
  even when filenames collide.

## Upgrade Opportunities

- Return asynchronous job status to BFF (in progress — see callback contract
  in `knowledge-repo/contracts/document-state-tracking.md`).
- Implement scaffolded MediaKind branches (DOCX/PPTX via Docling, CSV/XLSX via
  xlsx module, video/audio via Whisper). Each is a single new router branch.
