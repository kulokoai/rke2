# Node-RED Wiring Handoff — Document State Callbacks + Per-Kind Router

> **STATUS UPDATE (Phase 4 + 5 applied):** The Node-RED edits described in
> this doc have been applied programmatically via
> `scripts/patch-flows-document-tracking.cjs`. The patch is idempotent —
> re-running it is a no-op. The sections below remain authoritative as the
> contract description; the **Verification checklist** is now the active
> work item and should be run against your live Node-RED instance after
> setting the env vars below.

## What was applied

- 16 new nodes added to `flows.json` (cb_emit, 6 stage bridges, the upload
  router, the pending router, the tabular/text chunkers, the copy-to-pending
  exec chain).
- 5 parallel callback wires into existing nodes (validate-and-lock,
  set-Docling-URL, chunk-text success branch, format-moved, failure-handler).
- 2 wire replacements (upload save-to-landing now flows through the
  upload-time MediaKind router; pending-poller file-in now flows through
  the pending-time MediaKind router). The PDF/Docling path is preserved as
  the default branch in both routers.
- 1 in-place patch to `aaa002buildembedreq` so chunks carrying a `type`
  field (tabular-schema/full/row) preserve that semantic in Qdrant
  `payload.chunk_type`.
- Total nodes in flow: 86. JSON validates. Zero orphan wire targets.

## Operator action items (one-time setup)

1. Set both env vars on the Node-RED host (and `INGESTION_CALLBACK_SECRET`
   on the BFF host as well — must match):
   ```bash
   export INGESTION_CALLBACK_SECRET="<32+ random bytes, base64-encoded>"
   export BFF_CALLBACK_URL="http://kuloko-ui:3000"
   ```
2. Restart Node-RED so the new function nodes load with their `libs`
   declarations (crypto, http, https).
3. Run the verification checklist at the bottom of this doc.

---

The original handoff content follows below for reference. Sections describing
"how to wire X" are now historical — that wiring is done. The contract
descriptions, env-var documentation, and verification checklist remain
current.

---

## Prerequisites

1. Set the shared secret on **both** the BFF and the Node-RED hosts:
   ```bash
   # 32+ random bytes, base64-encoded, kept out of git
   export INGESTION_CALLBACK_SECRET="<base64-secret>"
   ```
   - In Next.js: add to `.env.local` / `.env.production` (read by the
     callback endpoint).
   - In Node-RED: set as a process env var, then expose to function nodes
     via Settings → Environment Variables, or via `functionGlobalContext`
     in `settings.js`.

2. Confirm the BFF callback endpoint is reachable from Node-RED:
   ```bash
   curl -i http://<bff-host>:3000/api/ingestion/events/internal -d '{}'
   # expect 401 (signature missing) — proves the endpoint is up
   ```

3. Confirm a freshly uploaded file appears in the Documents tab in
   `state=landed`. This proves Phase 2 works end-to-end.

---

## What you'll add to `flows.json`

### 1. Reusable HMAC + callback helper

Add ONE function node named **`emit ingestion callback`** somewhere out of the
main flow (you'll wire it in afterwards). Function code:

```javascript
// emit ingestion callback
// Inputs (on msg):
//   msg.callback = {
//     stage: "queued"|"extracting"|"embedding"|"indexed"|"failed",
//     displayName: <filename>,           // matches Document.vectorSourceKey
//     attemptNumber?: <int>,             // defaults to 1
//     chunkCount?: <int>,                // required when stage=indexed
//     errorStage?: <string>,             // required when stage=failed
//     errorMessage?: <string>            // required when stage=failed
//   }
//
// Resolves the secret from INGESTION_CALLBACK_SECRET env var.
// Sends the POST. On failure, retries with exponential backoff
// (1s, 2s, 5s, 15s) up to 4 attempts; final failure is logged but
// does not break the main flow — the next stage transition will
// still update the document.

const crypto = global.get("crypto") || require("crypto");
global.set("crypto", crypto);

const secret = env.get("INGESTION_CALLBACK_SECRET");
if (!secret) {
  node.warn("INGESTION_CALLBACK_SECRET not set — callback skipped");
  return null;
}

const bffBase = env.get("BFF_CALLBACK_URL") || "http://kuloko-ui:3000";

const cb = msg.callback || {};
if (!cb.stage || !cb.displayName) {
  node.warn("emit-callback called without stage+displayName");
  return null;
}

const body = JSON.stringify({
  displayName: cb.displayName,
  stage: cb.stage,
  attemptNumber: cb.attemptNumber || 1,
  chunkCount: cb.chunkCount,
  errorStage: cb.errorStage || null,
  errorMessage: cb.errorMessage || null,
  occurredAt: new Date().toISOString(),
  triggeredBy: cb.triggeredBy || "node-red"
});

const sig = "sha256=" + crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");

// Buffered retry: schedule via setTimeout so the upstream flow continues.
const attempts = [0, 1000, 2000, 5000, 15000]; // ms
let attemptIdx = 0;

function sendOnce() {
  const http = require("http");
  const url = new URL(bffBase + "/api/ingestion/events/internal");
  const req = http.request({
    method: "POST",
    hostname: url.hostname,
    port: url.port || 80,
    path: url.pathname,
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      "X-Signature": sig,
      "X-Ingestion-Source": "node-red"
    }
  }, (res) => {
    if (res.statusCode === 204 || res.statusCode === 200) return;
    if (res.statusCode === 401) {
      node.error("Callback rejected (401) — secret mismatch?");
      return;
    }
    scheduleRetry(`upstream ${res.statusCode}`);
  });
  req.on("error", (err) => scheduleRetry(err.message));
  req.write(body);
  req.end();
}

function scheduleRetry(reason) {
  attemptIdx += 1;
  if (attemptIdx >= attempts.length) {
    node.warn(`Callback dropped after ${attempts.length} attempts: ${reason}`);
    // Optionally: append to /data/ingestion-callback-deadletter.log here.
    return;
  }
  setTimeout(sendOnce, attempts[attemptIdx]);
}

sendOnce();
return null; // do not propagate downstream; we are a side-effect emitter
```

> **Tip:** Set `BFF_CALLBACK_URL` in Node-RED's environment to point at the
> in-cluster service URL (e.g. `http://kuloko-ui.app.svc.cluster.local:3000`).

### 2. Wire the helper at five integration points

For each of the points below, **add a function node before the existing
node** (or modify the existing one) to set `msg.callback` and then send the
message into the **`emit ingestion callback`** function via a parallel wire.
The main flow continues unchanged — the callback is a side branch.

| Stage to emit | Where to wire it (existing node name)                          | Why this point                                            |
|---------------|----------------------------------------------------------------|-----------------------------------------------------------|
| `queued`      | After `Validate + Lock + Build Paths` (ingestion-pipeline §2)  | File picked up by poller from `pending/`                  |
| `extracting`  | Before the Docling submit POST                                 | Right before conversion starts                            |
| `embedding`   | After Docling result fetch, before `split chunks`              | Chunks ready, embedding pass begins                       |
| `indexed`     | Inside `last chunk? mv file` — only on the "is last chunk" branch, before/after the move-to-processed exec | Final terminal success; carry chunkCount |
| `failed`      | Inside the failure handler that moves files to `failed/`        | Carry errorStage + errorMessage                           |

**Example: emit `queued` after `Validate + Lock + Build Paths`**

Add a small function node named `set callback queued`:

```javascript
msg.callback = {
  stage: "queued",
  displayName: msg.filename,
  triggeredBy: "poller"
};
return msg;
```

Wire it:
```
[Validate + Lock + Build Paths] ─┬─> [...existing downstream...]
                                 └─> [set callback queued] ─> [emit ingestion callback]
```

**Example: emit `indexed` on the last-chunk branch**

In or after `last chunk? mv file`, on the "is last chunk" output, add:

```javascript
msg.callback = {
  stage: "indexed",
  displayName: msg.filename,
  attemptNumber: 1,
  chunkCount: msg.parts ? msg.parts.count : (msg.totalChunks || 0)
};
return msg;
```

Wire to `emit ingestion callback` in parallel with the existing move-to-processed flow.

**Example: emit `failed` from the failure handler**

```javascript
msg.callback = {
  stage: "failed",
  displayName: msg.filename || (msg.req && msg.req.body && msg.req.body.filename) || "unknown",
  errorStage: msg.failedStage || "unknown",
  errorMessage: (msg.error && msg.error.message) || msg.payload || "Unspecified failure"
};
return msg;
```

---

## Per-MediaKind router (Phase 5)

The current upload pipeline only forwards PDFs into `pending/` (via
`qpdf --split-pages`). Non-PDF files sit in `landing/` forever. To make the
new MediaKind contract real, route each kind to the right destination.

### Modify the `function 4` upload save handler (or add a router after it)

After saving to `landing/`, branch by extension:

```javascript
const path = require("path");
const ext = path.extname(msg.filename).toLowerCase().replace(/^\./, "");
const PDF_EXT = new Set(["pdf"]);
const TABULAR_EXT = new Set(["csv", "tsv", "xlsx", "xls"]);
const TEXT_EXT = new Set(["txt", "md", "markdown", "rtf"]);
const SCAFFOLDED_EXT = new Set([
  "docx","pptx","odt","html","htm",
  "png","jpg","jpeg","gif","webp","bmp",
  "mp4","mov","mkv","webm",
  "mp3","wav","m4a","flac","ogg"
]);

if (PDF_EXT.has(ext)) {
  msg.routeTo = "pdf-split";       // existing qpdf branch
  msg.chunk_strategy = "docling";
} else if (TABULAR_EXT.has(ext)) {
  msg.routeTo = "tabular";         // new branch — copy to pending/, mark for tabular ingestion
  msg.chunk_strategy = "tabular";
} else if (TEXT_EXT.has(ext)) {
  msg.routeTo = "text";            // copy to pending/, mark for direct-text ingestion
  msg.chunk_strategy = "text";
} else if (SCAFFOLDED_EXT.has(ext)) {
  msg.routeTo = "scaffolded-reject"; // emit failed callback, do not enter pending/
} else {
  msg.routeTo = "scaffolded-reject";
}
return msg;
```

Then a `switch` node on `msg.routeTo` fans out to four branches.

### Tabular branch — bypass Docling, generate schema/full/row chunks

In the ingestion daemon (after the file is in `pending/`), add a switch on
`msg.chunk_strategy`. For `chunk_strategy === "tabular"`, replace the
Docling submit + poll + result with this function:

```javascript
// parse tabular file → chunks array compatible with existing embed/upsert
const filename = msg.filename;
const ext = filename.split(".").pop().toLowerCase();
const text = msg.payload.toString("utf8");

let header = [];
let rows = [];

if (ext === "csv" || ext === "tsv") {
  const sep = ext === "tsv" ? "\t" : ",";
  const lines = text.split(/\r?\n/).filter(l => l.length > 0);
  header = (lines[0] || "").split(sep).map(s => s.trim());
  rows = lines.slice(1).map(line => line.split(sep));
} else if (ext === "xlsx" || ext === "xls") {
  // requires sheetjs / xlsx node module pre-installed in Node-RED
  // const XLSX = require("xlsx");
  // const wb = XLSX.read(msg.payload, { type: "buffer" });
  // const ws = wb.Sheets[wb.SheetNames[0]];
  // const aoa = XLSX.utils.sheet_to_json(ws, { header: 1 });
  // header = aoa[0]; rows = aoa.slice(1);
  node.warn("XLSX parsing not yet wired — install xlsx node module");
  return null;
}

const totalRows = rows.length;
const chunks = [];

// 1) schema chunk
chunks.push({
  t: `COLUMNS: ${header.join(", ")}\nTOTAL ROWS: ${totalRows}`,
  type: "tabular-schema",
  full: false
});

// 2) full-table chunk if small enough
const fullTable = [
  "| " + header.join(" | ") + " |",
  "| " + header.map(() => "---").join(" | ") + " |",
  ...rows.map(r => "| " + r.join(" | ") + " |")
].join("\n");
if (fullTable.length <= 8000) {
  chunks.push({ t: fullTable, type: "tabular-full", full: true });
}

// 3) per-row chunks, batched 5 rows per chunk
const BATCH = 5;
for (let i = 0; i < rows.length; i += BATCH) {
  const batch = rows.slice(i, i + BATCH).map((r, j) => {
    const idx = i + j + 1;
    return `ROW ${idx} of ${totalRows}: ` +
      header.map((h, k) => `${h}=${(r[k] ?? "").trim()}`).join(", ");
  }).join("\n");
  chunks.push({ t: batch, type: "tabular-row", full: false });
}

msg.payload = chunks;
return msg;
```

Then continue into the existing `split chunks` → `5 chunks / second` →
`build embed req` → `ollama embed` → `build qdrant req` → `qdrant upsert`
chain unchanged. The Qdrant payload `chunk_type` field will already be set
to one of `tabular-schema | tabular-full | tabular-row`.

### Text-direct branch

For `chunk_strategy === "text"`, read the file text and chunk with the same
sliding-window logic the Docling result path uses (MAX=1800, OVERLAP=200).
Skip Docling entirely.

### Scaffolded reject branch

For `chunk_strategy === "scaffolded-reject"` or `routeTo === "scaffolded-reject"`,
just emit a `failed` callback:

```javascript
msg.callback = {
  stage: "failed",
  displayName: msg.filename,
  errorStage: "guard",
  errorMessage: `${msg.routeTo === "scaffolded-reject" ? "media kind" : "extension"} "${msg.filename.split(".").pop()}" not yet supported in this build`
};
return msg;
```

The BFF will mark the document `state=rejected` with that exact message.

---

## Verification checklist

After applying the wiring, run through this checklist:

- [ ] Upload a small PDF → Documents tab shows `landed` then `queued` then
      `extracting` then `embedding` then `indexed` with chunkCount > 0.
- [ ] Upload a CSV → Documents tab shows the same progression; the indexed
      result has chunks of types `tabular-schema`, `tabular-full`, `tabular-row`
      (verify in Qdrant directly: `POST /collections/rag-docs/points/scroll`
      filtering on `payload.source = <filename>`).
- [ ] Click **Check** in the Qdrant ground-truth panel → drift should be 0.
- [ ] Upload a `.docx` → Documents tab shows `rejected` with the
      "not yet implemented" error message; no Node-RED activity.
- [ ] Stop the BFF, upload a file, restart the BFF → callbacks should be
      buffered (within the 4-attempt retry window) and the document should
      end in `indexed`. If retries are exhausted, the document stays in an
      intermediate state but a follow-up reindex from the UI rescues it.
- [ ] Click **Reindex** on a failed document → state goes back to `queued`,
      Node-RED's poller picks it up on the next pass, eventually reaches
      `indexed`. Attempt history shows attempt #2 with `triggeredBy="user:<id>"`.
- [ ] Tamper with a callback request body via `curl` (no signature) →
      BFF returns 401, no state change.

---

## Future work (out of scope for this handoff)

- **XLSX parsing** — install `xlsx` npm module on the Node-RED host and
  uncomment the XLSX branch in the tabular function.
- **Image OCR** — wire `do_ocr: true` to Docling for image kinds; promote
  `image` from SCAFFOLDED to LIVE.
- **Office documents** — Docling already accepts DOCX/PPTX; add a branch in
  the chunk strategy switch for `chunk_strategy === "docling"` that handles
  any of `[pdf, docx, pptx, odt, html]`. Promote `document_office` to LIVE.
- **Whisper transcription** — deploy a Whisper sidecar; add a branch that
  POSTs to it for `chunk_strategy === "transcribe"`. Promote `video` and
  `audio` to LIVE.
- **Idempotency keys** — replace `occurredAt` with a UUID per callback so
  even concurrent retries from different Node-RED instances dedupe cleanly.
- **Dead-letter log persistence** — write dropped callbacks to a file or
  SQLite table that the BFF can replay.

When promoting a kind from SCAFFOLDED to LIVE, edit
`ui/src/lib/ingestion/mediaKind.ts` to move the kind from `SCAFFOLDED_MEDIA_KINDS`
to `LIVE_MEDIA_KINDS`. No schema migration required.

---

## Quick reference

- **Contract:** `knowledge-repo/contracts/document-state-tracking.md`
- **Schema:** `ui/prisma/schema.prisma` (Document, IngestionAttempt, MediaKind enums)
- **Callback endpoint:** `ui/src/app/api/ingestion/events/internal/route.ts`
- **State machine:** `ui/src/lib/ingestion/stateMachine.ts`
- **Upload guards:** `ui/src/lib/ingestion/uploadGuards.ts`
- **UI status board:** `ui/src/components/documents/DocumentsBoard.tsx`
