# Kuloko appliance — diagnostic context (starter)

This file lives in `/home/rag/diag-harness` with the other standing docs.
`install.sh` copies the core project markdown here; add more `.md` files for
the problem you are debugging. Site deploy overrides load from
`~/repos/kuloko/auto/custom.conf` (prefer live path over the install copy).

## What Kuloko is

Sovereign on-premise RAG appliance for police / public sector: one box, one GPU,
air-gap-capable. Control plane in k3s namespace `rag`. Gateway (Traefik) is the
only host-published surface; Ollama, Qdrant, Docling, Node-RED are internal.

## Commands

See **COMMANDS.md** — that file is authoritative. Do not improvise beyond it.

Ollama is `deploy/ollama` / `ollama:11434` in-cluster (port-forward from host).
Prep video timing is **`audit_log`**, not a fake path or `kuloko-ingest`.

## GPU phases on Prep (workstation)

1. Transcribing — Whisper CUDA (Video Decode often 0%)
2. Scenes/scanning — ffmpeg `-hwaccel` (Video Decode high)
3. Reading-text — RapidOCR **CPU only** (GPU idle by design)
4. Describing — VL on GPU again
