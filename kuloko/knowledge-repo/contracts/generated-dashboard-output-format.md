# Generated Dashboard Output Format Contract

The chat UI supports an `Output Format` selector. `Default` keeps the existing chat behavior. `Dashboard` requests a structured dashboard JSON instead of free-form text by sending `output_format: "dashboard"` through the existing `/api/query` BFF to Node-RED.

Backend ownership: as of the Node-RED `output_format` patch, the dashboard schema prompt is built server-side in the `build prompt` Node-RED function. The UI may simply send the raw user question. For backwards compatibility with older UI builds that pre-bake the schema into `query`, the Node-RED `extract query` function strips the trailing block starting at `\n+You are a dashboard generator.` before embedding so retrieval is not polluted with schema keywords.

The user-visible chat message stores and displays only the original user prompt. Any pre-baked dashboard instructions are never shown in the textarea or user bubble.

## Dashboard Response Schema

When dashboard mode is requested, the backend/LLM should return only valid JSON with this shape, either as the existing `answer` string or as the response object itself:

```json
{
  "type": "dashboard",
  "id": "dash-abc123-unique-id",
  "title": "string",
  "executiveSummary": "string (1-2 sentences)",
  "widgets": [
    {
      "id": "string",
      "type": "chart",
      "chartType": "bar",
      "title": "string",
      "data": [],
      "xKey": "string",
      "yKey": "string",
      "config": {},
      "value": "string",
      "change": "string",
      "trend": "up",
      "headers": [],
      "rows": [],
      "content": "string"
    }
  ],
  "layout": {
    "type": "grid",
    "columns": 2
  }
}
```

Supported widget types are `chart`, `kpi`, `table`, and `text`. Supported chart types are `bar`, `line`, `pie`, `area`, `doughnut`, and `radar`.

## Backend Response Envelope

Node-RED returns the canonical dashboard JSON inside the existing `answer` string field, with extra metadata so the UI can detect dashboard responses and surface validation failures:

```json
{
  "answer": "<stringified canonical dashboard JSON>",
  "model": "qwen2.5:7b",
  "output_format": "dashboard",
  "dashboard_id": "dash-xxxxxxxx",
  "dashboard_error": null
}
```

If the model output cannot be parsed/validated, `answer` carries the raw model text and `dashboard_error` carries a human-readable reason. The UI falls back to its raw-text-with-warning rendering in that case.

When retrieval returns zero matching points the backend synthesizes a deterministic empty dashboard (`id: "dash-empty"`) with a single `text` widget so the UI still renders a valid dashboard instead of an error.

### Streaming variant

When the UI requests `Accept: text/event-stream` (the default for the chat composer's submit path via `/api/query/stream`), the same envelope is delivered as the `answer` frame of a Server-Sent Events stream — see `knowledge-repo/flows/query-pipeline.md` for the full event schema. The Zod validation and `parseDashboardPayload` flow on the UI side are unchanged: the final `answer.answer` string is still parsed and validated identically whether it arrives as a single JSON response or as the terminal frame of an SSE stream.

## Frontend Fallbacks

The frontend validates dashboard responses with Zod. If the JSON is malformed or does not match the schema, the chat shows the raw assistant response with a warning instead of rendering dashboard widgets.

Generated dashboard payloads are stored in browser `sessionStorage` by dashboard id so `/dashboard/[id]` can render the full-page view without a database migration. If the browser session does not contain the dashboard payload, the full-page route shows a clear empty state and a link back to chat.

## PDF Export

Status: deferred. See `dashboard-pdf-gap.md` for the gap entry, fallback behavior, and proposed implementation options.

The UI still calls:

```http
POST /api/dashboard/:id/pdf
Content-Type: application/json
```

with the dashboard payload in the body:

```json
{
  "dashboard": {}
}
```

The Next.js BFF proxies this to the Node-RED base URL at `/api/dashboard/:id/pdf`. Until the backend implementation lands, the BFF receives a non-200 response from Node-RED and the UI surfaces the backend error.

## Regeneration

The `Regenerate` action resends the original user prompt plus optional revision instructions through the same dashboard prompt builder and `output_format: "dashboard"`. The new validated dashboard replaces the prior dashboard message in the current chat thread.
