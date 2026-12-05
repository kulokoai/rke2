# Ingest performance tuning (one change at a time)

Step-by-step guide to speed up ingestion by using more CPU/RAM **without** changing conditional PDF split policy (`PDF_PAGE_SPLIT=conditional`). Assumes a page-chunk backlog (e.g. ~9000 jobs from ~1000 PDFs) is acceptable.

**Largest bottleneck at that queue size:** Node-RED orchestration throughput (single conductor, in-flight caps), not host CPU/RAM averages.

Run on the appliance host (e.g. `rag@cxolab2`). Change **one knob per step**, wait **15–30 minutes**, measure, then continue or roll back.

> **Defaults updated (2026-07):** `deploy.sh` ships `PDF_SPLIT_MIN_PAGES=80`, `GENERAL_INGEST_POLL_SEC=1`, `INGEST_MAX_INFLIGHT=192`, `INGEST_EMBED_BATCH=128`, `GENERAL_INGEST_CHUNKS_PER_SEC=400`, `INGEST_CHUNK_MAX_CHARS=2400`. Roll back with `INGEST_MAX_INFLIGHT=160 INGEST_EMBED_BATCH=96 ./auto/deploy.sh` if Node-RED restarts or Ollama 503s appear. On **16 GB GPU** boxes, use the profile block in `custom.conf.example` to lower inflight/batch.

See also: [DEPLOY.md](./DEPLOY.md) (defaults), [reload.md](./reload.md) (full corpus reset).

---

## Before you start — baseline (15 min)

```bash
date
find /mnt/data/shared/rag-files/pending -maxdepth 1 -type f 2>/dev/null | wc -l
kubectl -n rag top pods | grep -E 'node-red|docling'
kubectl -n rag get pods -l app=node-red
```

Record: **pending count**, **time**, **Node-RED RAM**, **restart count**.

**Success metric:**

```
files_per_minute = (pending_start - pending_end) / minutes_elapsed
```

---

## Step 1 — More Docling workers (safest)

**Change:** `DOCLING_NUM_WORKERS` 8 → **10**

```bash
cd ~/kuloko
DOCLING_NUM_WORKERS=10 ./auto/deploy.sh
```

**Watch 15–30 min:**

```bash
kubectl -n rag top pods | grep docling    # want more CPU (e.g. 3–6 cores)
kubectl -n rag get pods -l app=node-red   # restarts must stay 0
find /mnt/data/shared/rag-files/pending -maxdepth 1 -type f 2>/dev/null | wc -l
```

| Result | Next |
|--------|------|
| Pending drops faster, Docling busier, no restarts | Step 2 |
| Docling OOM / restarts | Roll back: `DOCLING_NUM_WORKERS=8 ./auto/deploy.sh` |
| No change | Still go to Step 2 |

---

## Step 2 — Faster Docling status polling

**Change:** `DOCLING_POLL_SEC` 0.5 → **0.25**

```bash
DOCLING_POLL_SEC=0.25 ./auto/deploy.sh
```

**Watch:** same checks as Step 1.

| Result | Next |
|--------|------|
| Faster drain, stable Node-RED | Step 3 |
| Node-RED restarts / heap errors in logs | Roll back: `DOCLING_POLL_SEC=0.5 ./auto/deploy.sh` |

```bash
kubectl -n rag logs deploy/node-red --previous --tail=5 | grep -i fatal
```

---

## Step 3 — Poll `pending/` more often

**Change:** `GENERAL_INGEST_POLL_SEC` 2 → **1**

```bash
GENERAL_INGEST_POLL_SEC=1 ./auto/deploy.sh
```

**Watch:** same checks as Step 1.

| Result | Next |
|--------|------|
| Stable | Step 4 |
| Node-RED RAM climbing fast or restarts | Roll back: `GENERAL_INGEST_POLL_SEC=2 ./auto/deploy.sh` |

---

## Step 4 — Start more files per second

**Change:** `GENERAL_INGEST_FILES_PER_SEC` 60 → **80**

```bash
GENERAL_INGEST_FILES_PER_SEC=80 ./auto/deploy.sh
```

**Watch:** same checks. Node-RED RAM is the usual limit here.

| Result | Next |
|--------|------|
| Stable | Step 5 |
| Restarts or Node-RED RAM **> 8 Gi** | Roll back: `GENERAL_INGEST_FILES_PER_SEC=60 ./auto/deploy.sh` |

---

## Step 5 — More parallel jobs (highest Node-RED risk) — **now the default**

**Change:** `INGEST_MAX_INFLIGHT` 128 → **160** (current `deploy.sh` default; keep this section for rollback reference)

```bash
INGEST_MAX_INFLIGHT=160 ./auto/deploy.sh
```

**Watch every 10 min:**

```bash
kubectl -n rag top pods | grep node-red
kubectl -n rag logs deploy/node-red --previous --tail=5 | grep -i fatal
find /mnt/data/shared/rag-files/pending -maxdepth 1 -type f 2>/dev/null | wc -l
```

| Result | Next |
|--------|------|
| RAM **< 6 Gi**, 0 restarts, faster drain | Optional Step 6 |
| `FATAL ERROR: heap` or restarts | Roll back: `INGEST_MAX_INFLIGHT=128 ./auto/deploy.sh` |

---

## Step 6 — Push in-flight further (only if Step 5 was easy)

**Change:** `INGEST_MAX_INFLIGHT` 160 → **192**

```bash
INGEST_MAX_INFLIGHT=192 ./auto/deploy.sh
```

Same watch as Step 5. Roll back to **160** or **128** if unstable.

**Do not** raise `INGEST_MAX_FILES_PER_POLL` above **400** — **800** caused Node-RED JavaScript heap OOM.

---

## Step 7 — Faster embedding (optional, smaller gain) — **now the default**

**Change:** `INGEST_EMBED_BATCH` 64 → **96** (current `deploy.sh` default)

```bash
INGEST_EMBED_BATCH=96 ./auto/deploy.sh
```

Watch for Ollama 503s in Node-RED logs. Roll back with `INGEST_EMBED_BATCH=64` if embed errors spike.

---

## Roll back any step

Re-run `./auto/deploy.sh` with the **previous** value for that variable. To keep earlier steps, pass all env vars you want to retain:

```bash
cd ~/kuloko
DOCLING_NUM_WORKERS=10 \
DOCLING_POLL_SEC=0.25 \
GENERAL_INGEST_POLL_SEC=1 \
GENERAL_INGEST_FILES_PER_SEC=80 \
INGEST_MAX_INFLIGHT=128 \
./auto/deploy.sh
```

Adjust values to match what was stable before the step you are undoing.

---

## Step order summary

| Step | Variable | Default → tuned | Risk |
|------|----------|-----------------|------|
| 1 | `DOCLING_NUM_WORKERS` | 8 → 10 | Low |
| 2 | `DOCLING_POLL_SEC` | 0.5 → 0.25 | Low |
| 3 | `GENERAL_INGEST_POLL_SEC` | 2 → 1 | Low |
| 4 | `GENERAL_INGEST_FILES_PER_SEC` | 60 → 80 | Medium |
| 5 | `INGEST_MAX_INFLIGHT` | 128 → 160 (**default now**) | High |
| 6 | `INGEST_MAX_INFLIGHT` | 160 → 192 | Higher |
| 7 | `INGEST_EMBED_BATCH` | 64 → 96 (**default now**) | Low–medium |

---

## Stability limits (do not exceed without code changes)

| Setting | Safe cap | Why |
|---------|----------|-----|
| `INGEST_MAX_FILES_PER_POLL` | **400** | 800 → heap OOM |
| Node-RED pod RAM | **14 Gi** (`gpu-24gb`) / **8 Gi** (`gpu-16gb`) | `NODE_RED_MEMORY_LIMIT`, applied by `deploy.sh` |
| `NODE_OPTIONS` heap | **11264** (`gpu-24gb`) / **6144** (`gpu-16gb`) | `NODE_RED_HEAP_MB`; must stay below the pod limit |

These two scale with `INGEST_MAX_INFLIGHT` and are therefore set together by
the selected hardware profile (`auto/profiles/*.conf`), not tuned individually.
If you raise inflight toward 192 on a 16 GB box, raise both back first.

---

## Conditional PDF split (unchanged)

Tuning does **not** disable conditional split. Upload-time routing stays:

- `PDF_PAGE_SPLIT=conditional`
- `PDF_SPLIT_MIN_PAGES=80` (set in `deploy.sh`; override in `custom.conf`)

Existing `*-page-*.pdf` files in `pending/` are **not** re-evaluated; conditional split only applies to **new** uploads through Node-RED.

---

## Quick health commands

```bash
kubectl -n rag top pods | grep -E 'node-red|docling'
kubectl -n rag get pods -l app=node-red
kubectl -n rag logs deploy/node-red --tail=30 | grep 'poll'
find /mnt/data/shared/rag-files/pending -maxdepth 1 -type f 2>/dev/null | wc -l
```

Want `poll 400` in logs, not `poll 800`. Want `NODE_OPTIONS=--max-old-space-size=` to match the profile you deployed with — `11264` for `gpu-24gb`, `6144` for `gpu-16gb`.
