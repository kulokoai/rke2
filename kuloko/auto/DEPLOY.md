# gbox2 Deployment

## Important: Run deploy on the server

This workstation **does not** have kubectl access to the server cluster. `deploy.sh` reads `appliance/ragtiny.json` from the local repo and applies it via kubectl — both must run on the **Ubuntu server**.

## Deployment (manual)

There is no GitHub Actions deploy pipeline. Deploy only by running `auto/deploy.sh` on the server after updating the repo there.

## Steps

1. Commit and push flow/config changes to git
2. SSH to the server
3. `cd` to the repo and `git pull`
4. Run `./auto/deploy.sh` **on the server** (or `bash auto/deploy.sh` if the file is not executable)

The deploy reads `appliance/ragtiny.json` from the repo on the server and creates the Node-RED ConfigMap in the cluster on that same machine.

### Site overrides (`auto/custom.conf`)

For persistent per-server tuning, copy **`auto/custom.conf.example`** to **`auto/custom.conf`**, uncomment the keys you need, and redeploy. **`auto/custom.conf` is TRACKED in git, not gitignored** — verify with `git check-ignore -v auto/custom.conf` (no output = tracked). Do not put secrets in it. `deploy.sh` loads this file at startup; values override the defaults below. One-off overrides still work: `OLLAMA_NUM_PARALLEL=4 ./auto/deploy.sh`.

### Hardware profiles (`RAG_PROFILE`)

VRAM-dependent sizing is selected at deploy time, so one repo can serve boxes with different cards:

```bash
RAG_PROFILE=gpu-16gb ./auto/deploy.sh     # 16 GB card
RAG_PROFILE=gpu-24gb ./auto/deploy.sh     # 24 GB card
./auto/deploy.sh                          # no profile = deploy.sh defaults (24 GB values)
```

Profiles live in `auto/profiles/*.conf` and cover only what changes with VRAM: `OLLAMA_NUM_PARALLEL`, `OLLAMA_NUM_CTX`, `QUERY_MAX_CTX_CHARS`, `INGEST_MAX_INFLIGHT`, `INGEST_EMBED_BATCH`, and the Node-RED heap / pod-memory pair that scales with inflight. Settings that track **system RAM** or **core count** stay in the manifests; settings that are **per-site** stay in `custom.conf`.

Precedence, highest first: **command-line env** → **`auto/custom.conf`** → **`RAG_PROFILE`** → **`deploy.sh` defaults**. An unknown `RAG_PROFILE` aborts the deploy and lists the available names.

Getting this wrong is quiet rather than loud: deploying a 24 GB box with the 16 GB profile wastes most of the card, and deploying a 16 GB box with the 24 GB profile pushes the chat model into CPU offload. Neither fails visibly — check `kubectl -n rag get deploy ollama -o jsonpath='{..env[?(@.name=="OLLAMA_NUM_PARALLEL")].value}'` after deploying.

The example file documents every key. Major groups:

| Group | Keys | Applied via |
|-------|------|-------------|
| Ollama pod | `OLLAMA_NUM_PARALLEL`, `OLLAMA_MAX_QUEUE`, `OLLAMA_KEEP_ALIVE` | `kubectl set env deployment/ollama` |
| Ollama models | `OLLAMA_EMBED_MODEL`, `OLLAMA_CHAT_MODEL_GENERAL`, `OLLAMA_CHAT_MODEL_CODE` | Flow patches + Node-RED env + rag-ui + ollama-pull job |
| Query / LLM | `OLLAMA_NUM_CTX`, `QUERY_NUM_PREDICT`, `QUERY_MAX_CTX_CHARS`, `QDRANT_TOP_K`, `QUERY_MIN_VECTOR_SCORE`, `HYBRID_SPARSE_ENABLED`, `SPARSE_EMBED_URL`, … | Node-RED env + flow patches |
| Query timeouts | `QUERY_TIMEOUT_EMBED_MS`, `QUERY_TIMEOUT_QDRANT_MS`, `QUERY_TIMEOUT_GENERATE_MS` | `patch-flows-http-timeouts.cjs` |
| Chunking | `INGEST_CHUNK_*`, `INGEST_CODE_CHUNK_*`, `INGEST_EMBED_MAX_CHARS` | Node-RED env + flow patches |
| Chat history | `CHAT_HISTORY_*`, `NEXT_PUBLIC_CHAT_HISTORY_*` | Node-RED env + UI Docker build args |
| CXO UI | `RAG_UI_MEMORY_*`, `RAG_UI_HEAP_MB`, `RAG_UI_ADMIN_PASSWORD` (managed on each deploy when set) | `kubectl set resources/env` + `cxo-ui-secrets` |
| Ingest | `INGEST_*`, `GENERAL_INGEST_*`, `DOCLING_*` | Flow patches + `kubectl set env deployment/node-red` |
| Maintenance | `BACKUP_ROOT`, `BACKUP_KEEP_DAYS`, `RETENTION_DAYS` | Nightly cron env |
| Grafana | `GRAFANA_ADMIN_PASSWORD` | `kubectl set env deployment/grafana` |

### User creation

Accounts live in the control-plane Postgres and are managed by **kuloko-api**, not by a script.

- **First administrator** — created once by `deploy.sh` when no administrator exists (see the *Sign-in / control plane* section of `custom.conf.example`, `KULOKO_ADMIN_USERNAME` / `KULOKO_ADMIN_PASSWORD`). With no password set, a random one-time password is printed **once** in the deploy output. First login forces a password change and offers TOTP enrolment.
- **Everyone else** — through the admin UI (`/api/users`, `routers/users.py`), which applies RBAC and writes the audit trail. A bulk script would bypass both.

`auto/create-ui-users.sh` and `auto/ui-users.params.example.json` were **removed**: the script ran `node prisma/upsert-users.cjs` inside the rag-ui pod, and B4 deleted Prisma from that image, so it could only ever fail. There are no default credentials at any point.

### CXO UI (`rag-ui`) memory

`auto/15-rag-ui-deploy.yaml` sets **2 Gi** pod memory and `NODE_OPTIONS=--max-old-space-size=1536`. The previous **512 Mi** limit caused **OOMKilled** / `CrashLoopBackOff` during large upload batches (Documents API returns Traefik **503 no available server** while the pod is down). After changing limits, `git pull` and `./auto/deploy.sh`, or `kubectl -n rag apply -f auto/15-rag-ui-deploy.yaml`.

### Node-RED memory and ingest throughput

`deploy.sh` exports an **aggressive backlog-drain** profile (override any variable at deploy time). Values are patched into `appliance/ragtiny.json`, applied via `auto/16-node-red.yaml`, and synced with `kubectl set env` on rollout.

| Setting | Default | Purpose |
|---------|---------|---------|
| `NODE_OPTIONS` | `--max-old-space-size=11264` (11 GiB JS heap; set from `NODE_RED_HEAP_MB`). `gpu-16gb` lowers it to `6144` — the 11 GiB heap is sized for `INGEST_MAX_INFLIGHT=192` | Headroom for large flows + ingest |
| `OLLAMA_NUM_CTX` | `8192` | Ollama context window (VRAM vs conversation length) |
| `QUERY_NUM_PREDICT` | `200` | Max output tokens (general chat) |
| `QUERY_NUM_PREDICT_CODE` | `1024` | Max output tokens (code chat) |
| `QUERY_MAX_CTX_CHARS` | `16000` | RAG snippet character budget in prompt |
| `QUERY_MIN_VECTOR_SCORE` | `0.35` | Min vector-search cosine score before calling chat LLM |
| `QUERY_KEYWORD_MIN_MATCHES` | `2` | Min distinct tokens required on keyword search leg (AND filter) |
| `OLLAMA_NUM_PARALLEL` | `6` | Concurrent chat slots on GPU (Ollama pod); use `2` on 16 GB cards |
| `NODE_RED_MEMORY_LIMIT` | `14Gi` (`gpu-16gb` → `8Gi`) | Kubernetes cap for the Node-RED pod (10 Gi OOM’d under 192 in-flight + 9k pending). Applied with `kubectl set resources`; must stay above the heap |
| `GENERAL_INGEST_POLL_SEC` | `1` | How often general `pending/` is scanned |
| `GENERAL_INGEST_FILES_PER_SEC` | `60` | Max new general files started per second |
| `GENERAL_INGEST_CHUNKS_PER_SEC` | `400` | Max embed chunks per second |
| `DOCLING_POLL_SEC` | `0.5` | Docling async status poll interval |
| `DOCLING_NUM_WORKERS` | `8` | Docling parallel workers (`auto/13-docling.yaml`) |
| `DOCLING_CPU_SHARE` | `0` (**this box sets `100`**) | Percent of **fast-pass** conversions routed to the CPU Docling replica; OCR passes always use the GPU pod (`0` = GPU pod only, and leaves `docling-cpu` idle). Previously documented here as `50`, but `deploy.sh:214` ships `0` |
| `DOCLING_CPU_NUM_WORKERS` | `8` | Workers on the CPU Docling replica (`auto/13b-docling-cpu.yaml`) |
| `INGEST_EMBED_BATCH` | `128` | Chunks per Ollama embed request (roll back if Ollama 503s) |
| `INGEST_EMBED_BATCH_INTERVAL_SEC` | `0.25` | Max seconds to hold a partial embed batch |
| `INGEST_MAX_INFLIGHT` | `192` | Max files in the ingest pipeline at once |
| `INGEST_MAX_FILES_PER_POLL` | `400` | Max new files started per pending/ poll |
| `INGEST_DEDUPE_TTL_SEC` | `300` | Skip re-queuing the same pending file within this window |
| `DOCLING_TWO_PASS_OCR` | `1` | `1` = fast text pass then OCR retry; `0` = single hybrid pass (`do_ocr` true, `force_ocr` false) |
| `DOCLING_OCR_RETRY_MIN_CHARS` | `80` | On fast pass, retry with OCR if extracted text is shorter than this |
| `PDF_PAGE_SPLIT` | `conditional` | `conditional` = split only large PDFs; `always` = every PDF; `never` = queue whole file |
| `PDF_SPLIT_MIN_PAGES` | `80` | In `conditional` mode, split when page count exceeds this |
| `PDF_SPLIT_MAX_MB` | `0` | Optional size gate (MiB); `0` = ignore file size |
| `INGEST_CHUNK_MAX_CHARS` | `2400` | Max characters per chunk (larger = fewer embed round trips) |

**Conditional PDF split** is patched by `scripts/patch-flows-pdf-conditional-split.cjs`: typical text PDFs (≤80 pages by default) are copied whole to `pending/` (one Docling job per file). Larger PDFs still use `qpdf --split-pages` into per-page chunks.

Flow backpressure (poll cap + in-flight gate + slower file rate) is patched into `appliance/ragtiny.json` by `scripts/patch-flows-ingest-throughput.cjs` during `deploy.sh`. This lets you **drop thousands of files into `pending/` and walk away** — the queue self-throttles instead of OOM-crashing Node-RED.

**Docling hybrid PDF ingest** is patched by `scripts/patch-flows-docling-hybrid.cjs`: text-native PDFs take a fast `do_ocr: false` pass; scanned or thin extracts automatically retry once with `do_ocr: true` and `force_ocr: false`.

**Docling CPU replica routing** is patched by `scripts/patch-flows-docling-route.cjs`, and is work-aware: **OCR passes always run on the GPU pod** (EasyOCR/layout is several times faster there), while cheap **fast text-extraction passes** are split — `DOCLING_CPU_SHARE`% (deterministic filename hash) go to the CPU-only `docling-cpu` pod (`auto/13b-docling-cpu.yaml`). A scanned PDF that lands on the CPU pod fails its fast pass quickly and its OCR retry is forced to the GPU pod. Docling task state is per-pod, so each file's convert/status/result calls are pinned to one backend via `msg._doclingBase`. Set `DOCLING_CPU_SHARE=0 ./auto/deploy.sh` to send everything to the GPU pod again.

**Heading-aware chunking** is patched by `scripts/patch-flows-chunk-headings.cjs` (runs last; it owns the `extract + chunk` node): markdown is split into sections at headings, each chunk gets its heading path prepended (better retrieval on structured docs), and oversized blocks split on line boundaries before raw character windows (tables keep rows intact). Logs show `[chunk-headings]` per file. Existing Qdrant points are unaffected until a file is re-ingested.

**Chat history** is patched by `scripts/patch-flows-chat-history.cjs` (runs after the streaming patch, which resets the `extract query` node). The UI sends up to 6 prior messages (user turns truncated to 500 chars, assistant to 700, 2,400 chars total) as `history` in the `/query` payload; Node-RED re-sanitizes them and prepends a "Conversation so far" block to the generation prompt so follow-up questions ("what about the second one?") resolve correctly. Retrieval is unchanged — embedding and Qdrant search still use only the current question, so history costs roughly 600 tokens of the 8,192-token `num_ctx`, no extra VRAM. Dashboard generations skip history.

**Ingest integrity** (`scripts/patch-flows-ingest-integrity.cjs`, after ingest-throughput):

- **`doc_id` on Qdrant payloads** — upload passes `document_id` from the BFF; Node-RED writes `rag-files/meta/<filename>.json` and stamps `payload.doc_id` on every chunk at upsert. **Legacy points predating this have no backfill path today:** `scripts/reconcile-qdrant-doc-ids.cjs` was removed because it read the retired SQLite `Document` table. Re-ingesting the affected files is the only supported fix until it is reimplemented against Postgres.
- **Upsert verification** — `aaa005bverifyupsert` inspects each Qdrant upsert response; any failure for a file routes it to `failed/` instead of `processed/`.
- Internal lookup: `POST /api/documents/internal/lookup` (HMAC, same secret as ingestion callbacks).

**Document state callbacks** (`scripts/patch-flows-document-tracking.cjs`): Node-RED POSTs ingestion stage events to rag-ui, which verifies the HMAC and **relays them to kuloko-api**, where they land in the Postgres `ingestion_events` table (migration `0002_ui_persistence`). The Data Ingestion screen reads them from there. Ingestion token metrics are recorded on new embed batches only (no retroactive token backfill).

> The relay is deliberately fire-and-forget — it logs and still returns `204` if the forward fails, so the flow never sees a retry storm. Indexing is unaffected (chunks reach Qdrant regardless), but an event can be dropped under load. A durable outbox is in the port backlog.
>
> `scripts/reconcile-documents-via-pod.sh` was removed: it POSTed to `/api/admin/reconcile-documents/internal`, a route B4 deleted along with the ORM. `deploy.sh` never called it.

**Keyword retrieval** (`scripts/patch-flows-keyword-retrieval.cjs`, after query-reliability): legacy fallback when `HYBRID_SPARSE_ENABLED=0` — keyword leg uses **`must`** filter on query tokens.

**Hybrid dense + sparse** (`scripts/patch-flows-hybrid-sparse.cjs`, after keyword-retrieval):

- **CPU sidecar** `sparse-embed` (FastEmbed `Qdrant/bm25`) — `auto/17-sparse-embed.yaml`, built by `deploy.sh`
- **CPU sidecar** `pre-ingest` (PyMuPDF PDF profiler + fast-path text) — `auto/17b-pre-ingest.yaml`, built by `deploy.sh`; Node-RED calls `POST /v1/profile` when `PRE_INGEST_ENABLED=1`
- **Post-deploy ingest recovery — does not exist.** This previously documented `scripts/requeue-failed-ingest.sh`, `reconcile-documents-via-pod.sh` and a `REQUEUE_FAILED_INGEST=0` switch. `requeue-failed-ingest.sh` is not in the repo at all, the reconcile script has been removed, and `deploy.sh` references neither. To retry failures, move files from `failed/` back to `pending/` by hand.
- **Ingest:** Ollama dense + BM25 sparse → Qdrant `sparse_vectors.sparse` on each chunk
- **Query:** single Qdrant `/points/query` with RRF fusion (replaces dual dense search when `HYBRID_SPARSE_ENABLED=1`, default)
- **Existing corpus:** re-ingest, or run `scripts/backfill-qdrant-sparse.cjs` after deploy (Qdrant init PATCH adds sparse config to existing collections)

**Nightly maintenance** — `deploy.sh` installs `/etc/cron.d/rag-maintenance`:

- `auto/backup.sh` (03:15) — Qdrant collection snapshots **plus a `pg_dump` of the `kuloko-db` control plane** → `/mnt/backup`, 7-day retention. It also copies a legacy `db.sqlite` if one is still on disk from a pre-kuloko-api install.
- `auto/retention.sh` (03:45) — **currently a no-op.** It prunes `AuditEvent`/`IngestionEvent` from the retired SQLite DB; that file no longer exists, so it exits immediately. The Postgres `ingestion_events` table has **no retention at all** and grows unbounded. `RETENTION_DAYS` therefore has no effect today. Tracked in the port backlog; implementing it needs its own WP because `audit_log` is append-only for `kuloko_api` and any prune must run as `kuloko_admin`.

**Pinned images** — Ollama (`0.30.7`), Docling (`kuloko-docling:v1.33.0`, built from `docling/Dockerfile` on `docling-serve:v1.33.0`), Qdrant (`v1.17.1`) are version-pinned in `auto/*.yaml` so pod restarts never silently change versions. Bump tags deliberately (Qdrant only one minor version at a time) and keep `offline/images.list` in sync.

Poll/rate defaults are set in `deploy.sh` and `scripts/patch-flows-ingest-tuning.cjs`. The poll parser skips missing/in-flight/deduped files so rate limits are not wasted on stale queue entries.

For incremental speed tuning (one knob at a time), see [tuningingest.md](./tuningingest.md).

To tune down (e.g. if Node-RED OOMs), override at deploy time:

```bash
INGEST_MAX_INFLIGHT=96 GENERAL_INGEST_FILES_PER_SEC=20 DOCLING_NUM_WORKERS=4 ./auto/deploy.sh
```

To tune up further:

```bash
INGEST_MAX_INFLIGHT=256 GENERAL_INGEST_FILES_PER_SEC=80 ./auto/deploy.sh
```

### Video fallback (`kuloko-video`, WP-V5)

`kuloko-video` prepares a video that arrived without a verified desktop
document (a web upload, or a Prep submission whose document failed its
check). It runs the desktop app's own video code on Docling 2.127 with
ffmpeg, Whisper large-v3-turbo and the YuNet face detector. kuloko-api's video
worker is its only caller (`http://kuloko-video:8095`). Without it, those
videos fail with "the video service is unavailable (ConnectError)".

- **Gated:** built, imported and rolled out only when
  `KULOKO_VIDEO_INGEST_ENABLED=true` (the same switch that lets kuloko-api
  accept video). Turning the switch off later leaves an existing deployment
  in place; `deploy.sh` prints the delete command.
- **Manifest:** `auto/18d-kuloko-video.yaml`. ClusterIP only, `pvc-shared`
  mounted read-only, CPU only (no GPU request, GPU hidden from the pod).
- **Image:** `kuloko-video:latest`, built from the repo root with
  `video-worker/Dockerfile`. The models are baked in and checked at build,
  so the build needs internet (RPM Fusion ffmpeg, pip, the Whisper and YuNet
  downloads). On a box that cannot build, set `KULOKO_VIDEO_PREBUILT_TAR` to
  a `docker save` of the image built elsewhere.
- **Footprint:** requests 3 Gi / 0.5 CPU, limits 8 Gi / 8 CPU (Whisper on CPU
  is about 3 GB once loaded). It converts one video at a time. On disk it
  adds ffmpeg, openai-whisper and the 1.5 GB Whisper checkpoint on top of the
  docling-serve base layers it shares with the Docling image.

### Search skips hidden documents (`document_name`, WP-AC1)

Retrieval tells Qdrant which documents the user may not see, so they never take
a search slot. It does that on each chunk's `document_name` payload field: the
document the chunk belongs to (the parent PDF for a split page).

- **New chunks** get the field from the Node-RED flow
  (`scripts/patch-flows-document-name-payload.cjs`; `appliance/ragtiny.json`
  already carries it, and `deploy.sh` re-applies it as a no-op).
- **Existing chunks** get it from a one-time backfill that `deploy.sh` runs
  after kuloko-api is up. It is idempotent: after the first run it finds
  nothing to do. A failure does not stop the deploy, and results stay correct
  either way (kuloko-api still checks every result against Postgres). Only the
  speed-up misses unstamped pages until it is re-run:

  ```bash
  sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -m kuloko_api.backfill_document_name --dry-run
  sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -m kuloko_api.backfill_document_name
  ```
- **Indexes:** keyword payload indexes on `document_name` and `source` (document
  collections) and `source` (face collections), created by the Qdrant init jobs.

### Shell script permissions after `git pull`

Tracked `*.sh` files must be mode `100755` in git. If `./auto/deploy.sh` fails with “Permission denied” after pull:

```bash
# One-time per clone (recommended): auto-fix +x after pull/checkout
git config core.hooksPath .githooks

# Or fix manually
chmod +x auto/deploy.sh
# or: git ls-files '*.sh' | xargs chmod +x
```

On the dev machine (before push), ensure scripts are executable in the index:

```bash
git ls-files '*.sh' | xargs -I{} git update-index --chmod=+x {}
```

## Workstation runtime (WP-RT1)

The desktop app's installer no longer carries document preparation (Python,
Docling and the Whisper and face models, about 2.8 GB). Each workstation
downloads it from the appliance it is configured for, at every start, and
follows it when the appliance changes Docling version. Until a runtime is
published, the app still works: "Send directly" lets the appliance prepare
documents.

The runtime is published separately from `deploy.sh`, because it is built on
Windows:

1. **Build** (Windows, from the repo, at the commit being deployed):
   `powershell -ExecutionPolicy Bypass -File windows-client\tools\build-prep-runtime.ps1 -Pieces -FFmpeg <folder>`
   It refuses uncommitted changes under `windows-client\sidecar`, self-tests
   in a clean environment (a scanned-page conversion and a short video made by
   the runtime's own ffmpeg), then writes `windows-client\build\prep-runtime-pieces\`:
   three `<role>-<hash>.zip` pieces and `manifest.json`, which records the
   sidecar's git tree (`sidecar_tree`). With `-Vision <folder>` (an `ollama\`
   folder - `ollama.exe` and its `lib\` - and a `models\` folder holding only
   the video profile's `caption_model`, `qwen3-vl:4b-instruct`) it adds a
   fourth, `vision-<hash>.zip` (about 4 GB): workstations with an NVIDIA GPU
   then describe a video's frames themselves, and this appliance skips them.
   Without it, everything works as before and frames are described here.
2. **Publish**, either way:
   - **Admin UI, from a browser:** *Admin → Models → Workstation runtime*.
     Select the four files (five with the vision piece) and click *Publish runtime* (needs
     `models.manage`, the same as the desktop installer). It uploads the
     pieces, then the manifest. A piece the appliance already holds (same
     name) can be left out; the manifest is accepted once every piece it
     names is present. Desktop apps built before 2026-11-06 cannot upload
     pieces this large (the page fails before sending, and said only "The
     upload failed."); use a browser for those.
   - **Copy:** copy the `.zip` files into
     `/mnt/data/shared/rag-files/installer/runtime/` on the server, then
     `manifest.json` **last**.
3. **Check:** `curl -sk https://query.rag.local/api/prep/runtime/manifest`
   should return `"available": true`. If it returns `false`, the `reason` says
   why: a piece still copying, a checksum mismatch, or a Docling version that
   differs from the one this appliance accepts (`PREP_DOCLING_VERSION`). The
   appliance serves nothing until every piece matches the manifest.
4. **Every deploy checks it:** `deploy.sh` ends with `[runtime]`, which says
   `OK: the runtime carries this commit's sidecar code`, or warns that the
   runtime is missing, predates the check, or carries different sidecar code.
   A warning does not fail the deploy; rebuild and republish from that commit.

Old pieces are removed when a new manifest is published through the UI. After
a copy, delete the `.zip` files the new manifest no longer names.

To test it on a Windows PC without an appliance, run
`windows-client\test-runtime.bat`.

## Do not

- Run `deploy.sh` from this Windows PC — kubectl cannot reach the server cluster
- Run one-off `kubectl create configmap` from this PC
