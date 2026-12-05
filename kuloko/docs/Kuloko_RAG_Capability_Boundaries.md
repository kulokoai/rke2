# Kuloko — RAG Capability Boundaries

*What the retrieval system does well, what it doesn't, and why. For demo scoping and Phase 2+ planning.
As of 2026-07-12, established by systematic hand-testing at the end of Phase 1b.*

## The one-line summary

Kuloko answers questions **about the content of narrative documents**. It is
**not** a spreadsheet-analysis or data-computation tool. This is a property of
retrieval-augmented generation (RAG) itself, not a defect in the build —
ingestion, classification, and retrieval all work correctly.

## What works well (demo these)

* **Narrative documents** — reports, memos, policies, statements, agreements,
requirements docs. RAG excels at "find and synthesize information from prose."

  * *Proven:* a Word requirements doc returned a rich, accurate, grounded
summary; a translation prompt (Afrikaans -> English) correctly found a
planted secret in both languages.
* **Cross-document synthesis** across the classified corpus, at or below the
user's clearance.
* **Grounded, cited answers** — the system says "not found" rather than
hallucinating when content isn't present (verified repeatedly).

## What works poorly, and why (do NOT demo as strengths)

### Spreadsheets (XLSX) — structured / tabular data

* **Symptom:** "How much was spent on Microsoft services in 2025?" returned
"not found"; naming the file retrieved raw transaction rows but no total.
* **Why:** (1) A spreadsheet ingested for RAG becomes a flat wall of text rows —
the table structure that made it a spreadsheet is gone. (2) Chunking splits
the rows across \~512-token pieces, so any one chunk holds only *some* rows.
(3) Aggregation questions ("how much," "total," "average") require **arithmetic
over the full dataset** — RAG retrieves text fragments, it does not compute
over data. Asking RAG to total a column is asking the wrong tool.
* **This is universal to RAG**, not specific to Kuloko.

### Presentations (PPTX) — visually-laid-out content

* **Symptom:** "What tools contribute to project chaos?" returned a terse
"scattered tools" from all three models — a weak, fragmentary answer.
* **Why:** A slide conveys meaning through layout, grouping, and the pairing of
text with visuals. Extraction flattens it into disconnected phrases, stripping
the spatial context that made the slide meaningful. The fragment is retrieved;
the fuller meaning is lost.

### Comparison/aggregation across retrieved figures — the boundary in prose too

*(Added 2026-07-22 at Phase B close-out — the boundary made concrete by a
real failure, and how the research agent now handles it.)*

The XLSX case above suggests the boundary is about spreadsheets. It is not:
**the same limit applies to figures sitting in perfectly ordinary narrative
documents.** The model retrieves each figure reliably; it cannot reliably
*rank, compare, or sum across them*.

* **The worked example (real, WP-B2 hand checkpoint, 2026-07-21):** the
NVPRS daily briefings and the aggregated summary state the daily
calls-for-service figures plainly — Tue 129, Wed 106, Thu 148, Fri 171,
Sat 179. Asked "which was the busiest day," the pre-guardrail research
agent produced a confident, **cited, wrong** answer: *"Friday, 17 July,
with 179 calls"* — Friday's day-label conflated with Saturday's count
(truth: **Saturday = 179**; Friday = 171). Every input figure was retrieved
correctly; the comparison step invented the pairing. A confident,
authoritative-looking, cited-but-wrong claim is *worse* than a hedge,
because a reader trusts it.
* **The contrast that defines the boundary:** the same model, same corpus,
same day answers single retrieved facts verbatim ("falcon-207"; "733 total
calls" — a figure PRE-COMPUTED in the summary document) and honestly says
"could not determine" when content is absent. The failure is narrow and
specific: **computing across retrieved values.**

**How the research agent handles it now (the WP-B2 comparative guardrail —
`docs/Kuloko_WPB2_Comparative_Guardrail_Brief.md`):** the pipeline never
asks the model to *assert* a comparison, only to *show* one:

1. **Plan-time tagging** — every sub-question is tagged `factual` or
`comparative` (model tag OR a shared vocabulary backstop; biased toward
`comparative` when unsure), recorded in the audited plan before any
retrieval.
2. **Enumeration, not conclusion** — a comparative sub-question retrieves
normally but the generation step *lists* the underlying figures
("Tuesday 14 July: 129 calls"), each with its citation.
3. **The amber "UNVERIFIED COMPARISON" chip** — the brief renders the
cited figures list, and any conclusion appears only behind the chip
("verify against the figures"). Structurally there is no render path for
a bald ranking claim — in a comparative section, in the summary, or in
any paragraph (superlative claims are chipped wherever they appear).

The same busiest-day question now yields the five figures, cited, plus a
flagged conclusion (which, fed proper enumerations, tends to actually get
Saturday right — but flagged either way; the reader verifies).

* **Eval status:** `agg-busiest-day` is **retired from the chat eval**
(the chat path has no guardrail and "model gets the comparison right" is
not shipped behavior) and stands as the R5 argument: ranking/aggregation
belongs to querying data *as data*. The shipped agent behavior
(figures + flagged conclusion, never bald) is pinned by acceptance
Part 18.
* **Known over-flag (deliberate, a future tuning knob):** the bias toward
tagging `comparative` means a stated pre-computed total — the 733 weekly
figure, written verbatim in the summary doc — can get chipped as an
unverified comparison even though it was *retrieved*, not computed. That
false positive is safe (a reader double-checks a true figure); the false
negative would reintroduce the confident-wrong-answer bug. Tightening the
vocabulary or exempting retrieved-verbatim figures is future tuning, not
a defect.

## The important distinction: "extractable" != "answers well"

PPTX and XLSX were added to the ingest allowlist because Docling can *extract
text* from them — and it does. But **extractable text is not the same as
content that answers questions well.** A spreadsheet passes ingestion, shows
"indexed," and then disappoints on aggregation questions. This is the deeper
version of the earlier .jwpub lesson: a format can ingest cleanly and still not
serve queries.

## What this means for the product

1. **Demo scoping (immediate, zero effort):** demonstrate narrative-document
Q\&A (genuinely excellent). Do NOT demo spreadsheet totals or slide-reasoning
as RAG strengths — they are the edge of what RAG does.
2. **Expectation-setting in the UI (small):** consider guidance that
spreadsheets/presentations are indexed as text and best for "what does this
say" questions, not "compute this" questions.
3. **The real answer for structured data is R5 (future phase):** the Reference
Architecture already separates **R5 (SQL-data -> reports)** from RAG precisely
because structured-data questions need a different mechanism — querying data
*as data* (SQL-like), not retrieving it *as text*. Spreadsheet/database
analysis belongs there, not in the RAG path.

## Backlog items arising

* **Allowlist expectation gap:** PPTX/XLSX are on the allowlist but answer
poorly. Decide: (a) keep + set expectations, (b) add UI guidance, or
(c) reconsider XLSX until R5 exists. Product-judgment call.
* **Structured-data capability = R5**, a future phase, distinct from RAG.
* **XLSX ingestion could be improved** (attach column headers to each row so
chunks are self-describing) — but even done well, RAG still won't reliably
aggregate; that's R5's job.

