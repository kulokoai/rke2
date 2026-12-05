# WP-C6 — follow-up findings (provenance gating, brief-sweep key)

**Date:** 2026-08-03 · **Against:** `67600ff` (WP-C6) · **Raised by:** design review with Mub.
**Verdict up front:** **no leak of document content, no data loss.** WP-C6 stands committed. Three
follow-ups — one no-oracle inconsistency, one sweep-key correctness gap, one migration-era fallback —
plus one standing limitation that CC correctly identified and recorded rather than guessing past.

---

## Finding 1 — `/documents/{name}/provenance` is an existence + classification oracle

**Severity:** 🟡 no-oracle inconsistency, limited to `documents.govern` holders. Not a content leak.

`routers/legal_holds.py:131` gates the endpoint on **`documents.govern` alone — no clearance check, no
compartment coverage check.** So a records-officer group holding that slug but floored at Unclassified
can call it with an arbitrary filename and receive:

- **200 vs 404** → whether that document ever existed;
- **`sha256`** → its content hash;
- **`classification_at_upload`** → e.g. `PROTECTED_B`.

A nonexistent name returns 404, so the two cases are distinguishable. That is an existence-and-
classification oracle on guessable filenames — and compartment names and the existence of compartmented
material are exactly what D4 treats as sensitive.

**It is inconsistent with the project's own standard on an adjacent surface.** WP1a-5's purge asserts
*"no existence oracle: nonexistent-but-B-mapped name → same 403"* (suite Part 8). Purge and provenance
take the same input and are gated by overlapping records-stewardship slugs; one is no-oracle, the other
is not.

**CC's justification is reasoned but defeated by the data.** The docstring argues clearance cannot be
checked post-purge because purge deletes `document_classifications` — true, but the **purge audit row
itself carries `document_classification`** (observed in audit rows `16321` and `16888`). Classification
*is* recoverable post-purge from the same immutable log the endpoint already reads. The constraint that
motivated skipping the check is not real.

**The brief contributed to this.** §3a.2 asked for the hash *"surfaced on the register row and carried
into any disclosure-oriented export"* — a register row would have inherited coverage filtering for
free, exactly as ζ's status filter does. CC built a standalone per-name endpoint instead, a defensible
reading of an under-specified requirement; no gating was specified for that shape.

**Recommended fix.** Apply the existing coverage predicate: check clearance + compartment coverage where
the mapping exists; read `document_classification` from the purge audit row where it does not; return
**404-indistinguishable** in both refusal cases. Consistent with purge, and reuses the one predicate.

**Alternative, if Mub prefers:** ratify the current behaviour deliberately as a records-officer
capability — attesting to chain of custody for records one is not cleared to *read* is normal practice.
But then it should be an explicit documented decision with the oracle acknowledged, not an
implementation side-effect.

## Finding 2 — the compartment-bulk brief sweep keys on CURRENT agent membership

**Severity:** 🟡 correctness, and it errs in the **unsafe** direction.

`legal_holds.py:246–259` sweeps documents structurally (`document_compartments WHERE compartment_id`)
— exact. For briefs it uses the agent's **own current compartment membership** (the C4
`agent_group_members` join) as a proxy: an agent that is a member of X *could* have retrieved from X,
so its briefs are swept.

CC named the limitation and chose the safe direction deliberately (over- rather than under-inclusive) —
the right instinct. **But the key is the problem, not the direction.** C4 built live grant revocation
on both operands, and C5.1 §6.6 built agent add/remove from groups. Both are ordinary operations. So:

> An agent that was a member of X when it produced an X-derived brief, whose grant was **later
> revoked**, is no longer a member — and a sweep keyed on *current* membership **misses that brief**.

That is under-inclusive, in a scenario the platform makes routine.

**A better key already exists and is immutable.** `audit_log` action `agent.run.started` records the
run's resolved compartment set in `detail->>'compartments'` — the point-in-time C4 intersection,
verified in use during the 2026-07-31 sweep. The app role cannot UPDATE or DELETE `audit_log`.

Keying on it is **strictly better**: identically over-inclusive (the intersection is what the run
*could* reach), but historically accurate and immune to later grant drift.

## Finding 3 — 79 of 209 runs predate the audited compartment field; a fallback rule is needed

**Severity:** 🟡 migration-era completeness. Follows directly from finding 2's fix.

| `detail ? 'compartments'` | Runs | Window |
|---|---|---|
| absent | **79** | 2026-07-19 → 2026-07-24 |
| present | **130** | 2026-07-26 → 2026-08-03 |

The field appears from 2026-07-26, when WP-C4 (`669181f`) introduced it. The 79 older runs straddle the
compartments rollout: the earliest (2026-07-19) predates compartments entirely, while the tail
(2026-07-24) is after C0/C1 landed.

**Recommended rule** for the brief sweep — **two branches, revised 2026-08-03:**

1. **Field present** → use the audited compartment set. Authoritative.
2. **Field absent** → **treat as in scope** (over-inclusive, the safe direction). All 79 pre-C4 runs are
   swept. Genuinely unknown; over-holding is recoverable, under-holding is not. Cost is trivial — 79
   rows, one-off.

**An earlier draft of this finding proposed a third branch** — "a run predating the first
`document.compartment.updated` audit row is *provably* out of scope" — and it is **withdrawn as
unsafe.** The audit trail cannot establish that boundary, because the fixture setup scripts
(`wpc1_compartment_setup.py` and friends) `INSERT INTO compartments` / `document_compartments`
**directly via `docker exec kuloko-api python -`, producing no audit row.** Measured:
`first_tag` = 2026-07-24 17:55 but `first_comp` = 2026-07-25 17:58 — tagging apparently preceding
creation, which is only explicable if the standing `ia-case-kestrel` compartment was created outside
the API. Compartmented material therefore existed *before* any audit row recorded it, so no
audit-derived date can prove a run out of scope.

**The general caveat this exposes, worth carrying beyond this finding:** `audit_log` is a complete record
of actions taken **through the application**, not of all state changes — every `zz-smoke` fixture script
mutates Postgres directly. Anything reconstructing history from audit alone will under-count. In
production this is moot (no fixture scripts run there), but it qualifies the attestability claim in the
C6 brief §3a.4 and should be stated there rather than discovered later.

## Standing limitation (recorded, not a defect) — no citation table

Even the audited compartment set is *"what the run could reach"*, not *"what the run actually cited."*
A precise sweep needs a table recording which sources a run genuinely retrieved. CC flagged this
explicitly and deferred it rather than guessing — correct.

**Worth noting for planning:** Phase D's R5 structured reports and R6 sharing will want exactly that
citation/provenance table for their own purposes. When it lands, both this sweep and the §3a.2
provenance endpoint get precise rather than proxy answers. Sequencing this after Phase D R5 is
therefore cheaper than building it standalone.

---

## Disposition

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | provenance endpoint is an existence/classification oracle | 🟡 | apply the coverage predicate; classification from the purge audit row |
| 2 | brief sweep keys on current, not historical, membership | 🟡 | key on `agent.run.started` → `detail->>'compartments'` |
| 3 | 79 pre-C4 runs lack the field | 🟡 | three-branch fallback rule above |
| — | no citation table (proxy sweeps only) | 📋 | recorded; revisit with Phase D R5 |

**None of these blocks `67600ff`.** No document content leaks, no data is lost, and the C-series
security properties were all re-verified green at commit time. Findings 1–3 are a small, coherent
follow-up — suitable as **`WP-C6.1`**, in the same additive style as WP-C2.1's remediation of C2.

**What CC did well, worth recording:** it caught a contradiction in the brief itself — δ specified an
append-only table *and* `released_by`/`released_at` columns on the same row, which cannot both hold,
since releasing would require an UPDATE grant the acceptance line forbids. It redesigned to a pure
append-only event log with current state derived. That was the brief's error, not the build's, and the
brief should be corrected to match what shipped.
