# SHAIRAG "box" — Codebase Notes

## Overview

Self-Hosted AI Retrieval Augmented Generation on a physical Ubuntu server with GPU, running k3s.
Part of the Kuloko project. Two streams: `box` (on-prem physical appliance) and `vm` (cloud VMs).

---

## Hardware & OS (`appliance/ubuntu`)

- **Server**: Static IP `192.168.40.151`, Ubuntu
- **Data disk**: `/dev/sda` (~931 GB), ext4, mounted at `/mnt/data` via `/etc/fstab`
- **GPU**: NVIDIA — driver `nvidia-driver-550`, container toolkit, device plugin `v0.17.0`
- **k3s**: Single-node cluster, kubeconfig at `~/.kube/config`

**Firewall (ufw):**
| Port | Purpose |
|------|---------|
| 22 | SSH |
| 80 | HTTP (Traefik) |
| 443 | HTTPS (Traefik) |
| 6443 | k8s API |
| 30432 | PostgreSQL NodePort |
| 1880 | Node-RED |

**Static IP (`/etc/netplan/01-manager-all.yaml`):**
- Interface: `enp4s0`
- Gateway: `192.168.40.1`
- DNS: `1.1.1.1`, `8.8.8.8`

---

## Kubernetes Stack (namespace: `rag`)

| Manifest | Service | Image | Exposure |
|----------|---------|-------|----------|
| `10-postgres.yaml` | PostgreSQL 16 | `postgres:16-alpine` | NodePort 30432 |
| `11-qdrant.yaml` | Qdrant (vector DB) | `qdrant/qdrant` | ClusterIP 6333 (HTTP), 6334 (gRPC) |
| `12-ollama.yaml` | Ollama (LLM server) | `ollama/ollama:latest` | ClusterIP 11434 |
| `13-docling.yaml` | Docling (doc converter) | `ghcr.io/docling-project/docling-serve:main` | ClusterIP 5001 |
| `14-static-files.yaml` | nginx file share | `nginx:alpine` | ClusterIP 80 |
| `15-rag-ui.yaml` + `15-rag-ui-deploy.yaml` | RAG Query UI | `nginx:alpine` | ClusterIP 80 |
| `16-node-red.yaml` | Node-RED (pipeline) | `nodered/node-red:latest` | ClusterIP 1880 |

**Jobs:**
| Manifest | Purpose |
|----------|---------|
| `19-job-qdrant-init.yaml` | Create `rag-docs` collection + text index (idempotent) |
| `20-job-n8n-import.yaml` | Import demo credentials/workflows into n8n (one-shot) |
| `21-job-ollama-pull.yaml` | Pull all chat + embedding models |

**Note:** n8n has a secrets reference and import job but no active deployment manifest in the current `auto/` directory.

---

## AI Models

Pulled by `21-job-ollama-pull.yaml` using **explicit Ollama tags** (quantization in the tag name, not implicit defaults):

| Ollama tag (pull + API) | Params | Quant | On-disk | Purpose | UI / flow key |
|-------------------------|--------|-------|---------|---------|---------------|
| `qwen2.5:14b-instruct-q4_K_M` | 14.8B | Q4_K_M | ~9.0 GiB | General document chat | `chat_model`: `14b` |
| `deepseek-coder-v2:16b-lite-instruct-q4_K_M` | 15.7B | Q4_K_M | ~10 GiB | Code chat (Lite-Instruct) | `chat_model`: `deepseek-coder-v2` |
| `nomic-embed-text:137m-v1.5-fp16` | 137M | F16 | ~274 MiB | Embeddings (768-dim, both streams) | — |

**Shorthand aliases (do not use in pull job):** On the Ollama library, `qwen2.5:14b` resolves to the same blob as `qwen2.5:14b-instruct-q4_K_M` (digest `7cdf5a0187d5`). `deepseek-coder-v2:16b` resolves to `deepseek-coder-v2:16b-lite-instruct-q4_0` (digest `63fb193b3a9b`, **Q4_0**, ~8.9 GiB)—not Q4_K_M. There is no separate `qwen2.5:14b-q4_K_M` tag; use `qwen2.5:14b-instruct-q4_K_M` to pin quant. Base variants such as `deepseek-coder-v2:16b-lite-base-q4_K_M` are **not** instruct-tuned.

List for offline mirror: `offline/ollama-models.list`. Node-RED `appliance/ragtiny.json` **build prompt** and embed nodes use the same tag strings as the pull job.

### Recommended quants — 24 GB RTX PRO 4000 (Docling + Ollama time-slicing)

Single GPU is shared with Docling (`nvidia.com/gpu` time-slicing). Only one large chat weights file should be loaded at a time (`OLLAMA_KEEP_ALIVE: 30m`); embeddings are small and can coexist briefly.

| Role | Recommended tag | Rationale |
|------|-----------------|-----------|
| General chat | `qwen2.5:14b-instruct-q4_K_M` | Best speed/quality balance on 24 GB; ~9 GiB weights leaves headroom for KV cache at `num_ctx` 8192 (see ragtiny **build prompt**). |
| Code chat | `deepseek-coder-v2:16b-lite-instruct-q4_K_M` | Prefer **Q4_K_M** over the library default `:16b` (**Q4_0**): modest +~1 GiB disk, better perplexity on code; still fits one model + context on 24 GB. |
| Embeddings | `nomic-embed-text:137m-v1.5-fp16` | **F16** is correct for a 137M embed model (~274 MiB); Q4 quants add little VRAM savings and can hurt retrieval quality. |

**Alternatives if VRAM is tight after Docling peaks:** keep Q4_K_M for both chat models; lower `num_ctx` / context char caps in ragtiny before downgrading quant. Optional upgrades when GPU is mostly idle: `qwen2.5:14b-instruct-q5_K_M` (~11 GiB) for slightly better general answers; `deepseek-coder-v2:16b-lite-instruct-q5_K_M` (~12 GiB) for code—only if you accept slower loads and less KV headroom. Avoid loading Q5 and Docling-heavy conversion concurrently.

**Previously deployed shorthand tags:** `deepseek-coder-v2:16b` = Q4_0; re-pull after upgrade to `16b-lite-instruct-q4_K_M`. `nomic-embed-text` without suffix usually matches `137m-v1.5-fp16`; explicit tag avoids `latest` drift.

**Ollama pod config (`12-ollama.yaml`):**
- `OLLAMA_KEEP_ALIVE: 30m` — keeps last-used model loaded
- `requests.memory: 4Gi`, `limits.memory: 24Gi`
- `runtimeClassName: nvidia`, `nvidia.com/gpu: "1"` in requests **and** limits
- GPU troubleshooting: `auto/GPU-TROUBLESHOOTING.md`

---

## Storage (`01-storage.yaml`)

StorageClass: `local-storage` (hostPath, `WaitForFirstConsumer`, `Retain`).

| PV | Host Path | Size | Access |
|----|-----------|------|--------|
| `pv-postgres` | `/mnt/data/postgres` | 5Gi | RWO |
| `pv-ollama` | `/mnt/data/ollama` | 50Gi | RWO |
| `pv-qdrant` | `/mnt/data/qdrant` | 10Gi | RWO |
| `pv-docling` | `/mnt/data/docling` | 5Gi | RWO |
| `pv-shared` | `/mnt/data/shared` | 10Gi | **RWX** |
| `pv-node-red` | `/mnt/data/node-red` | 2Gi | RWO |

**Shared volume layout (mounted by Node-RED, Docling, static-files):**
```
/mnt/data/shared/
  rag-files/
    pending/       ← drop files here for ingestion
    processed/     ← moved here after successful ingest
    landing/
    failed/
  extracted-images/
  docling-scratch/
```

**static-files** mounts `pvc-shared` at `/usr/share/nginx/html` (different mount path, same volume).

---

## RAG Pipeline (`appliance/ragtiny.json` → Node-RED)

The pipeline is seeded from `ragtiny.json` into a Kubernetes ConfigMap at deploy time. Node-RED loads it via an init container that copies `flows.json` to the persistent volume before startup.

### Ingest (polling every 60s)
```
pending/ files
  → Docling POST /v1alpha/convert/file  (PDF/DOCX/PPTX/HTML/images → Markdown)
  → Poll /v1alpha/status/{task_id} until success
  → GET /v1alpha/result/{task_id}
  → Chunk markdown (500 chars, 100-char overlap, max 6000 chars/chunk)
  → nomic-embed-text:137m-v1.5-fp16 via POST http://ollama:11434/api/embed  (768-dim vectors)
  → Qdrant PUT /collections/rag-docs/points
  → mv file to processed/
```

### Query (`POST /query` from RAG UI)
```
{q, chat_model, top_k}
  → embed question with nomic-embed-text:137m-v1.5-fp16
  → Qdrant POST /collections/rag-docs/points/search  (top_k=30 default)
  → build context string from retrieved chunks
  → Ollama POST /api/generate  (qwen2.5 or deepseek-coder, timeout 600s)
  → return {answer, sources[], model}
```

### Upload (`POST /upload` from RAG UI)
```
multipart file → save to /mnt/data/shared/rag-files/pending/ → triggers ingest
```

### Key parameters
- **Qdrant collection**: `rag-docs`, 768-dim Cosine distance, text payload index on `text` field
- **Embedding truncation**: 6000 chars max per chunk (nomic-embed-text context limit ~8192 tokens)
- **14B model special handling**: context capped at 10,000 chars; `num_ctx: 3072` passed to Ollama
- **Smaller models**: context up to 16,000 chars
- **Ollama generate timeout in Node-RED**: 600,000 ms (10 min)
- **Node-RED heap**: `--max-old-space-size=4096` (4Gi), pod limit 6Gi
- **QDRANT_TOP_K** env var: `30` (set on Node-RED pod)

---

## RAG UI (`auto/15-rag-ui.yaml`)

Single-page app served by nginx from a ConfigMap. Dark-themed.

- **Query tab**: text input, model toggle (3B / 7B / 14B / DS 6.7B), optional Top K, shows answer + sources
- **Upload tab**: drag-and-drop or file browse, POSTs multipart to `/upload`
- JavaScript POSTs to `/query` and `/upload` — both handled by Node-RED via Traefik ingress routing

---

## Ingress & TLS

### Internal (`*.rag.local`) — `30-ingress.yaml`
Self-signed cert stored as secret `rag-tls` (generated from `auto/tls.crt` / `auto/tls.key`).
Add to `/etc/hosts` on each client:
```
192.168.40.151  query.rag.local files.rag.local nodered.rag.local qdrant.rag.local ollama.rag.local docling.rag.local
```

| Host | Backend |
|------|---------|
| `query.rag.local/query`, `/upload` | `node-red-query:1880` |
| `query.rag.local/` | `rag-ui:80` |
| `nodered.rag.local` | `node-red:1880` |
| `files.rag.local` | `static-files:80` |
| `qdrant.rag.local` | `qdrant:6333` |
| `ollama.rag.local` | `ollama:11434` |
| `docling.rag.local` | `docling:5001` |

### External (`*.shairag.net`) — `32-external-ingress.yaml` + `33-traefik-le.yaml`
Let's Encrypt via cert-manager (HTTP-01), cert stored as `shairag-tls`.
Install cert-manager first: `bash auto/install-cert-manager.sh`

| Host | Backend |
|------|---------|
| `query.shairag.net/query`, `/upload` | `node-red-query:1880` |
| `query.shairag.net/` | `rag-ui:80` |
| `nodered.shairag.net` | `node-red:1880` |
| `files.shairag.net` | `static-files:80` |

### Traefik timeout config (`30-ingress.yaml`)
`ServersTransport` `query-long-timeout`:
- `dialTimeout: 30s`
- `responseHeaderTimeout: 660s` (slightly above Node-RED's 600s so NR can return error body first)
- `idleConnTimeout: 24h` (keeps editor WebSockets alive; `0s` breaks some Traefik builds)

**Two Node-RED Services** (same pods, different transports):
- `node-red` — default transport → editor at `nodered.rag.local`
- `node-red-query` — long-timeout transport → `/query` and `/upload` routes only

---

## Deployment (`auto/deploy.sh`)

Single command on the Ubuntu server:
```bash
bash auto/deploy.sh
```

### 7 Stages

**[1/7] Host directories**
Creates `/mnt/data/{postgres,ollama,qdrant,docling,shared,node-red}` and shared subdirs.
Guard: rejects `RAG_DATA_ROOT` set to system paths (`/`, `/etc`, etc.).

**[2/7] Foundation**
- Apply `00-namespace.yaml`
- Auto-delete `Released` PVs (so new PVCs can bind after namespace recreate)
- Apply `01-storage.yaml`, `02-secrets.yaml`, `03-configmaps.yaml`
- Seed `appliance/ragtiny.json` into `node-red-flows` ConfigMap

**[3/7] NVIDIA GPU**
- Auto-installs `nvidia-container-toolkit` if `/usr/bin/nvidia-container-runtime` missing
- Configures `config.toml.tmpl` for k3s containerd with NVIDIA as default runtime
- Restarts k3s if config changed
- Deploys device plugin `v0.17.0`, waits for DaemonSet rollout

**[4/7] Database**
- Deploy PostgreSQL, wait up to 600s

**[5/7] Core services**
- Qdrant → qdrant-init job (collection + index) → Ollama → Docling (wait up to 1800s) → static-files → RAG UI → Node-RED
- Restart RAG UI (picks up updated ConfigMap)
- Restart Node-RED (picks up updated flows)

**[6/7] Ingress + GitOps**
- Apply `30-ingress.yaml`
- If `ENABLE_GITOPS=true`: apply `31-gitops.yaml`; otherwise delete `gitops-apply` CronJob if present

**[7/7] Model pull**
- Wait for Ollama rollout, delete old job, apply `21-job-ollama-pull.yaml`

### Environment variables
| Var | Default | Purpose |
|-----|---------|---------|
| `RAG_DATA_ROOT` | `/mnt/data` | Host data root (must match `01-storage.yaml` hostPaths) |
| `MIN_FREE_GB` | `15` | Minimum free GB in k3s containerd dir |
| `ENABLE_GITOPS` | `false` | Enable GitOps CronJob |
| `RAG_PUBLIC_DOMAIN` | _(auto-detected)_ | Public domain for output URLs |

---

## Manifest Files Reference

```
auto/
  00-namespace.yaml         Namespace: rag
  01-storage.yaml           StorageClass, PVs, PVCs (local-storage, /mnt/data)
  02-secrets.yaml           Postgres credentials (plaintext — change for production)
  03-configmaps.yaml        nginx config for static-files
  10-postgres.yaml          PostgreSQL 16 deployment + NodePort service
  11-qdrant.yaml            Qdrant deployment + ClusterIP service
  12-ollama.yaml            Ollama deployment (GPU) + ClusterIP service
  13-docling.yaml           Docling deployment + ClusterIP service
  14-docling-job.yaml       Template job for one-off Docling conversions (placeholder)
  14-static-files.yaml      nginx static file server + ClusterIP service
  15-rag-ui.yaml            RAG UI ConfigMap (index.html)
  15-rag-ui-deploy.yaml     RAG UI nginx deployment + ClusterIP service
  16-node-red.yaml          Node-RED deployment + 2x ClusterIP services
  19-job-qdrant-init.yaml   Job: create rag-docs collection + text index
  20-job-n8n-import.yaml    Job: import demo data into n8n
21-job-ollama-pull.yaml   Job: pull explicit-quant tags (see § AI Models)
  30-ingress.yaml           Traefik Ingress (*.rag.local, self-signed TLS, CORS middleware)
  31-gitops.yaml            GitOps CronJob (optional, every 2min, pulls azurerag repo)
  32-external-ingress.yaml  External Ingress (*.shairag.net, Let's Encrypt)
  33-traefik-le.yaml        cert-manager ClusterIssuer (letsencrypt-prod)
  deploy.sh                 Full deploy script
  reset-pvs-for-new-hostpath.sh  One-time: delete PVCs + local PVs for hostPath changes
  install-cert-manager.sh   Install cert-manager (idempotent)
  config                    kubeconfig for remote kubectl (points to 192.168.40.151:6443)
  nodedeploy.md             Node-RED RAG ingest pipeline step-by-step guide
  QUERY-LLM-AND-TIMEOUTS.md  LLM sizing and timeout explanation
  DEPLOY.md                 Note: deploy must run on the server (not this Windows PC)
  tls.crt / tls.key         Self-signed cert for *.rag.local
  documents/
    RAGprompttemplate.md    RAG prompt templates (general, strict, multi-turn, eval harness)
  rag-ui/
    index.html              Source for the RAG UI (also embedded in 15-rag-ui.yaml)
```

---

## `appliance/` — Flow Files & Python Patching Scripts

| File | Purpose |
|------|---------|
| `ragtiny.json` | **Authoritative** Node-RED flow — current production pipeline |
| `rag1-5.json`, `ragsmall.json` | Earlier/alternative flow versions |
| `ubuntu` | OS setup guide (SSH, firewall, static IP, disk, k3s, NVIDIA) |
| `fix_chunker.py` | Patches chunker node in flow |
| `fix_embed.py` | Patches embed node |
| `fix_headers_warning.py` | Suppresses headers warning in flow |
| `fix_ingest_ratelimit.py` | Adds rate limiting to ingest |
| `fix_mv_processed.py` | Fixes move-to-processed node |
| `fix_response_model.py` | Fixes response model node |
| `patch_flow.py` | General-purpose flow patcher |
| `update_model.py` | Switches chat model in flow |
| `add_query_endpoint.py` | Adds /query HTTP endpoint node |
| `add_upload_endpoint.py` | Adds /upload HTTP endpoint node |
| `add_move_nodes.py` | Adds file-move nodes to flow |
| `write_nodedeploy.py` | Generates `nodedeploy.md` |

---

## Key Design Decisions & Gotchas

### PV Lifecycle
- PVs are cluster-scoped with `Retain` policy — **deleting the `rag` namespace does NOT delete PVs**.
- After namespace delete, PVs become `Released` with stale `claimRef`; new PVCs stay `Pending`.
- `deploy.sh` auto-deletes `Released` PVs before applying `01-storage.yaml`.
- For hostPath changes (immutable field): run `reset-pvs-for-new-hostpath.sh` then `deploy.sh`.

### PostgreSQL
- `fsGroup: 70` required — matches `postgres:16-alpine` UID for RWO volume group-writability.
- Readiness `failureThreshold: 18`, liveness `initialDelaySeconds: 60` to survive slow first init.

### Docling
- Runs as root (uid 0) for filesystem access.
- Single worker (`DOCLING_NUM_WORKERS=1`) due to RAM constraints.
- First startup can take many minutes (image pull + model download) — `deploy.sh` waits 1800s.
- Scratch path: `/mnt/data/shared/docling-scratch`.

### Node-RED
- Init container copies `ragtiny.json` from ConfigMap → persistent volume before main container starts.
- Second init container installs `form-data` npm package.
- Main container installs `qpdf` and `bash` via `apk` on each start (Alpine-based image).
- `startupProbe` with 60 attempts × 10s = 600s to allow slow startup before liveness kicks in.
- Two Services to isolate editor WebSocket traffic from long-timeout API traffic.

### Embeddings
- Model tag: `nomic-embed-text:137m-v1.5-fp16` (F16, 768-dim). Context limit: ~8192 tokens.
- Chunks truncated to **6000 characters** before embedding (`node.warn` logged on truncation).
- Adjust `EMBED_MAX_CHARS` constant in the "build embed req" function node if needed.

### Secrets
- `02-secrets.yaml` contains plaintext `root`/`password` credentials.
- **Change before any internet-exposed deployment.**

### GitOps CronJob (`31-gitops.yaml`)
- Disabled by default (`ENABLE_GITOPS=true` to enable).
- Clones `github.com/microzenca/azurerag` every 2 minutes and applies `auto/`.
- Uses `cluster-admin` ClusterRoleBinding — broad permissions.
- If previously enabled and now disabled, `deploy.sh` deletes the CronJob.

### Secrets in `auto/config`
- Contains embedded client cert + key for kubeconfig pointing to `192.168.40.151:6443`.
- Do not commit updated credentials here.

---

## Common Operations

### Full deploy (clean or update)
```bash
bash auto/deploy.sh
```

### Update flows only (ragtiny.json changed)
```bash
kubectl -n rag create configmap node-red-flows \
  --from-file=flows.json=appliance/ragtiny.json \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl -n rag rollout restart deployment/node-red
```

### Update a single manifest
```bash
kubectl apply -f auto/16-node-red.yaml
kubectl apply -f auto/30-ingress.yaml
kubectl -n rag rollout restart deployment/node-red
```

### Reset PVs when hostPath changed
```bash
bash auto/reset-pvs-for-new-hostpath.sh
bash auto/deploy.sh
```

### Install cert-manager (for Let's Encrypt)
```bash
bash auto/install-cert-manager.sh
kubectl apply -f auto/33-traefik-le.yaml
kubectl apply -f auto/32-external-ingress.yaml
```

### Monitoring
```bash
kubectl -n rag get pods -w
kubectl -n rag logs -f job/ollama-pull-models
kubectl -n rag logs -f deployment/node-red
kubectl -n rag exec deploy/ollama -- nvidia-smi
```

### Troubleshooting quick refs
| Symptom | Check |
|---------|-------|
| Editor disconnects | `node-red` vs `node-red-query` Services; `30-ingress.yaml` applied |
| PV patch errors (immutable) | `reset-pvs-for-new-hostpath.sh` → `deploy.sh` |
| Node-RED OOM | Heap `8192` + pod limit `10Gi` + ingest backpressure (`INGEST_MAX_INFLIGHT`, `INGEST_MAX_FILES_PER_POLL`) in `16-node-red.yaml` |
| PVCs Pending after namespace delete | `deploy.sh` clears Released PVs; or delete PVs manually |
| Postgres `exceeded its progress deadline` | `fsGroup: 70`, probe settings, host data permissions |
| `ECONNREFUSED` to Docling | Docling pod not Ready; wait or check logs |
| `No embedding / input length exceeds context` | Chunk truncation at 6000 chars in "build embed req" node |
| GPU not used by Ollama | See `auto/GPU-TROUBLESHOOTING.md` — runtimeClassName, GPU requests+limits, device plugin time-slicing; host `nvidia-smi` `/opt/app.py3` is usually Docling |
