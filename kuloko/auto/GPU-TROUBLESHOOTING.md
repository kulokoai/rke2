# GPU troubleshooting (Ollama + Docling on k3s)

Single-node k3s with one physical GPU (e.g. RTX PRO 4000 24GB). **Ollama**, **Docling**, and **OpenCV YuNet/SFace** (`opencv-face`) each request one **virtual** GPU via NVIDIA device-plugin **time-slicing** (`replicas: 3` in `deploy.sh`). Time-slicing does not divide VRAM. The face service uses one process and CUDA DNN inference; its GPU memory consumption must be measured alongside the existing workloads. The former ArcFace residency figure does not apply to SFace.

The face image compiles OpenCV 4.12.0 with CUDA 12.8/cuDNN and `CUDA_ARCH_BIN="8.6;12.0"`: Ampere sm_86 (e.g. RTX 3060) and Blackwell sm_120 (e.g. RTX 5060 Ti / RTX PRO 4000 Blackwell) are included in the same image. PyPI OpenCV wheels are not CUDA builds and must not replace it. Startup requires a visible GPU and CUDA DNN target, then warms both networks before serving. `/healthcheck` reports `"backend":"cuda"`. Other compute capabilities require an intentional build-argument change and runtime verification; do not silently fall back to CPU. The build still needs GPU runtime validation on each supported target.

## Quick interpretation of host `nvidia-smi`

| What you see | Meaning |
|--------------|---------|
| Process `/opt/app.py3` (~1–2 GiB) | Almost always **Docling** (`docling-serve`), not Ollama |
| No `ollama` process during generate | Ollama is **CPU-only** inside its pod (no CUDA devices) |
| GPU util 0% while RAG “works” | Embeddings/chat may be on CPU; slow but functional |

## After redeploy: verification commands (run on Ubuntu server)

```bash
# 1) Node advertises GPUs (expect "3" with time-slicing)
kubectl get nodes -o custom-columns=NAME:.metadata.name,GPU:.status.allocatable.nvidia\\.com/gpu

# 2) Device plugin healthy
kubectl -n kube-system get pods -l app.kubernetes.io/name=nvidia-device-plugin-daemonset -o wide
kubectl -n kube-system logs -l app.kubernetes.io/name=nvidia-device-plugin-daemonset --tail=30

# 3) GPU requests on Ollama + Docling pods
kubectl -n rag get pods -o custom-columns=NAME:.metadata.name,GPU_REQ:.spec.containers[*].resources.requests.nvidia\\.com/gpu,GPU_LIM:.spec.containers[*].resources.limits.nvidia\\.com/gpu,RUNTIME:.spec.runtimeClassName

# 4) NVIDIA devices inside Ollama pod (must exist for GPU inference)
OLLAMA_POD=$(kubectl -n rag get pod -l app=ollama -o jsonpath='{.items[0].metadata.name}')
kubectl -n rag exec "$OLLAMA_POD" -- ls -la /dev/nvidia* 2>/dev/null || echo "MISSING: no /dev/nvidia* in Ollama"

# 5) Same for Docling
DOCLING_POD=$(kubectl -n rag get pod -l app=docling -o jsonpath='{.items[0].metadata.name}')
kubectl -n rag exec "$DOCLING_POD" -- ls -la /dev/nvidia* 2>/dev/null || echo "MISSING: no /dev/nvidia* in Docling"

# 6) Ollama logs: look for GPU layer / CUDA (during or after a request)
kubectl -n rag logs deploy/ollama --tail=80 | grep -iE 'gpu|cuda|vram|metal|cpu'

# 7) Trigger a short generate and watch host GPU (replace model if needed)
kubectl -n rag exec deploy/ollama -- ollama run qwen2.5:14b-instruct-q4_K_M "say hi in one word" &
sleep 3
nvidia-smi
wait

# 8) nvidia-smi *inside* Ollama during generate (install one-off if image lacks it)
kubectl -n rag exec -it "$OLLAMA_POD" -- sh -c '
  command -v nvidia-smi >/dev/null || (apt-get update -qq && apt-get install -y -qq nvidia-utils-550 2>/dev/null || true)
  nvidia-smi
'

# 9) Which pods hold GPU resource on the node
kubectl describe node | sed -n '/Allocated resources:/,/Events:/p'

# 10) dcgm-exporter uses GPU without nvidia.com/gpu request (monitoring only)
kubectl -n monitoring get pods -l app=dcgm-exporter -o wide

# 11) Grafana shows Ollama GPU but not Docling — dcgm + time-slicing (most common)
#     With GPU time-slicing, old dcgm-exporter only labels ONE pod per scrape.
#     gbox2 enables KUBERNETES_VIRTUAL_GPUS=true (see auto/40-monitoring.yaml).
DCGM_POD=$(kubectl -n monitoring get pod -l app=dcgm-exporter -o jsonpath='{.items[0].metadata.name}')
kubectl -n monitoring exec "$DCGM_POD" -- wget -qO- http://127.0.0.1:9400/metrics 2>/dev/null \
  | grep -E 'DCGM_FI_DEV_GPU_UTIL.*namespace="rag"' | grep -E 'pod="(ollama|docling)-'

# 12) Prometheus: which rag pods have DCGM series right now?
kubectl -n monitoring port-forward svc/prometheus 9090:9090 &
sleep 2
curl -sG 'http://127.0.0.1:9090/api/v1/query' \
  --data-urlencode 'query=count by (pod) (DCGM_FI_DEV_GPU_UTIL{namespace="rag",pod=~"ollama-.*|docling-.*"})'
kill %1 2>/dev/null || true

# 13) Docling HTTP probe (works even when dcgm omits Docling)
curl -sG 'http://127.0.0.1:9090/api/v1/query' \
  --data-urlencode 'query=probe_success{job="blackbox-rag",workload="docling"}' \
  2>/dev/null || kubectl -n rag exec deploy/node-red -- wget -qO- http://docling:5001/health

# 14) Host nvidia-smi while Docling is busy (process often /opt/app.py3)
nvidia-smi
```

## dcgm-exporter image tag (deploy hangs on ImagePullBackOff)

`auto/40-monitoring.yaml` pins a known-good NGC image. Tag format is **`<exporter-version>-<dcgm-version>-<os>`** (not reversed).

| Tag | Status |
|-----|--------|
| `nvcr.io/nvidia/k8s/dcgm-exporter:3.3.5-3.4.0-ubuntu22.04` | **Current** — pullable; supports `KUBERNETES_VIRTUAL_GPUS` |
| `nvcr.io/nvidia/k8s/dcgm-exporter:3.4.2-3.3.5-ubuntu22.04` | **Invalid** — NotFound (versions reversed) |
| `nvcr.io/nvidia/k8s/dcgm-exporter:3.1.7-3.1.4-ubuntu20.04` | Older gbox default; no virtual-GPU mode |

`deploy.sh` runs `docker manifest inspect` on the image from `40-monitoring.yaml` before `kubectl apply` so a bad tag fails fast instead of hanging on `rollout status daemonset/dcgm-exporter`.

## Grafana: Ollama GPU lines but no Docling

| Symptom | Likely cause | Fix |
|---------|----------------|-----|
| Only `ollama-*` in dcgm metrics | dcgm time-slicing without `KUBERNETES_VIRTUAL_GPUS` | `kubectl apply -f auto/40-monitoring.yaml` and restart `daemonset/dcgm-exporter` |
| No `docling-*` in dcgm, Docling `/health` UP | Docling on CPU (no `/dev/nvidia0`) or idle 0% util | Check GPU request + `runtimeClassName: nvidia`; run a conversion |
| Docling probe DOWN | Pod not Ready / ECONNREFUSED | `kubectl -n rag get endpoints docling`; logs `deploy/docling` |
| Both pods in dcgm table, util 0% on Docling | Normal when idle; util spikes during PDF ingest | Trigger a Docling job from Node-RED |

## Grafana: both pods in legend, Ollama at 0% (Docling has values)

This is **usually expected**, not a broken legend.

| What you see | Why |
|--------------|-----|
| `ollama-*` and `docling-*` in the legend | `KUBERNETES_VIRTUAL_GPUS=true` exports a **stable time series per scheduled pod**, even when idle |
| `docling-*` util / VRAM > 0, `ollama-*` at 0 | PDF ingest runs **Docling first** (conversion on GPU), then **Ollama embed** after chunks exist — phases are serial |
| Whole-GPU stat tiles show activity, one pod line at 0 | Per-pod dcgm lines reflect **which workload is using CUDA now**, not “GPU share %” |
| Both pod lines at 0%, whole GPU > 0 | Rare labeling gap — check dcgm-exporter env and raw metrics (commands below) |

**Not a stat-panel `max()` bug:** top-row GPU stats intentionally use `max without (pod, …)` for the **physical GPU**. Per-pod charts use `max by (pod)` so duplicate `vgpu` / GPU-index series do not double-count.

### When Ollama at 0% is a real problem

| Scenario | Expected Ollama GPU |
|----------|---------------------|
| PDF in `pending/`, Docling polling / converting | 0% (Docling active) |
| Same PDF, Node-RED embedding chunks (`/api/embeddings`) | > 0% on `ollama-*` (check **Ollama GPU util max (5m)** panel) |
| Code / `.py` / tabular / text ingest (no Docling) | > 0% during embed |
| Chat / query against Ollama | > 0% during generate |

If code ingest runs but **Ollama 5m max stays 0%** while whole GPU is idle, Ollama may be **CPU-only** (no `/dev/nvidia*` in pod) — run checks in § “After redeploy” above.

### Prometheus queries (Ubuntu server)

Port-forward Prometheus (from repo root on the server):

```bash
kubectl -n monitoring port-forward svc/prometheus 9090:9090 &
sleep 2
PF=http://127.0.0.1:9090/api/v1/query

# Whole physical GPU util (matches Grafana stat tile)
curl -sG "$PF" --data-urlencode 'query=max without (pod, namespace, container) (DCGM_FI_DEV_GPU_UTIL)'

# Per-pod util (collapsed — matches Grafana timeseries)
curl -sG "$PF" --data-urlencode 'query=max by (pod) (DCGM_FI_DEV_GPU_UTIL{namespace="rag",pod=~"ollama-.*|docling-.*"})'

# VRAM MiB per pod
curl -sG "$PF" --data-urlencode 'query=max by (pod) (DCGM_FI_DEV_FB_USED{namespace="rag",pod=~"ollama-.*|docling-.*"}) / 1048576'

# Ollama peak util last 5m (Grafana panel 15)
curl -sG "$PF" --data-urlencode 'query=max_over_time(max by (pod) (DCGM_FI_DEV_GPU_UTIL{namespace="rag",pod=~"ollama-.*"})[5m:])'

# Raw series count (duplicates before max by pod)
curl -sG "$PF" --data-urlencode 'query=count by (pod, vgpu) (DCGM_FI_DEV_GPU_UTIL{namespace="rag",pod=~"ollama-.*|docling-.*"})'

kill %1 2>/dev/null || true
```

### Confirm Ollama uses GPU during embed (not just Grafana)

```bash
OLLAMA_POD=$(kubectl -n rag get pod -l app=ollama -o jsonpath='{.items[0].metadata.name}')

# While Node-RED is embedding, host should show ollama (not only /opt/app.py3)
watch -n1 nvidia-smi

# Or inside the pod during an embed burst
kubectl -n rag logs deploy/ollama --tail=30 | grep -iE 'gpu|cuda|vram|cpu'
```

Ollama does not expose Prometheus metrics; use dcgm + `nvidia-smi` + logs. Optional: `kubectl -n rag exec deploy/ollama -- curl -s http://127.0.0.1:11434/api/ps` during load to see loaded models.

## Expected healthy state

- `allocatable.nvidia.com/gpu` = **3** (time-slicing).
- Ollama and Docling pods: `runtimeClassName=nvidia`, requests **and** limits `nvidia.com/gpu: 1`.
- `/dev/nvidia0` (and `nvidia-uvm`) present in **both** pods.
- During Ollama `ollama run …`, host `nvidia-smi` shows an **ollama** (or runner) process and GPU util &gt; 0%.

## Node-RED: `ECONNREFUSED` to `docling.rag.svc.cluster.local:5001`

DNS resolved (you see a ClusterIP like `10.43.x.x`) but the TCP connection is refused. That almost always means **no ready endpoints** on Service `docling` — the pod is not running, is still starting, is `Pending` (GPU), or is crash-looping before it listens on port **5001**.

```bash
# Endpoints (empty = ECONNREFUSED from any client in the cluster)
kubectl -n rag get endpoints docling -o wide
kubectl -n rag get pods -l app=docling -o wide
kubectl -n rag describe pod -l app=docling | tail -n 40
kubectl -n rag logs deploy/docling --tail=120

# In-pod health (expect HTTP 200 once models are loaded)
DOCLING_POD=$(kubectl -n rag get pod -l app=docling -o jsonpath='{.items[0].metadata.name}')
kubectl -n rag exec "$DOCLING_POD" -- python3 -c \
  "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:5001/health', timeout=10).read()[:200])"

# From Node-RED pod (after docling is Ready)
kubectl -n rag exec deploy/node-red -- wget -qO- http://docling:5001/health
```

| Check | Healthy | Problem |
|-------|---------|---------|
| `endpoints/docling` | Has pod IP | Empty → ECONNREFUSED |
| Pod phase | `Running`, READY `1/1` | `Pending` → GPU/runtime; `CrashLoopBackOff` → logs |
| Port / Service | `5001` → `5001`, selector `app=docling` | Wrong only if manifest edited |
| `runtimeClassName` | `nvidia` + GPU request/limit `1` | Missing runtime → CUDA/GPU failures |
| After `rollout restart` | Wait for new pod Ready | `Recreate` strategy = brief gap with zero endpoints |

`deploy.sh` waits for `deployment/docling` Ready before Node-RED; ingestion during a Docling restart or a failed GPU deploy will still see `ECONNREFUSED` until `/health` passes.

## Common root causes

1. **NVIDIA container runtime not used / unhealthy devices** — Pod admit fails with `no healthy devices present`, or no `/dev/nvidia*`. **Do not hand-write `config.toml.tmpl`.** Host setup is **`appliance/ubuntu.md` § Nvidia support** (driver → toolkit → restart k3s for auto-detect → device plugin → smoke pod). `deploy.sh` only verifies that and applies `auto/05`/`auto/06`. If a custom tmpl exists: `sudo mv /var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl{,.bak.manual} && sudo systemctl restart k3s`, then finish ubuntu.md steps 4–5.
2. **GPU only in limits, not requests** — Some schedulers/plugins behave better with both set (manifests now set both).
3. **Time-slicing ConfigMap not loaded** — Only one allocatable GPU; second workload Pending or mis-scheduled. Fix: `deploy.sh` patch on device-plugin `CONFIG_FILE` (see deploy logs).
4. **Docling holds VRAM** — Normal; `/opt/app.py3` on host `nvidia-smi` is Docling. Ollama should still get its slice when runtime is correct.
5. **dcgm-exporter** — Privileged DaemonSet with `runtimeClassName: nvidia`, `DCGM_EXPORTER_KUBERNETES=true`, and **`KUBERNETES_VIRTUAL_GPUS=true`** so Ollama and Docling both get per-pod `DCGM_FI_DEV_*` labels under time-slicing. Without virtual-GPU mode, Grafana often shows only Ollama. Disable monitoring with `ENABLE_MONITORING=false` if isolating GPU issues.
6. **Grafana blackbox probes** — `probe_success{job="blackbox-rag",workload="docling"}` shows Docling HTTP health even when GPU attribution is wrong.

## Redeploy

```bash
cd /path/to/gbox2   # on Ubuntu server
git pull
bash auto/deploy.sh
```

To restart only GPU workloads after manifest changes:

```bash
kubectl apply -f auto/05-nvidia-runtimeclass.yaml
kubectl apply -f auto/12-ollama.yaml
kubectl apply -f auto/13-docling.yaml
kubectl -n rag rollout restart deployment/ollama deployment/docling
kubectl -n rag rollout status deployment/ollama --timeout=360s
kubectl -n rag rollout status deployment/docling --timeout=1800s
```
