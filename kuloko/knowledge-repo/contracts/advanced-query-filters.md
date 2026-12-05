# Advanced Query Filters

The chat composer's **Advanced** panel lets users constrain retrieval by
filename terms, content terms, and file created / edited / ingested date
ranges. This documents the contract between the UI, kuloko-api, and
Node-RED.

## UI -> kuloko-api (`POST /api/query`)

The composer sends raw input under `filters` (all keys optional; the key is
omitted when the request has no active filters):

```json
{
  "query": "summarize q4 revenue",
  "chat_model": "qwen2.5:14b-instruct-q4_K_M",
  "top_k": 10,
  "filters": {
    "filenames": "invoice, q4 report",
    "contents": "net revenue, churn rate",
    "created_from": "2026-01-01",
    "created_to": "2026-03-31",
    "modified_from": "2026-01-01",
    "modified_to": "",
    "ingested_from": "",
    "ingested_to": "2026-07-01"
  }
}
```

Term syntax (shown to users in tooltips):

- Terms are comma-separated; whitespace around each term is trimmed, so
  spaces immediately after a comma are ignored.
- A multi-word entry before a comma is ONE term and must match as an exact
  contiguous phrase.
- Matching is case-insensitive substring matching (partial words match).
- Multiple terms are OR'd: an item qualifies when it matches ANY listed term.
- Filename terms and content terms are AND'd against each other (a hit must
  satisfy both fields when both are set), as are date ranges.

Parsing lives in `ui/src/lib/query/advancedFilters.ts` and is mirrored in
`backend/kuloko_api/query_filters.py`.

## kuloko-api (the enforcement)

`classified_retrieve` still runs first (clearance fan-out + compartment
predicate). Filters then narrow that already-gated hit list:

- `filenames` / `contents` become `filename_terms[]` / `content_terms[]`
  (lowercased, deduped, max 20 terms of 64 chars).
- Date ranges resolve against `document_classifications.created_at` (the
  only timestamp this appliance stores — filesystem created/edited stamps
  were never persisted). Rows above the caller's clearance rank and names in
  `hidden_document_names` are subtracted **before** the allow-list is built
  (D4: a hidden match is indistinguishable from no match).
- **An empty `allowed_sources` array is meaningful**: the range matched no
  visible documents, and retrieval must return zero hits.
- When filters are active, retrieval over-fetches (`top_k * 4`, capped at
  200) then recaps to the user's K.

The normalized object is also forwarded on the `/query-classified` handoff
so the flow can apply the same rules defensively:

```json
{
  "filters": {
    "filename_terms": ["invoice", "q4 report"],
    "content_terms": ["net revenue", "churn rate"],
    "allowed_sources": ["q4-report.pdf", "invoices-2026.csv"]
  }
}
```

## Node-RED (`scripts/patch-flows-advanced-filters.cjs`)

- `clsq002adapter` re-validates `filters` and stores them on
  `msg.query_opts.filters`.
- `fff006buildprompt` filters hits before prompting:
  - `filename_terms`: substring match against the hit's source basename.
  - `content_terms`: substring match against the hit's chunk text.
  - `allowed_sources`: exact basename match, also admitting split-PDF page
    children (`report.pdf` admits `report-page-0004.pdf`).
  - Survivors are re-capped to the requested K; zero survivors produces the
    standard "No matching documents." answer.
- `fff002extractquery` captures the same object on the unused Mike `/query`
  path so a direct caller cannot skip the adapter.

## Fallback behavior

- Date-resolution failures in kuloko-api log a warning and still apply
  filename/content terms (query succeeds).
- Requests without `filters` behave exactly as before this feature.
- An un-patched flow ignores `filters` harmlessly (unknown body key).
