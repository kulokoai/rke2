# WP-UX3 — Hollow documents: a third terminal state

**Status:** **PROPOSED (revision 2, 2026-08-19)** — supersedes revision 1, whose §1 measurement was wrong
and whose two named fixtures were inverted. See §0.
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `3f175eb`.
**Source:** found during the WP-UX2.1a-1 hand check; **figures below are CC's measured values from
`docs/WP-UX3\_Assumptions\_Confirmed.md`**, not revision 1's.

\---

## 0\. What revision 1 got wrong, and why it's recorded here

Revision 1 claimed six hollow documents and named two fixtures. **Both were wrong, and CC caught them at
the assumptions stage — before any vector was removed.**

**The count.** Revision 1's sweep counted chunks that **contain** a placeholder, not chunks that **are**
one. With §8.4's `full`+`fragment` doubling, any short document with any figure automatically scores 2/2
and looks hollow. Two tells prove it was not a consistent rule: **19** `wcglp` pages score 2/2 that way,
not the five named, with nothing distinguishing them; and `Counterpart`/`Religions` measure **4/55 and
8/13** on that count, not the 1/55 and 1/13 written down.

**The five `wcglp\_E-page-\*` carry real prose** — 629, 247, 373, 176 and 694 characters. They merely *begin*
with a figure. **Purging them would have deleted retrievable text from five indexed pages.** Acceptance
line 4, the false-positive guard, is what caught this.

**The fixtures were inside-out.** Revision 1 said to reuse UX1's **full-page raster** for the hollow case.
Measured against live Docling with the flow's exact options, that returns `md\_content = ''` and terminates
**`skipped\_empty`** — it never reaches the hollow branch, so line 1 would have **passed vacuously**. The
fixture that actually produces a hollow document is a **partial-coverage image** — which is what
`ScrabbleJo.pdf` is. `checkpoint\_wp\_ux1.sh`'s inline comment was *describing this defect*, recorded at UX1
time, and revision 1 read it as an instruction.

**The rule survives; the claim that it selects six does not. It selects one.**

## 1\. Why this exists — measured

A hollow document reports **"Indexed — 2 chunks, searchable"** while every chunk is literally
`!\[Image](\[image omitted])` — 25 characters. Parser is `docling-ocr`, so **OCR ran and correctly found
nothing.** This is not the open OCR scope question; it is OCR working and the result being mislabelled.

**Live corpus (1,211 chunks, all five collections). Applying the rule "every chunk is a placeholder":**

||Placeholder-only chunks|Verdict|
|-|-|-|
|`ScrabbleJo.pdf`|**2 / 2**|**hollow — the only one**|
|every other document|**0**|not hollow|
|`Counterpart Inc Incorporation.pdf`|0 / 55|normal|
|`Religions Role In World Affairs V1.5.pdf`|0 / 13|normal|
|`wcglp\_E-page-{011,027,159,279,365}.pdf`|0|**normal — real prose after a leading figure**|

**One hollow document today, and that is the point.** The defect is latent rather than widespread — which
makes this the right moment to fix it. Five of the near-miss pages are `wcglp\_E-page-\*`, pages split out of
a larger PDF; that is exactly the shape a police RMS export of scanned statements takes, and in such a
corpus genuinely hollow pages would be common.

**Why it matters more than one document suggests.** A hollow document is worse than the 15 `skipped\_empty`,
which produce nothing and — since WP-UX1 — say so. A hollow one produces something worthless **and reports
success.** A scanned witness statement would show as indexed and searchable, then return nothing when
someone needed it, with no signal anywhere.

## 2\. Objective

Detect a document whose chunks are **all** placeholders, terminate it as `no\_content` instead of
`finalized`, and ensure no vectors are written. Reconcile the **one** existing instance.

## 3\. Design decisions

**UX3-α — detect at the PIPELINE stage, not in the UI. LOCKED.** One condition beside `!text.trim()` in
node **`0ef066d25335f7f2`** (`appliance/ragtiny.json`), setting the same `msg.\_ingestSkipEmpty`. Ships via a
new `scripts/` patch script per §7.4 of `CLAUDE.md`.

*Two things this inherits for free* — the reason detection belongs here and not in the UI: WP-UX1's
terminal-state machine gives it the locked wording, the warning treatment, the register's `no-content`
filter and the row determinism; and **`\_status\_rollup()` already returns `no-content` for a terminal row
with zero vectors**, so the register self-corrects the moment vectors are absent. **No UI change is
required.** If you find yourself editing the UI, the detection is in the wrong place.

*Bonus, confirmed:* the **PyMuPDF fast path feeds the same node**, so one detector covers both ingestion
routes.

**UX3-β — no vectors for a hollow document. LOCKED, and it is free.** Embedding is strictly **downstream**
of the branch (§8.3), so a hollow document simply never reaches it. β requires no removal step and shares
no code with δ.

**UX3-γ — the detection rule is exact. LOCKED.** A chunk is a placeholder iff its text, trimmed, **is**
`!\[Image](\[image omitted])`. A document is hollow iff **every** chunk is one.

**The origin of that string matters and revision 1 had it wrong.** It is **not** a Docling marker. Docling
runs `image\_export\_mode = EMBEDDED` (its default; the flow never overrides) and emits
`!\[Image](data:image/png;base64,…)`. **Our own extract-and-chunk step rewrites the data URI** into the
short form. So there is no Docling structural marker to prefer — under this configuration the
rendered-markdown match is the only signal, and it is **deterministic precisely because we write it.**

Measured across all 1,211 chunks: **126×** that form, **zero** `<!-- image -->`, zero formula markers, zero
other constructs. Formula, caption and classification enrichment are all `False`; the page-break
placeholder is empty; tables render as real markdown.

**UX3-δ — reconcile the ONE existing instance; report before acting. LOCKED.**
`ScrabbleJo.pdf`: re-classify to `no\_content`, remove its **2** vectors from `rag-protected-b`. List it and
its chunk count in the run-log first. Audit as a distinct action — a data change to the live corpus, not a
fixture sweep.

**Retain the record.** The `ingest\_files` row and the file itself **stay**; only vectors go. C6 §3a:
withdrawal is not destruction, and a hollow document is the candidate for re-ingestion if OCR scope
changes.

**UX3-ε — the corrected OCR input. LOCKED.** The OCR scope decision, still open with Mike, was sized at
*"15 documents unsearchable."* The measured figure is **16** — 15 honest `skipped\_empty` plus 1 hollow.

**Also for that decision:** `WP-UX3\_Assumptions\_Confirmed.md` §9 records **five near-hollow pages** —
heading plus figure, with the substance locked inside the image. γ correctly leaves them alone (they carry
real text), but they are exactly what OCR would unlock, and they belong in the scope input.

## 4\. What to build

* α: the hollow condition in node `0ef066d25335f7f2`, via a `scripts/` patch script.
* β: nothing — confirm by assertion that a hollow document writes zero vectors.
* δ: reconcile `ScrabbleJo.pdf`, reported before it runs.
* ε: the findings note with the corrected figures and the five near-hollow pages.

## 5\. Out of scope

|Not this WP|Why|
|-|-|
|**OCR itself**|Still the open Mub + Mike call. UX3 tells the truth about today's behaviour either way|
|Re-ingesting the 15 `skipped\_empty`, the 1 hollow, or the 5 near-hollow|OCR work|
|Changing the locked `no\_content` wording|UX1-β|
|The register, filter or upload-row UI|α means none is needed|
|Purging the hollow document's file|UX3-δ: withdrawal is not destruction|
|The five `wcglp\_E-page-\*` and the two figure-bearing documents|**They are not hollow.** Touching them would delete retrievable prose|

## 6\. Acceptance criteria — `checkpoint\_wp\_ux3.sh`

1. **Hollow → `no\_content`:** upload a **partial-coverage image** PDF (the shape `ScrabbleJo.pdf` is —
**not** a full-page raster, which returns empty markdown and terminates `skipped\_empty` without ever
reaching this branch) → terminates **`no\_content`**, **zero** vectors written.
2. **The locked wording, inherited not reimplemented:** the row reads *"No extractable text — this document
won't be searchable."* as a **warning** — not "failed", not a bare ✓. Byte-identical to UX1-β.
3. **POSITIVE CONTROL, non-vacuous, written first:** a normal text document still terminates `finalized`
with its chunks intact.
4. **False-positive guard — the line that saved revision 1.** A document that **begins with a figure and
then carries real prose** stays `finalized` with **all** chunks. Construct it from the chunker's
arithmetic: figure first, then **>1800 characters** of prose, so chunk 0 is placeholder-only with no
overlap prefix and every later chunk is real. **This is the `wcglp\_E-page-\*` shape** — the one revision
1 would have destroyed.
5. **`skipped\_empty` still works:** a full-page raster (empty markdown) terminates `skipped\_empty`, not
`no\_content`. Two distinct paths, both correct.
6. **δ:** `ScrabbleJo.pdf` is `no\_content`; its `ingest\_files` row and file are **intact**; its 2 vectors
are gone; corpus placeholder-**only** chunk count is **0**.
7. **δ non-destructive:** `Counterpart` keeps all 55, `Religions` all 13, and each `wcglp\_E-page-\*` keeps
every chunk. Assert by count, per document.
8. **Retrieval non-regression:** eval `--gate` GREEN with the C1 leak gate armed. §8.6 confirmed none of the
affected documents is in `questions.yaml` or `baseline.json` (the eval's `wcglp` refs are pages
019/050/356), so removing 2 vectors must not move any answer.
9. **Register truth:** the `no-content` filter (UX1-ζ) lists **16**, coverage-filtered per C2.1.
10. **Regression:** the full sweep per `CLAUDE.md` §4 against the handoff §9a; **append the record to §9a.**

**Hand check (short).** Upload a partial-coverage image PDF as Cassie and confirm the row reads the
`no\_content` warning. **This is F4 from the UX2.1a round, still untested at pixels** — and it failed twice
before because the fixture was wrong in exactly the way §0 describes. Then confirm the filter lists 16.

## 7\. Commit

```
WP-UX3: hollow documents — a third terminal state

- a document whose chunks are ALL image placeholders now terminates as no\_content
  instead of finalized. It previously reported "Indexed - 2 chunks, searchable"
  while holding only '!\[Image](\[image omitted])' - worse than the 15
  skipped\_empty documents, which produce nothing and honestly say so
- detection is one condition in the ingestion flow beside the existing empty-text
  check, so it inherits WP-UX1's terminal-state machine wholesale and
  \_status\_rollup() self-corrects the register. No UI change was needed. The
  PyMuPDF fast path feeds the same node, so one detector covers both routes
- embedding is downstream of the branch, so a hollow document writes no vectors
- ONE live instance reconciled: ScrabbleJo.pdf, 2 vectors removed, reported
  before the action. File and ingest\_files row retained - withdrawal is not
  destruction (C6 3a)
- the placeholder string is OURS, not Docling's: Docling emits a base64 data URI
  under image\_export\_mode EMBEDDED and our extract-and-chunk step rewrites it,
  which is why the match is deterministic
- a document that begins with a figure and then carries prose is untouched. An
  earlier revision of this brief miscounted chunks CONTAINING a placeholder as
  chunks that ARE one and would have purged five wcglp\_E-page-\* documents holding
  176-694 characters of real prose
- corrected input to an open decision: the OCR scope question was sized at 15
  unsearchable documents. The measured figure is 16, plus 5 near-hollow pages
  whose substance is locked inside an image
```

**Stop after the checkpoint is green and committed. Report back. Do not push.**

## 8\. Assumptions — all confirmed at `3f175eb`

Recorded in `docs/WP-UX3\_Assumptions\_Confirmed.md`; evidence in
`docs/run-logs/ux3\_assumptions\_20260819-070245.log`. **No re-confirmation needed.** Summary:

1. **One live placeholder form**, origin corrected — ours, not Docling's (see γ).
2. **Node `0ef066d25335f7f2`**; α is one condition beside `!text.trim()`.
3. **Embedding is downstream** of the branch — β is free, δ shares no code.
4. **`full`+`fragment` doubling is by design** — and it is the mechanism behind revision 1's miscount.
5. **`rag-docs` is live** read-side at UNCLASSIFIED (`seeds.py:138`); swept, holds no hollow document.
6. **The eval is clean** — no stop condition.

**The only thing to confirm before coding:** that the two fixtures for lines 1, 4 and 5 behave as §0
describes when run through live Docling. Build them, measure them, and report their measured outcomes
**before** relying on them — that is the specific error revision 1 made.

