# Node-RED RAG Ingest Pipeline

Host persistent data lives under **`/mnt/data/...`** (see `auto/01-storage.yaml`; `deploy.sh` uses `RAG_DATA_ROOT`, default `/mnt/data`). Node-RED and Docling use **`/mnt/data/shared/...`** inside the pod (same path layout as on the host).

Reads files from `/mnt/data/shared/rag-files/pending`, converts them with Docling, generates embeddings with Ollama, and stores vectors in Qdrant.

---

## Architecture

```
[Inject / Watch]
     │
     ▼
[List pending files]
     │
     ▼
[For each file: read → Docling → chunk → embed → Qdrant → move to processed]
```

Internal service URLs (within the cluster):
- Docling:  `http://docling:5001`
- Ollama:   `http://ollama:11434`
- Qdrant:   `http://qdrant:6333`

**Memory and ingest tuning** — set in `auto/16-node-red.yaml` and applied by `auto/deploy.sh` (defaults: 8 GiB JS heap, 10 Gi pod limit, `INGEST_EMBED_BATCH=2`, `INGEST_MAX_INFLIGHT=32`, `INGEST_MAX_FILES_PER_POLL=64`). Bulk imports self-throttle via flow backpressure patched at deploy time.

**Docling hybrid PDFs** — `patch-flows-docling-hybrid.cjs` at deploy: fast text extract first, automatic OCR retry for scanned/thin PDFs (`DOCLING_TWO_PASS_OCR=1`, `DOCLING_OCR_RETRY_MIN_CHARS=80`). See `auto/DEPLOY.md`.

---

## Step 0 — Prerequisites (one-time)

### 0a. Pull the embedding model

The `llama3.2` model is generative, not suitable for embeddings. `nomic-embed-text` (768-dim) is used instead.

`deploy.sh` handles this automatically — `21-job-ollama-pull.yaml` pulls both `llama3.2` and `nomic-embed-text` in the same job. No manual step required.

### 0b. Create the Qdrant collection (Flow 0 in Node-RED)

In Node-RED, build a one-shot flow to create the collection. Run it once:

**Node 1 — Inject**
- Type: `inject`
- Payload: `{}` (JSON)
- Trigger: manual (click button once)

**Node 2 — HTTP Request: Create Qdrant collection**
- Type: `http request`
- Method: `PUT`
- URL: `http://qdrant:6333/collections/rag-docs`
- Content-Type header: `application/json`
- Payload (set in function node before this, or use fixed body):

Connect an upstream `change` node to set `msg.payload`:

```json
{
  "vectors": {
    "size": 768,
    "distance": "Cosine"
  }
}
```

**Node 3 — Debug**
- Log the response; expect `{"result": true, "status": "ok"}`.

---

## Step 1 — Trigger: List Pending Files

### Node 1 — Inject (trigger)
- Type: `inject`
- Name: `Trigger RAG Ingest`
- Repeat: every `60` seconds  
  *(or set to manual while testing)*
- Inject `msg.payload` — leave as default `timestamp` (value doesn't matter)

### Node 2 — exec: List pending directory
- Type: `exec`
- Command: `ls /mnt/data/shared/rag-files/pending/`
- Append: *(leave empty)*
- Output: `when command completes`
- **Uncheck** "append msg.payload to command" if checked — this causes a syntax error

> The node outputs three messages on ports 1 (stdout), 2 (stderr), 3 (return code).  
> Wire only **port 1** (stdout) to the next node.

### Node 3 — Function: Parse file list
- Type: `function`
- Name: `Parse file list`

```javascript
// msg.payload is a newline-delimited string of filenames
const raw = (msg.payload || "").trim();
if (!raw) {
    node.warn("No files in pending");
    return null; // stop flow
}

const files = raw.split("\n").filter(f => f.trim() !== "");
msg.files = files;
msg.payload = files; // split node splits msg.payload by default
node.status({ fill: "blue", shape: "dot", text: `${files.length} file(s)` });
return msg;
```

### Node 4 — split: One message per file
- Type: `split`
- Leave all settings as default — it splits `msg.payload` which is now the array

> After this node, each `msg.payload` is one filename.

### Node 5 — Function: Set file context
- Type: `function`
- Name: `Set file context`

```javascript
const filename = msg.payload; // split puts array item into payload
msg.filename  = filename;
msg.filepath  = `/mnt/data/shared/rag-files/pending/${filename}`;
msg.processed = `/mnt/data/shared/rag-files/processed/${filename}`;
msg.payload   = msg.filepath; // carry path forward
return msg;
```

---

## Step 2 — Read File and Submit to Docling

### Node 6 — file in: Read file as Buffer
- Type: `file in`
- Filename: click the type dropdown and select `msg.` then type `filepath`
- Output: `a Buffer object`
- Name: `Read file`

### Node 7 — Function: Build multipart form for Docling
- Type: `function`
- Name: `Build Docling request`

> **`require()` is not available in function nodes.** Import modules via the **Setup tab** instead:  
> In the function node, click the **Setup** tab → **Modules** → `+` → Module: `form-data`, Import as: `FormData`.
>
> 

```javascript
// FormData is imported via the Setup tab (not require)
const form = new FormData();
form.append('files', msg.payload, {
    filename: msg.filename,
    contentType: 'application/octet-stream'
});

// Optional: pass conversion options
form.append('options', JSON.stringify({
    to_formats: ["md"],
    do_ocr: true
}));

msg.payload = form.getBuffer();
msg.headers = form.getHeaders();  // sets correct Content-Type with boundary

// Carry filename through
msg.filename  = msg.filename;
msg.processed = msg.processed;
return msg;
```

curl -s http://docling:5001/openapi.json | python3 -c "import json,sys; d=json.load(sys.stdin); [print(p) for p in d['paths'].keys()]"


### Node 8 — HTTP Request: Submit to Docling
- Type: `http request`
- Method: `POST`
- URL: `http://docling:5001/v1alpha/convert/file`
- Use `msg.headers` for headers: **yes** (tick "Use msg.headers")
- Return: `a parsed JSON object`
- Name: `Submit to Docling`

> Response example:
> ```json
> { "task_id": "abc123", "status": "queued" }
> ```

### Node 9 — Function: Extract task ID
- Type: `function`
- Name: `Extract task ID`

```javascript
if (!msg.payload || !msg.payload.task_id) {
    node.error("Docling did not return a task_id: " + JSON.stringify(msg.payload));
    return null;
}
msg.task_id = msg.payload.task_id;
node.status({ fill: "yellow", shape: "ring", text: `task: ${msg.task_id}` });
return msg;
```

---

## Step 3 — Poll Docling for Completion

### Node 10 — delay: Wait before polling
- Type: `delay`
- Action: `delay each message`
- For: `5 seconds`
- Name: `Wait 5s`

### Node 11 — HTTP Request: Poll Docling status
- Type: `http request`
- Method: `GET`
- URL: `http://docling:5001/v1alpha/status/{{task_id}}`  
  *(Use mustache template — tick "Use msg.* to set URL")*  
  **Or** set via a preceding function node:

```javascript
msg.url = `http://docling:5001/v1alpha/status/${msg.task_id}`;
return msg;
```
- Return: `a parsed JSON object`
- Name: `Poll Docling status`

### Node 12 — switch: Check completion status
- Type: `switch`
- Evaluate: `msg.payload.status`
- Rule 1: `== "success"` → output 1 (continue)
- Rule 2: `== "processing"` or `== "queued"` → output 2 (loop back)
- Rule 3: `== "error"` → output 3 (error handler)
- Name: `Status?`

> **Wire output 2 back to Node 10 (delay)** to create a polling loop.  
> Wire output 3 to a debug node to log errors.

---

## Step 4 — Retrieve Docling Result

### Node 13 — HTTP Request: Get Docling result
- Type: `http request`
- Method: `GET`
- URL: set via function node before this:

```javascript
msg.url = `http://docling:5001/v1alpha/result/${msg.task_id}`;
return msg;
```
- Return: `a parsed JSON object`
- Name: `Get Docling result`

### Node 14 — Function: Extract and chunk text
- Type: `function`
- Name: `Extract & chunk text`

```javascript
// Docling returns markdown in document.md_content
// Adjust path based on actual response shape (check /docs or debug output)
const result = msg.payload;

let text = "";
if (result.document && result.document.md_content) {
    text = result.document.md_content;
} else if (result.output && result.output.markdown) {
    text = result.output.markdown;
} else {
    // Fallback: stringify whatever came back
    text = JSON.stringify(result);
    node.warn("Unexpected Docling response shape — using raw JSON");
}

// Chunk: ~500 chars with 100-char overlap
const CHUNK_SIZE = 500;
const OVERLAP    = 100;
const chunks = [];
let i = 0;
while (i < text.length) {
    chunks.push(text.slice(i, i + CHUNK_SIZE));
    i += (CHUNK_SIZE - OVERLAP);
}

msg.chunks   = chunks;
msg.filename = msg.filename;
msg.processed = msg.processed;

node.status({ fill: "blue", shape: "dot", text: `${chunks.length} chunks` });
return msg;
```

### Node 15 — split: One message per chunk
- Type: `split`
- Leave defaults — splits `msg.payload` which is now the chunks array
- Name: `Split chunks`

> Each `msg.payload` is now one text chunk.

---

## Step 5 — Generate Embeddings with Ollama

### Node 16 — Function: Build Ollama embed request
- Type: `function`
- Name: `Build embed request`

```javascript
msg.chunkText = msg.payload; // save chunk text
msg.payload = {
    model: "nomic-embed-text",
    input: msg.chunkText
};
return msg;
```

### Node 17 — HTTP Request: Ollama embed
- Type: `http request`
- Method: `POST`
- URL: `http://ollama:11434/api/embed`
- Content-Type: `application/json`
- Return: `a parsed JSON object`
- Name: `Ollama embed`

> Response:
> ```json
> { "model": "nomic-embed-text", "embeddings": [[0.12, -0.34, ...]] }
> ```

### Node 18 — Function: Build Qdrant point
- Type: `function`
- Name: `Build Qdrant point`

```javascript
// Use integer ID — no require() needed
const id = Date.now() * 1000 + Math.floor(Math.random() * 1000);

const vector = msg.payload.embeddings[0];
if (!vector || vector.length === 0) {
    node.error("Empty embedding received");
    return null;
}

msg.payload = {
    points: [
        {
            id:      id,
            vector:  vector,
            payload: {
                text:     msg.chunkText,
                source:   msg.filename,
                chunk_index: msg.parts ? msg.parts.index : 0
            }
        }
    ]
};
return msg;
```

> Qdrant accepts unsigned 64-bit integers as IDs. If you prefer UUIDs, add `uuid` via the Setup tab: Module `uuid`, Import as `{ v4: uuidv4 }`, then use `uuidv4()` as the id.

---

## Step 6 — Upsert into Qdrant

### Node 19 — HTTP Request: Upsert to Qdrant
- Type: `http request`
- Method: `PUT`
- URL: `http://qdrant:6333/collections/rag-docs/points`
- Content-Type: `application/json`
- Return: `a parsed JSON object`
- Name: `Upsert to Qdrant`

> Response: `{"result": {"operation_id": 1, "status": "completed"}, "status": "ok"}`

### Node 20 — Function: Check if last chunk
- Type: `function`
- Name: `Check last chunk`

```javascript
// msg.parts is set by the split node: { id, index, count }
if (msg.parts && msg.parts.index === msg.parts.count - 1) {
    // Last chunk — pass through to move-file step
    return msg;
}
// Not last chunk — stop here, move-file triggered only once per file
return null;
```

---

## Step 7 — Move File to Processed

### Node 21 — exec: Move file to processed
- Type: `exec`
- Command: `mv`
- Append `msg.filepath` and `msg.processed`:

Set the command dynamically via a function node first:

```javascript
msg.execCommand = `mv "${msg.filepath}" "${msg.processed}"`;
return msg;
```

Then in the exec node:
- Command: `msg.execCommand` (use "cmd" property from msg — tick the option)
- Or simply wire to exec with:
  - Command: `mv`
  - Additional parameters from: `msg.payload` — set `msg.payload = msg.filepath + " " + msg.processed` before exec

### Node 22 — debug: Log completion
- Type: `debug`
- Output: `msg.filename`
- Name: `File ingested ✓`

---

## Complete Flow Wiring

```
[Inject 60s]
  │
  ▼
[exec: ls pending]──port1──►[Function: parse list]
                                      │
                                      ▼
                              [split: per file]
                                      │
                                      ▼
                           [Function: set context]
                                      │
                                      ▼
                              [file in: read]
                                      │
                                      ▼
                        [Function: build form-data]
                                      │
                                      ▼
                       [HTTP POST: Docling /convert/file]
                                      │
                                      ▼
                         [Function: extract task_id]
                                      │
                                      ▼
                   ┌──────────[delay: 5s]◄──────────┐
                   │                │                │
                   ▼                ▼                │
        [HTTP GET: Docling status]  │                │
                   │                                 │
                   ▼                                 │
             [switch: status?]                       │
              │     │    └── error ──► [debug error] │
         success  processing/queued                  │
              │     └───────────────────────────────►┘
              ▼
   [HTTP GET: Docling result]
              │
              ▼
   [Function: extract & chunk text]
              │
              ▼
      [split: per chunk]
              │
              ▼
   [Function: build embed request]
              │
              ▼
   [HTTP POST: Ollama /api/embed]
              │
              ▼
   [Function: build Qdrant point]
              │
              ▼
   [HTTP PUT: Qdrant /points]
              │
              ▼
   [Function: check last chunk]
              │ (last chunk only)
              ▼
   [Function: build mv command]
              │
              ▼
      [exec: mv to processed]
              │
              ▼
      [debug: File ingested ✓]
```

---

## Tips

**Verify Docling response shape**  
Add a `debug` node after Node 13 (get result) and send a test file. Inspect the actual JSON shape and adjust the field paths in Node 14 accordingly. You can also visit `http://docling.rag.local/docs` for the OpenAPI spec.

**Test connectivity**  
In Node-RED, use an inject → HTTP request → debug to hit `http://qdrant:6333/collections` or `http://ollama:11434/api/tags` and confirm services are reachable.

**Chunk size tuning**  
500 chars (~125 tokens) is conservative. Increase `CHUNK_SIZE` to 1500–2000 for better context. The `OVERLAP` preserves continuity across chunk boundaries.

**File types**  
Docling supports PDF, DOCX, PPTX, HTML, images (with OCR). Place any of these in `/mnt/data/shared/rag-files/pending/`.

**Queue dedupe guard**  
The deploy-time flow patch includes dedupe for duplicate queue events on the same file path (both `pending/` and `pending-code/`).  
Tune with `INGEST_DEDUPE_TTL_SEC` (default `900` seconds), for example:

```bash
INGEST_DEDUPE_TTL_SEC=600 bash auto/deploy.sh
```

**Monitoring**

```bash
# Watch Node-RED logs
kubectl -n rag logs -f deployment/node-red

# Check Qdrant collection stats
curl http://<server-ip>:$(kubectl -n rag get svc qdrant -o jsonpath='{.spec.ports[0].nodePort}')/collections/rag-docs
```

**Querying the vectors (from Node-RED)**  
To search Qdrant with an embedding:

```json
POST http://qdrant:6333/collections/rag-docs/points/search
{
  "vector": [0.12, -0.34, ...],
  "limit": 5,
  "with_payload": true
}
```
