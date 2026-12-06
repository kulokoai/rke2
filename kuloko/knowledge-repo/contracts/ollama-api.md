# Inference API Contract (llama.cpp 1.0 + Ollama-compat)

The GPU engine is **llama.cpp v1.0** (`deployment/llamacpp`). Existing RAG
callers keep the Ollama-shaped HTTP API via the `ollama-compat` sidecar.

## Base URLs in-cluster

- Compat (Ollama dialect): `http://llamacpp:11434` (also aliased as `http://ollama:11434`)
- Native OpenAI-compatible: `http://llamacpp:8080/v1`

## Embeddings Endpoint

- `POST /api/embeddings` (single) or `POST /api/embed` (batch)

Request shape:

```json
{
  "model": "nomic-embed-text-v1.5.f16.gguf",
  "prompt": "<text>"
}
```

Batch (`/api/embed`):

```json
{
  "model": "nomic-embed-text-v1.5.f16.gguf",
  "input": ["<text>", "<text>"]
}
```

Flow assumptions:

- Response has `embedding` (single) or `embeddings` (batch) arrays.
- Embedding dimension is compatible with Qdrant vector size `768`.

Safeguards in flow:

- Chunk text truncated to 6000 chars before embedding call.

## Generation Endpoint

- `POST /api/generate`

Request shape:

```json
{
  "model": "gemma-4-12b-it-qat-q4_0.gguf",
  "stream": false,
  "options": {
    "temperature": 0.1,
    "num_predict": 260,
    "num_ctx": 8192
  },
  "prompt": "<rag_prompt>"
}
```

Flow assumptions:

- Response has `response` string.
- Optional `error` field may be returned.

## Model IDs

Model IDs are **GGUF filenames** (or multimodal subdirectory names) under
`/models` on `pvc-llamacpp`. They are not Ollama library tags.

## Runtime Risks

- Large model calls may exceed default timeouts.
- Missing GGUF download causes empty/error responses.
- GPU/VRAM limits can cause slow or failed generation; use `LLAMA_MODELS_MAX=1` on 12 GB cards.
