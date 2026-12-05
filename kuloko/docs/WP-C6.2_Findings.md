# WP-C6.2 — follow-up findings (surface classes, a pre-existing provenance gap, a superseded assertion)

**Date:** 2026-08-10 · **Against:** `b6c35a5` (WP-C6.2) · **Raised by:** CC, during its own §8
assumptions work and the pre-commit regression run.
**Verdict up front:** **no leak of document content, no data loss, nothing blocking.** WP-C6.2 stands
committed. Three follow-ups — one **correction to the C6.2 brief's own §1 table**, one **pre-existing
C6.1 edge case** for the backlog, and one **method finding** about a superseded checkpoint assertion
that code-reading got wrong and a real run caught. None of the three implies a code change to
`b6c35a5`.

These were recorded in `WP-C6.2_Assumptions_Confirmed.md` at the time and are lifted here so they
survive as findings rather than as paragraphs inside an assumptions doc.

---

## Finding 1 — §1's surface-class table is incomplete: there is a **third** class

**Severity:** 📋 brief correction. No code change; the behaviour in question is **correct as built**.

The C6.2 brief's §1 divides every coverage-gated document surface into two classes — **"retrieval &
display"** (gate on live coverage; a dormant compartment correctly hides its documents) and
**"attestation & preservation"** (must survive dormancy; α and β). The WP's whole rule follows from
that split.

Assumption 3 grepped every caller of `user_compartment_set` / `covered` — **nine call sites** — and
classified each. Eight fit the two classes. One does not:

| Site | Surface | Class |
|---|---|---|
| `retrieval.py:333` (`_drop_uncovered`) · `gateway.py:168` (`POST /api/query`) · `agents.py:284` (`start_run`) · `documents.py:126` (`GET /documents/{name}`) | query path, agent-run intersection, authenticated download | Retrieval |
| `documents.py:649` (`list_documents`) · `ingestion.py:77` (events feed) · `gateway.py:812,855` (upload cue) | register, events, self-scoped cue | Display |
| **`purge.py:224` (`purge_document`)** | **purge's no-oracle refusal** | **neither** |
| `legal_holds.py:191–192` (`document_provenance`) | the surface this WP fixes | Attestation |

`documents.purge` is neither. It does not read or show content, so it is not retrieval or display; and
it **destroys** rather than preserves, so the "must survive dormancy" rule that governs attestation is
exactly backwards for it. It is a third category — call it **mutation on a specific document**.

**Its coverage gating is correct and was deliberately left untouched.** A non-covering actor must not
be able to purge a document they cannot even see exists — the same no-oracle standard `download` uses,
and the reason purge's refusal is 404-shaped in the first place. Applying C6.2's
*"attestation survives dormancy"* rule here would mean letting a non-coverer destroy a document inside
a compartment gone dormant, which is a new and unrelated defect, not a fix.

**Recommended fix.** Amend the C6.2 brief's §1 table to carry **three rows, not two**, with the third
reading roughly: *mutation on a specific document (purge) — gate on live coverage, unchanged; the
dormancy rule does not apply, and must not be extended here.* The rule C6.2 shipped is unaffected;
the table that motivates it is simply incomplete, and an incomplete taxonomy is what invites the next
WP to file a surface under the wrong heading.

## Finding 2 — a document with a live mapping but a **failed** upload audit row reads as "never existed"

**Severity:** 📋 backlog. **Pre-existing in WP-C6.1 — not introduced or worsened by C6.2.**

`/documents/{name}/provenance` keys entirely on `audit_log`; it never reads
`document_classifications` at all. Its first statement is:

```
SELECT ts, detail->>'sha256', detail->>'classification'
FROM audit_log WHERE action = 'ingest.upload'
AND target_id = :n AND success ORDER BY ts DESC LIMIT 1
```

— `legal_holds.py:188`, and on no row, `legal_holds.py:193–194` raises the uniform 404. The
`AND success` filter is the problem.

**The failure window is real and ordinary.** In `gateway.py`, the classification write commits at
`645–662` (`async with get_engine().begin()` — committed on block exit), and the pipeline call happens
afterwards at `776`. If that call raises `httpx.ConnectError` or `httpx.TimeoutException`, the handler
writes `audit_upload("unreachable" | "timeout", False)` and raises 503 (`gateway.py:788–793`). The
`document_classifications` row is already committed and stays.

So the document has a **live** mapping — it is in the register, it is coverage- and clearance-gated
normally, it is purgeable, it can carry a legal hold — while provenance answers **404, "never
existed"** to a `documents.govern` holder who *is* fully entitled to attest to it. That is the exact
inverse of the continuity-of-possession property C6 §3a.2 built the endpoint for: the one document
state where an operator most wants a chain-of-custody answer is the one where the endpoint denies the
document ever existed.

**Not a leak.** It refuses too much, not too little, and the refusal is the same uniform 404 every
other refusal uses — no oracle. That is why it is backlog rather than remediation.

**Recommended fix,** when it is scheduled: treat a **live `document_classifications` row** as
independent proof of existence, and fall back to the most recent `ingest.upload` row regardless of
`success` for the hash and classification (flagging the payload as sourced from an incomplete upload).
Do **not** simply drop `AND success` — a refused upload that never wrote a classification row would
then become attestable, which reintroduces C6's finding-1 oracle by a different door. The live-mapping
check is what keeps the two cases apart.

**Scope note.** This was found while confirming assumption 2 (the purged discriminator) and was
deliberately **not** absorbed into C6.2: it predates the WP, sits on the live branch that C6.2 leaves
untouched by construction (assumption 5), and fixing it would have widened a locked scope mid-build.
Flagged rather than silently taken on.

## Finding 3 — `checkpoint_wp_c6_1.sh` line 5 had to be rewritten; **inspection said it wouldn't**

**Severity:** 📋 method finding. No product defect. Recorded because the reasoning failed in a way
that will recur.

`checkpoint_wp_c6_1.sh` line 5 asserted *"purge is not a coverage bypass"* — a non-entitled holder
(`documents.govern` only, no compartment membership) gets a 404 on a **purged** document's provenance,
identical to a live one.

The first draft of `checkpoint_wp_c6_2.sh`'s header claimed that line was **unaffected** by α, on the
reasoning that C6.2's change was about dormant and retired compartments while C6.1's line-5 fixture
runs against an **active** one — so the fixture never reaches the changed branch.

**That was wrong, and the regression run said so, not the reading.** α's purged branch is
**unconditional**: once a document is purged, provenance falls back to `documents.govern` **alone**,
not qualified by whether the compartment is still active. Continuity of possession (C6 §3a.2) is a
requirement independent of the compartment's lifecycle state, so the branch cannot be conditioned on
that state and still do its job. The line's old refusal is exactly what α overturns — in the active
case as much as the dormant and retired ones.

Line 5 now asserts the current, correct behaviour (200, full payload, identical to an entitled
holder), with the supersession documented in both scripts' headers per the standing courtesy.
`checkpoint_wp_c6_2.sh`'s own lines 1/2 remain the authoritative leak-gated proof for a document that
has **never** been purged, so nothing was lost by rewriting line 5.

**The lesson, stated so it is quotable:**

> **"Unaffected because the fixture never reaches the changed branch" is a claim about runtime, and it
> needs an actual run — not code-reading — before being asserted.**

It is cheap to be wrong here and expensive to notice late: the claim is written into a *header*, where
it becomes the record of why a superseded assertion was left alone. Note the shape of the mistake — the
reading correctly identified *what C6.2 was about* (dormancy) and then assumed the **code** was scoped
the same way. It was not; the branch was written unconditionally, on purpose, for a reason the brief
itself gives. Intent and implementation scope are different things, and only the run tells them apart.

The same discipline applied in the other direction and held: `checkpoint_wp_c6.sh`'s retire tests
(its lines 5/6) exercise retire on a compartment holding a **live** document and never an orphaned one,
so γ's orphan-clearing path is behaviour their fixtures genuinely never reach — and that was confirmed
by re-running the script green and unmodified, not by asserting it.

---

## Disposition

| # | Finding | Severity | Fix |
|---|---------|----------|-----|
| 1 | C6.2 brief §1's surface-class table has two rows; a third class exists (mutation on a specific document — `purge.py:224`) | 📋 | amend the brief to three rows; **no code change** — purge's gating is correct and must stay |
| 2 | live mapping + `success = false` upload row → provenance 404s it as never-existed | 📋 | backlog: prove existence from the live `document_classifications` row, not from `AND success` |
| 3 | `checkpoint_wp_c6_1.sh` line 5 superseded; the "unaffected" claim was wrong | 📋 | done (line rewritten, both headers record it); carry the lesson forward |

**None of these blocks `b6c35a5`.** No document content leaks, no data is lost, and the C-series
security properties were re-verified green at commit time. Findings 1 and 3 are already closed by this
document and the checkpoint headers respectively; **finding 2 is the only one carrying forward**, and
it joins the standing backlog rather than proposing a `WP-C6.3`.

**Worth recording alongside these:** the two observations from the same assumptions pass that C6.2
*did* act on — the `manage_list` document-count inconsistency (assumption 4, reported rather than
silently fixed, then folded into γ by Mub's decision of 2026-08-06 so that the retire gate, the admin
count and the contents list all agree on "documents that still exist"), and the live orphan
`Indiana Jones.docx → cassie` (purged 2026-08-01, audit `16888`), cleaned up via the supported path
by retiring `cassie` — **terminally**, 2026-08-07 00:02:26 UTC. That retirement removed the hand-check
fixture *"a compartment Cassie IS a member of"*; see the handoff §8.
