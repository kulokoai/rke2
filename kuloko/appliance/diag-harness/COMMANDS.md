# Verified diagnostic commands (authoritative)

Prefer recipes from this file. The harness also auto-runs other **read-only**
`kubectl` / `sudo` inspect commands (get/describe/logs/top, journalctl,
nvidia-smi, etc.). It will **not** auto-run writes, pipes, or invented
`KEY=value` lines.

**Never invent** passwords, fake `.env` files, or placeholder paths
(`/path/to/...`). Prefer live `kubectl get/describe` over guessing settings.

App workloads: namespace **`rag`**. Cluster reads may use **any** namespace
(`-n kube-system`, `-A`, …). Prefer `sudo k3s kubectl` on the host.

---

## Cluster health

```bash
sudo k3s kubectl get ns
```

```bash
sudo k3s kubectl get pods -A -o wide
```

```bash
sudo k3s kubectl -n rag get pods -o wide
```

```bash
sudo k3s kubectl -n rag get deploy,svc,pvc
```

```bash
sudo k3s kubectl -n kube-system get pods -o wide
```

```bash
sudo nvidia-smi
```

```bash
sudo k3s kubectl -n rag top pods
```

```bash
sudo k3s kubectl top nodes
```

## Host / root diagnostics (read-only)

```bash
sudo journalctl -u k3s --no-pager -n 80
```

```bash
sudo dmesg -T
```

```bash
sudo ss -tlnp
```

```bash
sudo ip addr
```

```bash
sudo systemctl status k3s --no-pager
```

```bash
sudo lsblk
```

```bash
sudo df -h
```

```bash
df -h
```

### Disk pressure (inspect only — never fence cleanup)

Find what is large. Use **real** paths from `df`/`lsblk` — never `/path/to/…`.
Do **not** fence `rm`, `apt clean/autoremove`, `docker prune`, or vacuum.

```bash
sudo du -xh --max-depth=1 /var/lib
```

```bash
sudo du -xh --max-depth=1 /var/lib/rancher
```

```bash
sudo du -xh --max-depth=1 /var/lib/containerd
```

```bash
sudo du -xh --max-depth=1 /mnt/data
```

```bash
sudo free -h
```

```bash
free -h
```

```bash
nproc
```

```bash
lscpu
```

CPU model / cores: use bare **`lscpu`** (and **`nproc`**). Do **not** fence
`lscpu | grep …` — pipes are not auto-run; read Model name from full `lscpu`.

---

## Ollama / GPU inference

```bash
sudo k3s kubectl -n rag exec deploy/ollama -- ollama list
```

```bash
sudo k3s kubectl -n rag exec deploy/ollama -- ollama ps
```

```bash
sudo k3s kubectl -n rag logs deploy/ollama --tail=80
```

There is **no** public host port for Ollama without port-forward. Do not invent
`kuloko-ingest` or similar.

## Live settings (do not invent KEY=value)

**Never** invent env files, passwords, or `FOO=bar` lines. Site overrides are
in **`~/repos/kuloko/auto/custom.conf`** (loaded into this session as
`custom.conf`). Uncommented `KEY=value` lines there are real deploy overrides;
commented lines are docs only. Also read what is actually on the cluster:

```bash
sudo k3s kubectl -n rag get deploy ollama -o yaml
```

```bash
sudo k3s kubectl -n rag describe deploy ollama
```

```bash
sudo k3s kubectl -n rag get deploy kuloko-api -o yaml
```

```bash
sudo k3s kubectl -n rag describe deploy kuloko-api
```

Documented defaults live in standing docs (`DEPLOY.md`, `QUERY-LLM-AND-TIMEOUTS.md`,
`GPU-TROUBLESHOOTING.md`, `CLAUDE.md` when loaded). Compare **live yaml** to
those docs — do not fabricate a “standard .env”.

---

## Control-plane API / DB

```bash
sudo k3s kubectl -n rag logs deploy/kuloko-api --tail=80
```

```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c '\dt'
```

---

## Video ingest in flight (read-only)

Do **not** invent pod names — copy from `get pods`. Recent convert activity is
in `kuloko-video` logs; queue/state is in `audit_log` / documents, not a count
in prose.

```bash
sudo k3s kubectl -n rag get pods -l app=kuloko-video -o wide
```

```bash
sudo k3s kubectl -n rag logs deploy/kuloko-video --tail=80
```

```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c "SELECT id, ts, action, target_id, detail->>'seconds' AS appliance_s FROM audit_log WHERE action IN ('ingest.upload','video.prepare','prep.submit') ORDER BY id DESC LIMIT 20;"
```

## Prep / video ingest timing (desk → appliance)

There is **no** `deploy/kuloko-ingest`. Timing is in **`audit_log`**.

Workstation Prep ≈ `prep.token` → matching `ingest.upload`.  
Appliance-only seconds ≈ `video.prepare` → `detail.seconds`.

```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c "SELECT id, ts, action, target_id, detail->>'seconds' AS appliance_s FROM audit_log WHERE action IN ('prep.token','ingest.upload','prep.submit','video.prepare') ORDER BY id DESC LIMIT 20;"
```

For one filename: first run the LIMIT 20 query above, then reuse a real
`target_id` substring from that output in ILIKE (do not invent filenames).

Documents table (names only):

```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c "SELECT document_name, display_name, first_uploaded_at FROM documents WHERE display_name ILIKE '%.mp4' ORDER BY first_uploaded_at DESC LIMIT 10;"
```

**Forbidden guesses:** `/path/to/file.mp4`, `deploy/kuloko-ingest`, random
`/mnt/...` paths unless the operator gave the exact path.

---

## Pod logs (any pod, any namespace)

First list pods (names must come from live output — do not invent):

```bash
sudo k3s kubectl get pods -A -o wide
```

Then log **any** pod/deploy/sts from that list. Prefer `--tail=80`. Do **not**
use `-f` / `--follow` in fences (autorun would hang). Examples:

```bash
sudo k3s kubectl -n rag logs deploy/node-red --tail=80
```

```bash
sudo k3s kubectl -n rag logs deploy/docling --tail=80
```

```bash
sudo k3s kubectl -n rag logs deploy/kuloko-api --tail=80
```

```bash
sudo k3s kubectl -n kube-system logs -l k8s-app=kube-dns --tail=80
```

For a specific pod name copied from `get pods` (replace with a real name):

```bash
sudo k3s kubectl -n rag logs POD_NAME --tail=80 --timestamps
```

Previous crashed container:

```bash
sudo k3s kubectl -n rag logs POD_NAME --previous --tail=80
```

```bash
sudo k3s kubectl -n rag get events --sort-by=.lastTimestamp
```

(No pipes in fenced commands — the harness will not auto-run `cmd | …`.)

```bash
sudo df -h
```

```bash
free -h
```

```bash
nproc
```

```bash
lscpu
```

```bash
uptime
```

(No `cmd | grep` — autorun rejects pipes; use the full command output.)
