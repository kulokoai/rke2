# WP0 Baseline — "we didn't break anything" reference

Captured: 2026-07-04 (branch `phase0-control-plane`, commit follows WP0)
Deployment: Compose project `kuloko`, **alongside mode** (`docker-compose.yml` + `docker-compose.alongside.yml`), Caddy on :8080/:8443, serve mode (chat model hot).

Any later work package must leave this baseline intact: same containers healthy,
and the query below still returns a grounded, cited answer through the same URL.

## Container baseline (11 running; one-shots `qdrant-init`/`ollama-pull` exited 0)

```
NAME                  IMAGE                                           STATUS          PORTS
kuloko-caddy          caddy:2-alpine                                  Up              0.0.0.0:8080->8080, 0.0.0.0:8443->8443 (only service with host ports)
kuloko-docling        ghcr.io/docling-project/docling-serve:v1.22.0   Up (healthy)    5001/tcp, 8080/tcp
kuloko-docling-cpu    ghcr.io/docling-project/docling-serve:v1.22.0   Up (healthy)    5001/tcp, 8080/tcp
kuloko-node-red       nodered/node-red:latest                         Up (healthy)    1880/tcp
kuloko-ollama         ollama/ollama:0.30.7                            Up (healthy)    11434/tcp
kuloko-postgres       postgres:16-alpine                              Up (healthy)    5432/tcp
kuloko-pre-ingest     pre-ingest:latest                               Up (healthy)    8090/tcp
kuloko-qdrant         qdrant/qdrant:v1.17.1                           Up              6333-6334/tcp
kuloko-rag-ui         ragtiny-ui:latest                               Up (healthy)    3000/tcp
kuloko-sparse-embed   sparse-embed:latest                             Up (healthy)    8080/tcp
kuloko-static-files   nginx:alpine                                    Up              80/tcp
```

## Baseline end-to-end query (the regression reference)

Request (same endpoint the UI calls; Caddy `:8443` → Node-RED `/query` → Ollama embed → Qdrant hybrid → qwen2.5:14b generate):

```bash
curl -sk -X POST https://query.rag.local:8443/query \
  -H 'Content-Type: application/json' \
  -d '{"query":"What firm signed the T2 tax engagement letter and who was it addressed to?"}'
```

Response (HTTP 200 in 11.4 s):

```json
{"answer":"The T2 tax engagement letter was signed by BDO Canada LLP, and it was addressed to Michael Rogers at MIRIS Systems Inc.",
 "model":"qwen2.5:14b-instruct-q4_K_M",
 "sources":[{"source":"dlw_152026.pdf"}],
 "token_usage":{"query":{"promptTokens":19,"completionTokens":0,"totalTokens":19,"estimated":true},
                "bm25_query":{"promptTokens":1,"completionTokens":0,"totalTokens":7,"estimated":false},
                "inference":{"promptTokens":3851,"completionTokens":29,"totalTokens":3880,"estimated":false}}}
```

Pass criteria for re-verification: HTTP 200, non-empty `answer` naming **BDO Canada LLP**, non-empty `sources`.
`tests/smoke_phase0.sh` automates exactly this check.

> **WP5 update:** the direct `:8443/query` route was removed by design (gateway
> enforcement). The baseline is now re-verified two ways on every smoke run:
> (1) the same question against Node-RED on the internal network — proves
> Mike's pipeline is unchanged — and (2) the same question through the
> authenticated gateway `POST :8443/api/query` as a `query.run` user, expecting
> the identical grounded, cited answer.
