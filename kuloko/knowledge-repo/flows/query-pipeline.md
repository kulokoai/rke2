# Query Pipeline

## Goal

Serve `POST /query` with retrieval-augmented answers from indexed documents.

## Endpoint

- Method: `POST`
- Path: `/query`

## Request Parsing

Accepted body forms:

- Plain string query
- JSON object with:
  - `q` or `query`
  - optional `top_k` or `topK`
  - optional `use_7b` (boolean)
  - optional `chat_model` or `chatModel` in `{3b,7b,14b}`
  - optional `output_format` or `outputFormat` in `{default,dashboard}` (defaults to `default`)

Normalization:

- Trims whitespace
- Collapses repeated spaces
- Replaces smart quotes and long dashes

If empty query:

- Logs error and terminates flow early.

When `output_format = "dashboard"`:

- Backend owns the dashboard schema prompt scaffolding. The embedding step sees only the cleaned user question.
- For backwards compatibility with older UI builds that pre-baked the schema into `query`, the trailing block starting at `\n+You are a dashboard generator.` is stripped before embedding (a `node.warn` records when the strip ran).

## Retrieval Plan Selection

1. Embed query using Ollama:
   - `POST http://ollama:11434/api/embeddings`
   - model `nomic-embed-text`
2. Build Qdrant request(s):
   - default mode: hybrid search (2 requests)
   - billing-total intent: broad scroll mode (1 request)
   - `output_format = "dashboard"` forces hybrid search and floors `topK` at 60 (the broad billing-scroll path is intentionally bypassed so dashboards do not summarize 200k-row scrolls).

### Billing-Total Intent Detection

Heuristic triggers when query contains:

- total-like words (`total`, `sum`, `grand total`, `how much`, etc.)
- billing-like words (`bill`, `invoice`, `amount`, `due`, etc.)

If matched:

- Qdrant mode = `scroll`
- high limit (bounded between 30k and 200k)
- bypasses hybrid merge and goes straight to prompt build

### Hybrid Search

Two requests are sent in parallel:

- Vector-only:
  - `qdrant_mode = search`
  - payload includes `vector`, `limit`, `with_payload`
- Vector + keyword filter:
  - same as above plus `filter.should` text matches from query tokens

Both call:

- `POST http://qdrant:6333/collections/rag-docs/points/{{{qdrant_mode}}}`

## Ranking Merge (RRF)

- Waits for both retrieval responses.
- Reciprocal Rank Fusion constant `K=60`.
- Produces one merged ranked list.
- Output topK:
  - if request `top_k` given: bounded to 30..300
  - else default target 150

## Prompt Construction

Input:

- merged retrieval results (or scroll results)
- selected model preference
- normalized query

Context shaping:

- Max 4 chunks per source file.
- Total context cap:
  - default 16000 chars
  - `14b` reduced to 10000 chars (with smaller context option)

Model selection:

- default: `qwen2.5:3b`
- explicit: `qwen2.5:7b` or `qwen2.5:14b`
- legacy bool `use_7b` also supported

Generation options:

- temperature and token budget vary by model.

## Deterministic Billing Answer Path

If billing-total intent (and `output_format != "dashboard"`):

- Extracts amount candidates from retrieved text lines.
- Uses line-scoring to prioritize “amount due/total due” semantics.
- Selects strongest amount per source.
- Computes sum directly.
- Sets `msg.direct_answer` and `msg.direct_sources`.

This avoids model arithmetic drift for invoice-sum queries.

The deterministic billing path is intentionally skipped for dashboard mode so dashboards always produce a JSON document instead of a single dollar-figure scalar.

## Dashboard Mode

When `output_format = "dashboard"`:

- Embedding uses the cleaned user question (legacy schema block stripped).
- Retrieval is forced to hybrid search with a `topK` floor of 60.
- `build prompt` constructs a server-owned dashboard prompt that includes the contract schema (`type`, `id`, `title`, `executiveSummary`, `widgets[]`, `layout`) and the retrieved context. A server-generated `dash-<8 chars>` id is injected and recorded on `msg.dashboard_id`.
- Generation options are tuned for structured JSON: `format: "json"` (Ollama strict-JSON mode), `temperature: 0.2`, `num_predict: 1500`, `num_ctx: max(existing, 6144)`. `msg.requestTimeout = 120000` gives 7B/14B models headroom.
- If retrieval returns zero points (or the context shaper produces an empty context), the flow synthesizes a `dash-empty` dashboard with a single `text` widget explaining no documents matched, instead of returning a non-JSON error string.
- `format response` parses `payload.response` (already JSON when `format:"json"` worked), tolerates accidental ``` ```json ``` ``` fences, validates required fields, and injects `msg.dashboard_id` if the model omitted `id`.

## 14B Default-Chat Tone Profile

The `qwen2.5:14b` default-chat branch in `build prompt` uses a softened-factual template (no rigid "exactly two lines" format) so responses read like a knowledgeable colleague rather than a CLI tool. Key properties:

- **Length budget**: 3 to 5 sentences. Enforced by prompt wording plus `num_predict: 360`.
- **Sampling**: `temperature: 0.25`, `top_p: 0.9`, `repeat_penalty: 1.05`. Warmer than the strict default (`0.1`) but still grounded enough to avoid hallucination on numeric questions.
- **Groundedness**: prompt forbids invented figures/dates/names; instructs the model to suggest a missing document when context is insufficient instead of refusing outright.
- **No embedded `Sources:` trailer**: the prompt explicitly tells the model NOT to append a sources line, because the UI now renders sources as a clickable count pill that opens a grouped source drawer (see `ui/src/components/chat/KulokoChatShell.tsx`). As a defensive safety net, the BFF (`/api/query` and `/api/query/stream`) calls `stripSourcesTrailer()` from `ui/src/lib/chat/answerCleanup.ts` to remove any leftover trailing `Sources: ...` line whenever the enriched sources array is non-empty.
- **Scope**: applies only to default chat. Dashboard mode and the deterministic billing-total shortcut keep their strict templates. The original strict 2-line format is preserved as the fallback for any non-3b / non-14b model that is wired in later (or called directly against Node-RED).

To re-apply this prompt after a fresh `flows.json` import, run `node scripts/patch-flows-14b-tone.cjs` from the repo root. The script is idempotent.

## Sources Passthrough (default chat)

For default-chat responses the `sources` array on the final JSON payload is built in two stages:

1. `build prompt` derives `msg.retrieved_sources` from the deduplicated retrieval set (`limited`) so it always reflects the documents the model was shown. It also derives `msg.retrieved_sources_scored = [{source, score}]` from each source's best Qdrant hit.
2. `format response` returns `sources = direct_sources` when the deterministic billing-total path fired; otherwise it applies the relevance filter below.

This passthrough is what makes the UI count pill and source drawer render. Without it the BFF sees `sources: undefined`, the UI shows no pill, and the BFF safety nets never fire.

To re-apply after a fresh `flows.json` import, run `node scripts/patch-flows-sources-passthrough.cjs` (idempotent).

## Source Relevance Filter (default chat, hybrid)

Top-K retrieval is intentionally noisy (typically 10-30 chunks across many documents). Returning every unique filename as a "source" buries the actually-used document in unrelated hits. The pipeline therefore applies a hybrid relevance filter in `format response`:

1. **Model self-attribution**: the 14b prompt instructs the model to terminate its answer with a hidden control tag:

   ```
   <used>filename1,filename2</used>
   ```

   `format response` parses the tag with `/<used>\s*([^<]+?)\s*<\/used>\s*$/i`, strips it from the user-visible answer, and intersects the parsed filenames with `retrieved_sources_scored` (the intersection guards against hallucinated filenames).

2. **Dynamic top-N fallback**: when the model omits the tag or its picks don't intersect retrieval, the pipeline keeps every source whose best Qdrant score is at least 75% of the highest score in the set, capped at 5.

3. **Last-resort fallback**: if no scores were captured (legacy retrieval), the first 5 entries of `retrieved_sources` are used so the UI still has something to show.

The `<used>` tag is a machine-only marker; it must never appear in user-visible text. As a safety net for the case where Node-RED has not yet been re-imported, the BFF (`ui/src/lib/chat/answerCleanup.ts`) also strips a trailing `<used>...</used>` via `stripUsedTag()`, applied as part of the broader `cleanupAnswer()` pass that also removes any leftover `Sources: ...` trailer.

To re-apply after a fresh `flows.json` import, run `node scripts/patch-flows-source-relevance.cjs` (idempotent).

## Image Context Block (default chat, image-caption ingest)

When the user has any indexed image assets (standalone uploads or images
extracted from PDFs - see [`ingestion-image-captioning.md`](./ingestion-image-captioning.md)),
`fff006buildprompt` partitions the retrieved hits into text and image groups
based on `payload.chunk_type === 'image_caption'`.

- `textHits` drives the regular `Context:` block (unchanged behavior).
- `imageHits` (capped at `MAX_IMAGE_HITS`, default 6, deduped by source) drives
  a second block injected into the 14B prompt **only**:

  ```
  AVAILABLE IMAGES (cite as [IMG-n]):
  [IMG-1] source=architecture.png caption="High-level Azure landing-zone diagram"
  [IMG-2] source=invoice_q3.pdf page=2 caption="Bar chart of monthly spend"
  ...
  ```

- A new instruction line in the 14B prompt teaches the model the `[IMG-n]`
  and `[IMG-1,2,3]` grammar described in
  [`contracts/answer-image-envelope.md`](../contracts/answer-image-envelope.md).

A parallel `msg.image_manifest` map (`{ "1": meta, "2": meta, ... }`) is
persisted so `fff008formatresponse` can resolve cited tokens without
re-querying Qdrant. The format-response node scans the final answer for
`[IMG-(\d+(?:,\d+)*)]`, looks each number up in the manifest, and attaches
the resolved assets to `msg.payload.images`. Unknown numbers are dropped.

The full `images[]` envelope is documented in
[`contracts/answer-image-envelope.md`](../contracts/answer-image-envelope.md).

## Response Formatting

Default mode (`output_format = "default"`) final response JSON:

- `answer` (string)
- `model` (string)
- optional `sources` array for direct deterministic path

Dashboard mode (`output_format = "dashboard"`) final response JSON:

- `answer` (string containing the canonical dashboard JSON; the UI parses it with `parseDashboardPayload`)
- `model` (string)
- `output_format`: `"dashboard"`
- `dashboard_id` (string or `null`)
- `dashboard_error` (string, only when validation/parse failed; `answer` then carries the raw model output and the UI falls back to a warning + raw text)

Common headers/status:

- `Content-Type: application/json`
- `Access-Control-Allow-Origin: *`
- `statusCode: 200`

## Streaming Mode (Server-Sent Events)

The `/query` flow supports two response modes selected by the `Accept` header:

- `Accept: application/json` (or anything other than `text/event-stream`): existing single-shot JSON response. No protocol change.
- `Accept: text/event-stream`: incremental Server-Sent Events stream. Each pipeline stage emits a `data:` frame as it completes; the final answer arrives in an `answer` frame followed by a terminator `done` frame, after which the connection is closed.

Detection happens in `extract query`: if the header matches `text/event-stream`, `msg.streamMode = true` is set, the response writer (`msg.res._res`) is reconfigured with SSE headers (`Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`), and the `received` event is written before embedding starts. Subsequent function nodes write additional `stage` frames as they execute. `format response` writes the final `answer` and `done` frames, calls `msg.res._res.end()`, and returns `null` so the existing `http response` node is bypassed for that flow.

### Event schema

Each `data:` frame is a single JSON object terminated by a blank line (`\n\n`).

| Type | When emitted | Required fields | Optional fields |
|------|--------------|-----------------|-----------------|
| `stage` (`name: "received"`)     | `extract query` after SSE init | `type`, `name`, `ts` | — |
| `stage` (`name: "embedded"`)     | `build qdrant search` start | `type`, `name`, `ts` | — |
| `stage` (`name: "retrieved"`)    | `merge RRF` end OR `scroll or join` scroll path | `type`, `name`, `ts`, `count` | — |
| `stage` (`name: "generating"`)   | `build prompt` end (only for paths that call Ollama) | `type`, `name`, `ts`, `model`, `mode` | — |
| `answer`                         | `format response` end | `type`, `answer`, `model` | `sources`, `output_format`, `dashboard_id`, `dashboard_error` |
| `done`                           | `format response` end (immediately after `answer`) | `type`, `ts` | — |

Skipped paths:

- The deterministic billing-total path (no Ollama generation) emits `received`, `embedded`, `retrieved`, and `answer`/`done` only.
- The dashboard empty-result fast-path (`dash-empty`) emits `received`, `embedded`, `retrieved` (with `count: 0`), and `answer`/`done` only.
- Heartbeats are not emitted; the `X-Accel-Buffering: no` header keeps proxies from coalescing the actual stage frames.

### Backward compatibility

A client that sends `Accept: application/json` (or omits the header) sees the unchanged single-shot response. The streaming code paths only run when `msg.streamMode` is true, so older callers (curl, the legacy non-streaming Next.js BFF) are unaffected.

### BFF proxy

The Next.js BFF exposes both:

- `POST /api/query` — non-streaming proxy (unchanged contract).
- `POST /api/query/stream` — sets `Accept: text/event-stream` upstream, tees the SSE stream so it can both forward bytes verbatim to the browser and observe the `answer` frame to record telemetry (`createQueryEvent`/`finalizeQueryEvent`/`logAuditEvent`). If the upstream replies with JSON instead of SSE (e.g. an older `flows.json`), the BFF falls back to the single-shot path automatically.

## Upgrade Opportunities

- Replace heuristic billing intent with intent classifier.
- Add confidence score and fallback policy for low-recall retrieval.
- Add source citation normalization for all responses, not only deterministic path.
- Support conversational memory/session IDs.
