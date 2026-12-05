# Local mirror repository (offline-first deploy)

This guide describes how to keep **every install artifact** the gbox2 stack needs—container images, Ollama model blobs, Kubernetes manifests, and optional UI build outputs—in a **local mirror** on disk, then deploy on an Ubuntu server **without pulling from the public internet** during `auto/deploy.sh`.

The repo ships automation under [`offline/`](../offline/):

| Script | Role |
|--------|------|
| [`offline/populate-mirror.sh`](../offline/populate-mirror.sh) | **Phase 1** — run once on a connected machine; fills the mirror |
| [`offline/load-images.sh`](../offline/load-images.sh) | Import `docker/*.tar` into k3s containerd |
| [`offline/seed-ollama-data.sh`](../offline/seed-ollama-data.sh) | Copy Ollama blobs to `${RAG_DATA_ROOT}/ollama` |
| [`offline/deploy-offline.sh`](../offline/deploy-offline.sh) | **Phase 2** — sets offline env vars and runs `auto/deploy.sh` |
| [`offline/images.list`](../offline/images.list) | Canonical list of images to `docker pull` / `save` |
| [`offline/ollama-models.list`](../offline/ollama-models.list) | Models to pre-pull into the mirror |

Default mirror path (gitignored): `offline/mirror/`. Production sites often use **`/opt/gbox2-mirror`** on a large data disk.

---

## 1. Goals and scope

### What “offline-first” means here

1. **Populate once** on a machine with internet (or on your internal registry mirror).
2. **Copy** the mirror directory to the target (rsync, USB, internal NAS).
3. **Deploy** with `OFFLINE_DEPLOY=1` (or `OFFLINE=1`) so `deploy.sh` does not curl registries or pull Ollama models over the network. The UI and kuloko-api are still built from this checkout when docker is installed.

### What is still outside the mirror (plan explicitly)

These are **host-level** dependencies. Install them while connected, from your own apt mirror, or bake them into a golden VM image:

| Layer | Examples | Notes |
|-------|----------|--------|
| OS packages | `curl`, `git`, `openssl`, NVIDIA driver, `nvidia-container-toolkit` | `deploy.sh` can install Docker via `get.docker.com` when online; offline requires Docker pre-installed or images pre-imported only |
| k3s | `https://get.k3s.io` | Single-node install; Traefik ingress is bundled |
| NVIDIA driver | `nvidia-driver-*`, `nvidia-smi` on host | Azure HPC extension or `appliance/ubuntu.md` |
| Git remote | `git clone` / `git pull` of **this repo** | Mirror holds images/models, not application source |
| Optional TLS | cert-manager release YAML, Let's Encrypt HTTP-01 | True air-gap: use self-signed `rag-tls` (`appliance/ubuntu.md`) and skip `32-external-ingress.yaml` |
| Optional GitOps | `ENABLE_GITOPS=true` clones Azure DevOps every 2 minutes | **Disable** for offline (`ENABLE_GITOPS` unset/false) |
| Docling HF/cache | First-start model download inside `docling-serve` pod | Image tar contains the container; **layout/OCR weights** may still download on first pod start unless you bake a custom image or persist cache on hostPath (see §8) |
| npm registry | UI image build (`pnpm install` in `ui/Dockerfile`) | Base `node:22-alpine` comes from the mirror; the pnpm registry is still contacted during `docker build` |

### Environment variables (deploy)

| Variable | Alias | Purpose |
|----------|-------|---------|
| `OFFLINE_DEPLOY=1` | `OFFLINE=1` | Offline mode in `auto/deploy.sh` |
| `RAG_MIRROR_ROOT` | `LOCAL_REPO` | Path to mirror root (e.g. `/opt/gbox2-mirror`) |
| `OLLAMA_SKIP_MODEL_PULL=1` | — | Skip `21-job-ollama-pull.yaml` after `seed-ollama-data.sh` |
| `RAG_UI_PREBUILT_TAR` | — | Set by `deploy-offline.sh` when the UI tar exists. Used only when docker is not installed |
| `RAG_DATA_ROOT` | — | Host data root (default `/mnt/data`); Ollama PVC hostPath |
| `SKIP_UI_BUILD=1` | — | On populate host: skip UI docker build |
| `ENABLE_MONITORING=false` | — | Skip monitoring images if not mirrored |
| `ENABLE_GITOPS` | — | Leave unset/false offline |

`offline/deploy-offline.sh` exports `OFFLINE_DEPLOY=1`, `OLLAMA_SKIP_MODEL_PULL=1`, and the prebuilt-tar paths when those files exist. `deploy.sh` builds kuloko-api and the UI from the checkout when docker is installed.

---

## 2. What gets pulled today (online deploy)

Everything below is touched during a normal **`./auto/deploy.sh`** on a fresh GPU server, in rough order.

### 2.1 `deploy.sh` script actions (non-image)

| Step | Source | When | Size (order of magnitude) |
|------|--------|------|---------------------------|
| Docker install | `https://get.docker.com` | If `docker` missing | script + packages |
| NVIDIA Container Toolkit | `https://nvidia.github.io/libnvidia-container/...` apt repo | If `nvidia-container-runtime` missing | tens of MB `.deb` |
| NVIDIA device plugin manifest | `raw.githubusercontent.com/NVIDIA/k8s-device-plugin/v0.17.0/...` | Step 3/8 | YAML only (~10 KB) |
| dcgm-exporter preflight | `docker manifest inspect` on NVCR | Step 7/8 if monitoring on | metadata only |
| CXO UI build | `docker build` in `ui/` (base `node:22-alpine`) | Step 2c/8 | base image + npm (see §7) |
| Ollama model job | `ollama pull` ×3 via cluster Job | Step 8/8 | **~18–20 GiB** models (see §6) |

### 2.2 Container images (Kubernetes)

Canonical list: [`offline/images.list`](../offline/images.list). Tags below match `auto/*.yaml` unless noted.

| Component | Image | Manifest | Est. image size | When pulled |
|-----------|-------|----------|-----------------|-------------|
| PostgreSQL | `postgres:16-alpine` | `10-postgres.yaml`, `20-job-n8n-import.yaml` | ~80 MiB | Pod start |
| Qdrant | `qdrant/qdrant` (implicit `latest`) | `11-qdrant.yaml` | ~150 MiB | Pod start |
| Qdrant init | `curlimages/curl:latest` | `19-job-qdrant-init.yaml` | ~20 MiB | Job run |
| Ollama | `ollama/ollama:latest` | `12-ollama.yaml`, `21-job-ollama-pull.yaml` | ~2 GiB image | Pod + Job |
| Docling | `ghcr.io/docling-project/docling-serve:main` | `13-docling.yaml` | **~5–15 GiB** (image + runtime cache) | Pod start (slow first ready) |
| Static files | `nginx:alpine` | `14-static-files.yaml` | ~20 MiB | Pod start |
| Node-RED | `nodered/node-red:latest` | `16-node-red.yaml` (init + main) | ~500 MiB | Pod start |
| CXO UI (runtime) | `ragtiny-ui:latest` | `15-rag-ui-deploy.yaml` (`imagePullPolicy: Never`) | ~500 MiB–1 GiB built | Built/imported by deploy |
| CXO UI (build base) | `node:22-alpine` | `ui/Dockerfile` | ~50 MiB | `docker build` |
| Prometheus | `prom/prometheus:v2.51.2` | `40-monitoring.yaml` | ~250 MiB | If `ENABLE_MONITORING=true` |
| node-exporter | `prom/node-exporter:v1.7.0` | `40-monitoring.yaml` | ~30 MiB | Monitoring |
| blackbox-exporter | `quay.io/prometheus/blackbox-exporter:v0.25.0` | `40-monitoring.yaml` | ~30 MiB | Monitoring |
| dcgm-exporter | `nvcr.io/nvidia/k8s/dcgm-exporter:3.3.5-3.4.0-ubuntu22.04` | `40-monitoring.yaml` | ~500 MiB | Monitoring + GPU |
| Grafana | `grafana/grafana:10.4.2` | `40-monitoring.yaml` | ~400 MiB | Monitoring |
| GitOps (optional) | `alpine/k8s:1.31.4` | `31-gitops.yaml` | ~200 MiB | CronJob; also `apk add git` + **git clone** |
| n8n import (optional) | `n8nio/n8n:latest` | `20-job-n8n-import.yaml` | ~500 MiB | Manual job only |

**k3s-bundled** (not in `images.list`): Traefik, metrics-server, CoreDNS, local-path provisioner—installed with k3s, not separately mirrored by this project.

### 2.3 Ollama models (registry, not Docker)

Pulled by [`auto/21-job-ollama-pull.yaml`](../auto/21-job-ollama-pull.yaml) into `${RAG_DATA_ROOT}/ollama` (PVC `pvc-ollama`):

| Model tag | Quant | Purpose | Est. size |
|-----------|-------|---------|-----------|
| `qwen2.5:14b-instruct-q4_K_M` | Q4_K_M | General document chat | ~9 GiB |
| `deepseek-coder-v2:16b-lite-instruct-q4_K_M` | Q4_K_M | Code chat (Lite-Instruct) | ~10 GiB |
| `nomic-embed-text:137m-v1.5-fp16` | F16 | Embeddings (768-d) | ~274 MiB |

Shorthand `qwen2.5:14b` / `deepseek-coder-v2:16b` are not used in the pull job (see `NOTES.md` § AI Models). Library default `:16b` is Q4_0, not Q4_K_M.

List: [`offline/ollama-models.list`](../offline/ollama-models.list).

**Optional** (documented in knowledge-repo, **not** in default pull job): `llava:7b` for image captioning (~5 GiB). Add to `ollama-models.list` and `21-job-ollama-pull.yaml` if you enable vision ingest.

### 2.4 Horizon (optional second phase)

Applied **after** main deploy via [`horizon/apply.sh`](../horizon/apply.sh)—not part of `deploy.sh`.

| Artifact | Image / action | Est. size |
|----------|----------------|-----------|
| `ollama-ingest` | `ollama/ollama:latest` (already in mirror) | shared image |
| `ollama-ingest-pull` Job | `ollama pull nomic-embed-text:137m-v1.5-fp16` | same blob as main if shared store; horizon uses `emptyDir` today—pulls again per node |
| `code-ingest-worker` | `python:3.12-alpine` | ~50 MiB |
| Worker join | `https://get.k3s.io` agent | [`horizon/add-node.sh`](../horizon/add-node.sh) |

### 2.5 Host / cluster bootstrap (before first deploy)

Documented in [`appliance/ubuntu.md`](../appliance/ubuntu.md), [`ubuntu.md`](../ubuntu.md):

| Item | URL / source |
|------|----------------|
| k3s server | `https://get.k3s.io` |
| NVIDIA driver | Ubuntu packages / Azure `NvidiaGpuDriverLinux` |
| NVIDIA container toolkit | `nvidia.github.io` apt |
| cert-manager (optional) | `https://github.com/cert-manager/cert-manager/releases/download/v1.14.6/cert-manager.yaml` via [`auto/install-cert-manager.sh`](../auto/install-cert-manager.sh) |
| Let's Encrypt | `acme-v02.api.letsencrypt.org` when using `33-traefik-le.yaml` |

### 2.6 Rough total mirror budget

| Category | Estimate |
|----------|----------|
| All `images.list` tars | ~10–20 GiB |
| Ollama models (3) | ~18–20 GiB |
| UI `ragtiny-ui_latest.tar` | ~0.5–1 GiB |
| Docling first-run cache (if not baked) | +5–15 GiB on host volume |
| **Recommended spare disk** | **≥ 50 GiB** mirror + **≥ 15 GiB** free on k3s root (`MIN_FREE_GB` in deploy) |

---

## 3. Recommended directory layout

Use a single root; default in-repo path is gitignored.

```text
/opt/gbox2-mirror/                    # or offline/mirror/ during dev
├── MANIFEST.txt                        # generated by populate-mirror.sh
├── docker/
│   ├── postgres_16-alpine.tar
│   ├── qdrant_qdrant_latest.tar
│   ├── ollama_ollama_latest.tar
│   ├── ghcr.io_docling-project_docling-serve_main.tar
│   ├── ...
│   └── ragtiny-ui_latest.tar           # pre-built CXO UI (imagePullPolicy: Never)
├── ollama/                             # tree copied to /root/.ollama layout
│   ├── models/
│   └── blobs/
├── ollama-models.tar.gz                # optional pack for USB transfer
└── manifests/
    └── nvidia-device-plugin-v0.17.0.yml
```

**Naming:** `populate-mirror.sh` saves each image as `docker/<image-with-slashes-replaced-by-underscores>.tar`.

**Alongside the repo on the server:**

```text
/opt/gbox2/                             # git checkout (config, yaml, ragtiny.json)
/opt/gbox2-mirror/                      # binaries only
/mnt/data/                              # RAG_DATA_ROOT — runtime PVC hostPaths
```

---

## 4. Phase 1 — Populate mirror (connected machine)

Run on **Ubuntu amd64** (same architecture as the GPU server). Needs Docker and disk space.

```bash
cd /path/to/gbox2
chmod +x offline/*.sh

# Default output: gbox2/offline/mirror/
./offline/populate-mirror.sh

# Large disk / standard path:
RAG_MIRROR_ROOT=/opt/gbox2-mirror ./offline/populate-mirror.sh

# Skip UI build (images + Ollama only):
SKIP_UI_BUILD=1 RAG_MIRROR_ROOT=/opt/gbox2-mirror ./offline/populate-mirror.sh
```

**What Phase 1 does:**

1. Reads [`offline/images.list`](../offline/images.list) → `docker pull` + `docker save` per image.
2. Reads [`offline/ollama-models.list`](../offline/ollama-models.list) → `docker run ollama/ollama pull` into `mirror/ollama/`.
3. Downloads NVIDIA device plugin YAML into `manifests/`.
4. Unless `SKIP_UI_BUILD=1`, builds `ragtiny-ui:latest` from `ui/` and saves `docker/ragtiny-ui_latest.tar`.

**Pin versions:** Edit image tags in `auto/*.yaml` and mirror the same tags in `offline/images.list` so populate and deploy stay aligned.

**Transfer to air-gap:**

```bash
# rsync
rsync -av --progress /opt/gbox2-mirror/ user@target:/opt/gbox2-mirror/

# or tarball
tar -C /opt -czf gbox2-mirror.tgz gbox2-mirror
# on target:
sudo tar -C /opt -xzf gbox2-mirror.tgz
```

Also copy or `git clone` the **gbox2 repo** at the same commit you used to build the UI tar.

---

## 5. Phase 2 — Deploy from mirror (Ubuntu server)

### 5.1 Prerequisites on target

- [ ] k3s running, `kubectl` works (`appliance/ubuntu.md`)
- [ ] `${RAG_DATA_ROOT}` mounted (default `/mnt/data`)
- [ ] NVIDIA driver + `nvidia-container-toolkit` + `nvidia-ctk` if using GPU workloads
- [ ] Docker **or** images already imported via `load-images.sh` only
- [ ] Repo checkout at `/opt/gbox2` (or your path)
- [ ] Mirror at `/opt/gbox2-mirror`
- [ ] `ENABLE_GITOPS` not set to `true`

### 5.2 Import artifacts

```bash
export RAG_MIRROR_ROOT=/opt/gbox2-mirror   # or LOCAL_REPO=...

cd /opt/gbox2
sudo -E ./offline/load-images.sh
sudo -E ./offline/seed-ollama-data.sh
```

Verify images:

```bash
sudo k3s ctr images ls | grep -E 'postgres|qdrant|ollama|docling|ragtiny-ui|prom/|grafana'
```

Verify Ollama data on host:

```bash
sudo du -sh /mnt/data/ollama
sudo ls /mnt/data/ollama/models/manifests/registry.ollama.ai 2>/dev/null | head
```

### 5.3 Offline deploy

```bash
cd /opt/gbox2
sudo OFFLINE_DEPLOY=1 RAG_MIRROR_ROOT=/opt/gbox2-mirror ./offline/deploy-offline.sh
# equivalent:
sudo OFFLINE=1 LOCAL_REPO=/opt/gbox2-mirror ./offline/deploy-offline.sh
```

`deploy-offline.sh` sets:

- `OFFLINE_DEPLOY=1`
- `OLLAMA_SKIP_MODEL_PULL=1`
- `RAG_UI_PREBUILT_TAR` if `docker/ragtiny-ui_latest.tar` exists

### 5.4 What offline `deploy.sh` still does locally

- Creates host dirs under `${RAG_DATA_ROOT}`
- `kubectl apply` manifests from `auto/` (no image pulls if already imported)
- Applies NVIDIA plugin from **`${RAG_MIRROR_ROOT}/manifests/nvidia-device-plugin-v0.17.0.yml`** instead of GitHub URL
- Imports UI tar via `k3s ctr images import` instead of `docker build`
- Skips `docker manifest inspect` for dcgm-exporter
- Skips Ollama pull Job when `OLLAMA_SKIP_MODEL_PULL=1`

---

## 6. Ollama models — export, import, job behavior

### Layout

Ollama stores blobs under `/root/.ollama` in the container, backed by hostPath **`${RAG_DATA_ROOT}/ollama`** (`pvc-ollama`).

Phase 1 populate writes the same layout under **`${RAG_MIRROR_ROOT}/ollama/`**.

### Seed before deploy

```bash
RAG_DATA_ROOT=/mnt/data RAG_MIRROR_ROOT=/opt/gbox2-mirror \
  sudo -E ./offline/seed-ollama-data.sh
```

Uses `rsync -a --delete` from mirror → host. If only `ollama-models.tar.gz` arrived, the script extracts it first.

### Skip online pull job

With seeded data:

```bash
export OLLAMA_SKIP_MODEL_PULL=1
```

Offline wrapper sets this by default. Online re-deploy with existing models: same variable avoids re-pulling.

### Changing models

1. Edit [`offline/ollama-models.list`](../offline/ollama-models.list).
2. Edit [`auto/21-job-ollama-pull.yaml`](../auto/21-job-ollama-pull.yaml) pull commands to match.
3. Re-run `populate-mirror.sh` (or manual `docker run ... ollama pull` into `mirror/ollama`).
4. Re-run `seed-ollama-data.sh` on the server.

### Manual export (without populate script)

```bash
# On a machine that already has models in Docker volume or host path:
docker run --rm -v /mnt/data/ollama:/root/.ollama ollama/ollama:latest list
tar -C /mnt/data -czf ollama-backup.tgz ollama
```

---

## 7. Docker images — save/load vs local registry

### Tarball workflow (default)

| Phase | Command |
|-------|---------|
| Save | `docker save -o mirror/docker/<safe-name>.tar <image>` (done by populate) |
| Load | `sudo k3s ctr images import mirror/docker/*.tar` (done by load-images) |

**CXO UI** must be tagged `ragtiny-ui:latest` on the node because `15-rag-ui-deploy.yaml` uses `imagePullPolicy: Never`.

After import:

```bash
sudo k3s ctr images ls | grep ragtiny-ui
```

### Local registry (alternative)

For multi-node or frequent updates, run a registry on your LAN (Harbor, registry:2, etc.):

1. `docker tag` + `docker push` each image to `registry.internal:5000/...`
2. Change `auto/*.yaml` image fields to internal names (Kustomize overlay or sed).
3. Configure k3s `registries.yaml` for insecure HTTP or TLS trust.

This repo’s scripts default to **tarballs** so a single directory copy works air-gap without registry ops.

---

## 8. CXO UI — npm/pnpm offline build

[`ui/Dockerfile`](../ui/Dockerfile) uses **pnpm 10.33.4** and `node:22-alpine`. Online build pulls:

- Base image `node:22-alpine` (listed in `images.list` for optional manual pull)
- npm packages from the registry during `pnpm install --frozen-lockfile`

### Recommended: pre-build in Phase 1

`populate-mirror.sh` builds and saves `ragtiny-ui_latest.tar`. Deploy imports it—**no npm on the server**.

### Build on server without registry (not recommended air-gap)

If you must build on the target without a prebuilt tar:

1. On a connected machine: `cd ui && pnpm fetch` or `pnpm install` to fill store.
2. Copy `node_modules` + `.pnpm-store` + `pnpm-lock.yaml` into the build context.
3. Or use `pnpm install --offline` inside Dockerfile after copying store (custom Dockerfile change).

### Offline npm mirror (advanced)

On a connected host:

```bash
cd ui
pnpm fetch --frozen-lockfile
# Copy node_modules + store to server; in Dockerfile replace RUN pnpm install with COPY deps
```

Simplest operational path: **always ship `ragtiny-ui_latest.tar` in the mirror**.

---

## 9. Docling models

Image: `ghcr.io/docling-project/docling-serve:main` ([`13-docling.yaml`](../auto/13-docling.yaml)).

- **Container image** is in `images.list` and mirrored like other images.
- **Layout/OCR model weights** often download on **first pod start** into the container or cache paths under Docling/Hugging Face unless the image already embeds them.
- Persistent host scratch: `${RAG_DATA_ROOT}/shared/docling-scratch` and `${RAG_DATA_ROOT}/docling`.

**Offline strategies:**

1. **Warm once online:** Start Docling pod once before cutover; copy `${RAG_DATA_ROOT}/docling` and relevant cache dirs into the mirror or backup.
2. **Custom image:** After first run, `docker commit` or rebuild `docling-serve` with models baked in; add to `images.list`.
3. **Internal HF mirror:** Set Docling/Hugging Face env vars to your artifact server (upstream docling-serve docs; not wired in gbox2 yaml today).

Expect first offline deploy Docling rollout to take **up to 30 minutes** (`progressDeadlineSeconds: 1800`) while models initialize from disk cache.

---

## 10. k3s, NVIDIA, and optional TLS

### k3s

- Install from `get.k3s.io` while connected, or use a pre-baked AMI with k3s.
- Worker join (Horizon): same installer with `K3S_URL` + `K3S_TOKEN` in [`horizon/add-node.sh`](../horizon/add-node.sh).

### NVIDIA stack (host)

| Piece | Offline approach |
|-------|------------------|
| Driver | Pre-install `nvidia-driver-*`; verify `nvidia-smi` |
| Container toolkit | Mirror NVIDIA apt repo or copy `.deb` set; install before `OFFLINE_DEPLOY=1` |
| Device plugin | `${RAG_MIRROR_ROOT}/manifests/nvidia-device-plugin-v0.17.0.yml` |
| RuntimeClass | `auto/05-nvidia-runtimeclass.yaml` (local file) |
| dcgm-exporter | Image in `images.list`; no registry check when offline |

`deploy.sh` **exits** offline if `nvidia-container-runtime` is missing.

### cert-manager / Let's Encrypt

- Online: [`auto/install-cert-manager.sh`](../auto/install-cert-manager.sh) pulls GitHub release YAML.
- Air-gap: download `cert-manager.yaml` once into `manifests/`, apply manually; or use self-signed ingress only.

---

## 11. Horizon offline notes

If using parallel ingest:

```bash
# After main offline deploy, on control plane:
cd horizon
# Ensure python:3.12-alpine and ollama/ollama are already in k3s (images.list)
./apply.sh
```

`11-job-ollama-ingest-pull.yaml` runs `ollama pull nomic-embed-text:137m-v1.5-fp16` against `ollama-ingest` (CPU). For true offline:

- Pre-pull on ingest node into a persistent volume (today deployment uses `emptyDir`—consider PVC + seed for production horizon), or
- Accept one-time pull when ingest node first has network.

Add `python:3.12-alpine` to mirror via `images.list` (already listed).

---

## 12. Verification checklist

After offline deploy:

- [ ] `kubectl -n rag get pods` — all Running (Docling may be slow first time)
- [ ] `sudo k3s ctr images ls` — core images present
- [ ] `kubectl -n rag exec deploy/ollama -- ollama list` — shows `qwen2.5:14b-instruct-q4_K_M`, `deepseek-coder-v2:16b-lite-instruct-q4_K_M`, `nomic-embed-text:137m-v1.5-fp16`
- [ ] `kubectl -n rag get job ollama-pull-models` — **no new pull** if `OLLAMA_SKIP_MODEL_PULL=1`
- [ ] `kubectl -n rag exec deploy/rag-ui -- wget -qO- http://127.0.0.1:3000/api/health/upload` or deploy.sh health line
- [ ] `kubectl -n rag exec deploy/docling -- curl -sf http://127.0.0.1:5001/health`
- [ ] GPU: `kubectl -n rag exec deploy/ollama -- test -e /dev/nvidia0`
- [ ] Monitoring (if enabled): `kubectl -n monitoring get pods`
- [ ] No unexpected pull errors: `sudo journalctl -u k3s -n 200 | grep -i pull`

**Disk:**

```bash
df -h /var/lib/rancher/k3s/agent/containerd /mnt/data
du -sh /opt/gbox2-mirror /mnt/data/ollama
```

---

## 13. Updating the mirror when versions change

1. **Record versions** in git: image tags in `auto/*.yaml`, `offline/images.list`, `offline/ollama-models.list`, `CERT_MANAGER_VERSION` if used.
2. On connected host: `git pull` gbox2 repo.
3. Delete stale tars in `mirror/docker/` (or full mirror rebuild).
4. Re-run `./offline/populate-mirror.sh` — skips existing tars unless you remove them.
5. Rsync new mirror to servers.
6. `sudo -E ./offline/load-images.sh` (imports new layers).
7. If Ollama models changed: `seed-ollama-data.sh` then deploy with `OLLAMA_SKIP_MODEL_PULL=1`.
8. `./offline/deploy-offline.sh` or online `./auto/deploy.sh`.

**UI-only change:** Rebuild tar (`populate-mirror.sh` step 4 or `docker build` + `docker save`), import, `kubectl -n rag rollout restart deployment/rag-ui`.

**Pinning:** Prefer immutable tags (`qdrant/qdrant:v1.12.4` instead of `latest`) in yaml + `images.list` for reproducible mirrors.

---

## 14. Quick reference commands

```bash
# Phase 1 (connected)
RAG_MIRROR_ROOT=/opt/gbox2-mirror ./offline/populate-mirror.sh

# Transfer + Phase 2 (target)
export RAG_MIRROR_ROOT=/opt/gbox2-mirror
sudo -E ./offline/load-images.sh
sudo -E ./offline/seed-ollama-data.sh
sudo OFFLINE=1 ./offline/deploy-offline.sh

# One-liner env summary
echo OFFLINE_DEPLOY=${OFFLINE_DEPLOY:-0} OLLAMA_SKIP=${OLLAMA_SKIP_MODEL_PULL:-0} MIRROR=${RAG_MIRROR_ROOT:-${LOCAL_REPO:-offline/mirror}}
```

---

## 15. Related docs

- [`auto/DEPLOY.md`](../auto/DEPLOY.md) — run deploy on the server, not Windows
- [`auto/GPU-TROUBLESHOOTING.md`](../auto/GPU-TROUBLESHOOTING.md) — NVIDIA / dcgm
- [`appliance/ubuntu.md`](../appliance/ubuntu.md) — k3s, GPU, TLS bootstrap
- [`horizon/README.md`](../horizon/README.md) — optional ingest workers
