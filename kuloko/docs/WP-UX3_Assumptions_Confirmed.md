# WP-UX3 — Assumptions confirmed (and one that did not survive)

**Branch:** `phase1b-value` · **HEAD at confirmation:** `3f175eb` · **Date:** 2026-08-19
**Brief:** `docs/WP-UX3_HollowDocuments_Kickoff.md`
**Evidence log:** `docs/run-logs/ux3_assumptions_20260819-070245.log` (gitignored; regenerable)

**Outcome: STOP AND REPORT.** §8.1–§8.6 all confirm, several of them favourably. But the
**measurement in §1 does not reproduce**, and it is the measurement δ, ε, acceptance lines 5 and 7,
and the §7 commit message are all written from. Two of the acceptance fixtures are also specified
inside-out. Per `CLAUDE.md` §6.2 and §7.3 that is a defect to report, not a decision to honour.

Nothing was built. The live corpus was **not** touched. No vectors were removed.

---

## 0. Baseline

| Check | Result |
|---|---|
| Branch / HEAD | `phase1b-value` @ `3f175eb`, level with `origin/phase1b-value` |
| Working tree | clean except the untracked UX3 kickoff |
| `docker compose -p kuloko ps` | 16/16 up; every service with a healthcheck **healthy** |
| `ingest_files` | 429 `finalized`, 15 `skipped_empty`, 0 else |
| Qdrant | 1,211 chunks across 5 collections — **matches the brief's total exactly** |

The corpus total agrees with the brief. The disagreement below is not a different corpus; it is a
different count over the same one.

---

## 1. §8.1 — the exact placeholder set — **CONFIRMED, with a correction to its origin**

**`![Image]([image omitted])` is not a Docling emission. Half of it is ours.**

Docling runs here with `image_export_mode = EMBEDDED` — that is docling-serve's default and the
flow's options block (`build Docling multipart`, node `51bbf359af917365`) never overrides it. So
Docling emits a real markdown image with the picture inlined:

```
![Image](data:image/png;base64,iVBORw0KGgo…)
```

The flow's own line in `extract + chunk` (node `0ef066d25335f7f2`) then rewrites the data URI:

```js
text = text.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+\/=\r\n]+/g, "[image omitted]");
```

`![Image]([image omitted])` is the composition of the two. This matters for §8.1's instruction to
*"prefer Docling's own structural markers over a regex on rendered markdown"*: **there is no Docling
marker to prefer here.** Docling's structural marker (`<!-- image -->`) is what
`image_export_mode = PLACEHOLDER` produces, and we do not run that mode. The rendered-markdown match
is not a shortcut — under this configuration it is the only available signal, and it is
deterministic because *we* write it.

### Measured — every markdown-image / HTML-comment construct in all 1,211 chunks

| Construct | Occurrences |
|---|---|
| `![Image]([image omitted])` | **126** |
| `<!-- image -->` | 0 |
| `<!-- formula-not-decoded -->` | 0 |
| any other `![…](…)` | 0 |
| any other `<!-- … -->` | 0 |

### Why the other placeholder classes cannot appear — checked, not assumed

Read off the live `kuloko-docling-cpu` (docling-serve 1.22.0, docling-core 2.79.0, docling 2.99.0):

| Option | Value | Consequence |
|---|---|---|
| `image_export_mode` | `EMBEDDED` | pictures inline as base64 → our substitution, never `<!-- image -->` |
| `do_formula_enrichment` | `False` | no formula placeholder |
| `do_picture_description` | `False` | no caption placeholder |
| `do_picture_classification` | `False` | no classification placeholder |
| `md_page_break_placeholder` | `''` | no page-break marker |
| `do_table_structure` (flow sets) | `True` | tables render as **real markdown tables** — real content, correctly never matched |

### The set that will be matched

```
/!\[[^\]]*\]\(\[image omitted\]\)/          ← the live form (126/126 of the corpus)
/<!--\s*image\s*-->/                        ← docling-core's own marker, defensive
/<!--\s*formula-not-decoded\s*-->/          ← docling-core's own marker, defensive
```

The first is the only one this corpus can currently produce. The other two are docling-core's
literal emissions and cost nothing to carry; they are the forms that would appear if
`image_export_mode` or the enrichment flags were ever changed, and adding them later would mean
touching a shipped detector. **Tables are deliberately excluded** — a table is content.

**Too-broad risk assessed:** the rule is anchored (`^…$` per non-empty line, after trimming), so a
chunk containing a placeholder *and* prose never matches. That is what keeps §6.4 safe, and it is
the property the brief's own measurement lost (§4 below).

---

## 2. §8.2 — where the terminal state is decided — **CONFIRMED. α is one condition in the existing branch**

The chain, end to end:

```
Node-RED  appliance/ragtiny.json
  node 0ef066d25335f7f2  "extract + chunk (+ OCR retry)"
      if (!text.trim()) { … msg._ingestSkipEmpty = true; return [null,null,msg] }   ← out2
  out2 → eee100routeingestfail  "route empty vs fail"   (skip branch, not failed/)
      → reports outcome "skip_empty"
backend/kuloko_api/routers/finalize.py
  ingest_report()  outcome=="skip_empty" → _finalize_row(…, "skipped_empty", _PROCESSED)
  → _parent_progress(…, own_status="skipped_empty")
  → searchable == False → _emit_event(stage="no_content", chunk_count=0)
```

α is a second condition sitting beside `!text.trim()` in node `0ef066d25335f7f2`, setting the same
`msg._ingestSkipEmpty` flag. Everything downstream — the skip route, `skipped_empty`, the
`no_content` event, UX1's locked wording, the warning treatment, UX1-ζ's `no-content` filter — is
inherited unchanged. **No UI change, no new code path, no second predicate.**

It must mirror the OCR two-pass structure exactly, or it will short-circuit the OCR retry:

```js
if (isPlaceholderOnly(text)) {
    if (twoPass && attempt !== "ocr") return routeOcrRetry("placeholder-only text on fast pass");
    msg._ingestSkipEmpty = true;                    // then, and only then, terminal
    return [null, null, msg];
}
```

**Delivery constraint:** `appliance/ragtiny.json` is a flow JSON. `CLAUDE.md` §7.4 forbids editing it
directly — this goes through a new idempotent patch script in `scripts/` following
`patch-flows-ingest-skip-empty.cjs`, writing a timestamped backup first.

### One thing §8.2 did not anticipate: there are **two** producers, and both converge here

`preingest_apply` (node `preingest_apply`) has a **PyMuPDF fast path** that bypasses Docling
entirely for born-digital, table-free PDFs and hands `{md_content, filename}` straight into the same
`extract + chunk` node (`msg._parser = "pymupdf"`). One detection point therefore covers both the
Docling route and the fast path. Nothing extra is needed — but it is the reason the detector belongs
in `extract + chunk` and not in the Docling result handler.

---

## 3. §8.3 / §8.4 — vectors, and the full+fragment pair — **BOTH CONFIRMED, §8.3 favourably**

**§8.3 — vectors are written strictly AFTER the decision point.** Node `0ef066d25335f7f2` out0 is
the only path to indexing: `out0 → split chunks → … → build qdrant req → upsert`. Detection at out2
never reaches it.

> **β needs no removal step.** A hollow document detected by α writes **zero** vectors, because
> embedding is downstream of the branch it takes. δ's reconciliation of already-indexed documents is
> therefore *not* the same code as β and cannot be reused as such — it is a one-off purge of rows
> that predate the fix.

**§8.4 — the doubling is by design and is not evidence of content.** For `text.length <= 8000` the
chunker dual-indexes:

```js
const full = { t: text, full: true };
const fragments = smallChunks.map(c => ({ t: c, full: false }));
```

Stored as `chunk_type: full` and `chunk_type: fragment`. The corpus confirms both members carry
byte-identical text for short documents. A 2-chunk document is therefore **one** short document, and
"2/2 placeholder" means one placeholder rendered twice. The detector counts documents, not chunks,
so the pair is handled correctly — **but this doubling is exactly what made the brief's measurement
misfire (§4).**

---

## 4. §1's measurement — **DOES NOT REPRODUCE. This is the blocker.**

Applying **γ's own rule** — *a document is hollow iff every one of its chunks is a placeholder* —
to all 1,211 chunks in all five collections:

### Hollow documents in the live corpus: **one**

| Document | Collection | Chunks that ARE placeholders | Total chunks | Verdict |
|---|---|---|---|---|
| `ScrabbleJo.pdf` | `rag-protected-b` | **2** | **2** | **hollow** |

**Every other document in the corpus has zero placeholder-only chunks.** Not one.

### The five `wcglp_E-page-*` are not hollow — they carry substantial prose

| Document | "2/2" per the brief | What its chunks actually contain |
|---|---|---|
| `wcglp_E-page-011.pdf` | hollow | 629 chars — *"…mighty angels to protect him, he never did. (Matt. 26:53) Rather, he simply said: 'Get up, let us go.'…"* |
| `wcglp_E-page-027.pdf` | hollow | 247 chars — *"From the Days of the Patriarchs to the Time of the Judges / 1513 B.C.E. Exodus from Egypt…"* |
| `wcglp_E-page-159.pdf` | hollow | 373 chars — *"…607 B.C.E. Nebuchadnezzar destroys Jerusalem / 539 B.C.E. WORLD POWER: Medo-Persia…"* |
| `wcglp_E-page-279.pdf` | hollow | 176 chars — *"The Days of the Messiah and His Followers / 70 C.E. Jerusalem and its temple destroyed…"* |
| `wcglp_E-page-365.pdf` | hollow | 694 chars — *"…were even executed. (Heb. 11:36, 37) Yet, they courageously took their stand for Jehovah God."* |

Each merely **begins** with a placeholder. Purging these would delete real, retrievable text from
five indexed pages.

### Why the brief read them as hollow

**The table counts chunks that CONTAIN a placeholder, not chunks that ARE one.** Combined with
§8.4's dual indexing, that makes the artefact automatic: *any* short document with *any* figure has
exactly 2 chunks and both contain the placeholder — so it scores **2/2 and looks hollow**.

Measured both ways, side by side:

| Document | IS-placeholder | CONTAINS-placeholder | Total |
|---|---|---|---|
| `ScrabbleJo.pdf` | **2** | 2 | 2 |
| `wcglp_E-page-011.pdf` | **0** | 2 | 2 |
| `wcglp_E-page-027.pdf` | **0** | 2 | 2 |
| `wcglp_E-page-159.pdf` | **0** | 2 | 2 |
| `wcglp_E-page-279.pdf` | **0** | 2 | 2 |
| `wcglp_E-page-365.pdf` | **0** | 2 | 2 |
| `Counterpart Inc Incorporation.pdf` | **0** | 4 | 55 |
| `Religions Role In World Affairs V1.5.pdf` | **0** | 8 | 13 |

Two further tells that the contains-count is what was run:

1. **The corpus holds 19 `wcglp_E-page-*` pages that score 2/2 on the contains-count, not 5.** The
   brief lists five of them. There is no property that distinguishes those five from the other
   fourteen — 002, 009, 024, 025, 026, 075, 087, 105, 135, 156, 157, 267, 276 score identically.
2. **`Counterpart` is 4/55 and `Religions` is 8/13** on the contains-count, not the 1/55 and 1/13 in
   the table. Neither figure is reproducible by either counting method, so §1's numbers are not a
   consistent application of *any* single rule.

### What survives, and what does not

**γ's rule survives intact and is the right rule.** It separates the classes with no ambiguity — the
brief is correct about that. What does not survive is the claim that it selects six documents. It
selects one.

> The brief's sentence *"The split is clean… which is what makes this a well-defined fix rather than
> a heuristic one"* is true of the rule and false of the table beneath it. The rule was never
> actually run against the corpus.

**Consequences that need Mub's decision:**

| Where | Written | Measured |
|---|---|---|
| §3-δ, §4-δ, §6.5 | reconcile **6** documents | **1** — `ScrabbleJo.pdf` |
| §3-β, §6.7, §7 | purge **12** vectors | **2** |
| §3-ε, §6.8, §7 | OCR scope is **21** (15 + 6) | **16** (15 + 1) |
| §7 commit message | *"six live documents reconciled (ScrabbleJo.pdf and five wcglp_E-page-*)"* | false as written |
| §6.8 | `no-content` filter lists **21** | would list **16** |

`CLAUDE.md` §6.6 requires committing with the brief's **exact** §7 message. That message is
factually wrong, so the WP cannot be landed as specified. Hence stop-and-report.

---

## 5. The two acceptance fixtures are specified inside-out — **measured, not read**

### Line 1's fixture: UX1's full-page raster never reaches the hollow branch

The brief (and the kickoff preamble) says line 1 needs *"a full-page raster"* and to reuse
`checkpoint_wp_ux1.sh:110-127`. Put through the live Docling with the flow's exact options:

| Fixture | fast pass `md_content` | OCR pass `md_content` | After flow substitution | Lands as |
|---|---|---|---|---|
| **A** — UX1's full-page raster (`page.insert_image(page.rect, …)`) | `''` | `''` | — | `!text.trim()` → **`skipped_empty`** |
| **B** — partial-coverage image, otherwise blank page | `![Image](data:image/png;base64,…)` | same | `![Image]([image omitted])` (25 chars) | **hollow** — 2 chunks, `finalized` |
| **C** — partial-coverage image + real prose | prose + `![Image](data:…)` | same | prose + placeholder (160 chars) | `finalized`, correctly |

**A produces an empty string and terminates `skipped_empty` today.** That is UX1's case. It exercises
none of UX3's new code, so line 1 would pass vacuously — the exact failure mode `CLAUDE.md` §6 warns
about, and the one that already burned this fixture twice.

**B is the fixture line 1 needs.** It reproduces `ScrabbleJo.pdf` exactly: 25-char placeholder-only
text, parser `docling-ocr` (25 < `DOCLING_OCR_RETRY_MIN_CHARS`=80 triggers the OCR retry, and the
OCR pass finds nothing), 2 chunks (1 `full` + 1 `fragment`).

`checkpoint_wp_ux1.sh`'s own inline comment states this correctly and the brief inverted it:

> *"A partial-coverage image reads as a FIGURE and Docling emits a placeholder (`'![Image](...)'`)
> that the chunker counts as text — discovered on this checkpoint's first run. A full-page raster …
> lands no_content/skipped_empty."*

That comment is a description of **the UX3 defect**, written down at UX1 time.

### Line 4's fixture: `Counterpart Inc Incorporation.pdf` has no placeholder-only chunk to guard

Line 4 asks for *"a document with **some** placeholder chunks and real text"*, shaped like
Counterpart's "1/55". Counterpart has **0** placeholder-only chunks of 55 — the 1/55 is the
contains-count again. Fixture **C** above is likewise not that shape: its placeholder is folded into
a chunk with prose.

A fixture that genuinely produces the shape is constructible from the chunker's own arithmetic
(`MAX=1800`, `OVERLAP=200`, blocks split on `\n\n+`): put the figure **first**, then >1800 chars of
prose. The placeholder closes chunk 0 before the prose can join it, and chunk 0 takes no overlap
prefix because it is first — so chunk 0 is placeholder-only and every later chunk is real text. That
is the true false-positive guard, and it is strictly stronger than what §6.4 asks for.

---

## 6. §8.5 — is `rag-docs` live? — **YES, on the read side**

| Fact | Where |
|---|---|
| `UNCLASSIFIED → ("rag-unclassified", ["rag-docs"])` | `backend/kuloko_api/seeds.py:138` |
| read-side legacy collection, rank 0 | `backend/kuloko_api/retrieval.py:89`, `models.py:132` |
| write side | classified ingest routes to `rag-protected-{a,b,c}` / `rag-unclassified`; `rag-docs` is the pre-classification default and is no longer written by the classified path |
| contents | 55 chunks, all `Counterpart Inc Incorporation.pdf` |

So `rag-docs` **is** searchable at UNCLASSIFIED and any reconciliation must sweep it. In the event it
contains no hollow document, so it would not have been touched — but the sweep must cover it, and
the corpus measurement above did.

---

## 7. §8.6 — the retrieval eval's golden set — **CONFIRMED CLEAN**

Checked before any vector was considered for removal, as §8.6 requires.

| Document | `questions.yaml` | `baseline.json` |
|---|---|---|
| `ScrabbleJo.pdf` | 0 | 0 |
| `wcglp_E-page-011/027/159/279/365.pdf` | 0 | 0 |

The eval's own `wcglp` references are pages **019, 050 and 356** — none of them among the six, and
none of them hollow. `Counterpart Inc Incorporation.pdf` **is** in the golden set
(`counterpart-corp-number`, `counterpart-incorporator`), which is precisely why §6.6's
non-destructive assertion matters and why the too-broad-match risk in §8.1 was worth measuring.

**No stop condition from §8.6.** Removing `ScrabbleJo.pdf`'s 2 vectors cannot move any of the 34
answers; it is in `rag-protected-b` and appears in no question, no `requires`, and no
`expect_sources`.

---

## 8. Recommendation

**Re-scope δ and ε to the measured figures and re-issue §7; keep α, β and γ exactly as written.**

The defect UX3 describes is real, the rule it proposes is correct, and the fix is one condition in
one function node. Only the *size* of the problem was wrong.

1. **δ:** reconcile **`ScrabbleJo.pdf`** — 2 vectors from `rag-protected-b`. Report before acting, as
   §3-δ requires; keep the file and the `ingest_files` row (C6 §3a). Note that
   `_status_rollup()` (`documents.py:505-518`) already returns `no-content` for a terminal row with
   `vector_count == 0`, so **the register corrects itself the moment the vectors are gone** — another
   thing α inherits rather than reimplements.
2. **ε:** the OCR scope figure is **16**, not 21 — 15 honest `skipped_empty` plus 1 hollow.
   The qualitative point in §1 stands and is arguably strengthened: the hollow document that *does*
   exist is a genuine one-page scan that reported "Indexed — 2 chunks, searchable".
3. **§6.8:** the `no-content` filter will list **16**.
4. **Line 1's fixture:** partial-coverage image (**B**), not the full-page raster. Keep UX1's
   generator idiom, change `page.insert_image(page.rect, …)` to a sub-page rect.
5. **Line 4's fixture:** figure first, then >1800 chars of prose, so chunk 0 is genuinely
   placeholder-only and the guard is non-vacuous.
6. **§7:** needs a new commit message. It currently names six documents and twelve vectors.

**What is unaffected and ready to build the moment δ/ε/§7 are re-issued:** α's detector and its
patch script, β (which turns out to be free), γ's rule, and acceptance lines 2, 3, 4, 6, 7, 9.

---

## 9. Also worth recording for the OCR scope decision

Five `wcglp_E-page-*` pages are **near-hollow but not hollow** — a heading plus a figure, where the
substance is in the image:

| Document | Full chunk text | Parser |
|---|---|---|
| `wcglp_E-page-024.pdf` | `## Section 1 Timeline\n\n![Image]([image omitted])` (48 chars) | `docling-ocr` |
| `wcglp_E-page-156.pdf` | `## Section 2 Timeline\n\n![Image]([image omitted])` (48) | `docling-ocr` |
| `wcglp_E-page-276.pdf` | `## Section 3 Timeline\n\n![Image]([image omitted])` (48) | `docling-ocr` |
| `wcglp_E-page-025.pdf` | `## From the Days of the Patriarchs…\n\n![Image]([image omitted])` (87) | `docling-tables` |
| `wcglp_E-page-157.pdf` | `## From the Days of the Kings…\n\n![Image]([image omitted])` (87) | `docling-tables` |

**γ correctly leaves these `finalized`** — they carry a real heading, and the conservative call is
right. But they are honestly described as "indexed" while the content a user would query for is
locked inside the image. **They belong in the OCR scope input, not in UX3.** They do not change the
16; they are a third category between "searchable" and "no content", and the brief's observation
about police RMS exports of scanned statements applies to them more directly than to the five pages
it named.

---

## 10. Assumptions ledger

| § | Assumption | Verdict |
|---|---|---|
| 8.1 | exact placeholder form(s) | **CONFIRMED** — one live form, origin corrected: it is our substitution, not a Docling marker |
| 8.2 | terminal state decided where `skipped_empty` is set | **CONFIRMED** — node `0ef066d25335f7f2`; α is one condition; must ship via a `scripts/` patch |
| 8.3 | vectors before or after the decision | **CONFIRMED, favourably** — strictly after; β is free |
| 8.4 | `full` + `fragment` doubling is by design | **CONFIRMED** — and is the mechanism behind §1's miscount |
| 8.5 | is `rag-docs` still live | **YES** — read-side legacy collection at UNCLASSIFIED; swept, holds no hollow document |
| 8.6 | any of the six in the eval's golden set | **CONFIRMED CLEAN** — none; no stop condition |
| §1 | six hollow documents, twelve vectors | **FAILED** — one hollow document, two vectors |
| §6.1 | line 1's fixture is a full-page raster | **FAILED** — that fixture lands `skipped_empty`; needs partial coverage |
| §6.4 | line 4's guard is shaped like Counterpart 1/55 | **FAILED** — Counterpart has no placeholder-only chunk; a stronger fixture is constructible |
