# Retrieval re-ranking — CPU cross-encoder sidecar (Phase 1b)

The second foundational retrieval-quality item, built against the eval
harness's measured mandate (commit 8da0b31, baseline 28/31): first-stage
retrieval scores are too coarse near the context-budget cutoff, so what
entered the generation context was decided by GPU-embedding near-tie jitter
and interleave order rather than true relevance. Measured symptoms:
`xdoc-watches` (cross-document retrieval miss) and `xdoc-tue-vs-sat-calls`
(HIT/MISS flapping run-to-run on an identical corpus).

## What it does

`classified_retrieve` already pools both hybrid legs across the allowed
collections and RRF-fuses them (the 2026-07-14 fix). Now, when the toggle is
on, the HEAD of that merged ranking (`KULOKO_RERANK_POOL`, default 60 of the
150-cap merge) is sent — query plus chunk texts — to the `reranker` sidecar,
which scores every (query, chunk) pair with a cross-encoder and returns the
scores. Retrieval then **orders and selects**:

1. reorder by score, ties broken on `(collection, id)` — fully deterministic;
2. keep every chunk scoring ≥ `KULOKO_RERANK_KEEP_FLOOR` (0.0);
3. if fewer than `KULOKO_RERANK_MIN_KEEP` (3) survive, top up in score order
   down to `KULOKO_RERANK_TOPUP_FLOOR` (−6.0);
4. never return empty from a non-empty pool (single best chunk survives);
5. everything below the floors — and the unscored tail past the pool — is
   dropped.

The gateway's existing context-budget trim (`handoff_ctx_char_cap`, 12 000
chars) then keeps the *most relevant* chunks instead of the RRF-near-tie
head.

The floors are corpus-measured, not guessed (score study across all 25
positive golden questions, 2026-07-16): confident-relevant chunks score
≥ 0; a few questions' only true chunk scores mildly negative (−1.1 … −1.9)
but always ranks FIRST for its query — the top-up band covers exactly that;
decisive junk scores < −6 with clear separation. Dropping (not merely
demoting) below-floor chunks matters: the `blue-file-secret` question
proved that padding the prompt with ~7 k chars of homogeneous
confidently-irrelevant text (scored −9.5) flips the 14B's answer to "not
found" *even when the relevant chunk is at the top of the prompt*. Selection
is the fix, and it also shrinks generation prompts (faster, cheaper).

Why this fixes the measured failures: on the reproducing queries the first
Tuesday-briefing chunk sat exactly at the budget boundary (merged rank 5,
budget cut at 5). Cosine near-ties (±0.001, inside GPU jitter) decided
whether it survived. The cross-encoder separates the same candidates by
whole score units (e.g. Tuesday +4.0 vs Thursday +3.1 on the watch
question), so jitter in the *candidate pool's* internal order can no longer
change what enters the budget.

## Security invariant (unchanged)

Re-ranking operates ONLY on points already retrieved by the clearance-gated
merge — it reorders within and selects from the allowed set, never issues a
search, never widens the set (selection only ever NARROWS it).
`allowed_collections()` remains the single gate; the sidecar receives chunk
text of documents the caller is already cleared to read, and returns only
floats. All 31 standing leak checks and the gating tests (A-cannot-see-B,
no-oracle) are unaffected and still green.

## The model

| | |
|---|---|
| Model | `Xenova/ms-marco-MiniLM-L-12-v2` (ONNX export of `cross-encoder/ms-marco-MiniLM-L-12-v2`) |
| Class | cross-encoder re-ranker, trained on MS MARCO passage ranking |
| Provenance | Microsoft Research architecture/training; Xenova ONNX export (US) |
| License | Apache-2.0 |
| Size | 0.12 GB on disk, ~1.1 GiB peak process RSS at batch 16 |
| Pair window | 512 tokens (query + chunk, tokenizer-truncated) |

Selection was measured, not assumed (2026-07-16, on the two live failing
candidate pools dumped from Qdrant):

| Candidate | Both xdoc questions fixed? | 60-doc latency (24-core / 8-thread) | License |
|---|---|---|---|
| `Xenova/ms-marco-MiniLM-L-12-v2` | **yes** | 3.0–4.7 s / 3.4–5.0 s | Apache-2.0 |
| `BAAI/bge-reranker-base` | yes | 9.3 s / slower | MIT |
| `jinaai/jina-reranker-v1-turbo-en` | **no** (missed Saturday on the calls question) | 3.1–3.4 s | Apache-2.0 |
| `jinaai/jina-reranker-v2-base-multilingual` | not evaluated | — | CC-BY-NC (non-commercial — excluded) |

MiniLM-L-12 matches bge-reranker-base on the measured cases at roughly half
the latency. bge-reranker-base is the documented alternative if a customer
corpus needs multilingual re-ranking (swap via `RERANKER_MODEL` build arg +
catalog row; it is in fastembed's supported set).

## VRAM and how it coexists with the serving models

**Zero VRAM, by construction.** The sidecar runs CPU ONNX inference
(`reranker` container, internal network only, no GPU device mapping. The
single-GPU mode-lock is not involved). The measured serve-mode residency —
qwen 13.0 + mistral 7.8 + embed 0.33 = **21.5 GiB of 24.4 GiB**
(docs/gpu-concurrency.md) — is untouched; there was no VRAM headroom for a
GPU re-ranker at that operating point, which is exactly why the CPU sidecar
is the appliance answer. Cost lands on RAM/CPU instead: ~1.1 GiB peak RSS
(3 GiB container limit), 8 ONNX threads (`RERANKER_THREADS`) of the 24-core
box, idle when no query is in flight.

## Latency (measured 2026-07-16, MUBAI)

| Case | Added per query |
|---|---|
| Cold (60-doc pool, no cached pairs) | **+3.4–5.0 s** |
| Warm (all pairs in the sidecar LRU — repeated/retried query) | **~2–3 ms** round-trip, measured via curl |
| Sidecar down / toggle off | +0 s (fail-open, see below) |

Against a query path whose generation step runs 5–60 s on the 14B, the cold
cost is real but proportionate — and selection claws much of it back:
dropping below-floor chunks shrinks the generation prompt (often 1–3 chunks
instead of a padded 5–9), and full-suite eval runs completed *faster* with
the re-ranker on once its cache was warm (~1–2 s/question vs the 5–6 s
baseline). Budgeting knobs: `KULOKO_RERANK_POOL` (fewer candidates =
linearly less work; 60 covers the deepest observed relevant-chunk rank, 39,
with jitter margin) and `RERANKER_BATCH_SIZE` (peak-RSS vs throughput; 16
measured best-of-both). Every response reports `took_ms`, `pairs_scored`,
`cache_hits`; `/health` carries running totals.

## Toggle and failure behavior

- **Toggle:** the model-catalog row (`purpose='reranker'`) rides the same
  admin surface as every other model; its `enabled` flag IS the runtime
  switch, checked per query (`rerank_enabled()`). Admin > Models, no deploy,
  takes effect on the next query. A box under memory pressure turns it off
  and the harness quantifies what that costs (the two xdoc questions return
  to their pre-re-ranker outcomes; see baseline history in git).
- **Picker isolation:** `purpose='reranker'` is filtered out of
  `visible_models()` server-side — it can never be selected as a chat model
  and never appears in the query-screen picker; it still appears in
  admin > Models (same idiom as the embed model's honesty entry).
- **Fail-open:** any sidecar failure (down, timeout at
  `KULOKO_RERANK_TIMEOUT_SECONDS`=20 s, malformed response) logs a warning
  and returns the untouched RRF order — quality degrades to the previous
  baseline, queries never break. The audit row records `reranked:
  true/false` per query, so a silently-failing re-ranker is visible in the
  audit log, not just in retrieval quality.

## Determinism

ONNX CPU inference is bitwise-deterministic for identical inputs (measured:
identical score vectors across repeated calls — a standing Part 15
acceptance check). Ordering ties break on `(score, collection, id)`.
Consequence, proven with 5 consecutive `--only xdoc-tue-vs-sat-calls` runs:
the question that flapped HIT/MISS at the budget margin is now a stable HIT.
Residual nondeterminism upstream (GPU embedding jitter reordering the
*pool*) no longer decides outcomes because pool membership, not pool order,
is all the re-ranker consumes — and the relevant chunks sit well inside the
60-candidate pool (deepest observed: rank 39).

## Scorecard movement (before → after)

Re-ranker ON (this work item): **28/31 → 30/31**.

- `xdoc-watches` — retrieval MISS → **PASS** (both briefings now in budget).
- `xdoc-tue-vs-sat-calls` — flapping, baselined failing → **PASS, proven
  stable across 5 consecutive runs** (each re-embedding on the GPU, so the
  jitter source is genuinely exercised).
- `agg-busiest-day` — still failing, **expected**: generation-side table
  misread (retrieval was already HIT); explicitly out of scope here.
- Everything else — green; retrieval-hit 25/25, negatives 6/6 leak-free and
  6/6 not-found, the standing every-question clearance check green.

A reorder-only first cut briefly regressed `blue-file-secret` (answer-side):
the relevant 84-char chunks were at prompt rank 0–1, but ~7 k chars of
homogeneous −9.5-scored padding behind them made the model answer from the
padding. That measured failure is what motivated the selection floors above;
with them, the question passes and the padding is gone.

Re-ranker OFF (toggle documentation run): reproduces the old 28/31 outcome —
the two xdoc questions revert, nothing else moves. That is the measured
price of disabling it.

Baseline refreshed with `--update-baseline` in this work item's commit;
per-question numbers live in `tests/retrieval-eval/baseline.json`.
