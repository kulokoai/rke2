# RAG Stack Updates (azurerag)

All changes from rag have been applied to `appliance/ragtiny.json`. See `c:\repos\rag\updates.md` for the full change list.

---

## Ingest

- **OCR**: Enabled Docling OCR (`do_ocr: true`) in multipart options payload.
- **Auto trigger** (rag + azurerag): Ingest start inject node (`009ed8e2861c3f85`) changed from one-time startup to recurring polling every 60 seconds. Ingestion runs without manual button clicks when new files arrive in `pending/`.
- **Pending queue fix** (rag + azurerag): When Docling returned no extracted text, files stayed in `pending/` forever. Node `0ef066d25335f7f2` now uses `outputs: 2` and routes no-text cases to `eee101prepfailed` so files move to `failed/` instead of looping. Fixed failure-move command construction in `eee101prepfailed` to pass a single quoted argument to `bash -lc`.

## Retrieval

- **Top-K**: Configurable via `QDRANT_TOP_K` env var in `16-node-red.yaml` (default 30). Added to azurerag (`ragtiny.json`).
- **Dual indexing** (rag + azurerag): Short docs (≤8000 chars) emit both a full-doc chunk (for aggregation) and small fragments (~1800 chars, 200 overlap) for retrieval. Added `chunk_type` to Qdrant payload (`full` | `fragment`). Aggregation prefers `chunk_type: full` for billing-total queries.
- **Hybrid search** (rag + azurerag): Vector + keyword with RRF merge. Full-text index on `text` payload. Dual search: vector-only and vector + keyword filter run in parallel; RRF merges results. Uses requested `top_k` (30–300), default 150.
- **Hybrid-only** (rag + azurerag): All queries use hybrid; no pattern-based routing. Stopwords excluded from keyword filter.
- **Query preprocessing** (`fff002extractquery`): Trim whitespace, collapse spaces, normalize smart quotes and em-dashes to ASCII.
- **Empty-result handling** (`fff006buildprompt`): Return "No matching documents." when retrieval returns no chunks, without calling the LLM.
- **Context cap**: 16,000 chars (~4k tokens) before sending to the LLM.
- **Chunks per source**: Max 4 (was 2).

## Prompt and Answer Quality

- **Prompt** (`fff006buildprompt`): Generic "answer from provided context" prompt. Temperature 0.1. Require direct answer + `Sources: ...` line. Answer when info is present; only say "Not found" when the answer truly cannot be determined. `num_predict` 260.
- **Debug** (`rrr002failuredbg`): Show `payload.error_message` instead of full payload for Docling failure diagnosis.

## Deploy

- `auto/deploy.sh` restarts and waits for `deployment/node-red` rollout after applying `16-node-red.yaml`, so flow changes are reseeded into `/data/flows.json`.
- Uses `rollout status` for postgres and ollama (avoids timeout from stale Completed pods).
- **Qdrant init** (`19-job-qdrant-init.yaml`): Creates `rag-docs` collection and text payload index during deploy. No manual "Create Qdrant Collection" needed.
- **Run `deploy.sh` on the Azure VM only** — this workstation does not have kubectl access to the Azure cluster.

## azurerag resource allocation (4-core VM)

The Azure VM has 4 cores (vs 16 on the rag server). Manifests use lower CPU/memory limits:

| Service   | rag (16 cores)     | azurerag (4 cores)   |
|-----------|--------------------|----------------------|
| Node-RED  | cpu 1/3, mem 1G/4G | cpu 200m/1, mem 1G/4G |
| Ollama    | cpu 2/6, mem 4G/8G | cpu 100m/500m, mem 2G/4G |
| Docling   | cpu 6/12, mem 10G/28G | cpu 2/4, mem 10G/20G |
| Qdrant    | cpu 1/4, mem 2G/8G | cpu 250m/2, mem 1G/4G |

Docling also has `DOCLING_NUM_WORKERS=1`, `OCR_THREADS=1`, and thread env vars set to reduce concurrency on the smaller VM.

## azurerag deployment workflow

- **Do not** run `deploy.sh` from this PC — kubectl cannot reach the Azure cluster.
- Workflow: commit → push → SSH to Azure VM → `git pull` → `./auto/deploy.sh` on the VM.
- Flow file: `appliance/ragtiny.json` (deploy.sh reads this and creates the Node-RED ConfigMap).

## Migration Notes

- **Dual indexing / hybrid search**: Re-create Qdrant collection (so text payload index is created) and re-ingest.
- **Text payload index**: Now created automatically by `19-job-qdrant-init` during deploy. For existing deployments, re-run `deploy.sh` or manually `PUT /collections/rag-docs/index` with `{"field_name":"text","field_schema":"text"}`.
