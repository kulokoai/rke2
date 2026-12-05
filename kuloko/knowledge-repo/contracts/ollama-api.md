# Ollama API Contract

## Base URL in Flow

- `http://ollama:11434`

## Embeddings Endpoint

- `POST /api/embeddings`

Request shape:

```json
{
  "model": "nomic-embed-text",
  "prompt": "<text>"
}
```

Flow assumptions:

- Response has `embedding` array.
- Embedding dimension is compatible with Qdrant vector size `768`.

Safeguards in flow:

- Chunk text truncated to 6000 chars before embedding call.

## Generation Endpoint

- `POST /api/generate`

Request shape:

```json
{
  "model": "qwen2.5:3b|7b|14b",
  "stream": false,
  "options": {
    "temperature": 0.1,
    "num_predict": 260
  },
  "prompt": "<rag_prompt>"
}
```

Flow assumptions:

- Response has `response` string.
- Optional `error` field may be returned.

## Model Selection Logic

- Default `qwen2.5:3b`.
- Optional request overrides:
  - `chat_model: 7b|14b`
  - or `use_7b: true`

## Runtime Risks

- Large model calls may exceed default timeouts.
- Missing local model download causes empty/error responses.
- GPU/VRAM limits can cause slow or failed generation.

## Hardening Recommendations

- Add endpoint health checks (`/api/tags` or equivalent).
- Introduce model fallback chain (14b -> 7b -> 3b).
- Log token and latency metrics for generation requests.
