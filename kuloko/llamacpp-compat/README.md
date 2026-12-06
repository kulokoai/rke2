# llama.cpp Ollama-compat facade

Stdlib Python HTTP facade that exposes Ollama-shaped routes used by Kuloko RAG
(` /api/embed`, `/api/embeddings`, `/api/generate`, `/api/chat`, `/api/tags`)
and forwards them to llama.cpp's OpenAI-compatible server (`/v1/*`).

- Deployed as sidecar `ollama-compat` in `auto/12-llamacpp.yaml`
- Seeded into ConfigMap `llamacpp-compat` by `auto/deploy.sh`
- Upstream: `LLAMACPP_URL` (default `http://127.0.0.1:8080`)

`pull_models.py` is mounted into Job `llamacpp-pull-models` to download GGUFs.
