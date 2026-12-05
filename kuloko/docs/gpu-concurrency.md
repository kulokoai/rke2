# GPU concurrency & VRAM — measured (WP1a-4)

Measurement log for the Starter-tier model catalog (phase1-decisions.md D4:
figures come from measurement, never estimates). `model_catalog.vram_mb` /
`num_ctx` are set from this table.

> **Every figure and every concurrency claim in this document holds ONLY at
> the stated `num_ctx`.** Context length, not weights, dominates VRAM (see
> Finding 1). A residency or concurrency statement without its context
> window is meaningless and must not be quoted to a customer.

**Rig:** MUBAI dev box — RTX 4000 Blackwell class, 24 GB (24467 MiB usable),
Ollama 0.30.7, `OLLAMA_NUM_PARALLEL=6`, `OLLAMA_KEEP_ALIVE=30m`,
`OLLAMA_MAX_LOADED_MODELS` unset (Ollama default). Serve mode (mode-lock:
chat model hot). Measured 2026-07-07 via `ollama ps` + `nvidia-smi` after a
short `/api/generate` at the stated `num_ctx`.

## Per-model residency (solo, at the stated num_ctx)

| Model (tag) | num_ctx | Residency | Placement | Solo eval rate |
|---|---|---|---|---|
| `qwen2.5:14b-instruct-q4_K_M` | 4096 | **13.0 GB** | 100% GPU | 51.5 tok/s¹ |
| `mistral:7b-instruct-v0.3-q4_K_M` | 4096 | **7.8 GB** | 100% GPU | ~100 tok/s |
| `deepseek-coder-v2:16b-lite-instruct-q4_K_M` | 4096 | **17 GB** | 100% GPU | 166 tok/s |
| `deepseek-coder-v2:16b-lite-instruct-q4_K_M` | **32768 (its default)** | **70 GB** | **30% GPU / 70% CPU** | **21 tok/s** |
| `nomic-embed-text:137m-v1.5-fp16` | 2048 | 0.33 GB | 100% GPU | n/a (embed) |

¹ measured with Mistral idle-resident alongside (the realistic serve state).

## The two-model concurrency pair — MEASURED (at num_ctx 4096)

`qwen2.5:14b` + `mistral:7b-v0.3` + the embed model, all resident at once:

| | |
|---|---|
| Total GPU memory | **21.5 GiB of 24.4 GiB** (13.0 + 7.8 + 0.33 + runtime) |
| Placement | all three **100% GPU** — no CPU spill |
| Reload on switch | **none** (load_duration 22–124 ms — truly co-resident) |
| Concurrent throughput (both answering simultaneously) | qwen **20.7 tok/s** + mistral **37.0 tok/s** |
| Solo throughput (other model idle-resident) | qwen 51.5 tok/s; mistral 99.4 tok/s |

Two users on two different models at the same time is real on Starter
hardware **with this pair at ctx 4096**. Under simultaneous load each model
runs at roughly 40% of its solo rate (SM contention — expected); both
remain comfortably interactive. Mistral 7B v0.3 chosen per the D4 brief:
Apache-2.0, Mistral AI (France) — clean, sovereignty-conscious provenance
for a police buyer.

## Findings

1. **Context length, not weights, dominates VRAM.** The same deepseek-coder
   weights are 17 GB at ctx 4096 but 70 GB total at the model's own 32k
   default — a 70% CPU spill and an 8× throughput collapse (166 → 21 tok/s).
   Any pipeline path that loads a model WITHOUT pinning `num_ctx` inherits
   the model's default and can silently fall off the GPU. This is why the
   catalog carries `num_ctx` next to `vram_mb`, and why this document
   states the context window beside every claim.
2. **The 13 GB + 17 GB pair does not co-reside** (30 GB > 24 GB, at ctx
   4096). Ollama handles it gracefully — no OOM, no error: concurrent
   requests are served by **swapping** (evict + load, ~4–5 s per switch
   with warm disk cache). Correct but thrashy under multi-user load; fine
   for occasional cross-model use (e.g. the code model).
3. **The 13 GB + 7.8 GB pair DOES co-reside** (see table above) — this is
   the Starter two-model configuration. Headroom left at ctx 4096:
   ~2.9 GiB; do not spend it on a third chat model without re-measuring.
4. **Embed model must stay resident** (ingest + retrieval path). It is tiny
   (0.33 GB) but Ollama will still evict it under pressure; it reloads in
   well under a second. In the catalog it is `enabled=false` (admin-visible,
   never user-selectable).
5. **Mode-lock interaction:** all of the above ran in serve mode without
   touching `mode.sh` — model residency is arbitrated inside Ollama's
   single GPU allocation; the ingest/serve arbitration is unaffected.
   (Re-verify on the production box per the bare-metal checklist.)

## Context budgets (third measured catalog figure, added 2026-07-08)

`model_catalog.ctx_char_budget` caps the retrieval context CHARACTERS the
query pipeline hands each model, and conversation history is charged
against the same budget. Why per-model: the same ~8,600-char prompt is
~3,263 tokens for qwen but ~3,817 for mistral (denser tokenizer on
structured text) — a one-size handoff parked the 7B against its 4,096
window, where Ollama truncates SILENTLY past the edge
(prompt_eval_count pins at num_ctx-1 and grounded answers fail for ANY
model) and small-model recall degrades just under it. Measured seeds:
qwen 8,000 / mistral 6,000 / deepseek 8,000 — set from grounded-recall
probes, not guesses, like every other figure in this file. Measure a new
candidate's budget the same way before enabling it.

## The re-ranker is deliberately NOT in this budget (added 2026-07-16)

The Phase 1b retrieval re-ranker (`Xenova/ms-marco-MiniLM-L-12-v2`, catalog
purpose `reranker`) runs CPU ONNX inference in the `reranker` sidecar —
**vram_mb 0 is a measured truth, not a stub**. The 21.5 GiB serve pair
above left no VRAM headroom for a GPU re-ranker, so the appliance answer is
to spend RAM/CPU instead: ~1.1 GiB peak RSS (3 GiB container limit), 8 ONNX
threads, measured +3.4–5.0 s per cold 60-candidate re-rank and ~milliseconds
when the pair-cache is warm. Full measurement log and the model-selection
table: docs/retrieval-reranker.md. Its catalog `enabled` flag is the
runtime toggle (admin > Models) — nothing here changes when it flips.

## Open (to close with Mike's shortlist review)

- Whether Mistral 7B v0.3 is the final 8B-class pick or a placeholder for
  the shortlist conversation (grounded-RAG quality vs alternatives) — the
  measurement harness above applies to any candidate.
- Whether to set `OLLAMA_MAX_LOADED_MODELS=2` (3 incl. embed) explicitly
  once the shortlist is fixed — make the residency contract deliberate
  instead of Ollama-default.
- KV growth per parallel slot (`OLLAMA_NUM_PARALLEL` 6 → is 13 GB for the
  14B partly reclaimable by dropping to 4?).
- Re-run the co-residency table on production hardware before any customer
  demo quotes it.
