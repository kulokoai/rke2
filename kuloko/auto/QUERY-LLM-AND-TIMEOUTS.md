# Query path: LLM sizing and HTTP timeouts

This note describes how **Ollama**, **Node-RED** (`appliance/ragtiny.json`), and **Traefik** work together for `/query`, especially for larger chat models (14B) on a **single GPU** (for example 16 GB VRAM).

## Model selection (RAG UI → Node-RED)

The UI sends `vector_store` as `general` or `code`. The **extract query** function in `ragtiny.json` sets `msg.query_opts.chat_model` accordingly. The **build prompt** function maps it to Ollama model names:

| vector_store | chat_model         | Ollama model                                      |
|--------------|--------------------|---------------------------------------------------|
| `general`    | `14b`              | `qwen2.5:14b-instruct-q4_K_M`                     |
| `code`       | `deepseek-coder-v2`| `deepseek-coder-v2:16b-lite-instruct-q4_K_M`      |

Embeddings use `nomic-embed-text:137m-v1.5-fp16` (F16). See `NOTES.md` § AI Models for quant rationale on 24 GB GPU + Docling time-slicing.

GGUF models are downloaded by `21-job-llamacpp-pull.yaml` into `pvc-llamacpp`.

## llama.cpp pod memory (`12-llamacpp.yaml`)

The Ollama **container memory limit** is **not** GPU VRAM; it caps **host RAM** visible to the process. Large chat models still need enough **host** memory for the runner, mmap, and buffers. A very low limit (historically **4 Gi**) can cause OOM, thrashing, or bad CPU offload behavior on **14B**, which looks like a request that never completes.

Current intended settings:

- **requests.memory**: `4Gi` (scheduling)
- **limits.memory**: `24Gi` (room for large models)

Ensure the **node** has enough free RAM to honor the limit alongside other pods. If the VM is tight on system RAM, lower the limit (for example **16Gi**) rather than starving the whole node.

GPU: **runtimeClassName: nvidia**, **nvidia.com/gpu: "1"** in requests and limits (time-slicing shares the physical GPU with Docling). See **auto/GPU-TROUBLESHOOTING.md** if host `nvidia-smi` shows no `ollama` process.

## Node-RED: context and generation options (`appliance/ragtiny.json`)

For **14b** only, the **build prompt** node:

- Caps retrieved context length at **10 000 characters** (smaller models still use **16 000**), to avoid oversized prompts and KV-cache pressure on the GPU.
- Passes **`num_ctx: 3072`** in the Ollama `options` object so the context window (and KV cache sizing) stay bounded.

The **llama generate** HTTP request node (`fff007ollamagenerate`) uses a **600 000 ms** (10 minute) timeout so long-running generations can finish without Node-RED aborting first.

`deploy.sh` seeds flows from `appliance/ragtiny.json` into the `node-red-flows` ConfigMap.

## Traefik: backend timeouts (`30-ingress.yaml` + `16-node-red.yaml`)

By default, Traefik’s transport to backends can wait indefinitely for **response headers**. For a blocking JSON `/query`, that matches “spin forever” if something downstream hangs.

This stack adds:

1. A **`ServersTransport`** named **`query-long-timeout`** in namespace **`rag`** (`30-ingress.yaml`), with:
   - **`dialTimeout`**: `30s`
   - **`responseHeaderTimeout`**: `660s` — time to receive response headers from the backend after the request is sent. For non-streaming responses, this effectively bounds the whole request. **660 s** is slightly above Node-RED’s **600 s** so Node-RED can return an error body before Traefik cuts the connection.
   - **`idleConnTimeout`**: **`24h`** — long enough that Traefik does not close **idle** connections to Node-RED during normal editor use. A short value (for example **120 s**) breaks the **Node-RED editor** at **`nodered.rag.local`** (WebSockets). **`0s`** was tried to mean “no timeout”; some Traefik builds mishandle zero and **drop connections immediately**, so the stack uses **`24h`** instead.

2. The same annotation on a **second** Service, **`node-red-query`** (`16-node-red.yaml`), which selects the **same** Node-RED pods as **`node-red`**.

   `traefik.ingress.kubernetes.io/service.serverstransport: rag-query-long-timeout@kubernetescrd`

   **Why two Services:** The long **`ServersTransport`** is only needed for **`/query`** and **`/upload`** (slow HTTP). The **Node-RED editor** (**`nodered.rag.local`**) uses **WebSockets**; attaching that transport to **all** Node-RED traffic caused **unstable editor connections**. Ingress routes **`/query`** and **`/upload`** to **`node-red-query`**; the editor host uses plain **`node-red`** (default Traefik transport).

### Tuning

- To have Traefik fail **before** Node-RED (for example HTTP **504**), set **`responseHeaderTimeout`** **below** `600s`.
- To allow longer generations, raise both the Node-RED HTTP node timeout and **`responseHeaderTimeout`** together.

## Applying changes

On the cluster (paths relative to this repo’s `auto/` directory):

```bash
kubectl apply -f 12-llamacpp.yaml
kubectl -n rag rollout restart deployment/ollama

kubectl apply -f 16-node-red.yaml
kubectl apply -f 30-ingress.yaml
```

For flows, use **`deploy.sh`** (or recreate the `node-red-flows` ConfigMap from `appliance/ragtiny.json` and restart Node-RED) so the cluster matches the repo.

## RAG UI (BFF) timeouts

The Next.js BFF (`ui/src/lib/api/nodeRedProxy.ts`) proxies `/api/query` and `/api/query/stream` to `http://node-red:1880/query` with **660 s** socket/header timeouts (aligned with Traefik `responseHeaderTimeout`).

`rag-ui` Service uses the same **`rag-query-long-timeout`** ServersTransport as `node-red-query` so Traefik does not cut `/api/query/*` at a default ~90 s while Node-RED is still working.

After deploy, **`GET /api/health/pipeline`** (authenticated) probes Node-RED, Ollama embed, Qdrant `rag-code`/`rag-docs`, and lists pulled models.

## Troubleshooting quick checks

- **`kubectl -n rag logs -l app=ollama -f`** — load errors, OOM, or model errors. A **`POST "/api/generate"` → 500 after ~2m** usually means VRAM contention (14B + ingest embeds on a 16 GB card). Check `nvidia-smi` during the query.
- **`kubectl -n rag exec deploy/ollama -- nvidia-smi`** — VRAM use while a query runs (watch during the `generating` stage in the UI).
- **`kubectl -n rag logs deploy/node-red -f | grep -E '\[query\]|relevance gate|embedded|generating|Embedding failed'`** — see whether the pipeline reaches Qdrant/Ollama generate, or the relevance gate skipped the LLM (`bestVec=… min=0.35`).
- **`kubectl -n rag logs deploy/rag-ui -f | grep '\[query'`** — BFF proxy errors include `durationMs` and formatted socket errors.
- **`ollama list`** inside the Ollama pod — confirm chat models are present and names match the table above.

### Generate errors and weak retrieval

- **`patch-flows-query-reliability.cjs`** wires **`fff007ollamagenerate` errors → `format response`**, so Ollama 500/timeout returns an SSE **`answer`** frame instead of a silent stream drop.
- **`QUERY_MIN_VECTOR_SCORE`** (default **0.35**): hybrid search tracks vector-leg cosine scores in merge RRF. Keyword-only junk hits skip the LLM and return **`No matching documents.`** instantly.
- **`QUERY_KEYWORD_MIN_MATCHES`** (default **2**): keyword leg requires that many distinct tokens match chunk text (AND). Complements the vector gate; patch: **`patch-flows-keyword-retrieval.cjs`**.
- **16 GB GPU profile** (e.g. RTX 5060 Ti): see **`auto/custom.conf.example`** — `OLLAMA_NUM_PARALLEL=2`, `OLLAMA_NUM_CTX=4096`, `QUERY_MAX_CTX_CHARS=8000`, lower ingest inflight/batch.

A failure at **~10 minutes** in the UI with an Ollama **500 @ ~2 minutes** in logs means: generate failed quickly, but the SSE stream had no **`answer`** frame (fixed by the reliability patch). If the UI never shows a **`generating`** stage, redeploy flows so `patch-flows-streaming-ragtiny.cjs` has been applied (SSE stage frames).
