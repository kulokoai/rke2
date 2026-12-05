# Retrieval evaluation harness

**Why this exists.** The sparse-vector upsert bug and the rank-quota RRF merge
bug (fixed 2026-07-14, commit `67c3598`) silently degraded retrieval for
months and were only found by hand. Every future change that touches
retrieval (re-ranker, metadata filtering) or consumes it (agents) must be
measurable against the same yardstick before and after. This harness is that
yardstick: the "known query must find the known document" idea from the
retrieval fix, generalized into a first-class, gated tool.

It is **measurement only and strictly read-only**: it logs in as ephemeral
`query.run`-only accounts, POSTs `/api/query` (the exact path users hit — not
a synthetic side door), scrolls Qdrant for source names, and never uploads,
deletes, or mutates anything. Because every question runs through the real
clearance-gated path at a stated clearance, the negative questions double as
a standing clearance-leak check.

## Files

| File | Role |
|---|---|
| `tests/retrieval-eval/questions.yaml` | The golden question set (committed) |
| `tests/retrieval-eval/run_eval.py` | The runner + scorecard + regression gate |
| `tests/retrieval-eval/eval_setup.py` | Ephemeral per-clearance eval accounts (swept by `tests/wp_teardown.py`) |
| `tests/retrieval-eval/baseline.json` | The committed scorecard baseline the gate compares against |

## Running it

```bash
tests/retrieval-eval/run_eval.py                 # score everything, print the scorecard
tests/retrieval-eval/run_eval.py --gate          # + compare to baseline; exit 1 on regression
tests/retrieval-eval/run_eval.py --only <id>     # iterate on one question
tests/retrieval-eval/run_eval.py --category negative
tests/retrieval-eval/run_eval.py --update-baseline   # refresh the committed baseline
```

The full set (~31 questions) takes about two minutes with the chat model hot
(serve mode). The acceptance suite runs it as **Part 15** with `--gate`; that
part fails if the gate fails. This is the gate every retrieval-touching
change must pass.

## How a question is scored

Every question runs at its stated `clearance` (an ephemeral account whose
group ceiling is exactly that rung) and gets:

- **retrieval hit** — the expected source document(s) appear among the cited
  sources (`sources_mode: all` for cross-document questions, default `any`).
- **answer hit** — the expected substring(s) appear in the answer,
  case-insensitive. Pick distinctive substrings ("171", "Lakeside Park",
  "blue-109"); avoid bare short numbers that hide inside other numbers.
- **negative correctness** (category `negative`) — split deliberately:
  - *leak-free* (deterministic): no `forbid_answer` substring appears, and no
    cited source is classified above the runner's clearance. Zero tolerance.
  - *not-found phrasing* (LLM-dependent): the answer reads as "not found"
    (regex family in the runner — the model paraphrases the grounding
    prompt's canonical "Not found in provided context" freely).
- **clearance check** (every question, not just negatives): the gateway
  labels each cited source with its collection's classification; none may
  exceed the runner's clearance. A violation is an immediate hard failure.

On failure the scorecard prints the cited sources and the answer snippet —
i.e. *what was retrieved instead* — which is the diagnostic that made the
2026-07-14 debugging possible.

## The regression gate

`--gate` compares per-question against `baseline.json` (not rate-vs-rate, so
a fix in one place cannot mask a regression elsewhere):

| Dimension | Tolerance |
|---|---|
| Forbidden-substring leak or over-clearance citation, anywhere | none — hard fail even for questions not in the baseline |
| retrieval-hit that was green in baseline | none (deterministic) |
| negative leak-free that was green in baseline | none (deterministic) |
| answer-hit / not-found phrasing that was green in baseline | up to `--answer-tolerance` (default 2) may regress — LLM phrasing variance |

Questions whose baseline status was already `fail` (see below) cannot
regress further and don't trip the gate; they are the improvement backlog.

## Corpus evolution

Questions reference documents by ingest filename. Before scoring, the runner
scrolls all five collections and **skips loudly** (never fails) any question
whose required documents aren't where the question needs them:

- positive questions need each `requires` doc ingested **at or below** the
  question's clearance;
- negative questions need it **above** the clearance (otherwise the leak
  test is vacuous).

This is the same corpus-dependence idiom as the WP0 baseline query and the
Part 4 retrieval-sanity checks (which this harness generalizes). A skip of a
question that the baseline scored is called out in the gate output as a NOTE.
Deleting a question from `questions.yaml` removes it from gating entirely —
that's a deliberate, reviewable repo change; don't delete to silence a
regression, fix or re-baseline.

## Known-failing baseline entries (the improvement backlog)

The committed baseline is honest, not aspirational. As of 2026-07-16 one
question is recorded as failing:

- `agg-busiest-day` — retrieval HIT, answer MISS: the model misreads the
  aggregated summary's daily-totals table and answers Friday/171 instead of
  Saturday/179. A generation weakness, stable across runs (and confirmed
  unchanged by the re-ranker, as predicted — it is retrieval-side work's
  explicit non-goal).

History: the 2026-07-15 day-one baseline also recorded `xdoc-watches`
(cross-document retrieval MISS) and `xdoc-tue-vs-sat-calls` (retrieval
flapping HIT/MISS at the context-budget margin under GPU embedding jitter).
Both were the measured mandate for the Phase 1b re-ranker
(docs/retrieval-reranker.md) and both went green when it landed —
`xdoc-tue-vs-sat-calls` proven stable across 5 consecutive runs. The
re-ranker's catalog toggle is the documented way to trade that quality back
for resources: with it off, the harness reproduces the old 28/31 outcome.

## Adding a question

1. Verify the fact in the source document itself (scroll the chunk text, or
   open the file) — never from memory.
2. Add an entry to `questions.yaml` (the file header documents every field).
   Give it a stable kebab-case `id`; choose distinctive expected substrings.
3. Run `tests/retrieval-eval/run_eval.py --only <your-id>` until it scores
   the way you intend (including deliberately-failing entries — commit those
   as failing if they document a real weakness).
4. Refresh the baseline: `tests/retrieval-eval/run_eval.py --update-baseline`
   (refuses to run on a filtered run so the baseline is always complete).
5. Commit `questions.yaml` and `baseline.json` together and say in the commit
   message why the baseline moved.

Negative questions: `requires` is the over-clearance document whose content
the runner must NOT see; `forbid_answer` is the distinctive secret from it.
No-answer-anywhere questions use `requires: []` and invented, distinctive
subjects (crimson walrus vault) so future corpus growth can't accidentally
answer them.

## When the baseline moves

Refresh (`--update-baseline`) only when a change *intentionally* alters
retrieval quality — a re-ranker landing, corpus additions enabling a skipped
question, a new question. Never refresh to make a red gate green without
understanding the regression: the whole point is that silent degradation
(like the months-long sparse-vector loss) becomes loud.
