# Kuloko — Functional Architecture Overview

> Read-only analysis. Generated from the files present in `/home/mubuntu/gbox2`. Nothing was built, deployed, or modified.

## Branch note (read first)

There is **no `.git` directory** in this working tree (`ls -d .git` → none; the harness also reports "Is a git repository: false"), so the *currently checked-out branch cannot be confirmed from git*. The task referenced branches `main` and `single`. The evidence in the tree points to **the working tree being in the `single` (single-stack) configuration**:

- The active flow `appliance/ragtiny.json` already carries `[single-stack]` markers on its query/upload nodes (e.g. `route landing (general)`, and `extract query` hard-codes `vector_store='general'`, `chat_model='14b'`), which is exactly what `scripts/patch-flows-single-stack.cjs` produces ("one collection (rag-docs), one chat model (Qwen / 14b), one pending queue. Disables code-index routing", `patch-flows-single-stack.cjs:2-6`).
- A second, older flow exists at the repo root — `flows.json` (92 nodes, **3 switch nodes**, code-routing intact) — which appears to be the pre-single-stack ("main"/multi-stack) variant. *This is inference from structure, not a confirmed branch diff.*

Everything below describes the **deployed flow = `appliance/ragtiny.json`** (110 nodes, 1 switch), which `deploy.sh` seeds into the `flows.json` ConfigMap key (`deploy.sh:301-308`).

---

## 1. System summary

Kuloko ("CXO AI by Kuloko") is a self-contained, on-premises **retrieval-augmented-generation appliance** that runs entirely on customer hardware as a small Kubernetes (k3s) stack. Documents dropped into a shared volume (or uploaded through the UI) are parsed by **Docling**, chunked, embedded into **dense (nomic-embed-text, 768-dim)** and **sparse (BM25)** vectors, and stored in **Qdrant**; user questions are answered by retrieving with **hybrid dense+sparse fusion (Qdrant server-side RRF)** and generating with a local **Ollama** LLM (Qwen 2.5 14B by default). The entire ingest/retrieve/generate pipeline is **not** conventional source code — it is a **Node-RED visual flow** (`appliance/ragtiny.json`) exposing `POST /query` and `POST /upload`, mutated at deploy time by ~25 `.cjs` patch scripts. The customer-facing **Next.js "CXO UI"** acts as an authenticated backend-for-frontend in front of Node-RED, adding login, a document board, chat with streaming, prompt library, usage dashboards, admin/user management, and a developer API.

---

## 2. Component inventory

| Service | Image (`image:tag`) | Role (one sentence) | Manifest | Service:port |
|---|---|---|---|---|
| **postgres** | `postgres:16-alpine` | Relational DB instance provisioned in-cluster (creds in `rag-secrets`). | `auto/10-postgres.yaml:25` | `postgres:5432` (NodePort 30432) |
| **qdrant** | `qdrant/qdrant:v1.17.1` | Vector store holding dense + sparse embeddings (`rag-docs` collection). | `auto/11-qdrant.yaml:24` | `qdrant:6333` (http), `:6334` (grpc) |
| **ollama** | `ollama/ollama:0.30.7` | GPU inference server for both embeddings and LLM generation. | `auto/12-ollama.yaml:27` | `ollama:11434` |
| **docling** (GPU) | `ghcr.io/docling-project/docling-serve:v1.22.0` | GPU document/PDF → text/markdown conversion + OCR. | `auto/13-docling.yaml:31` | `docling:5001` |
| **docling-cpu** | `ghcr.io/docling-project/docling-serve:v1.22.0` | CPU-only Docling replica for fast-pass conversion throughput (`DEVICE=cpu`, GPU hidden). | `auto/13b-docling-cpu.yaml:39` | `docling-cpu:5001` |
| **static-files** | `nginx:alpine` | Serves extracted assets/images from `/mnt/data/shared`. | `auto/14-static-files.yaml:20` | `static-files:80` |
| **rag-ui** (`cxo-ui`) | `ragtiny-ui:latest` (built locally, `imagePullPolicy: Never`) | Next.js authenticated UI / BFF (chat, upload, admin, dashboards). | `auto/15-rag-ui-deploy.yaml:61` | `rag-ui:80` → :3000 |
| **node-red** | `nodered/node-red:latest` | Orchestration engine: the ingest pipeline and the `/query` retrieval+generation logic. | `auto/16-node-red.yaml:57` | `node-red:1880` and `node-red-query:1880` |
| **sparse-embed** | `sparse-embed:latest` (built locally, `imagePullPolicy: Never`) | CPU FastAPI sidecar producing BM25 sparse vectors for hybrid search. | `auto/17-sparse-embed.yaml:26` | `sparse-embed:8080` |
| **qdrant-init** (Job) | `curlimages/curl:latest` | One-shot: creates `rag-docs` collection (768-dim Cosine + sparse IDF) and text index. | `auto/19-job-qdrant-init.yaml:17` | — |
| **ollama-pull-models** (Job) | `ollama/ollama:0.30.7` | One-shot: pulls chat (general+code) and embedding models into Ollama. | `auto/21-job-ollama-pull.yaml:16` | — |
| *(monitoring)* grafana / prometheus / dcgm-exporter | (various) | Optional metrics stack, deployed when `ENABLE_MONITORING=true` (default). | `auto/40-monitoring.yaml` | `grafana:3000`, `prometheus:9090` |

Node-RED also has two init containers (`seed-flows`, `install-deps`, both `nodered/node-red:latest`, `auto/16-node-red.yaml:24,44`). The single physical GPU is time-sliced into 2 virtual GPUs (`replicas: 2`) so Ollama and Docling-GPU share it; `docling-cpu` deliberately sets `NVIDIA_VISIBLE_DEVICES=void` so it never competes (`auto/13b-docling-cpu.yaml:60-64`, configured in `deploy.sh:524-540`).

---

## 3. Architecture diagram

```mermaid
flowchart TB
  user([User / Browser])
  vscode([VS Code / Dev API client])

  subgraph ingress["Traefik ingress (*.rag.local)"]
    ig_q["/ → rag-ui"]
    ig_query["/query, /upload → node-red-query"]
    ig_graf["/grafana → grafana"]
  end

  user -->|https query.rag.local| ig_q
  ig_q --> UI

  subgraph UI["rag-ui (Next.js BFF) :3000"]
    UIdb[("SQLite\nusers, docs,\nconversations,\ntelemetry")]
  end

  vscode -->|Bearer gbox2_…| UI

  subgraph NR["node-red :1880  (flow = ragtiny.json)"]
    EP_Q["POST /query"]
    EP_U["POST /upload"]
    POLL["file poller\n(pending/ dir)"]
  end

  UI -->|POST /query (SSE)| EP_Q
  UI -->|POST /upload multipart| EP_U
  UI -->|HMAC internal callbacks| UIcb["/api/.../internal"]

  subgraph DATA["Stateful services"]
    OLL["Ollama :11434\nembed + generate"]
    QD[("Qdrant :6333\nrag-docs\ndense768 + sparse")]
    DOC["Docling :5001\n(GPU + CPU)"]
    SP["sparse-embed :8080\nBM25"]
    PG[("Postgres :5432")]
  end

  EP_U --> DOC
  EP_U --> OLL
  EP_U --> SP
  EP_U --> QD
  POLL --> DOC

  EP_Q --> OLL
  EP_Q --> SP
  EP_Q --> QD
  EP_Q -->|generate| OLL
  EP_Q -. token/ingest telemetry .-> UIcb
```

---

## 4. Backend

### 4.1 Services (detail beyond the table)

- **Qdrant init** (`auto/19-job-qdrant-init.yaml`): creates a single collection `rag-docs` with body `{"vectors":{"size":768,"distance":"Cosine"},"sparse_vectors":{"sparse":{"modifier":"idf"}}}` (`:23`). Idempotent (HTTP 409 = OK); if it already exists it PATCHes in the sparse vector config. Also creates a **text payload index** on field `text` (`field_schema:"text"`, `:57-60`) used for keyword/full-text filters. Dense dim **768** matches `nomic-embed-text`.
- **Ollama pull** (`auto/21-job-ollama-pull.yaml`): pulls three models via placeholders substituted by `deploy.sh:907-911` — general chat (`qwen2.5:14b-instruct-q4_K_M`), code chat (`deepseek-coder-v2:16b-lite-instruct-q4_K_M`), embeddings (`nomic-embed-text:137m-v1.5-fp16`). Skippable with `OLLAMA_SKIP_MODEL_PULL=1`.
- **sparse-embed** (`sparse-embed/app.py`): FastAPI; `GET /health`, `POST /v1/embed {input:[str]} → {embeddings:[{indices,values}], model, usage:{text_count,active_terms,char_count}}`. Model `Qdrant/bm25` via FastEmbed `SparseTextEmbedding`. Empty strings are replaced with `" "` to avoid empty vectors (`app.py:53`).

### 4.2 Ingestion flow (traced from `appliance/ragtiny.json`)

Two entry points feed the same pipeline: the HTTP **`POST /upload`** node and a **timer-driven directory poller** (`inject` every 2s → `exec: find /mnt/data/shared/rag-files/pending` → split). The UI's uploads land on disk and are then picked up the same way.

Hop-by-hop (node names in quotes):

1. **`POST /upload`** (`ooo001httpin`) → `extract file` → `save to landing` (writes bytes to the shared volume) → `route landing (general)`. The single-stack patch forces **all** uploads to the general `pending/` queue (`patch-flows-single-stack.cjs:31-44`); responds immediately via `upload response` while ingest continues async.
2. **`conditional PDF split or queue`** (`ppp001sp`): large PDFs are split into pages by `exec: split PDF into pages` (gated by `PDF_PAGE_SPLIT`/`PDF_SPLIT_MIN_PAGES`); otherwise queued.
3. **Poller** → `function 2` → `split` → `delay: "60 files / 1s"` (rate limit) → `function 1` → **`Read file`**.
4. **Docling convert**: `build Docling multipart` → `docling convert URL (routed)` → **HTTP request to Docling** (`docling` or `docling-cpu`, split by `DOCLING_CPU_SHARE`, default 50%) → poll loop `docling status URL (routed)` → `switch` on `payload.task_status` → `docling result URL (routed)` fetches the converted document. Robust retry wiring exists for `ECONNREFUSED` and Docling failures (→ `mv to failed`, append to `errors.log`).
5. **`extract + chunk (+ OCR retry)`** (`0ef066d2…`): builds chunks. Produces a **dual representation** — one `full` chunk (up to `INGEST_CHUNK_DUAL_MAX_CHARS=8000`) plus `fragment` chunks (`INGEST_CHUNK_MAX_CHARS=1800`, overlap 200). Triggers OCR retry when extracted text is too short.
6. **`split chunks`** → `delay: "300 chunks / second"` → **`accumulate embed (96)`** (`aaa001embedbatch`): batches chunks (`INGEST_EMBED_BATCH=96`, flush every `INGEST_EMBED_BATCH_INTERVAL_SEC=0.5s`, truncating each input to `INGEST_EMBED_MAX_CHARS=6000`) and calls **Ollama `POST /api/embed`** with `model = OLLAMA_EMBED_MODEL`.
7. **`sparse prep (ingest)`** → **`sparse embed ingest`** (HTTP to `sparse-embed /v1/embed`) → `merge sparse ingest`: produces the BM25 sparse vectors for the same batch and also emits **ingest + BM25 token telemetry** to the UI BFF.
8. **`build qdrant req`** (`aaa004buildqdrant`): assembles points carrying **both** `vector` (dense) and `sparse_vectors.sparse` (`{indices,values}`), plus payload (`text`, `source`, `chunk_type`, optional `doc_id`). → **`qdrant upsert`** = `PUT /collections/rag-docs/points`.
9. **`verify qdrant upsert`** → `last chunk? mv file` → `exec: mv to processed` → emits an **"indexed" ingestion callback** to the UI (`set callback indexed` → `emit ingestion callback`). On failure: `mv to failed` + "failed" callback.

**What gets written to the vector store:** dense **and** sparse vectors per chunk (hybrid). Embedding model = `OLLAMA_EMBED_MODEL` (`nomic-embed-text:137m-v1.5-fp16`, 768-dim). Sparse model = `Qdrant/bm25`.

> **Secondary "rag-code" path (mostly inert).** The flow contains a parallel code-ingestion lane (`inject "Poll pending-code/ (disabled)"` → `ls pending-code` → `Read code file` → `ollama embed code` → `qdrant upsert rag-code`). The inject is **named** "(disabled)" but its node `d`/disabled flag is *not* set (`repeat:5`), an inconsistency. Its `build code embed req` node is **unreachable** (no inbound wires), so this lane is effectively broken/vestigial under single-stack. See §7.

### 4.3 Query flow (traced from `appliance/ragtiny.json`)

Entry: **`POST /query`** (`fff001httpin`).

1. **`extract query`** (`fff002extractquery`): detects `Accept: text/event-stream` and, if present, switches to **SSE streaming** (writes a `stage:received` frame immediately). Reads `query`/`q`, optional `top_k`, and sanitizes optional `history` (capped by `CHAT_HISTORY_MAX_MESSAGES=6`, `…_CHARS_PER_MSG=800`, `…_TOTAL_CHARS=2400`). **Hard-codes** `vector_store='general'`, `chat_model='14b'` (`[single-stack]`). Empty query → 400 / SSE error. Builds Ollama embed request (`model = OLLAMA_EMBED_MODEL`). → **`embed query`** = `POST /api/embeddings`.
2. **`build qdrant search`** (`fff004buildqdrant`): emits `stage:embedded`. Three branches:
   - **Billing-total heuristic**: if the query matches `(how much|total|sum…)` + `(bill|invoice|amount|due…)`, it switches to a **broad `scroll`** of up to `min(max(topK*200, 30000), 200000)` points (special-case aggregation path).
   - **Hybrid ON** (default, `HYBRID_SPARSE_ENABLED=1`): routes to the sparse leg.
   - **Hybrid OFF**: plain dense `search` with `limit=topK`.
   - top-K = request `top_k` if valid, else `QDRANT_TOP_K=30`.
3. **Hybrid leg**: `sparse embed query` (HTTP to `sparse-embed /v1/embed`) → **`build hybrid qdrant query`** (`fff004cbhybrid`): builds a **Qdrant native hybrid query** to `POST /collections/rag-docs/points/query` with `prefetch:[{sparse, limit:topK}, {dense, limit:topK}], query:{rrf:{}}, limit:topK` — i.e. **server-side Reciprocal Rank Fusion**. Emits BM25 query token telemetry. → `qdrant hybrid query` → **`parse hybrid query`** (emits `stage:retrieved count=N`).
4. **`build prompt`** (`fff006buildprompt`): selects the chat model from env (`OLLAMA_CHAT_MODEL_GENERAL` for `14b`, `OLLAMA_CHAT_MODEL_CODE` for `deepseek-coder-v2`); builds generation options: `temperature = QUERY_TEMPERATURE=0.1` (code `0.2`), `num_predict = QUERY_NUM_PREDICT=200` (code `1024`), `num_ctx = OLLAMA_NUM_CTX=8192`, context capped at `QUERY_MAX_CTX_CHARS=16000` with `QUERY_MAX_PER_SOURCE=4`. Contains a substantial **invoice/billing amount-extraction** sub-routine for the billing-total path.
5. **`llama3.2 generate`** (`fff007ollamagenerate`, *name is stale* — actual model is Qwen/Deepseek from env): `POST /api/generate`.
6. **`format response`** (`fff008formatresponse`): builds `{answer, model, sources?, token_usage?}`. **Empty-result handling**: if no `response`, returns an explicit operator-facing message ("No response (empty model output…)… run `ollama list`… check GPU memory…"). In SSE mode writes an `answer` frame then a `done` frame and ends the stream; otherwise returns JSON with `Access-Control-Allow-Origin: *`.

**Retrieval strategy summary:** Hybrid dense+sparse with **Qdrant-native RRF** by default; dense-only fallback when hybrid disabled; a special broad-`scroll` aggregation path for billing-total questions. Default top-K = 30. LLM = Qwen 2.5 14B (general), temp 0.1, num_predict 200, num_ctx 8192.

### 4.4 Orchestration — endpoints exposed by the flow

| Method | Path | Purpose |
|---|---|---|
| POST | `/query` | RAG question answering (JSON or SSE streaming). Core endpoint the UI calls. |
| POST | `/upload` | Accept a document upload, write to the shared landing volume, kick async ingest. |

Internal/timer triggers (no HTTP): `inject` pollers for `pending/` (every 2s) and `pending-code/` (every 5s, labeled disabled), plus manual `inject` nodes **"Create Qdrant Collection"** (`PUT /collections/rag-docs`, `bbb003putcoll` + text index `bbb003c_put_index`) and **"Delete Qdrant Collection"** (`DELETE`, `ccc002deletereq`) for operator use from the Node-RED editor. A global `catch all errors` node appends to `errors.log`.

**Vestigial / dead nodes** (confirmed via reachability analysis from all entry points):
- `qdrant search keyword` (`fff005qdrantsearch_kw`) — **no inbound wires**; the older client-side dual-query keyword leg, superseded by Qdrant-native hybrid.
- `build embed req` (`aaa002builde`) — unreachable; superseded by `accumulate embed (96)` batching.
- `build code embed req` (`code011build`) — unreachable; breaks the rag-code lane.
- `join hybrid` → `merge RRF` (`fff005_join_` → `fff005_merge_rrf`) — a **client-side RRF (K=60)** fusion path that is only reached when `HYBRID_SPARSE_ENABLED=0` (dense `search` mode via `scroll or join`). With the default native hybrid path it is bypassed, so it is **latent**, not strictly dead.

### 4.5 Configuration surface

Defaults are defined in `deploy.sh` and **re-applied authoritatively** to the Node-RED deployment via `kubectl set env` after manifests apply, so `deploy.sh` values win over the literals baked into `auto/16-node-red.yaml`. `auto/custom.conf.example` documents the override surface; a gitignored `auto/custom.conf` and CLI env override `deploy.sh`.

**Models** — `OLLAMA_EMBED_MODEL=nomic-embed-text:137m-v1.5-fp16` (`deploy.sh:208`), `OLLAMA_CHAT_MODEL_GENERAL=qwen2.5:14b-instruct-q4_K_M` (`:209`), `OLLAMA_CHAT_MODEL_CODE=deepseek-coder-v2:16b-lite-instruct-q4_K_M` (`:210`). Read by flow nodes `extract query`, `accumulate embed`, `build prompt`.

**Retrieval / generation** — `QDRANT_TOP_K=30`, `QUERY_TEMPERATURE=0.1`, `QUERY_TEMPERATURE_CODE=0.2`, `QUERY_NUM_PREDICT=200`, `QUERY_NUM_PREDICT_CODE=1024`, `QUERY_MAX_CTX_CHARS=16000`, `QUERY_MAX_PER_SOURCE=4`, `QUERY_MIN_VECTOR_SCORE=0.35`, `QUERY_KEYWORD_MIN_MATCHES=2`, `OLLAMA_NUM_CTX=8192` (`deploy.sh:142-150,693-704`).

**Hybrid** — `HYBRID_SPARSE_ENABLED=1`, `SPARSE_EMBED_URL=http://sparse-embed.rag.svc.cluster.local:8080`, `SPARSE_EMBED_MODEL=Qdrant/bm25` (`deploy.sh:153-155`; manifest `16-node-red.yaml:89-92`).

**Ingest / chunking** — `INGEST_EMBED_BATCH=96`, `INGEST_EMBED_BATCH_INTERVAL_SEC=0.5`, `INGEST_EMBED_MAX_CHARS=6000`, `INGEST_CHUNK_MAX_CHARS=1800`/`_OVERLAP_CHARS=200`/`_DUAL_MAX_CHARS=8000`, code variants `3000/400/12000`, `INGEST_MAX_INFLIGHT=160`, `INGEST_MAX_FILES_PER_POLL=400` (`deploy.sh:179-223`).

**Docling / threads** — `DOCLING_CPU_SHARE=50`, `DOCLING_NUM_WORKERS=8`, `OCR_THREADS=8`, `OMP_NUM_THREADS=8`, `DOCLING_TWO_PASS_OCR=1`, `PDF_PAGE_SPLIT=conditional`/`PDF_SPLIT_MIN_PAGES=80` (`deploy.sh:184-196`; manifests `13/13b-docling.yaml`).

**Ollama runtime** — `OLLAMA_KEEP_ALIVE=30m`, `OLLAMA_MAX_QUEUE=1024`, `OLLAMA_NUM_PARALLEL=6` (`12-ollama.yaml:31-39`).

**Timeouts** — `QUERY_TIMEOUT_EMBED_MS=180000`, `QUERY_TIMEOUT_QDRANT_MS=60000`, `QUERY_TIMEOUT_GENERATE_MS=600000` (`deploy.sh:226-228`).

**Service URLs** — Docling `http://docling:5001`, Docling-CPU `http://docling-cpu…:5001`, sparse `…sparse-embed…:8080`, BFF callback `http://rag-ui…:3000`; in flow nodes Ollama/Qdrant are hard-coded as `http://ollama:11434` and `http://qdrant:6333`. UI side: `OLLAMA_BASE_URL`, `QDRANT_BASE_URL`, `NEXT_PUBLIC_API_BASE_URL=http://node-red:1880`.

---

## 5. UI (the "CXO UI")

### 5.1 Stack

- **Next.js `^15.2.0`** (App Router), **React `^18.3.1`** (`ui/package.json`). Internal name `ragtiny-ui`, version `0.1.14` (`ui/version.json`).
- **next-auth `^4.24.13`** + `@auth/prisma-adapter`, **Prisma `^6.9.0`** over **SQLite** (`DATABASE_URL=file:/data/db.sqlite`), **bcryptjs**, **zod**, **Tailwind 3** + Radix/shadcn primitives, **recharts**, **@tanstack/react-table**, **lucide-react**. Tests via **vitest** (24 test files).
- **Build/serve** (`ui/Dockerfile`, 3 stages deps→builder→runner): `prisma generate` + `pnpm build`, served with `next start` (**not** standalone output). `NEXT_PUBLIC_API_BASE_URL=http://node-red:1880` baked at build. Container start runs `prisma migrate deploy && node prisma/seed.cjs && pnpm start` (`Dockerfile:62`) — migrations + admin seed on every boot.
- **Prisma schema** (`ui/prisma/schema.prisma`) models: `User`/`Account`/`Session` (NextAuth), `DeveloperApiKey`, `UserPreference`, `Conversation`/`ConversationMessage`, telemetry (`AuditEvent`, `QueryEvent`, `SessionFact`, `IngestionEvent`, `TokenUsageEvent`), `IngestionSource`/`IngestionSourceCheck`, prompt library (`PromptTemplate`/`PromptTag`), and document tracking (`Document` with `contentHash`, `state` enum, `vectorSourceKey`, plus `IngestionAttempt`). Schema written to be Postgres-portable.

### 5.2 Screens / routes

| Route | Component | Function |
|---|---|---|
| `/` | `KulokoChatShell` | Main RAG chat: conversation sidebar, **streaming** Q&A, output-format selector, prompt picker, sources drawer, dashboard cards. |
| `/login` | `LoginForm` | Credentials login (public). |
| `/documents` | `UploadShell` | "Document Hub": upload center + ingestion-source management. |
| `/prompts` | `PromptLibraryView` | Prompt template CRUD. |
| `/profile` | `ProfileThemePanel` | Theme/color preferences. |
| `/settings` | — | **Stub** — literally "User settings panel placeholder…" (`settings/page.tsx:15`). |
| `/dashboard` → `/dashboard/usage` | `UsageDashboardView` | **Admin** usage analytics (sessions, queries, tokens, indexing, per-user). |
| `/dashboard/system` | `SystemMetricsDashboard` | **Admin** CPU/RAM/disk metrics. |
| `/dashboard/[id]` | `GeneratedDashboardPage` | Renders an AI-generated dashboard from **browser localStorage**; print + PDF download. |
| `/admin/users`, `/admin/users/[id]` | `AdminUsersManager`, `UserDetailsDashboard` | **Admin** user CRUD + per-user insights. |
| `/admin/developer-keys` | `DeveloperKeysManager` | **Admin** developer (VS Code) API key management. |
| `/dev/message-preview` | `MessagePreviewWorkbench` | Dev tool to preview the chat renderer (no backend calls). |

Output formats: **Default** and **Dashboard** are live; **Word / Excel / PowerPoint are `disabled` "Coming soon"** (`ui/src/types/dashboard.ts:32,38,44`).

### 5.3 Backend contract

The UI is a BFF — its `src/app/api/*` routes proxy to Node-RED / Ollama / Qdrant / Prometheus. Base URL via `getNodeRedBaseUrl()` = `NEXT_PUBLIC_API_BASE_URL || http://localhost:1880` (`src/lib/api/nodeRedProxy.ts:39-46`).

- **`POST /api/query` and `/api/query/stream`** → Node-RED `POST /query`. Body `{query, chat_model:"14b", vector_store:"general", output_format, history?, top_k?}`; response JSON `{answer, model, sources[], images[], token_usage?, output_format?, dashboard_id?}` **or** SSE frames `stage`/`answer`/`done`. The chat UI uses the streaming variant; it enriches `sources[]` with `Document` metadata and logs `QueryEvent`/token usage. 502 → `{answer, model:"proxy"}`.
- **`POST /api/upload`** → Node-RED `POST /upload?ingestion_type=general&document_id=…` (multipart). Validates/sniffs/hashes/dedups, upserts a `Document` row. **Deliberately bypasses middleware** (Next.js multipart truncation bug) with in-route `getToken` auth.
- **`POST /api/documents/[id]` (reindex/archive)**, `GET …/qdrant-status` (queries Qdrant `points/count` for drift), `GET …/download`.
- **Service-to-service (HMAC `X-Signature`)**: `/api/documents/internal/{lookup,child}`, `/api/ingestion/events/internal`, `/api/telemetry/tokens/internal`, `/api/admin/reconcile-documents/internal` — these are called **by Node-RED** during ingest.
- **Admin metrics**: `/api/admin/system/metrics?query=<promql>` → Prometheus; usage routes served from the local SQLite DB.
- **Developer API v1** (`/api/v1/rag/code/*`, Bearer `gbox2_…`): `health`, `ingest`, `search` (embeds via Ollama, direct Qdrant search), `query` (→ Node-RED), `documents`.
- **External services called directly**: Ollama (`/api/embeddings`, `/api/tags`), Qdrant (`/collections/rag-docs/points/search|count`, `GET /collections/rag-docs`), Prometheus (`/api/v1/query`).

### 5.4 Auth

NextAuth `CredentialsProvider` (username/password) + Prisma adapter, **JWT sessions, 7-day maxAge** (`src/lib/auth.ts`). `authorize()` rejects disabled users, `bcrypt.compare`s against `passwordHash`, logs `login_success`/`login_failure`. Roles `admin|superuser|user`; admin gate in `src/middleware.ts` + `guards.ts`. Seed (`prisma/seed.cjs`) creates admin `admin` with password from `ADMIN_SEED_PASSWORD` env **falling back to literal `"password"`** (README confirms `admin/password`). Developer API keys are sha256-hashed-with-pepper (`NEXTAUTH_SECRET`); internal routes use HMAC of the raw body with `INGESTION_CALLBACK_SECRET`.

### 5.5 Implemented vs. stubbed (UI)

- **Stubbed**: `/settings` page (placeholder); Word/Excel/PowerPoint output formats ("Coming soon").
- **Mock fallback (can fabricate success)**: ingestion-source "Test"/"Run" silently returns `getMockIngestionResult(...)` when Node-RED's `/ingestion/sources/{validate,run}` is unreachable (`src/lib/ingestion/providers/backend-provider.ts:44,55`) — *and those Node-RED endpoints are not present in `ragtiny.json`* (the flow exposes only `/query` and `/upload`). System metrics fall back to mock when `BACKEND_METRICS_BASE_URL` is unset.
- **Scaffolded, not forwarded**: image/video/audio uploads are persisted as `Document` rows in `state=rejected` and not sent to Node-RED ("`<kind>` ingestion not yet implemented", `src/lib/ingestion/mediaKind.ts`).
- **Browser-local only**: `/dashboard/[id]` reads from `localStorage` (not shared across devices); PDF export depends on a Node-RED `/api/dashboard/:id/pdf` endpoint that **does not exist** in `ragtiny.json` (the UI returns a clear "not available" error if absent).
- **Minor**: `/api/health` only echoes the URL (doesn't probe); `requiresAdmin` references a `/dashboard/insights` route that has no page; a non-streaming `submitQuery` client is imported but unused.

---

## 6. Notable observations *(analysis / opinion — clearly labeled)*

1. **The backend "logic" is a single 110-node Node-RED flow**, not source code, and the *committed* flow is already in its post-patch (single-stack) state. The ~25 `deploy.sh` patch scripts are idempotent (guarded by `[marker]` strings), so re-running them on the already-patched file is a no-op — but it means the committed `ragtiny.json` and the deployed flow are effectively the same here. Reviewing backend behavior requires reading the flow, not the YAML.
2. **Two flow files diverge.** Root `flows.json` (92 nodes, 3 switches, code routing) vs `appliance/ragtiny.json` (110 nodes, 1 switch, single-stack). Only the latter is deployed. The root file looks like the older multi-stack ("main") variant left in the tree — drift risk.
3. **Stale node name:** the generation HTTP node is still named `llama3.2 generate` though it actually calls Qwen 2.5 14B / Deepseek from env. Cosmetic but misleading when reading the flow.
4. **The rag-code lane is half-wired.** Its poller is *named* "(disabled)" but isn't actually disabled (`repeat:5`), while its `build code embed req` node has no inbound wires — so it can fire on a timer yet cannot complete. Under single-stack it should be fully inert; this is an inconsistency worth cleaning up.
5. **Confirmed vestigial nodes:** `qdrant search keyword`, `build embed req`, `build code embed req` are unreachable; the client-side `merge RRF` (K=60) fusion is latent (only used if `HYBRID_SPARSE_ENABLED=0`). The real fusion is Qdrant-native server-side RRF.
6. **Two retrieval special-cases are baked into the flow as regexes**: a billing-total path that broad-`scroll`s up to 200k points and runs a bespoke invoice-amount extractor inside `build prompt`. This is domain-specific logic embedded in generic RAG plumbing — powerful but easy to miss.
7. **UI can report fabricated success.** Ingestion-source Test/Run mock-fallback returns success even though the corresponding Node-RED endpoints don't exist in `ragtiny.json`; likewise generated-dashboard PDF export targets a non-existent backend route. These read as "working" in the UI but have no backend.
8. **Default admin credentials `admin/password`** ship as the seed fallback, and `NEXTAUTH_SECRET` defaults to `change-me-before-production` — both must be overridden for any real deployment.
9. **Config authority is layered** (manifest literal → `deploy.sh kubectl set env` → `custom.conf` → CLI env). The manifest values are first-boot only; `deploy.sh` defaults are what actually run (e.g. `INGEST_EMBED_BATCH` 64 in YAML → 96 from `deploy.sh`). Reading a manifest alone can mislead.
10. **Single GPU, two consumers.** Ollama and Docling-GPU share one time-sliced GPU (`replicas:2`), with Docling-CPU as overflow. Embedding *and* generation both run on Ollama, so heavy ingest and heavy querying contend for the same GPU.
