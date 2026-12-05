# Reset general corpus and reload all files

Procedure to **start over** on the **general** knowledge base: empty the `rag-docs` Qdrant collection, clear file queues and document metadata, then re-upload from source.

This does **not** reset the **code** index (`rag-code`, `pending-code/`). See [Reset code search](#reset-code-search-optional) if needed.

Run on the appliance host (e.g. `rag@cxolab2`) unless noted otherwise.

---

## Quick path (recommended)

From your repo clone on the appliance:

```bash
cd ~/repos/gbox2 && git pull && bin/resetvector.sh
```

This runs steps 1–6 below (pause Node-RED, wipe Qdrant, clear disk queues + `meta/`, reset SQLite `Document` rows, resume services, verify). The script uses `set -e` and **exits non-zero** if SQLite still has `Document` rows.

Expect at the end:

```text
Documents remaining:|0
OK: SQLite Document count is 0.
resetvector complete: Qdrant, disk queues, and Document metadata cleared.
```

Then re-upload via the UI (step 7).

---

## What gets cleared

| Layer | Path / resource | Purpose |
|-------|-----------------|--------|
| **Qdrant** | collection `rag-docs` | General vector search corpus |
| **File queues** | `/mnt/data/shared/rag-files/{landing,pending,processed,failed,meta}/` | Upload + ingest pipeline + per-file BFF metadata |
| **SQLite** | `pvc-cxo-ui` → `/data/db.sqlite` in `rag-ui` | Upload dedup (`contentHash`) + Documents UI state |
| **Node-RED** | restart after wipe | Clears in-flight flow state |

**Three stores — do not confuse them:** empty Qdrant does **not** clear SQLite. Upload dedup keys off **`Document.contentHash`** in SQLite, not vector count. The Documents board shows **`Document.state`** (e.g. **Indexed**), which can lag Qdrant or survive a partial reset. After `resetvector.sh`, confirm **`Document` count is 0** before re-uploading.

**Optional:** `/mnt/data/shared/extracted-images/`, `/mnt/data/shared/docling-scratch/`

**Not cleared:** Users, chat history, API keys, `rag-code` collection, `pending-code/`.

---

## Before you begin

Confirm you still have the **source files** on your workstation or a folder you can upload from. After step 3, only what you **re-upload** will be indexed.

---

## 1. Pause ingest

Avoid races while deleting vectors and files.

```bash
kubectl -n rag scale deployment/node-red --replicas=0
kubectl -n rag get pods -l app=node-red   # wait until no node-red pod
```

---

## 2. Empty and recreate `rag-docs` (Qdrant)

Use the repo init job so the collection is recreated with both dense vectors
and sparse BM25 support. Do not recreate `rag-docs` with a dense-only
`{"vectors": ...}` body; hybrid retrieval expects `sparse_vectors.sparse`.

```bash
kubectl -n rag run qdrant-reset --rm -i --restart=Never \
  --image=curlimages/curl:latest --command -- \
  sh -c 'curl -s -o /dev/null -w "DELETE rag-docs HTTP %{http_code}\n" -X DELETE http://qdrant:6333/collections/rag-docs'

cd ~/repos/gbox2   # or your clone path
kubectl -n rag delete job qdrant-init --ignore-not-found
kubectl apply -f auto/19-job-qdrant-init.yaml
kubectl -n rag wait --for=condition=complete job/qdrant-init --timeout=300s
```

Expect **`points_count":0`** on a fresh collection.

**Alternative (Node-RED editor):** inject **Delete Qdrant Collection**, then **Create Qdrant Collection** (same `ragtiny` flow tab).

**Alternative (manual curl):** if you cannot run the init job, use the full dense+sparse body:

```bash
kubectl -n rag run qdrant-reset --rm -i --restart=Never \
  --image=curlimages/curl:latest --command -- sh -c '
    Q=http://qdrant:6333
    curl -s -o /dev/null -w "DELETE rag-docs HTTP %{http_code}\n" -X DELETE "$Q/collections/rag-docs"
    curl -sf -X PUT "$Q/collections/rag-docs" -H "Content-Type: application/json" \
      -d "{\"vectors\":{\"size\":768,\"distance\":\"Cosine\"},\"sparse_vectors\":{\"sparse\":{\"modifier\":\"idf\"}}}"
    curl -sf -X PUT "$Q/collections/rag-docs/index" -H "Content-Type: application/json" \
      -d "{\"field_name\":\"text\",\"field_schema\":\"text\"}"
    curl -s "$Q/collections/rag-docs" | grep -o "\"sparse_vectors\"[^}]*}}" || true
  '
```

---

## 3. Clear general file queues

```bash
RAG=/mnt/data/shared/rag-files
for d in landing pending processed failed meta; do
  echo "Clearing $RAG/$d ..."
  find "$RAG/$d" -mindepth 1 -delete 2>/dev/null || rm -rf "$RAG/$d"/*
done

# Optional: extracted PDF images + Docling scratch
# rm -rf /mnt/data/shared/extracted-images/* /mnt/data/shared/docling-scratch/*

find "$RAG/pending" -maxdepth 1 -type f 2>/dev/null | wc -l    # expect 0
find "$RAG/processed" -maxdepth 1 -type f 2>/dev/null | wc -l  # expect 0
```

Do **not** clear `pending-code/` if you want to keep the code index.

---

## 4. Reset document metadata and ingestion metrics

Clears Documents board, upload dedup, ingestion event counters, ingestion source
check history, and ingestion token metrics. This allows every re-upload to be
treated as new and prevents stale ingestion metrics from showing in the UI.

SQLite is embedded in **rag-ui** (not a host service). The database file lives
on the `pvc-cxo-ui` volume (`/data/db.sqlite` in the pod,
`/mnt/data/cxo-ui/db.sqlite` on the node). Run the reset from a **one-shot
container** that mounts the same PVC — do not open the host path while `rag-ui`
is running (WAL lock / `VACUUM` risk).

Use a transaction (`BEGIN IMMEDIATE` … `COMMIT`). A bare `COMMIT` without
`BEGIN` makes sqlite3 exit with **Error** even when the deletes already ran.

```bash
# Release the DB file (Node-RED is already stopped from step 1).
kubectl -n rag scale deployment/rag-ui --replicas=0
kubectl -n rag wait --for=delete pod -l app=rag-ui --timeout=120s 2>/dev/null || true

kubectl -n rag run sqlite-reset-docs --rm -i --restart=Never \
  --image=keinos/sqlite3:3.45.1 \
  --overrides="$(cat <<'EOF'
{
  "spec": {
    "containers": [{
      "name": "sqlite-reset-docs",
      "image": "keinos/sqlite3:3.45.1",
      "command": ["sh", "-c"],
      "args": ["sqlite3 /data/db.sqlite <<'SQL'\nPRAGMA foreign_keys = ON;\nBEGIN IMMEDIATE;\nDELETE FROM IngestionAttempt;\nDELETE FROM Document;\nDELETE FROM IngestionEvent;\nDELETE FROM IngestionSourceCheck;\nDELETE FROM TokenUsageEvent WHERE category IN ('ingestion','bm25_ingestion');\nUPDATE IngestionSource SET status='never_checked', lastMessage=NULL, lastCheckAt=NULL, lastSuccessAt=NULL, lastFailureAt=NULL;\nCOMMIT;\nVACUUM;\nSELECT 'Documents remaining:', COUNT(*) FROM Document;\nSELECT 'Ingestion events remaining:', COUNT(*) FROM IngestionEvent;\nSELECT 'Ingestion attempts remaining:', COUNT(*) FROM IngestionAttempt;\nSQL"],
      "volumeMounts": [{"name": "data", "mountPath": "/data"}]
    }],
    "volumes": [{"name": "data", "persistentVolumeClaim": {"claimName": "pvc-cxo-ui"}}]
  }
}
EOF
)"
# Pod must exit 0. Expect: Documents remaining:|0

kubectl -n rag scale deployment/rag-ui --replicas=1
kubectl -n rag rollout status deployment/rag-ui --timeout=300s
```

Users, conversations, prompts, API keys, query history, and audit history are
**not** deleted.

---

## 5. Resume Node-RED

```bash
kubectl -n rag scale deployment/node-red --replicas=1
kubectl -n rag rollout status deployment/node-red --timeout=600s
```

---

## 6. Verify empty state

```bash
# Qdrant
kubectl -n rag run qdrant-check --rm -i --restart=Never \
  --image=curlimages/curl:latest --command -- \
  curl -s http://qdrant.rag.svc.cluster.local:6333/collections/rag-docs

# Files
find /mnt/data/shared/rag-files/pending -maxdepth 1 -type f 2>/dev/null | wc -l

# SQLite — must be 0 or upload dedup will skip re-imports
kubectl -n rag run sqlite-check-docs --rm -i --restart=Never \
  --image=keinos/sqlite3:3.45.1 \
  --overrides="$(cat <<'EOF'
{
  "spec": {
    "containers": [{
      "name": "sqlite-check-docs",
      "image": "keinos/sqlite3:3.45.1",
      "command": ["sh", "-c"],
      "args": ["sqlite3 /data/db.sqlite \"SELECT COUNT(*) FROM Document;\""],
      "volumeMounts": [{"name": "data", "mountPath": "/data"}]
    }],
    "volumes": [{"name": "data", "persistentVolumeClaim": {"claimName": "pvc-cxo-ui"}}]
  }
}
EOF
)"
# Expect output: 0
```

`rag-ui` must be **Running** (see [DEPLOY.md](./DEPLOY.md) — 2 Gi memory). Documents UI should show **0** documents.

---

## 7. Reload all files

1. Open the upload UI (`https://query.rag.local` or your ingress URL).
2. Upload your files (bulk upload is supported). **First upload** of each file after reset should show **accepted** / queued for indexing.
3. With **conditional PDF split** (default), typical PDFs (≤80 pages) are queued as **whole files** to `pending/` — one Docling job per PDF instead of per-page chunks.
4. Monitor drain:

```bash
find /mnt/data/shared/rag-files/pending -maxdepth 1 -type f 2>/dev/null | wc -l
kubectl -n rag top pods
kubectl -n rag logs deploy/node-red --tail=30 | grep '\[ingest\] poll'
```

**Duplicate skip after reset:** if the UI shows *Already indexed; exact duplicate skipped* (upload row may still look **complete** at 100%), SQLite still has a row for that file hash — re-run `bin/resetvector.sh` and confirm **`Document` count 0**. Current builds also re-queue when SQLite says **indexed** but Qdrant has **zero** vectors for that document (post-`resetvector` drift). Uploading the **same file twice** after a successful first ingest is still correctly skipped.

Ingest tuning defaults are set in [deploy.sh](./deploy.sh). If Node-RED **OOM-restarts** during a large batch (`kubectl describe pod -l app=node-red` → `OOMKilled`), run `git pull && ./auto/deploy.sh` (14 Gi pod limit, lower in-flight defaults) or see [DEPLOY.md](./DEPLOY.md).

---

## Recover from failed ingest (no full reset)

Use when uploads show **extracting** forever, files sit in **`failed/`**, or Qdrant has no points — without wiping the whole corpus.

### 1. Deploy current flows + UI

On cxolab2:

```bash
cd ~/repos/gbox2 && git pull && ./auto/deploy.sh
```

At the end of deploy, confirm:

```text
OK: Docling OCR routing pins OCR passes to GPU
OK: Docling status/result use msg._doclingBase
```

If either is **WARNING**, Node-RED is still on stale flows — re-run deploy or check the `node-red-flows` ConfigMap.

### 2. Diagnose one failure

```bash
kubectl -n rag exec deploy/node-red -- tail -30 /mnt/data/shared/errors.log
kubectl -n rag exec deploy/node-red -- sh -c '
  for d in landing pending processed failed; do echo -n "$d: "; ls -1 /mnt/data/shared/rag-files/$d 2>/dev/null | wc -l; done'
kubectl -n rag get pods -l 'app in (docling,node-red,rag-ui)'
```

### 3. Re-queue failed files

```bash
kubectl -n rag exec deploy/node-red -- sh -c '
  mkdir -p /mnt/data/shared/rag-files/pending
  for f in /mnt/data/shared/rag-files/failed/*; do
    [ -f "$f" ] || continue
    mv "$f" "/mnt/data/shared/rag-files/pending/$(basename "$f")"
  done
  echo pending=$(ls -1 /mnt/data/shared/rag-files/pending | wc -l)'
```

### 4. Sync stuck SQLite states

Wait for the **document-reconcile** cron (~2 min) or run post-deploy reconcile from `./auto/deploy.sh`. Rows in **`failed/`** on disk should flip to **failed** in the UI; use **Reindex** per document if needed.

Pipeline disk↔SQLite sync runs on **reconcile**, not on every Documents page load.

To force-sync DB rows still stuck on **extracting** when files are already in **failed/**:

```bash
kubectl -n rag scale deployment/rag-ui --replicas=0
kubectl -n rag wait --for=delete pod -l app=rag-ui --timeout=120s 2>/dev/null || true

kubectl -n rag run sqlite-sync-failed --rm -i --restart=Never \
  --image=keinos/sqlite3:3.45.1 \
  --overrides="$(cat <<'EOF'
{
  "spec": {
    "containers": [{
      "name": "sqlite-sync-failed",
      "image": "keinos/sqlite3:3.45.1",
      "command": ["sh", "-c"],
      "args": ["sqlite3 /data/db.sqlite \"UPDATE Document SET state='failed', errorStage='pipeline', errorMessage='Ingest failed; re-queue or reindex after deploy.', lastTransitionAt=datetime('now') WHERE state IN ('extracting','embedding','queued') AND archivedAt IS NULL; SELECT state, COUNT(*) FROM Document GROUP BY state;\""],
      "volumeMounts": [{"name": "data", "mountPath": "/data"}]
    }],
    "volumes": [{"name": "data", "persistentVolumeClaim": {"claimName": "pvc-cxo-ui"}}]
  }
}
EOF
)"

kubectl -n rag scale deployment/rag-ui --replicas=1
```

Then **Reindex** from the UI (landing/ still holds originals).

---

## Checklist

- [ ] Node-RED scaled to 0
- [ ] `rag-docs` deleted and recreated (`points_count` 0)
- [ ] `landing/`, `pending/`, `processed/`, `failed/`, `meta/` empty
- [ ] SQLite `Document` table empty (`sqlite-check-docs` prints `0`, or `bin/resetvector.sh` ends with `OK: SQLite Document count is 0`)
- [ ] Node-RED scaled back to 1
- [ ] Source files re-uploaded via UI (first upload **accepted**, not duplicate-skipped)

---

## Reset code search (optional)

Only if you also want to wipe **code** RAG (`rag-code`):

```bash
kubectl -n rag run qdrant-reset-code --rm -i --restart=Never \
  --image=curlimages/curl:latest --command -- sh -c '
    Q=http://qdrant.rag.svc.cluster.local:6333
    curl -s -o /dev/null -w "DELETE rag-code HTTP %{http_code}\n" -X DELETE "$Q/collections/rag-code"
  '

cd ~/kuloko
kubectl -n rag delete job qdrant-init --ignore-not-found
kubectl apply -f auto/19-job-qdrant-init.yaml
kubectl -n rag wait --for=condition=complete job/qdrant-init --timeout=300s

rm -rf /mnt/data/shared/rag-files/pending-code/*
```

---

## Related docs

- [../bin/resetvector.sh](../bin/resetvector.sh) — automated steps 1–6 with verification
- [DEPLOY.md](./DEPLOY.md) — deploy, ingest tuning, `rag-ui` memory
- [knowledge-repo/operations/runbook.md](../knowledge-repo/operations/runbook.md) — daily ops
- [knowledge-repo/contracts/qdrant-schema.md](../knowledge-repo/contracts/qdrant-schema.md) — `rag-docs` schema
