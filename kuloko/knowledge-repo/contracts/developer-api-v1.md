# Developer API v1 (VS Code / automation)

Machine-to-machine access to the **code** RAG stack (`rag-code` + `deepseek-coder-v2`).

## Authentication

```http
Authorization: Bearer gbox2_<secret>
```

Keys are created via bootstrap (`developer-api` Kubernetes secret + DB seed) or `POST /api/admin/developer-keys` (admin session).

Scope: `rag:code` (default).

## Endpoints

| Method | Path |
|--------|------|
| GET | `/api/v1/rag/code/health` |
| POST | `/api/v1/rag/code/search` |
| POST | `/api/v1/rag/code/query` |
| POST | `/api/v1/rag/code/ingest` |
| GET | `/api/v1/rag/code/documents` |

See [vscxo.md](../../vscxo.md) for Windows workstation setup.

## Implementation

- BFF: `ui/src/app/api/v1/rag/code/*`
- Auth: `ui/src/lib/developer-api/apiKey.ts`
- Search: direct Ollama embed + Qdrant `rag-code` (`OLLAMA_BASE_URL`, `QDRANT_BASE_URL`)
- Query/ingest: proxy to existing Node-RED `/query` and upload pipeline
