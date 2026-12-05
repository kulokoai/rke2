# WP-C6.1 — Compartments remediation: provenance gating + brief-sweep key

**Status:** **PROPOSED** — β, γ, δ are mechanical; **α is the one judgement call** and needs Mub's word.
**Branch:** `phase1b-value` · local commits only. **On top of:** `67600ff` (WP-C6).
**Source:** `WP-C6_Findings.md` findings 1, 2 and 3, plus the two brief corrections recorded there.

---

## 1. Why this exists

Three follow-ups from the C6 design review, in the same shape as WP-C2.1's remediation of C2: small,
additive, and closing gaps the WP itself surfaced. **None is a content leak** — the C-series security
properties were all re-verified green at `67600ff`. They are a no-oracle **inconsistency**, a sweep-key
**correctness** gap, and a migration-era **completeness** rule.

What makes this worth its own WP rather than a backlog line: finding 2's key is wrong in the *unsafe*
direction (it can under-hold), and finding 1 puts a surface out of step with the project's own no-oracle
standard on an adjacent endpoint. Both are cheaper to fix now than after Phase D builds on them.

## 2. Objective

- `GET /documents/{name}/provenance` stops being an existence-and-classification oracle;
- the compartment-bulk **brief** sweep keys on immutable history rather than mutable current membership;
- pre-C4 agent runs get an explicit, safe fallback;
- two brief corrections so the written record matches what shipped.

## 3. Design decisions

**C6.1-α [RECOMMENDED — Mub to confirm] — provenance is coverage-gated and 404-indistinguishable.**

Today `routers/legal_holds.py:131` is gated on **`documents.govern` alone** — no clearance, no
compartment coverage — so a slug holder floored at Unclassified learns whether an arbitrary filename
ever existed, its `sha256`, and its `classification_at_upload`. A nonexistent name returns 404, so the
cases are distinguishable. WP1a-5's purge asserts the opposite standard on the same kind of input
(*"nonexistent-but-B-mapped name → same 403"*).

**Keep `documents.govern` and ADD the coverage predicate** — this narrows the surface, it does not
change who the endpoint is for:

| Document state | Classification source | Compartment source |
|---|---|---|
| live (mapping present) | `document_classifications` | the live `document_compartments` tag |
| purged | the `document.purge` audit row's `document_classification` | the `ingest.upload` audit row's `compartment` |

**CC's stated reason for skipping the check is not a real constraint.** The docstring argues clearance
cannot be checked post-purge because purge deletes `document_classifications` — but the purge audit row
carries `document_classification` (observed in rows `16321`, `16888`), and the ingest row carries
`compartment` (observed in `16884`: `{"compartment": "cassie", …}`). Both facts survive purge in the
immutable log the endpoint already reads.

Refusals are **404 in every case** — no coverage, no clearance, no such document — indistinguishable.

*Alternative, rejected unless Mub says otherwise:* ratify the current behaviour as a deliberate
records-officer capability (attesting to chain of custody for records one is not cleared to *read* is
normal practice), documenting the oracle explicitly. Defensible, but it leaves two adjacent endpoints
with opposite no-oracle postures, which is the kind of inconsistency that gets found later by someone
less friendly.

**C6.1-β — the brief sweep keys on the audited run compartments.** Replace the current-membership proxy
(`legal_holds.py:246–259`) with `audit_log` action `agent.run.started` → `detail->>'compartments'` — the
run's point-in-time C4 intersection, in a table the app role cannot UPDATE or DELETE.

Why the current key is wrong: C4 built live grant revocation on both operands and C5.1 §6.6 built agent
add/remove from groups, both ordinary operations. An agent that was a member of X when it produced an
X-derived brief, **whose grant was later revoked**, is missed by a current-membership sweep. That is
under-inclusive — the unsafe direction — in a scenario the platform makes routine.

The new key is **identically over-inclusive** (an intersection is what a run *could* reach, not what it
cited) but historically accurate and immune to grant drift.

**C6.1-γ — fallback for runs predating the field: two branches only.**

| Case | Treatment |
|---|---|
| `detail ? 'compartments'` present | use the audited set — authoritative |
| absent (79 of 209 runs, 2026-07-19 → 07-24) | **treat as in scope** — over-inclusive, the safe direction |

**Do NOT attempt to prove older runs out of scope from audit dates.** The fixture setup scripts
`INSERT INTO compartments` / `document_compartments` **directly**, producing no audit row — measured:
`ia-case-kestrel` was created 2026-07-24 00:50 but the first `compartment.created` audit row is
2026-07-25 17:58. Compartmented material existed before any audit row recorded it, so no audit-derived
date can establish that boundary. (An earlier draft of the finding proposed exactly that and it was
withdrawn as unsafe.)

**C6.1-δ — two brief corrections (documentation only, no code).**

1. **C6 §3a.4 attestability must be qualified.** It claims append-only holds plus the immutable
   `audit_log` let a records officer produce a defensible account of who accessed what. True for
   **actions taken through the application** — which in production is everything, since fixture scripts
   do not run there — but the sentence should say so. An unqualified claim reads badly if someone tests
   it in a dev environment and finds the gap.
2. **C6 δ's table description must match what shipped.** The brief specified an append-only table *and*
   `released_by`/`released_at` on the same row — impossible together, since releasing would need an
   UPDATE grant the acceptance line forbids. CC caught it and built a pure append-only **event log**
   with current state derived (held iff the latest event for the artifact is an apply). The brief should
   describe that.

## 4. What to build

- **α:** coverage + clearance gating on `/documents/{name}/provenance`, reusing the existing predicate;
  the live-vs-purged source table above; uniform 404 refusals.
- **β:** re-key the compartment-bulk brief sweep to the audited run compartments.
- **γ:** the two-branch fallback, with a comment recording *why* there is no third branch.
- **δ:** edit `docs/WP-C6_CompartmentLifecycle_Kickoff.md` §3a.4 and the δ section.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| **A citation table** (which sources a run actually retrieved) | Phase D's R5/R6 want it anyway; sequencing it there is cheaper. Until then every brief association is a documented proxy. |
| The OCR scope question | A Mub + Mike product call, not a WP. |
| The retention rules engine | Deferred track (C6 §3a). |
| **W1 finding 6 — Condition branch edges don't render** | An unrelated frontend fix. It could ride here, but mixing a UI fix into a compartments-security remediation muddies the commit; recommend keeping it separate. |
| Any change to `user_compartment_set` / `assignable_compartments` | α *reuses* the predicate; it does not modify it. |

## 6. Acceptance criteria — `checkpoint_wp_c6_1.sh`

1. **α, LEAK-GATED:** a `documents.govern` holder who does **not** cover a compartmented document gets
   **404** from `/provenance` — and a **nonexistent** filename gets the **same 404**, byte-comparable.
   No `sha256`, no classification, no distinguishable body.
2. **α, LEAK-GATED:** the same holder, floored **below** the document's clearance, likewise gets 404.
3. **α positive control (non-vacuous):** an entitled, cleared holder still gets the full payload —
   `sha256`, `uploaded_at`, `classification_at_upload`.
4. **α post-purge, entitled:** after purge, an entitled holder still gets `sha256`, `purged: true`,
   `retained_under`, and the classification **read from the purge audit row** — §3a.2's continuity
   requirement survives the gating.
5. **α post-purge, non-entitled:** the same call by a non-coverer is 404 — purge must not become a
   coverage bypass.
6. **β:** a brief produced by an agent whose compartment grant was **since revoked** IS swept by a
   compartment-bulk hold (the exact case the old key missed).
7. **β non-regression:** a brief from a currently-granted agent is still swept.
8. **β:** briefs from runs with an **empty** audited set are **not** swept by that compartment's hold.
9. **γ:** a pre-C4 run (no `compartments` key) IS swept — over-inclusive as specified.
10. **δ:** no code change; assert the two brief sections now describe the shipped behaviour (a grep is
    sufficient).
11. **Regression:** `checkpoint_wp_c6.sh` passes **unmodified** except where α/β deliberately supersede
    it (state which lines and why in the header, as C6 did for UX1's line 7); C0–C5.1 + W1 + UX1 green;
    `tests/acceptance_phase1.sh` green; retrieval eval `--gate` GREEN with the C1 leak gate armed;
    tsc clean; vitest green apart from the known `query-workspace.test.tsx` failure.

**Hand UI:** none required — α is an API surface with no screen, β/γ are internal keys. If the register
ever renders provenance, that surface needs its own pixel check.

## 7. Commit

```
WP-C6.1: remediation — provenance coverage gating, historical brief-sweep key

- /documents/{name}/provenance now applies the existing clearance + compartment
  predicate on top of documents.govern; refusals are 404, indistinguishable from
  a nonexistent name (was an existence + classification oracle to slug holders)
- post-purge continuity preserved: classification from the document.purge audit
  row, compartment from the ingest.upload row — both survive in the immutable log
- compartment-bulk brief sweep re-keyed from CURRENT agent membership to the
  audited agent.run.started compartment set: a brief whose agent's grant was later
  revoked is no longer missed (the old key was under-inclusive on live revocation)
- runs predating that field (79 of 209, pre-WP-C4) are swept as in-scope; no
  audit-date exclusion, because fixture scripts write compartments without auditing
- brief corrections: C6 §3a.4 attestability qualified to actions through the
  application; C6 delta described as the append-only event log that shipped
```

**Stop after the checkpoint is green and committed. Report back.**

## 8. Assumptions to confirm before coding

1. **Does `documents.purge` delete the `document_compartments` row?** α's post-purge coverage source
   depends on it. If the tag **survives** purge, use it directly and the `ingest.upload` audit fallback
   is belt-and-braces. If it is deleted, the audit fallback is load-bearing — confirm
   `ingest.upload.detail->>'compartment'` is present on **every** compartmented upload, not just some.
   *Also worth reporting either way:* `document_compartments.document_name` has no FK to a documents
   table, so a purge that leaves the row behind creates an orphan — which would also affect C6's
   retire-requires-empty check.
2. **Is `/provenance` called from the UI anywhere?** A 404-where-there-was-200 change could break a
   screen. Grep before changing the contract.
3. **Where the brief sweep query lives** (`legal_holds.py:246–259`) and whether
   `agent.run.started.detail->>'compartments'` is a JSON array of **compartment ids** in every row —
   including the pre-C4 rows where the key is absent versus present-but-empty. Those are different cases
   and γ treats them differently.
4. **Confirm the run counts still hold** (`209` total, `79` without the field) and that sweeping all 79
   is acceptable — it is a one-off over-hold, releasable individually.
5. **α must not weaken §3a.2.** Continuity of possession after purge is a *requirement*, not a
   nice-to-have; if gating cannot be added without losing it, **stop and report** rather than trading it
   away.
