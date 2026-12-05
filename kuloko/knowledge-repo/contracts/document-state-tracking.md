# Production Document State Tracking — Contract & Architecture

This document defines the canonical contract for tracking documents through
the ingestion pipeline. It is the source of truth for:

- The `Document` and `IngestionAttempt` Prisma models
- The Node-RED → BFF callback envelope
- The per-`MediaKind` ingestion strategy
- The state machine driving the UI status board

Designed for multi-million-document corpora. Schema is intentionally
Postgres-portable; SQLite is the current store.

---

## 1. Identity Model

A document's canonical identity is its **content hash**, not its filename.

```
Document.id           = cuid (opaque PK, used by the UI and APIs)
Document.contentHash  = "sha256:<hex>" (UNIQUE — dedup key)
Document.displayName  = filename (mutable, current label only)
```

**Why content hash:**
- Re-uploading the same content is idempotent (same row, retryCount++).
- Renaming a file does not fork the record.
- Two users uploading the same file collapse to one Document.
- Integrity can be verified at any time by re-hashing the on-disk file.

**Hash computation:** the BFF computes SHA-256 by streaming the request body
through `crypto.createHash('sha256')` while forwarding to Node-RED. No
double-buffering of file bytes; safe for multi-GB uploads.

---

## 2. State Machine

```
                        ┌── rejected   (file-type / size / unsupported kind)
                        │
upload → landed ──→ queued ──→ extracting ──→ embedding ──→ indexed
                       ↓           ↓             ↓             ↓
                    failed ←───────┴─────────────┴─────────────┘
                       │
                       └── retry ──→ queued
                                                        ↓
                                                    archived
```

**State definitions:**

| State        | Meaning                                                  | Set by         |
|--------------|----------------------------------------------------------|----------------|
| `landed`     | File written to landing/, awaiting routing               | BFF (upload)   |
| `rejected`   | Guard failed OR media kind not supported in this build   | BFF or Node-RED|
| `queued`     | Poller picked file up, sitting in pending/               | Node-RED       |
| `extracting` | Converter running (Docling / CSV parser / Whisper)       | Node-RED       |
| `embedding`  | Chunks produced, embedding pass running                  | Node-RED       |
| `indexed`    | Upserted to Qdrant, `chunkCount` reflects real upserts   | Node-RED       |
| `failed`     | Stage threw; `errorStage` + `errorMessage` populated     | Node-RED       |
| `archived`   | Soft-deleted; preserved for historical reporting         | UI / API       |

**Transition rules:**
- Forward-only except `failed → queued` (manual retry / scheduled reindex)
  and `indexed → archived` (soft delete).
- All transitions update `lastTransitionAt` and bump the `IngestionAttempt`
  row for the current attempt.
- `retryCount` increments on `failed → queued`.
- `attemptNumber` increments per new attempt (not per state change).

---

## 3. MediaKind & Ingestion Strategy

`MediaKind` is the dispatch key. Each kind has a single owning Node-RED branch
and a single chunk-type vocabulary.

| MediaKind         | Extensions                  | Extractor          | Chunk types                                  | Status (this build) |
|-------------------|-----------------------------|--------------------|----------------------------------------------|---------------------|
| `document_pdf`    | pdf                         | qpdf split→Docling | `full`, `fragment`                           | LIVE                |
| `document_office` | docx, pptx, odt, html       | Docling            | `full`, `fragment`, `slide`                  | SCAFFOLDED          |
| `document_text`   | txt, md, rtf                | direct read        | `full`, `fragment`                           | LIVE                |
| `tabular`         | csv, tsv, xlsx              | parser             | `tabular-schema`, `tabular-full`, `tabular-row` | LIVE             |
| `image`           | png, jpg, jpeg, gif, webp   | Docling OCR        | `ocr-text`, `caption`                        | SCAFFOLDED          |
| `video`           | mp4, mov, mkv, webm         | Whisper (planned)  | `transcript-segment` (with start/end ms)     | SCAFFOLDED          |
| `audio`           | mp3, wav, m4a, flac         | Whisper (planned)  | `transcript-segment`                         | SCAFFOLDED          |
| `unknown`         | (anything else)             | n/a                | n/a                                          | rejected at upload  |

**SCAFFOLDED** means: the schema, upload guard, router, and UI all support the
kind today, but the Node-RED ingestion branch terminates with a `failed`
callback containing `errorStage: "guard"` and a clear `errorMessage` such as
`"video ingestion not yet implemented in this build; document recorded for
future processing"`. When the future ingestion branch is wired, no schema
or UI changes are required — only flows.json edits.

**Adding a new MediaKind in the future:**
1. Add the enum value to `prisma/schema.prisma` (migration).
2. Map extensions in `ui/src/lib/ingestion/mediaKind.ts`.
3. Wire the Node-RED branch.
4. (Optional) Add a kind-specific badge color in `ui/src/components/documents/`.

---

## 4. Node-RED → BFF Callback Contract

The callback is the only mechanism by which Node-RED updates `Document.state`.
The BFF never polls Node-RED or the filesystem for state.

**Endpoint:** `POST /api/ingestion/events/internal`

**Headers:**
```
Content-Type: application/json
X-Ingestion-Source: node-red
X-Signature: sha256=<hex>     // HMAC-SHA256 of raw body using INGESTION_CALLBACK_SECRET
X-Idempotency-Key: <uuid>     // optional; used to dedupe replays
```

**Body:**
```json
{
  "contentHash": "sha256:abc123...",
  "displayName": "10_marketing_channel_roi.csv",
  "stage": "queued|extracting|embedding|indexed|failed",
  "attemptNumber": 1,
  "chunkCount": 42,
  "errorStage": "ollama",
  "errorMessage": "embedding service timeout after 30s",
  "occurredAt": "2026-05-15T20:00:00.000Z"
}
```

**Required fields:** `contentHash` OR `displayName` (one is sufficient; both
preferred), `stage`, `occurredAt`.

**Optional fields:** `attemptNumber` (defaults to current attempt or 1),
`chunkCount` (required when `stage=indexed`), `errorStage` + `errorMessage`
(required when `stage=failed`).

**Response:**
- `204 No Content` — accepted (whether new or idempotent replay)
- `400 Bad Request` — malformed body
- `401 Unauthorized` — missing or invalid HMAC
- `404 Not Found` — no matching Document (BFF logs and returns 204 to avoid
  retry storms; the audit log records the orphan event)

**Authentication:** HMAC-SHA256 of the **raw request body** using a shared
secret in `INGESTION_CALLBACK_SECRET` (env var; min 32 random bytes,
base64-encoded). Constant-time comparison on the BFF.

**Idempotency:** the BFF uses `(contentHash, stage, occurredAt)` as a
deduplication key. Same event re-posted is a no-op (200/204 returned).

**Retry semantics in Node-RED:** wrap each callback POST in a `catch + delay`
loop with exponential backoff: 1s, 2s, 5s, 15s, 60s. After 5 failed attempts,
log the event to a local file (`/data/ingestion-callback-deadletter.log`) and
move on. The next stage transition will still update state, so a single dropped
callback degrades but does not break the system.

---

## 5. Per-Attempt History (`IngestionAttempt`)

```
IngestionAttempt
  id              cuid PK
  documentId      FK → Document.id (CASCADE delete)
  attemptNumber   1..N (UNIQUE per documentId)
  state           started | extracting | embedding | indexed | failed
  startedAt       DateTime
  completedAt     DateTime?
  durationMs      Int?
  chunkCount      Int?
  errorStage      String?
  errorMessage    String?
  triggeredBy     "user:<id>" | "poller" | "schedule" | "callback-retry"
```

**Why a separate table:**
- Keeps the Document row stable (one row per file, period).
- Enables "show me the history of this document" without scanning audit logs.
- Bounded growth: pruning old attempts is independent of the Document.

**When a new attempt is created:**
- BFF creates attempt #1 when Document is first persisted (`landed`).
- Node-RED's `queued` callback creates attempt N+1 if the previous attempt
  was in a terminal state (`indexed` or `failed`); otherwise updates
  attempt N in place.

---

## 6. Vector Source Key

`Document.vectorSourceKey` is the value stored in Qdrant `payload.source` for
all chunks belonging to this Document. By convention:

```
vectorSourceKey = displayName  // for direct uploads
vectorSourceKey = "<sourceLabel>/<relativePath>"  // for folder-scanned files
```

This lets the BFF compute Qdrant ground truth for a Document by issuing:

```
POST /collections/rag-docs/points/count
{
  "filter": { "must": [{ "key": "source", "match": { "value": "<vectorSourceKey>" } }] },
  "exact": false
}
```

The result is the actual chunk count in Qdrant — independent of what
`Document.chunkCount` says. Drift between the two is the canonical signal that
something is wrong (re-ingest needed, stale rows, or Qdrant data loss).

---

## 7. Scaling Notes

**SQLite → Postgres: DONE, and not the way this section predicted.** Rather than
switching Prisma's provider, B4 removed Prisma and next-auth from the UI
entirely and WP6 moved persistence into `kuloko-api` against the control-plane
Postgres (`backend/alembic/versions/0002_ui_persistence.py`). The Prisma table
and column names used throughout this document describe the **retired** model;
read them as history, not as the current schema.

**Cursor pagination, not offset.** All Document list endpoints use
`(updatedAt, id)` as the cursor. Offset becomes O(N) past the first few pages;
cursor stays O(log N).

**Audit log retention.** Still unbounded, now in Postgres: `ingestion_events`
and `audit_log` have no pruning. `auto/retention.sh` targets the retired SQLite
file and is a no-op, so `RETENTION_DAYS` has no effect. Tracked in
`knowledge-repo/operations/retention-todo.md` and in the port backlog
(`docs/MAIN-NEW_gbox2_Consolidation_Record.md` §4).

**Reconciliation.** A nightly job (out of scope for this build, documented as
future work) walks Qdrant in pages, compares `chunkCount` to ground truth, and
flags Documents with drift > 0 as `state=failed, errorStage="reconciliation"`
for manual review.

**Backpressure.** Node-RED's existing `pending/` poller is the natural
backpressure point. The BFF's callback endpoint is rate-limited (planned: 100
req/s per source) so a callback storm does not impact user traffic.

---

## 8. Migration & Backfill

The migration (`20260515211953_production_document_tracking`) is **forward-only**.
Existing `IngestionEvent` rows are not backfilled into `Document`. Rationale:

- Backfill from event-log heuristics is unreliable (no contentHash).
- Existing rows in IngestionEvent retain their meaning (audit log).
- New uploads start producing accurate `Document` rows immediately after
  Phase 2 ships.

To repopulate the catalog from existing files on disk after deploy, this planned
`scripts/backfill-documents.cjs` would walk `processed/` and Qdrant, computing
hashes and inserting Document rows in `state=indexed`. **It was never built
against this model and the stub has been removed** — the SQLite catalog it
targeted no longer exists. If catalog repopulation is still wanted it needs a
kuloko-api implementation.
