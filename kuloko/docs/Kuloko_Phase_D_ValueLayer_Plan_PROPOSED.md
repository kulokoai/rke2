# Phase D — Value Layer (PROPOSED) — completes POC Release 1

**Status:** PROPOSED — awaiting Mub + Mike lock (mirrors the `Phase B plan (PROPOSED)` → `LOCKED` rhythm).
**Branch:** `phase1b-value` · local commits only. **On top of:** `90a0279` (compartments phase complete).
**Source of truth:** Functional Gap Analysis (2026-07-04), §R4/R5/R6 and §4 phasing.
**Naming note:** the letter-phases so far are A (governance), B (agents), C (compartments); this is the
next letter (D). It completes the *value layer* of branch-phase "1b" — R4, R5, R6 — i.e. the rest of
POC Release 1. Rename freely if you prefer "1b-value-finish" or similar.

---

## 1. Where this sits

The security foundation is done: Phase 0 control plane (FastAPI/Postgres/Redis/MinIO/auth), Phase 1a
classified retrieval, Phase A governance/freshness, Phase B agents, Phase C compartments. What remains
of Release 1 is the **value layer** the gap analysis defines: the Prompt Library (R4), structured-data
reports (R5), and report sharing (R6). Recon confirms the starting state:

- **R4 Prompt Library — mostly built** (`prompts` + `prompt_versions` tables exist; Prompt Library +
  Agent Studio in the UI). Needs a *completeness check*, not a rebuild.
- **R5 reports — greenfield** (no report/dataset tables) — but the aggregation/guardrail *boundary* is
  already documented and partly enforced (`WP-B2 follow-up: the R5 boundary`, `docs: R5/aggregation
  boundary`). Read those before D2/D3.
- **R6 sharing — greenfield** (no artifact/share tables); depends on R5.

**The one continuity point that matters most:** reports and shares are **new read + enumeration
surfaces**. Everything Phase A–C protects (clearance, freshness, compartments, no-oracle) must carry
onto them, or the security story quietly becomes decorative. A report that aggregates Protected-B or
compartmented data and is shareable to someone who can't cover it is a leak of exactly the class C1–C5
closed. So D treats classification/compartment inheritance as a first-class, leak-gated requirement,
not a footnote.

## 2. Decisions to lock — for Mub + Mike (this is the Mike conversation the gap analysis flagged)

**D-α — template-first, free-form as labelled beta. (RECOMMENDED — the core risk call.)** The shippable
R5 core is **curated, parameterised report templates** (authored/held in the R4 Prompt Library, their
SQL human-verified once). Free-form natural-language-to-SQL ships as a **clearly labelled "beta,"**
recommended admin-only or off-by-default. Rationale: 8B-class local models are mediocre at non-trivial
SQL; template-first converts the risk into curation, and free-form-alone risks a bad demo in front of a
police chief. *(This is the gap analysis's explicit recommendation; locking it shapes D2 vs D3 scope.)*

**D-β — structured data is a second, parallel pipeline; NOT document-RAG. (RECOMMENDED.)** PRIME/RMS
extracts are **imported into a dedicated Postgres schema per dataset** and queried with **generated SQL
under a read-only role**, never embedded/chunked through Qdrant (aggregation needs computation, not
retrieval). *(Straight from the gap analysis's "key architectural point.")*

**D-γ — datasets and reports inherit the full access model. (RECOMMENDED — the security spine of D.)**
A dataset carries a **classification (and optionally a compartment)** assigned at import; every report
inherits the **most-restrictive** classification/compartment of the data it touches; sharing (R6)
enforces both clearance **and** compartment coverage on the recipient (reusing the C1 resolver + the
C2.1/C5 coverage predicate). No new enforcement predicate — reuse the ones Phase C hardened. *(To
confirm: dataset-level vs row-level tagging — recommend dataset-level for POC.)*

**D-δ — SQL execution safety rails. (RECOMMENDED — non-negotiable.)** Generated SQL runs only under a
**read-only DB role + statement timeout + SELECT-only whitelist + parse validation**, and the SQL is
**shown to the user** for transparency. Applies to both templates and beta free-form.

**D-ε — R6 sharing scope. (RECOMMENDED.)** In-app share-with-user/group (classification- and
compartment-aware) + a "Shared with me" view + PDF export. **No appliance-originated email** (sovereign
posture) — the demo ends at "download the PDF / open in-app." *(Gap analysis §R6/R7 policy line.)*

**Open dependency to settle, not a decision:** does an R2 **model catalog** exist, and is a **SQL/code-
tuned model** available on the box? D-α leans on routing SQL to a capable model. If R2 isn't built, D
either routes SQL to the general model (accept lower quality, lean harder on templates) or a small R2
slice lands first. Needs a `docker exec kuloko-ollama ollama list` + a look at whether a model-catalog
table exists.

## 3. Proposed WP decomposition

Small, additive, checkpoint-gated packages — same discipline as C0–C5.1.

- **WP-D0 — R4 close-out.** Verify Prompt Library + Builder against the wireframe (system/org/personal
  scopes, categories, `{variable}` pills, token counter, test-run panel, usage counters); close only the
  gaps. Prereq because D2's templates live here. *May be near-zero if R4 is already complete.*
- **WP-D1 — Structured-data import + profiling.** The second pipeline: import CSV / SQL dump → dedicated
  Postgres schema per dataset → schema-profile metadata (columns, types, sample values, row counts) →
  classification/compartment tag at import (D-γ). No embedding. *Exit: a dataset imports, profiles, and
  is access-tagged; it does not enter Qdrant.*
- **WP-D2 — Template-first report execution (the shippable core).** Curated parameterised templates →
  fill params → run pre-verified SQL under the D-δ rails → LLM narrative + chart spec → rendered report.
  *Exit: the "monthly crime summary by district" curated template runs end-to-end and renders a report.*
- **WP-D3 — Free-form NL-to-SQL (beta).** NL question → LLM SQL against the profiled schema → D-δ
  validation → show SQL → execute read-only → render; labelled beta per D-α. *Exit: free-form works with
  the rails; a bad/blocked query fails safe and visibly, not silently.*
- **WP-D4 — Report artifacts + sharing (R6).** Persist reports as artifacts (Postgres + MinIO — the
  feature that finally justifies MinIO); share-with-user/group with **classification- and compartment-
  aware** checks (D-γ), "Shared with me," PDF export. *Exit: the Release-1 demo — share a report to a
  supervisor, with a lower-clearance or non-member recipient correctly blocked.* **Leak-gated checkpoint**
  (this is a new read/enumeration/share surface — treat like C5).

Likely order: **D0 → D1 → D2 → D4 → D3.** D4 before D3 so the *shippable* path (curated templates +
sharing = the whole demo) is complete and hand-checked before the beta free-form work, which is the
riskiest and the most deferrable.

## 4. Risks

- **NL-to-SQL quality (D3)** — the one place quality, not plumbing, is the risk. Mitigated structurally:
  D2 + D4 deliver the full demo without D3, so a weak beta can't sink Release 1.
- **Access inheritance (D-γ)** — the security-critical surface. Reports/shares must reuse the C1/C2.1/C5
  predicates; D4 needs the same zero-tolerance leak gate C5 had. This is where the value layer could
  accidentally re-open a leak the security phases closed.
- **Model dependency** — SQL quality hinges on an available capable model (R2). Settle before D2/D3.
- **MinIO first real use** — it's running but likely unused; D4 is its first load-bearing use, so expect
  wiring/config iteration.

## 5. Phase exit criterion

The gap analysis's Release-1 demo, verified end to end: **import a PRIME extract → run a curated monthly
crime report → share it to a supervisor account, with lower-clearance / non-member recipients blocked
where appropriate** — plus free-form NL-to-SQL present as a labelled beta. Full suite + retrieval eval
green with the C1 leak gate armed; C0–C5.1 checkpoints still pass.

## 6. Assumptions to confirm before locking / coding

1. **R4 completeness** — how much of the wireframed Prompt Library/Builder is actually live (sets D0 scope).
2. **Structured-data source reality** — what a PRIME/RMS extract *is* on the box: CSV drop, SQL dump, or a
   read-only replica? A sample extract to build D1 against. **(Mike.)**
3. **R2 / SQL model** — does a model catalog exist; is a SQL/code-tuned model on the box (`ollama list`)?
4. **Dataset tagging granularity** — dataset-level classification/compartment (recommended) vs row-level.
5. **MinIO wiring** — is it used by anything yet, or is D4 its first consumer?
6. **The existing R5-boundary guardrail** — read `f71b57d` / the WP-B2 follow-up; confirm how much of the
   aggregation-guardrail semantics D2/D3 inherit rather than rebuild.

---

**Next step:** Mub + Mike review; lock D-α…D-ε (and settle the R2/model dependency). On lock, I draft the
`Phase D plan LOCKED` note and then the first kickoff (**WP-D0**, the R4 close-out) in the standard
per-WP pattern.
