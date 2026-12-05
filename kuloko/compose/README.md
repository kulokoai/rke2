# Kuloko — Docker Compose deployment

A Docker Compose port of the Kuloko RAG appliance, built to run **side by side**
with the existing K3s deployment on MUBAI for a like-for-like comparison. This is
the **ratified** appliance runtime from the requirements (Docker Compose + Caddy,
`DCK-04/05`, `CDY-01…05`) — the K3s build implemented a different orchestrator.

**The application is identical to the K3s build.** Same images, same locally-built
images (`ragtiny-ui:latest`, `sparse-embed:latest`), same Node-RED flow
(`appliance/ragtiny.json`, unchanged), same env, same service names. Only the
orchestration/runtime layer changed. Known application bugs are **reproduced, not
fixed** (see *Carried-over bugs*).

See [`COMPARISON.md`](./COMPARISON.md) for the K8s-vs-Compose evidence write-up.

---

## What's here

| File | Purpose |
|---|---|
| `docker-compose.yml` | Single source of truth — all 9 services + 2 init jobs + Caddy, 2 networks, volumes, log rotation (DCK-04). |
| `docker-compose.alongside.yml` | Override: Caddy on `:8080/:8443` for the parallel run beside K3s. |
| `docker-compose.ingest.yml` | Override: ingest-mode Ollama tuning. |
| `docker-compose.docling-gpu.yml` | Override: give Docling the GPU (opt-in ingest / dual-GPU future). |
| `docling-gpu/Dockerfile` | Derived GPU-Docling image (torch pinned to cu128 for the 12.8 WSL driver). |
| `mode.sh` | Single-GPU mode-lock switcher: `serve`/`ingest`/`status` + lock + drain. |
| `kuloko.service` / `boot-serve.sh` | systemd unit + boot hook (always boots **serve** mode). |
| `Caddyfile` | Caddy 2 reverse proxy (CDY-01…05). |
| `nginx/default.conf` | `static-files` config (ported from the K8s ConfigMap). |
| `init/qdrant-init.sh` | `rag-docs` collection bootstrap (ported from the K8s Job). |
| `deploy.sh` / `teardown.sh` | One-command up / down. |
| `.env.example` | Env template (deploy.sh generates a real `.env` with random secrets). |

The build contexts live one level up: `../ui` (rag-ui) and `../sparse-embed`.
The Node-RED flow is bind-mounted read-only from `../appliance/ragtiny.json`.

---

## Services

Names match the K3s build exactly (the flow and the UI build bake these in, so
matching them means **zero edits** to the flow or UI):

| Service | Image | GPU | Fronted by Caddy |
|---|---|---|---|
| `caddy` | `caddy:2-alpine` | – | — (it *is* the edge) |
| `postgres` | `postgres:16-alpine` | – | no |
| `qdrant` | `qdrant/qdrant:v1.17.1` | – | `qdrant.rag.local` |
| `ollama` | `ollama/ollama:0.30.7` | **yes** (always) | `ollama.rag.local` |
| `docling` | `docling-serve:v1.22.0` | CPU (serve) / opt-in GPU (ingest `--gpu-docling`) | `docling.rag.local` |
| `docling-cpu` | `docling-serve:v1.22.0` | no | no |
| `sparse-embed` | `sparse-embed:latest` (built) | – | no |
| `static-files` | `nginx:alpine` | – | `files.rag.local` |
| `node-red` | `nodered/node-red:latest` | – | `nodered.rag.local` + `/query`,`/upload` |
| `rag-ui` | `ragtiny-ui:latest` (built) | – | `query.rag.local /` |
| `qdrant-init` | `curlimages/curl` (one-shot) | – | — |
| `ollama-pull` | `ollama/ollama` (one-shot) | – | — |

**Not deployed** (intentionally — they're in the spec but not in the as-built
K3s stack we're porting): Redis, MinIO, FastAPI app-framework, and the optional
Grafana/Prometheus monitoring stack.

---

## Deploy

Prereqs: Docker Engine + Compose v2, and (for real performance) the NVIDIA
Container Toolkit. On the first run, `deploy.sh` generates `.env` (random
secrets) and a self-signed TLS cert.

```bash
cd compose

# Clean-box (fresh appliance): Caddy on :80/:443
./deploy.sh                 # == ./deploy.sh clean serve

# Alongside the live K3s stack (bake-off): Caddy on :8080/:8443
./deploy.sh alongside
```

First boot downloads ~20 GB of Ollama models (Qwen 14B, Deepseek 16B, nomic
embed) into the `ollama_data` volume — watch it with:

```bash
docker compose logs -f ollama-pull
```

Add client `hosts` entries pointing the `*.rag.local` names at this box, e.g.:

```
<server-ip>  query.rag.local nodered.rag.local qdrant.rag.local ollama.rag.local docling.rag.local files.rag.local
```

Then open **https://query.rag.local/** (clean-box) or
**https://query.rag.local:8443/** (alongside). There are no default
credentials: create the first admin from the box's console with

```bash
docker compose -p kuloko run --rm kuloko-api python -m kuloko_api.bootstrap
```

(one-time temp password, forced change + TOTP enrolment at first login).
The cert is self-signed — accept the browser warning, or trust
`caddy/certs/rag.crt`.

### Teardown

```bash
./teardown.sh             # stop, keep all data
./teardown.sh --volumes   # stop and delete all data (Qdrant, models, SQLite, files)
```

Teardown only ever touches the Compose project `kuloko`. It never touches K3s,
the overlay, or `/var/lib/rancher`.

---

## The GPU mode-lock (single GPU)

One physical GPU, two phases that never run at once: **serve** (live queries) and
**ingest** (batch/overnight document processing). The mode-lock dedicates the card
to whichever phase is active and *guarantees* the two never contend.

| | **Serve** (default, resting state) | **Ingest** (batch) |
|---|---|---|
| GPU owner | Ollama — 14B chat model hot | Ollama (embed only) — chat model unloaded |
| `OLLAMA_KEEP_ALIVE` | `30m` (fast queries) | `0` (frees VRAM after each call) |
| `OLLAMA_NUM_PARALLEL` | `6` | `1` (serialise the 96-chunk embed batches) |
| Docling | CPU (card hidden: `NVIDIA_VISIBLE_DEVICES=void`) | CPU by default; **opt-in** GPU via `--gpu-docling` |

Switch with the one command a field tech runs — **`mode.sh`** adds the lock, the
state marker, and the drain policy on top of the compose overrides:

```bash
./mode.sh ingest                 # batch mode: retune Ollama (Docling stays CPU)
./mode.sh ingest --gpu-docling   # ALSO move Docling OCR onto the card (see below)
./mode.sh serve                  # back to fast querying
./mode.sh status                 # show mode, GPU owner, ingest queue depth
```

### The never-contend guarantee

- **`mode.sh` holds a `flock`** (`.mode.lock`) for the duration of a switch, so two
  switches can't race and **double-allocate the GPU**. A second switch refuses
  immediately: *"Another mode switch is in progress."*
- **A state marker** (`.mode.state`) records the active mode and survives reboots.
- **Drain/refuse policy** (override with `--force`, block with `--wait`):
  - **→ ingest:** refuses while a query is generating on the GPU — it watches GPU
    utilisation and only cuts over after a sustained quiet window, so an in-flight
    answer is never interrupted (and the 14B model isn't yanked mid-stream).
  - **→ serve:** refuses while a batch is in flight — detected by files still
    queued under `rag-files/pending*` *or* a busy GPU. `--wait` blocks until the
    queue drains and the card goes quiet.

So even when `--gpu-docling` puts two consumers on the card, the lock guarantees
the heavy chat model is **not generating** while Docling OCRs — never-contend by
*enforcement* (the lock), backed by VRAM headroom (chat model unloaded, OCR +
the tiny 137 M embed model co-reside with ~20 GB free on the 24 GB card).

**Boot mode:** the box always boots into **serve** (query-ready). The systemd unit
(`kuloko.service` → `boot-serve.sh`) forces `MODE=serve` on every start, so a
reboot can never leave the stack half-switched into ingest. Per-service
self-healing (Compose `restart: unless-stopped` + healthchecks) is unchanged.

### Is GPU-Docling worth it? (measured — no, on one card)

The brief's premise was that Docling OCR is the ingest bottleneck and the GPU
would speed it up. **Measured on MUBAI, it does not** — which is why GPU-Docling is
**opt-in, not the default**. On a 30-page image-only scanned PDF (forces real
easyocr OCR), converted via the exact endpoint the flow calls (`docling:5001`):

| Path | 30-page convert | Per page |
|---|---|---|
| CPU-Docling (8 OCR threads) | **55 s** | 1.85 s |
| GPU-Docling (cu128, CUDA verified) | **49–56 s** | 1.7–1.9 s |

A dead heat. The reason: during a GPU convert, **mean GPU utilisation is ~6 %**
(median 1 %, only 4 % of samples > 30 %). The convert pipeline is **~96 % CPU-bound**
— PDF rasterisation, layout + table post-processing, and markdown serialisation
dominate; easyocr neural inference (the only GPU-eligible part) is a thin slice,
and CPU-Docling already runs 8 OCR threads. Embedding is negligible (~1 s for a
30-page doc's chunks). So ingest wall-time is ~98 % Docling-convert / ~2 % embed,
and moving OCR to the GPU can't speed up a CPU-gated pipeline.

**Conclusion:** on a single GPU, keep Docling on CPU in both modes. GPU-Docling is
shipped, fixed, and demonstrated (`--gpu-docling`) for the dual-GPU future and for
workloads heavier than this synthetic test, but it adds a large moving part
(an 8.6 GB image, a torch downgrade) for no measured throughput gain here. The
mode-lock's real value on one card is the safe, locked Ollama retune + the
drain policy.

> **Two bugs were fixed in `docker-compose.docling-gpu.yml`** to make GPU-Docling
> actually use the card (it would otherwise *silently* run on CPU): (1) docling
> reads **`DOCLING_DEVICE`**, not `DOCLING_SERVE_DEVICE` (a no-op); (2) the stock
> `docling-serve:v1.22.0` image ships torch `2.12.0+cu130` (CUDA 13), which
> refuses to run on MUBAI's WSL driver (CUDA 12.8). The derived
> `docling-gpu/Dockerfile` pins torch/torchvision to the **cu128** build — same
> docling app/version, only the CUDA backend changes — and sets
> `NVIDIA_DRIVER_CAPABILITIES=compute,utility` (utility alone gives `nvidia-smi`
> but not the CUDA libs → `torch.cuda.is_available()` is `False`).

### Dual-GPU future (documented, not built)

With a second card the lock disappears entirely and GPU-Docling finally pays off:
pin Ollama to `device 0` and Docling to `device 1` (set `device_ids: ["0"]` on
ollama and `["1"]` in `docker-compose.docling-gpu.yml`, both already stubbed in
the comments). Both phases then run **at full rate, simultaneously** — GPU OCR and
GPU inference at once — with no arbitration, no drain, and no mode switch. The
single-GPU mode-lock is the bridge until that second card lands.

---

## WSL GPU notes

- The NVIDIA Container Toolkit must be installed on the host; the GPU reaches
  containers through the WSL CDI/`libnvidia-container` shim. No drivers are
  installed *inside* WSL — the Windows driver is projected in via
  `/usr/lib/wsl/lib`.
- This Compose stack uses the **standard** `deploy.resources.reservations.devices`
  GPU request. Verified working here: `docker exec kuloko-ollama nvidia-smi -L`
  lists the card from inside the container.
- **WSL driver pin (the GPU-Docling gotcha).** The Windows driver projected into
  WSL here exposes **CUDA 12.8**. A container's CUDA framework must be built for
  ≤ 12.8 or it refuses to start (`"driver too old, found 12080"`). Ollama bundles
  a cu12 runtime, so it just works. Docling does **not** — the stock
  `docling-serve:v1.22.0` ships torch `cu130`, so GPU-Docling needs the derived
  cu128 image (`docling-gpu/Dockerfile`). Drivers are **not** upgraded inside WSL
  (per the brief); we match the image to the driver instead.
- **Two driver-capability levels matter.** `nvidia-smi` working inside a container
  only proves the `utility` capability; the CUDA *compute* libs are a separate
  capability. GPU-Docling sets `NVIDIA_DRIVER_CAPABILITIES=compute,utility` —
  without `compute`, `torch.cuda.is_available()` is `False` and OCR silently runs
  on CPU.
- WSL caveat: unlike bare-metal, the GPU is shared with Windows. Heavy host GPU
  use (games, other CUDA apps) competes with Ollama. For an appliance this is a
  non-issue; for a dev laptop, expect variance.

---

## Carried-over bugs (reproduced from the K3s build, **not** fixed)

Keeping these identical is the whole point — one variable only (K8s vs Compose):

- **Embedding-model tag mismatch.** Models are pulled and referenced with the
  exact tags the flow uses (`OLLAMA_EMBED_MODEL=nomic-embed-text:137m-v1.5-fp16`,
  etc.). The known tag mismatch is preserved, not corrected.
- **Sparse vectors not landing in Qdrant.** The collection is created with the
  sparse IDF config (verified: `sparse_vectors.sparse.modifier=idf`), and the
  flow's sparse path is wired exactly as built — including whatever currently
  prevents sparse points from being upserted. Not fixed here.
- **UI runs on SQLite, not the deployed Postgres.** `DATABASE_URL=file:/data/db.sqlite`;
  Postgres is up but unused as the UI store. Replicated as-is.
- **Node-RED → UI ingestion callback returns 401.** The HMAC secret *is* wired
  correctly to both sides (verified: identical `INGESTION_CALLBACK_SECRET`, and a
  correctly-computed `sha256=` signature), and the bidirectional network path
  resolves (Node-RED reaches `rag-ui:3000` and gets an app-level 401, not a
  connection error). The 401 comes from the UI's **Next.js middleware**, which
  gates `/api/ingestion/:path*` behind a NextAuth session token
  (`PROTECTED_API_PREFIXES` has no `/internal` exception) — so the route's HMAC
  check is never reached by a service caller. This is baked into
  `ragtiny-ui:latest` and is **identical under K3s**; the UI therefore never
  learns ingest succeeded (exactly the failure the brief flagged). Not fixed here.
- Vestigial/half-wired flow nodes (rag-code lane, dead keyword leg) are shipped
  unchanged — see `KULOKO-ARCHITECTURE-OVERVIEW.md` §4.4.

---

## Verification (brought up and exercised on MUBAI)

The stack was deployed and run on the MUBAI box (alongside the live K3s stack)
and the pipeline was exercised end to end. Observed:

- **All 10 services + 2 init jobs healthy.** Dependency gating worked:
  `qdrant-init` (completed) → `ollama` (healthy) → `sparse-embed` (healthy) →
  `node-red`/`rag-ui` started → `caddy` up.
- **GPU is Ollama's in serve mode.** `nvidia-smi -L` inside `kuloko-ollama` lists
  the RTX PRO 4000 Blackwell; Docling reports `DOCLING_DEVICE=cpu`,
  `NVIDIA_VISIBLE_DEVICES=void`. No time-slicing.
- **qdrant-init** created `rag-docs` with `vectors.size=768/Cosine` +
  `sparse_vectors.sparse.modifier=idf` + text index.
- **ollama-pull** fetched all three models with the exact tags
  (`qwen2.5:14b-instruct-q4_K_M`, `deepseek-coder-v2:16b-lite-instruct-q4_K_M`,
  `nomic-embed-text:137m-v1.5-fp16`).
- **`/upload`** → `{"ok":true,...}`; the doc flowed Docling (CPU) → chunk
  (1 full + 1 fragment) → Ollama embed → Qdrant upsert; `points_count=2`.
- **`/query`** (direct and through Caddy) → grounded answer
  *"4.2 million euros — Sources: kbtest.txt"* from Qwen 14B, with hybrid
  retrieval telemetry (`bm25_query` present → sparse-embed called).
- **Caddy (alongside, 8080/8443):** HTTP→HTTPS **301** with correct
  `:8443` Location; HSTS/nosniff/SAMEORIGIN/no-referrer headers present; TLS 1.2;
  `/query` proxied to Node-RED successfully.
- **Carried-over bugs reproduced**, not fixed: stored Qdrant points are
  dense-768 only (no sparse vector lands), the ingestion callback 401s at the UI
  middleware, and the UI persists to SQLite.

### Mode-lock verification (single-GPU, this round)

Exercised the full round-trip on MUBAI (alongside mode) with `mode.sh`:

- **Serve baseline:** `/query` → *"4.2 million euros"* from `qwen2.5:14b`; GPU held
  ~19 GB (14B model hot).
- **`./mode.sh ingest`** (26 s): Ollama recreated with `OLLAMA_KEEP_ALIVE=0`,
  `OLLAMA_NUM_PARALLEL=1`; Docling stays CPU; `.mode.state` → `MODE=ingest`.
- **Lock proven:** with the `flock` held, a concurrent `./mode.sh ingest` refused
  immediately — *"Another mode switch is in progress."* No double-allocation.
- **`./mode.sh ingest --gpu-docling`:** `kuloko-docling` recreated from
  `kuloko-docling-gpu:latest` **under the same service name/port** (flow unchanged,
  `DOCLING_BASE_URL=http://docling:5001`); docling logs `Accelerator device:
  'cuda:0'`; 14B chat model unloaded (GPU 19 GB → 1.5 GB), leaving headroom for
  OCR + the 137 M embed model to co-reside.
- **GPU-Docling engaged, but not faster (measured):** a 30-page image-only scanned
  PDF converted via `docling:5001` → **49 s on GPU vs 55 s on CPU** (OCR output
  identical, 28 k chars, `E-204` recognised). GPU utilisation averaged **~6 %** over
  the convert → the pipeline is CPU-gated; see *"Is GPU-Docling worth it?"* above.
- **`./mode.sh serve`:** drained, recreated `docling` back to the CPU image
  (`docling-serve:v1.22.0`, `DOCLING_DEVICE=cpu`) and reloaded the 14B model;
  `/query` again returned *"4.2 million euros"* with the **GPU back on Ollama**
  (~19 GB). Clean return to the resting state.

**Note on host ports:** the **clean-box** (80/443) mode could not be bound on
this box because **K3s/Traefik already owns host :80/:443** — the exact collision
that makes `alongside` mode necessary for the bake-off. The clean-box Caddy config
itself is valid (verified by adapting/serving the same `Caddyfile` on spare
ports → 301 + headers); it simply needs a box where 80/443 are free.

## Spec conformance (this build)

- **DCK-04** single `docker-compose.yml` source of truth — ✅
- **DCK-05** two networks (`kuloko-internal`, `kuloko-proxy`); only Caddy
  publishes host ports — ✅
- **DCK-03/06** json-file log rotation (100 MB × 5) on every service; slim/multi-
  stage images where the Dockerfiles allow (ui is 3-stage, sparse-embed is
  python-slim) — ✅
- **CDY-01…05** Caddy 2 reverse proxy, TLS 1.2+, HTTP→HTTPS 301, security
  headers, self-signed cert — ✅ (rate-limiting deferred for the PoC; add the
  `caddy-ratelimit` module for production).
