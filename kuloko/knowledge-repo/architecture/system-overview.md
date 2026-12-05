# System Overview

## Purpose

`ragtiny` is a Node-RED based RAG pipeline that:

- Ingests files from shared storage
- Converts files to text via Docling
- Chunks and embeds text via Ollama
- Stores vectors and payload metadata in Qdrant
- Serves query and upload HTTP endpoints

## Major Components

- **Node-RED flow host**
  - Executes orchestration logic in `flows.json`.
- **Docling service**
  - Async conversion endpoint for source file extraction.
- **Ollama service**
  - Embeddings: `nomic-embed-text`
  - Generation: `qwen2.5:14b` (general), `deepseek-coder-v2:16b` (code)
- **Qdrant service**
  - Collections: `rag-docs` (general), `rag-code` (code)
  - Vector size: 768
  - Distance: Cosine
- **Shared file storage**
  - `/mnt/data/shared/rag-files/landing`
  - `/mnt/data/shared/rag-files/pending`
  - `/mnt/data/shared/rag-files/processed`
  - `/mnt/data/shared/rag-files/failed`

## End-to-End Dataflow

1. **Upload path**
   - `POST /upload` saves uploaded file to `landing/`.
   - If file is PDF, flow runs `qpdf --split-pages` and writes page PDFs into `pending/`.
2. **Ingestion path**
   - Timer lists `pending/` every 60s.
   - Files are rate-limited and deduplicated by in-flight lock.
   - File sent to Docling async conversion.
   - Poll loop checks conversion status.
   - On success: retrieve result, clean/chunk text, embed chunks, upsert into Qdrant.
   - After final chunk upsert: move source file to `processed/`.
   - On failure: move source file to `failed/`.
3. **Query path**
   - `POST /query` parses query options and embeds user query.
   - Performs hybrid retrieval in Qdrant (vector and keyword-filtered vector).
   - Merges retrieval lists via reciprocal rank fusion (RRF).
   - Builds constrained prompt and calls Ollama generation.
   - Returns JSON answer + selected model + optional deterministic sources.

## Key Design Choices

- **Async conversion with polling**
  - Better resilience for large PDFs compared to sync convert.
- **Dual indexing for short docs**
  - Full document plus fragments improves both direct fact retrieval and holistic summarization.
- **Hybrid retrieval**
  - Vector search combined with keyword-filtered retrieval improves precision.
- **Deterministic billing mode**
  - For “total billed amount” intents, performs extraction/summing without LLM hallucination risk.
- **Filesystem state machine**
  - Physical file movement (`pending -> processed|failed`) is the ingestion state indicator.

## Known Constraints

- Uses shell tools (`bash`, `qpdf`, `mv`) and Linux-like paths.
- In-flight lock is memory-backed flow context (not persisted across redeploy/restart unless configured).
- Point IDs are deterministic SHA-256 UUIDs based on `collection:source:chunk_index`.
- Missing centralized metrics/alerts; current observability is debug-node and warnings.
