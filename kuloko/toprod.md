# RAG Deployment Changes — toprod (azurerag)

Deployment handoff and change log for the RAG stack on Azure. All changes documented here have been applied to `appliance/ragtiny.json` unless noted. This mirrors `rag/toprod.md` with azurerag-specific deployment notes.

---

## Changes Made (Initial Summary)

- Updated `appliance/ragtiny.json` to enable OCR in Docling ingest by changing `do_ocr` from `false` to `true` in the multipart options payload.
- Updated `appliance/ragtiny.json` query retrieval node (`fff004buildqdrantsearch`) to increase Qdrant candidate count from `limit: 10` to `limit: 30`.
- Updated `appliance/ragtiny.json` prompt node (`fff006buildprompt`) to remove invoice-specific wording and use a generic "answer from provided context" prompt, with `num_predict` increased to `200` (later updated to `260`).
- Updated `appliance/ragtiny.json` debug node (`rrr002failuredbg`) to show `payload.error_message` instead of full payload for easier Docling failure diagnosis.
- Updated `auto/deploy.sh` to explicitly restart and wait for `deployment/node-red` rollout after applying `auto/16-node-red.yaml`, so new `appliance/ragtiny.json` changes are reseeded into `/data/flows.json`.

---

## Additional Changes

### QDRANT_TOP_K configurability (rag + azurerag)

Top-k is now read from env var `QDRANT_TOP_K` (default `30`). Tune via `auto/16-node-red.yaml` container env; no need to edit flow JSON.

---

## Ingest

- **OCR**: Enabled Docling OCR (`do_ocr: true`) in multipart options payload.
- **Rate limit** (rag only): Ingest rate limiter changed from 1 file/5s to 1 file/1s in rag; azurerag may differ.
- **Auto trigger** (rag + azurerag): Ingest start inject node (`009ed8e2861c3f85`) changed from one-time startup to recurring polling every 60 seconds.
- **Pending queue fix** (rag + azurerag): When Docling returned no extracted text, files stayed in `pending/` forever. Fixed failure-move command construction to pass a single quoted argument to `bash -lc`.

---

## Retrieval

- **Top-K**: Configurable via `QDRANT_TOP_K` env var in `16-node-red.yaml` (default 30).
- **Dual indexing** (rag + azurerag): Short docs (≤8000 chars) emit both a full-doc chunk and small fragments. Added `chunk_type` to Qdrant payload (`full` | `fragment`).
- **Hybrid search** (rag + azurerag): Vector + keyword with RRF merge. Full-text index on `text` payload.
- **Hybrid-only** (rag + azurerag): All queries use hybrid; no pattern-based routing. Stopwords excluded from keyword filter.
- **Query preprocessing** (`fff002extractquery`): Trim whitespace, collapse spaces, normalize smart quotes and em-dashes.
- **Empty-result handling** (`fff006buildprompt`): Return "No matching documents." when retrieval returns no chunks.
- **Context cap**: 16,000 chars (~4k tokens) before sending to the LLM.
- **Chunks per source**: Max 4 (was 2).

---

## Prompt and Answer Quality

- **Prompt** (`fff006buildprompt`): Generic "answer from provided context" prompt. Temperature 0.1. `num_predict` 260.
- **Debug** (`rrr002failuredbg`): Show `payload.error_message` instead of full payload for Docling failure diagnosis.

---

## Query UI (rag only)

Query UI options (checkboxes, Top K) are in rag. Azurerag may have a different or minimal UI.

---

## Deploy (azurerag)

- **Run `deploy.sh` on the Azure VM only** — this workstation does not have kubectl access to the Azure cluster.
- **Resource allocation**: Azure VM has 4 cores (rag has 16). Manifests use lower CPU/memory limits; see `updates.md`.
- Flow path: `appliance/ragtiny.json`. Change in `deploy.sh` if using a different flow file.
- `deploy.sh` uses `rollout status` for postgres and ollama (avoids timeout from stale Completed pods).

---

## Deployment Workflow (azurerag)

1. Edit `appliance/ragtiny.json` in repo (on this PC).
2. `git push`
3. SSH to Azure VM: `git pull`, then `./auto/deploy.sh`

See `auto/DEPLOY.md` for details.

---

## Migration Notes

- **Dual indexing / hybrid search**: Re-create Qdrant collection (so text payload index is created) and re-ingest.
- **Text payload index**: Now created automatically by `19-job-qdrant-init` during deploy. For existing deployments, re-run `deploy.sh` or manually `PUT /collections/rag-docs/index` with `{"field_name":"text","field_schema":"text"}`.

---

## Ingestion Flow

1. **Upload** → file saved to `landing/` → split PDF (qpdf) → page PDFs written to `pending/`
2. **Ingest** (every 60s) → lists `pending/` → sends each file to Docling

Files in `landing/` are only processed if they came through the upload flow. Copy to `pending/` for ingest to see them.

---

## Verification (run on Azure VM)

**Check processing:**
```bash
kubectl logs -n rag deploy/node-red -f --tail=50
```

**Check queue state:**
```bash
kubectl -n rag exec deploy/node-red -- sh -lc 'echo pending=$(ls -1 /data/shared/rag-files/pending | wc -l); echo failed=$(ls -1 /data/shared/rag-files/failed | wc -l); echo processed=$(ls -1 /data/shared/rag-files/processed | wc -l)'
```

---

## Superseded / Removed

- **Facilitator keyword filter**: Removed; superseded by hybrid search.
- **Lookup pattern routing**: Removed; replaced by hybrid-only retrieval.
