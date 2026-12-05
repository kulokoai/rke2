# WP-UX3 — Findings

**Branch:** `phase1b-value` · **On top of:** `3f175eb` · **Date:** 2026-08-20
**Brief:** `docs/WP-UX3_HollowDocuments_Kickoff.md` (revision 2, 2026-08-19)
**Assumptions:** `docs/WP-UX3_Assumptions_Confirmed.md` — the source of the brief's figures
**Checkpoint:** `docs/checkpoint_wp_ux3.sh` — 36 automated checks, all green
**Evidence (gitignored, regenerable):**
`docs/run-logs/ux3_fixture_measure_20260820-*.log` · `ux3_fixture_measure_d2_20260820-*.log` ·
`ux3_delta_report_20260820-*.log` · `ux3_delta_apply_20260820-*.log` ·
`checkpoint_ux3_20260820-*.log`

---

## 1. The fixtures, measured before anything was built

Revision 1's specific failure was asserting fixture behaviour from a source comment instead of a
measurement. Revision 2 asked for the opposite and got it. All three were built and pushed through
**live Docling with the flow's exact options block** (node `51bbf359af917365`: `to_formats=[md]`,
`force_ocr=false`, `ocr_engine=easyocr`, `pdf_backend=dlparse_v2`, `table_mode=fast`,
`do_table_structure=true`), both the fast pass and the OCR pass, plus the **pre-ingest profiler**
routing decision that precedes them.

| Fixture | pre-ingest route | Docling `md_content` | after the flow's substitution | Terminates |
|---|---|---|---|---|
| **A** — full-page raster (`page.insert_image(page.rect, …)`) | `ocr`, img_cov 1.0 | `''` (both passes) | — | **`skipped_empty`** |
| **B** — partial-coverage image, no text | `ocr`, img_cov 1.0 | 812 chars, `![Image](data:image/png;base64,…)` | `![Image]([image omitted])`, 25 chars | **hollow** → `no_content` under α |
| **D** — figure page + >1800 chars prose page | `ocr`, img_cov 0.5 | 5,756 chars | 2,633 chars, blocks `[25, 2606]` | **`finalized`**, 4 chunks |

**Revision 2's §0 is confirmed exactly.** The full-page raster returns empty markdown and terminates
on the pre-existing `!text.trim()` branch — it never reaches the hollow branch, so revision 1's line 1
would indeed have passed vacuously. The partial-coverage image is the hollow shape, and reproduces
`ScrabbleJo.pdf` precisely: 25-char placeholder-only text, 2 chunks (1 `full` + 1 `fragment`).

### 1a. Fixture D needed a correction, in the opposite direction

The brief specifies line 4's fixture as *"figure first, then >1800 characters of prose"*. Built as a
**single page**, that is vacuous for a reason the brief could not have anticipated:

> The pre-ingest profiler classifies a one-page born-digital document as `text_fast`
> (`chars_per_page` 1662, `img_coverage` **0.0**), so `preingest_apply` takes the **PyMuPDF fast
> path and skips Docling entirely**. PyMuPDF emits no markdown image, so no placeholder is ever
> produced. The document indexes with 3 chunks, **none** of them placeholder-only — line 4 would
> pass while testing nothing.

The fix is the profiler's own arithmetic (`pre-ingest/profiler.py:136-146`): a page counts as an
image page when it holds fewer than `TEXT_MIN_CHARS`=100 characters, and the document is `scanned`
when `frac_image >= SCANNED_FRAC`=0.50. **Two pages — a figure-only page, then the prose page —**
puts `frac_image` at exactly 0.5, routes to Docling, and the leading figure becomes a real
placeholder.

Measured result, which is the shape line 4 exists to guard:

```
blocks: [25, 2606]                      # placeholder block, then one prose block >1800
chunk 0  full     2633 chars  IS-placeholder=False   (placeholder + all the prose)
chunk 1  fragment   25 chars  IS-placeholder=True    <-- the guard's subject
chunk 2  fragment 1825 chars  IS-placeholder=False   (placeholder + prose: CONTAINS, is not)
chunk 3  fragment 1206 chars  IS-placeholder=False
```

Chunk 1 **is** a bare placeholder; chunk 2 **contains** one and is not. That is revision 1's exact
error rendered as a test, and γ classifies the document `finalized` with all 4 chunks.

---

## 2. §6.9's "16" is a corpus figure, not a register figure — the one number that did not survive

**This is the only place the delivered work departs from revision 2's §6, and it is reported rather
than papered over.** The checkpoint's line 9 asserts something else, and says so in its own output.

**UX3-ε's 16 is correct and unchanged**: 15 honest `skipped_empty` + 1 hollow = 16 documents that
produce nothing retrievable. That is the OCR scope input and this WP does not alter it.

**§6.9 then asserts the register's `no-content` filter "lists 16, coverage-filtered per C2.1".
Measured, that filter cannot return 16, for three independent reasons:**

1. **The register rolls split pages up to their parent document** (`documents.py:466-468`,
   `_parent_of`). Twelve of the 15 `skipped_empty` are `wcglp_E-page-{003,004,007,380…388}.pdf`,
   which roll into **`wcglp_E.pdf` — indexed, 964 vectors, 376 pages**, and correctly not
   no-content. They contribute **zero** rows.
2. **`C3 Handcheck.pdf` is dark to everyone.** It is tagged into the compartment `zz-pixel-check`,
   which is **deactivated**. `hidden_document_names()` (`compartments.py:136-166`) hides tags into
   deactivated compartments, and `user_compartment_set()` only ever returns *active* compartments —
   so no membership any account could hold would reveal it. That is C2.1 working as designed.
3. **The filter's actual population is dominated by unrelated accounting residue** from earlier WPs
   (`wp1a1-smoke-*`, `wp2c-smoke-nosy-*`, `zz-smoke-c51-*`) — terminal rows with zero vectors, which
   is exactly what `no-content` means. That count is not stable across runs, so **no fixed number is
   a safe assertion.**

**Measured on the live box** with a `PROTECTED_C` viewer: **24 rows before δ, 25 after**, the
difference being `ScrabbleJo.pdf` itself.

**What the checkpoint asserts instead**, which is the meaningful claim behind the line and is
deterministic:

- `ScrabbleJo.pdf` **is** discoverable through `?status=no-content` after δ (it was not before);
- every returned row really is `status=no-content` and the response shape is unchanged;
- `?status=bogus` still 422s (UX1-ζ validation intact).

**Nothing about this changes α, β, γ, δ or ε.** It is an acceptance-line arithmetic error of the same
family as revision 1's §1 — a number written without running the query — and it is recorded here
rather than fixed silently.

---

## 3. UX3-ε — the corrected input to the open OCR scope decision

The OCR scope question, still open with Mike, was sized at *"15 documents unsearchable."*

**The measured figure is 16** — 15 `skipped_empty` + 1 hollow (`ScrabbleJo.pdf`).

### The 16

| Document | Status | Classification |
|---|---|---|
| `ScrabbleJo.pdf` | hollow → now `skipped_empty` | `PROTECTED_B` |
| `C3 Handcheck.pdf` | `skipped_empty` | `PROTECTED_B` (compartment `zz-pixel-check`, deactivated) |
| `Hardrod.rtf`, `Sweetcheeks.rtf` | `skipped_empty` | `PROTECTED_B` |
| `wcglp_E-page-{003,004,007,380,381,382,383,384,385,386,387,388}.pdf` | `skipped_empty` (12) | unclassified |

### Plus five near-hollow pages — a third category, and the ones OCR would actually unlock

From `WP-UX3_Assumptions_Confirmed.md` §9. These carry a **real heading** and nothing else but a
figure, so γ correctly leaves them `finalized` — the conservative call. But they are honestly
described as "indexed" while the substance a user would query for is locked inside the image.

| Document | Full chunk text | Chars | Parser |
|---|---|---|---|
| `wcglp_E-page-024.pdf` | `## Section 1 Timeline\n\n![Image]([image omitted])` | 48 | `docling-ocr` |
| `wcglp_E-page-156.pdf` | `## Section 2 Timeline\n\n![Image]([image omitted])` | 48 | `docling-ocr` |
| `wcglp_E-page-276.pdf` | `## Section 3 Timeline\n\n![Image]([image omitted])` | 48 | `docling-ocr` |
| `wcglp_E-page-025.pdf` | `## From the Days of the Patriarchs…\n\n![Image]([image omitted])` | 87 | `docling-tables` |
| `wcglp_E-page-157.pdf` | `## From the Days of the Kings…\n\n![Image]([image omitted])` | 87 | `docling-tables` |

**They do not change the 16.** They are the strongest argument *for* OCR scope: a document that says
"indexed" and holds one heading is closer to the hollow problem than to a solved one.

---

## 4. What was reconciled (UX3-δ)

Reported before it acted, per §3-δ (`docs/run-logs/ux3_delta_report_20260820-*.log`, then
`…_apply_….log`).

| | |
|---|---|
| Documents found hollow, corpus-wide | **1** — `ScrabbleJo.pdf`, 2/2 chunks, `rag-protected-b` |
| Vectors removed | **2** (corpus 1,211 → 1,209) |
| `ingest_files.status` | `finalized` → **`skipped_empty`** — identical to what α writes today |
| File on disk | **retained** (C6 §3a: withdrawal is not destruction) |
| `ingest_files` row | **retained** |
| Audit | `documents.reconcile`, target `ScrabbleJo.pdf`, id **23710**, one row |
| Register | self-corrected to `no-content` — `_status_rollup()` needed no change |

**Observation, not a defect:** `ScrabbleJo.pdf` exists in **both** `landing/` and `processed/`
(identical size, both stamped 2026-08-19 12:52 — pre-existing, not created by δ). Should the poller
ever pick the `landing/` copy up again, α now terminates it `no_content` with zero vectors, so the
reconciled state is stable either way. Left in place under the additive-and-reversible rule.

---

## 5. Assertions that came out favourably

- **UX3-β is free, as predicted.** The hollow fixture wrote **zero** vectors with no removal step —
  embedding is strictly downstream of the branch.
- **No UI change was required, and none was made.** The checkpoint asserts `git diff HEAD -- ui/` is
  empty, so "the detection is in the wrong place" is a gate, not a hope.
- **The two paths are provably distinct.** Both a full-page raster and a hollow document terminate
  `skipped_empty`/`no_content` — by design, since α reuses the terminal path. The checkpoint proves
  they take *different branches* by matching the flow's own `[ingest-skip-empty]` and `[ux3-hollow]`
  log lines against the run-scoped filename, never a time window.
- **γ's rule held on live output.** The flow-side detector, the corpus probe
  (`tests/ux3_qdrant_probe.py`) and the δ script share one anchored-per-line rule; line 4 proves they
  agree on a document that contains a placeholder without being one.
