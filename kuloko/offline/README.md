# Offline / air-gapped deploy mirror

This directory holds scripts and manifests to **stop pulling LLMs, container images, and remote YAML at deploy time**. Use a connected machine once to fill `offline/mirror/`, copy that tree to the lab server, then run `auto/deploy.sh` through `deploy-offline.sh`.

**Deploy target:** Ubuntu with k3s (see `appliance/ubuntu.md`). Windows is dev-only.

---

## What pulls from the internet today

### `auto/deploy.sh` (host, during deploy)

| Step | Source | Notes |
|------|--------|--------|
| Docker install | `https://get.docker.com` | If `docker` missing |
| NVIDIA Container Toolkit | `nvidia.github.io` apt repo | If runtime not installed |
| NVIDIA device plugin image | `nvcr.io/nvidia/k8s-device-plugin:v0.17.0` | Mirrored by `populate-mirror.sh`; manifest is `auto/06-nvidia-device-plugin.yaml` |
| CXO UI image | `docker build` → `node:22-alpine` + **pnpm registry** | Built on host, `imagePullPolicy: Never` |
| dcgm-exporter preflight | `docker manifest inspect` → **nvcr.io** | Skipped when `OFFLINE_DEPLOY=1` |
| Ollama models Job | `21-job-ollama-pull.yaml` → **ollama.com** registry | Skipped when `OLLAMA_SKIP_MODEL_PULL=1` |

### Kubernetes manifests (image pull on pod start)

| Image | File |
|-------|------|
| `postgres:16-alpine` | `10-postgres.yaml` |
| `qdrant/qdrant` | `11-qdrant.yaml` |
| `ollama/ollama:latest` | `12-ollama.yaml`, `21-job-ollama-pull.yaml` |
| `ghcr.io/docling-project/docling-serve:main` | `13-docling.yaml` |
| `nginx:alpine` | `14-static-files.yaml` |
| `nodered/node-red:latest` | `16-node-red.yaml` (+ **`npm install form-data`** at runtime) |
| `curlimages/curl:latest` | `19-job-qdrant-init.yaml` |
| `ragtiny-ui:latest` | `15-rag-ui-deploy.yaml` (local build, never pulled) |
| `prom/prometheus:v2.51.2` | `40-monitoring.yaml` |
| `prom/node-exporter:v1.7.0` | `40-monitoring.yaml` |
| `quay.io/prometheus/blackbox-exporter:v0.25.0` | `40-monitoring.yaml` |
| `nvcr.io/nvidia/k8s/dcgm-exporter:3.3.5-3.4.0-ubuntu22.04` | `40-monitoring.yaml` |
| `grafana/grafana:10.4.2` | `40-monitoring.yaml` |
| `alpine/k8s:1.31.4` | `31-gitops.yaml` (optional `ENABLE_GITOPS=true`) |

### Ollama models (`21-job-ollama-pull.yaml`)

- `qwen2.5:14b-instruct-q4_K_M` — general RAG chat (Q4_K_M)
- `phi4:14b-q4_K_M` — Phi 4 chat
- `qwen2.5-coder:14b-instruct-q5_K_M` — code chat (Q5_K_M instruct)
- `nomic-embed-text:137m-v1.5-fp16` — embeddings (F16)
- `qwen3-vl:4b-instruct` — image descriptions

Stored on host at **`${RAG_DATA_ROOT}/ollama`** → mounted as `/root/.ollama` in the ollama pod (`01-storage.yaml` / `12-ollama.yaml`).

### Docling

- Image: `ghcr.io/docling-project/docling-serve:main` (large; includes Python stack).  
- **Layout/OCR models** download inside the container on first healthy `/health` (Hugging Face / docling caches under the image and scratch path). There is no separate model Job in this repo.  
- For strict air-gap: after first online run, snapshot **`/mnt/data/docling`** and **`/mnt/data/shared/docling-scratch`** (or bake a custom image with models baked in).

### CXO UI / npm

`ui/Dockerfile` uses **pnpm 10.33.4** via Corepack and `pnpm install --frozen-lockfile` (npm registry). Offline options:

1. **Recommended:** build `ragtiny-ui:latest` on a connected machine (`populate-mirror.sh`) and import the saved tar — no registry at deploy.  
2. Advanced: vendor `ui/node_modules` or use `pnpm fetch` into `mirror/npm-store/` and adjust Dockerfile (not scripted here).

### k3s / cluster bootstrap (not in `deploy.sh`)

Documented in `appliance/ubuntu.md` / `horizon/add-node.sh`:

- `https://get.k3s.io` — server and agent install  
- NVIDIA driver + toolkit apt repos  
- Optional: `auto/install-cert-manager.sh` → GitHub releases  
- Optional: `ENABLE_GITOPS=true` → `git clone` Azure DevOps  

Pre-install k3s and GPU stack from your own mirrors before offline deploy.

### Horizon (`horizon/apply.sh`)

| Item | Pull |
|------|------|
| `ollama/ollama:latest` | `10-ollama-ingest.yaml` |
| `nomic-embed-text:137m-v1.5-fp16` | `11-job-ollama-ingest-pull.yaml` (internet unless main ollama blobs shared) |
| `python:3.12-alpine` | `21-code-ingest-worker.yaml` |

Use the same `offline/load-images.sh` and seed **`${RAG_DATA_ROOT}/ollama`** on the ingest node if CPU ollama-ingest should reuse embeddings without a pull Job.

---

## Recommended architecture

```text
Connected machine (once)                Air-gapped Ubuntu server
─────────────────────────              ───────────────────────────
offline/populate-mirror.sh      →      rsync/USB → /opt/gbox2-mirror/
  ├─ mirror/docker/*.tar               offline/load-images.sh  → k3s ctr
  ├─ mirror/docker/*_latest.tar        kuloko-api, reranker, pre-ingest,
  │                                    sparse-embed, face-recognition, ragtiny-ui
  ├─ mirror/ollama/                    offline/seed-ollama-data.sh → /mnt/data/ollama
  └─ mirror/manifests/nvidia-*.yml     OFFLINE_DEPLOY=1 ./offline/deploy-offline.sh
```

**Layers:**

1. **OS / k3s** — separate apt/deb mirror or golden VM image.  
2. **Container images** — `docker save` / `k3s ctr images import` (this repo).  
3. **Ollama weights** — directory mirror of `/root/.ollama` on `${RAG_DATA_ROOT}/ollama`.  
4. **Docling** — hostPath snapshot or custom image after first online conversion.  
5. **UI** — pre-built `ragtiny-ui:latest` tar (includes node_modules from build).  
6. **Repo images** — `deploy.sh` builds `kuloko-api` and `ragtiny-ui` from the checkout when docker is installed. Saved tars are not imported over that build. `populate-mirror.sh` still saves tars for hosts with no docker, and for OpenCV face recognition / reranker / sparse-embed when those builds cannot download their weights.
7. **Node-RED npm** — still runs `npm install form-data` unless you bake a custom `nodered/node-red` image with deps preinstalled.

Optional future: local registry (`registry:2` on LAN) instead of tarballs — same image list in `images.list`.

---

## Directory layout (after populate)

```text
offline/
  README.md                 ← this file
  images.list               ← pulled images (includes postgres:16.14-alpine, redis)
  ollama-models.list        ← models for populate + seed (includes qwen3-vl:4b-instruct)
  local-images.list         ← repo images built on the connected machine
  lib.sh
  populate-mirror.sh        ← run online
  load-images.sh            ← run on server
  seed-ollama-data.sh       ← run on server
  deploy-offline.sh         ← wrapper → auto/deploy.sh
  mirror/                   ← gitignored artifacts
    docker/*.tar
    docker/ragtiny-ui_latest.tar
    ollama/                 ← blobs (models, manifests)
    ollama-models.tar.gz    ← optional pack for transfer
    manifests/06-nvidia-device-plugin.yaml
    MANIFEST.txt
```

---

## How-to

### 1. On a connected Ubuntu machine (same CPU arch as production)

```bash
cd /path/to/gbox2
chmod +x offline/*.sh
./offline/populate-mirror.sh
# Optional: SKIP_UI_BUILD=1 if you only refresh images/models
# Optional: SKIP_LOCAL_BUILDS=1 to skip kuloko-api, face-recognition, and other repo images
# Optional: RAG_MIRROR_ROOT=/big/mirror ./offline/populate-mirror.sh
```

Expect **tens of GB** (Docling + Ollama models, including `qwen3-vl:4b-instruct`, + monitoring images + the locally built service images). The OpenCV face recognition build downloads checksum-verified YuNet and SFace ONNX files and their licenses. The reranker and sparse-embed builds download their models. Those weights are inside the saved tars.

### OpenCV face model migration (explicit operator action, not automatic)

`face-recognition:yunet-sface-v1` is built from `face-recognition/`. It compiles
OpenCV 4.12.0 with CUDA 12.8/cuDNN for Ampere sm_86 and Blackwell sm_120.
The same image targets RTX 3060 and RTX 5060 Ti / RTX PRO 4000 Blackwell.
Standard pip OpenCV
wheels are CPU-only and are not installed in this production image. A connected
build machine needs substantial time/RAM for compilation, but does not need a
visible GPU to build. `BUILD_JOBS` defaults to 4 and `CUDA_ARCH_BIN` to
`8.6;12.0`. Both targets are compiled into the image; they are not selected
by rebuilding on the appliance. Other compute capabilities require an
intentional build-argument override. GPU runtime validation is still needed
on each target, and GPU/VRAM suitability for the complete appliance workload
must be measured separately.

The image contains only the pinned YuNet 2023mar and SFace 2021dec weights,
verified by SHA-256, plus their upstream MIT and Apache-2.0 license texts.
Published permissive licenses do not substitute for training-data provenance
diligence or deployment-specific accuracy/fairness validation.

The service is `opencv-face:3000`, with `/find_faces` and `/healthcheck`.
Its K3s GPU request and NVIDIA runtime are retained. Both DNN networks select
CUDA, and startup fails if CUDA is unavailable. Host-side decode, resizing,
alignment, and normalization still use CPU. Measure actual GPU residency and
latency alongside Ollama and Docling; old ArcFace measurements are not reused.

SFace vectors are 128-dimensional and are stored in the Qdrant collection
`faces`. English descriptions are stored in `frdescription` (768-d). Ingestion
and search use those names. On the next deploy, a `faces` collection that is
still 512-dimensional is recreated at 128-d, because SFace vectors cannot be
written into the old ArcFace size. That recreate drops the points in that
collection. `frdescription` is left in place when it is already 768-d.

Image match uses cosine `0.60`, then drops a hit more than `0.10` below the
closest face. OpenCV's sample `0.363` returned different people on frontal
booking photos. This is still not an identification guarantee.
Age and gender networks are not included. If the existing Ollama vision
captioner is unavailable, the fallback is a generic face description.

For offline transfer, the wrapper uses `FACE_RECOGNITION_PREBUILT_TAR`
(`face-recognition_yunet-sface-v1.tar`), not the former ArcFace tar variable.
Do not use an old ArcFace image as a substitute for the new face image.

### 2. Copy mirror to the lab server

```bash
rsync -av --progress offline/mirror/ user@lab:/opt/gbox2-mirror/
# or: tar -czf gbox2-mirror.tgz -C offline mirror && scp ...
```

Copy the **same git revision** of `gbox2` used to build `ragtiny-ui`.

### 3. On the air-gapped server (prerequisites)

- k3s running, `kubectl` works, data disk at `/mnt/data` (or `RAG_DATA_ROOT`)  
- NVIDIA driver + `nvidia-container-toolkit` already installed  
- Docker installed **or** only k3s import (UI tar import uses `k3s ctr`)

```bash
cd /path/to/gbox2
export RAG_MIRROR_ROOT=/opt/gbox2-mirror
sudo -E ./offline/load-images.sh
sudo -E ./offline/seed-ollama-data.sh
sudo OFFLINE_DEPLOY=1 OLLAMA_SKIP_MODEL_PULL=1 ./offline/deploy-offline.sh
```

### 4. Verify

```bash
kubectl -n rag get pods
kubectl -n rag exec deploy/ollama -- ollama list
kubectl -n rag logs job/ollama-pull-models   # should not exist if skip enabled
```

### Environment variables

| Variable | Default | Meaning |
|----------|---------|---------|
| `RAG_MIRROR_ROOT` | `offline/mirror` | Mirror directory |
| `OFFLINE_DEPLOY` | unset | `1` = no curl/apt/github pulls in deploy.sh |
| `OLLAMA_SKIP_MODEL_PULL` | `1` in `deploy-offline.sh` | Skip `21-job-ollama-pull.yaml` |
| `RAG_UI_PREBUILT_TAR` | set by wrapper | UI tar used only when docker is not installed |
| `RAG_DATA_ROOT` | `/mnt/data` | Host paths for PVs / ollama seed |
| `ENABLE_MONITORING` | `true` | Set `false` to skip monitoring images |
| `ENABLE_GITOPS` | `false` | Keep `false` offline (git pull) |

### Horizon offline

```bash
export RAG_MIRROR_ROOT=/opt/gbox2-mirror
sudo -E ./offline/load-images.sh   # includes python:3.12-alpine
# Share NFS /mnt/data with ingest worker; seed ollama on ingest node if separate
OLLAMA_SKIP_MODEL_PULL=1 OFFLINE_DEPLOY=1 ./offline/deploy-offline.sh
cd horizon && OLLAMA_SKIP_MODEL_PULL=1 kubectl apply ...  # or patch ingest pull job manually
```

To skip horizon ingest model pull, delete job and rely on shared `nomic-embed-text` blobs under `${RAG_DATA_ROOT}/ollama` on the ingest host.

---

## Files created in this change

| Path | Role |
|------|------|
| `offline/README.md` | Inventory + architecture + how-to |
| `offline/images.list` | Images to mirror |
| `offline/ollama-models.list` | Ollama model tags |
| `offline/lib.sh` | Shared paths/helpers |
| `offline/populate-mirror.sh` | Online mirror builder |
| `offline/load-images.sh` | Import tars into k3s |
| `offline/seed-ollama-data.sh` | Copy blobs to `/mnt/data/ollama` |
| `offline/deploy-offline.sh` | Sets env, runs `auto/deploy.sh` |
| `offline/.gitignore` | Ignores `mirror/` |
| `auto/deploy.sh` | `OFFLINE_DEPLOY`, `OLLAMA_SKIP_MODEL_PULL`, `RAG_UI_PREBUILT_TAR` hooks |

---

## What offline deploy does *not* cover yet

- k3s install script (`get.k3s.io`) — stage k3s binary/deb yourself  
- NVIDIA driver/toolkit apt repos — golden image or local apt mirror  
- Node-RED `npm install form-data` — pre-bake image or private npm registry  
- Docling HF model cache — snapshot host paths or custom image  
- Let's Encrypt / cert-manager / GitOps git clone — disable or mirror separately  
- Pinning `:latest` tags — edit `images.list` and YAML to fixed digests for reproducibility
