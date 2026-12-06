# RAG Stack — RKE2 / k3s Deployment

Idempotent full-stack deploy (and upgrades) for the Kuloko RAG appliance. Targets **RKE2** (see `docs/rke2install.md` in the parent repo) and remains compatible with legacy **k3s**.

Deploy / update with:

```bash
bash auto/deploy.sh
```

On RKE2, `deploy.sh` installs Traefik (app Ingress + Middleware CRDs) and removes the default `rke2-ingress-nginx` if it would conflict on :80/:443. Single-node (`single` branch / `docs/rkeonenode.md`): `INGRESS_VIP` defaults to `192.168.50.111` and only updates `/etc/hosts` (no keepalived). Multi-node: keepalived DaemonSet for a floating VIP when more than one Ready node. Image import uses RKE2’s `ctr` against `/run/k3s/containerd/containerd.sock`. If the lab data disk is mounted at `/data`, deploy links `/mnt/data` → `/data` so checked-in PV hostPaths keep working.

To tune Node-RED ingest queue dedupe (skip duplicate queue events for the same file path within a TTL window):

```bash
INGEST_DEDUPE_TTL_SEC=600 bash auto/deploy.sh
```

Default is `900` seconds if unset.

See **`DEPLOY.md`** for server vs workstation notes, **`GPU-TROUBLESHOOTING.md`** for GPU issues, **`nodedeploy.md`** for Node-RED ingest, and **`QUERY-LLM-AND-TIMEOUTS.md`** for query timeouts.

## Site overrides (`auto/custom.conf`)

Copy **`auto/custom.conf.example`** → **`auto/custom.conf`** on the deploy host and uncomment lines to override defaults. `deploy.sh` loads it automatically (command-line env still wins). Covers llama.cpp parallelism / context (`LLAMA_PARALLEL`, `LLAMA_CTX`), GGUF model files, query output limits, chat history, ingest tuning, Docling routing, backup location (`BACKUP_ROOT`), and nightly retention. See the example file for every key and a brief explanation.

## Postgres credentials (`auto/02-secrets.yaml`)

`auto/02-secrets.yaml` is deliberately gitignored and is not included in a fresh
checkout. If the cluster already has a complete `rag/rag-secrets` Secret,
deployment reuses it without requiring the local file or rotating credentials.

For a new installation with no existing Secret, copy
`auto/02-secrets.yaml.example` to `auto/02-secrets.yaml` on the Ubuntu deploy host,
then use a local editor to fill in `POSTGRES_USER`, `POSTGRES_PASSWORD`, and
`POSTGRES_DB`. Do not apply the empty example or commit the populated file.
If a database volume already contains Postgres data, restore its original
credentials rather than choosing new values: changing a Kubernetes Secret does
not reset an initialized database's password.

When a populated site manifest is present, deployment applies it explicitly.
Without that file, missing/incomplete credentials or Kubernetes access errors
stop deployment with instructions; no credentials are automatically generated.
These are the legacy `postgres` service credentials, separate from the
automatically managed `kuloko-secrets` used by `kuloko-db`.

## Manifests applied by `deploy.sh`

| File | Purpose |
|------|---------|
| `00-namespace.yaml` | Namespace `rag` |
| `01-storage.yaml` | StorageClass, PVs, PVCs |
| `02-secrets.yaml` | Optional gitignored site manifest; otherwise reuse existing `rag-secrets` |
| `03-configmaps.yaml` | nginx config for static-files |
| `05-nvidia-runtimeclass.yaml` | GPU runtime class |
| `10-postgres.yaml` | PostgreSQL |
| `11-qdrant.yaml` | Qdrant |
| `19-job-qdrant-init.yaml` | Collection + text index init |
| `12-llamacpp.yaml` | llama.cpp 1.0 (GPU) + Ollama-compat facade |
| `13-docling.yaml` | Docling (GPU, pinned image) |
| `13b-docling-cpu.yaml` | Docling CPU replica (extra ingest throughput; `DOCLING_CPU_SHARE`) |
| `14-static-files.yaml` | nginx file server |
| `15-rag-ui-deploy.yaml` | CXO UI (Next.js, image built from `ui/`) |
| `16-node-red.yaml` | Node-RED (flows from `appliance/ragtiny.json`) |
| `21-job-llamacpp-pull.yaml` | Download GGUF models for llama.cpp |
| `30-ingress.yaml` | Traefik ingress (`.rag.local`) |
| `31-gitops.yaml` | Optional CronJob (`ENABLE_GITOPS=true`) |
| `40-monitoring.yaml` | Prometheus + Grafana (`ENABLE_MONITORING=true`, default) |

Optional (not run by `deploy.sh`): **`32-external-ingress.yaml`** for public `*.shairag.net` TLS — apply manually after cert-manager.

## Nightly maintenance (installed by `deploy.sh`)

`deploy.sh` writes `/etc/cron.d/rag-maintenance` on the server:

- **`backup.sh`** (03:15) — Qdrant collection snapshots + rag-ui SQLite → `/mnt/backup` (7-day retention; override with `BACKUP_ROOT` in `custom.conf`). Run manually any time: `./auto/backup.sh`. Copy `/mnt/backup` offsite for real disaster protection.
- **`retention.sh`** (03:45) — prunes `AuditEvent` / `IngestionEvent` rows older than 90 days from the rag-ui SQLite DB.

## Storage

Host paths default under **`/mnt/data/`** (`RAG_DATA_ROOT`). See `01-storage.yaml` for PV layout.

## Node-RED flows

`deploy.sh` patches and loads **`appliance/ragtiny.json`** into ConfigMap `node-red-flows` (see `scripts/patch-flows-*.cjs`).

**Chat history** — `scripts/patch-flows-chat-history.cjs` (runs after the streaming patch) lets follow-up questions work in the UI. The chat shell sends up to 6 prior turns as `history` in each `/query` request; Node-RED prepends a "Conversation so far" block to the generation prompt. Embedding and Qdrant search still use only the current question, so retrieval is unchanged. Dashboard generations skip history. See **`DEPLOY.md`** for limits and patch order.

## Monitor

```bash
kubectl -n rag get pods -w
kubectl -n rag logs -f job/llamacpp-pull-models
```
