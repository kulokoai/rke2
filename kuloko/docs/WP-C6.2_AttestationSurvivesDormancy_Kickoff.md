# WP-C6.2 — Attestation survives dormancy (and the orphaned-tag retire gate)

**Status:** **PROPOSED** — α ratified by Mub 2026-08-04 ("lets go with the first"); γ follows from it.
**β verified already correct 2026-08-04 and downgraded to an assert-only regression guard**, so this WP
is two code changes, not three. **Branch:** `phase1b-value` · local commits only. **On top of:** `053910d` (WP-C6.1).
**Source:** design review of C6.1, 2026-08-04.

---

## 1. Why this exists

C6.1 correctly gated `/documents/{name}/provenance` on compartment coverage. But coverage comes from
`user_compartment_set`, which filters `c.active` — and C6 introduced two states where `active` is false.
So:

> Once a case compartment goes **dormant or retired**, provenance returns **404 to everyone**, admins
> included — permanently in the retired case, since retirement is terminal.

That defeats C6 §3a.2 in exactly the scenario it was written for: a records officer attesting to chain of
custody **years later**, when the case is closed and the compartment retired.

**The generalisable rule this exposes, and the one thing to take from this WP:**

| Surface class | Behaviour on a dormant/retired compartment | Examples |
|---|---|---|
| **Retrieval & display** | **goes dark** — correct C3-α, do not change | query path, register, C5 chips, citations, pickers |
| **Attestation & preservation** | **must NOT go dark** | `/provenance`, legal hold apply/release |

C6 under-specified this interaction — the brief treated coverage as a single predicate to reuse
everywhere, without distinguishing *reading a document* from *attesting that it existed* or *preserving
it*. That is the root cause of both C6.1 and this WP, and it is a brief defect, not a build defect.

A second, smaller issue found in the same review: **purge leaves an orphaned `document_compartments`
row** (`purge.py` never touches it — confirmed empirically during C6.1), and C6's retire gate counts raw
rows from that table. So a compartment whose documents were all purged **can never be retired** — a
smaller version of the trapdoor C6 existed to close. Live example: `Indiana Jones.docx` is still tagged
to `cassie` after being purged on 2026-08-01 (audit `16888`, `mappings_deleted: 1`).

## 2. Objective

- provenance stays answerable for a **purged** document regardless of compartment state;
- **legal hold** can be applied to and released from a document in a dormant or retired compartment;
- **retire** counts only documents that still exist, and leaves no orphaned tags behind;
- the display surfaces are **unchanged** — they must still go dark.

## 3. Design decisions

**C6.2-α [RATIFIED 2026-08-04, Mub] — a PURGED document's provenance falls back to `documents.govern`
alone.**

| Document state | Gate |
|---|---|
| **live** (classification mapping present) | `documents.govern` **+ clearance + compartment coverage** — 404 on any refusal, as C6.1 built |
| **purged** (no mapping; a `document.purge` audit row exists) | `documents.govern` **alone** — return the provenance |
| **never existed** (no `ingest.upload` audit row) | **404**, identical body to the live-refusal case |

**The residual disclosure, stated plainly so it is a decision and not an accident:** a `documents.govern`
holder can determine that a filename *once existed and was purged*, plus its `sha256` and
`classification_at_upload`. They cannot retrieve it — it is purged — and they learn nothing about its
contents. Live documents remain fully coverage-gated, and a nonexistent name is still indistinguishable
from a live document the caller cannot cover.

Ratified because **continuity of possession for withdrawn records is a requirement** (C6 §3a.2), and the
holder of a records-stewardship slug attesting to the chain of custody of a purged record is the intended
use of that slug. C6.1's original design — coverage in all cases — traded an evidentiary requirement for
a marginal confidentiality gain.

*Note this restores part of CC's original C6 design.* It was right for the purged branch and wrong for
the live branch; C6.1 corrected the live branch and over-corrected the purged one.

**C6.2-β [VERIFIED CORRECT — assert only, no change] — legal hold is already not coverage-gated.**
Checked 2026-08-04: `get_document_hold`, `apply_document_hold` and `release_document_hold`
(`legal_holds.py:64–120`) are gated on **`documents.legalhold` plus `_document_exists(name)` only** —
no `covered()` call, no `user_compartment_set`. (The `covered` / `document_tags` imports at line 28 are
used by the provenance and sweep code, not here.) So a hold **can** be applied to a document in a
dormant or retired compartment today, which is the correct behaviour: **preserving a record is not
reading it.**

No fix needed. **Add the regression guard** (acceptance 6 and 7) so a future WP cannot quietly attach
coverage gating to a preservation surface — the exact mistake C6.1 made on provenance.

*Recorded, not fixed:* `_document_exists` means a **purged** document cannot be held or released. Mostly
moot — C6-ε prevents purging a held document, so a purged document was never held, and there is no
destruction path for the soft-retained `purged/` copy that a hold would protect. **It stops being moot
the day the deferred retention rules engine (C6 §3a / η) gains a true-destruction path**, at which point
holding an already-withdrawn record becomes meaningful. Logged for that WP.

**C6.2-γ — retire counts only documents that still exist, and clears orphaned tags as it retires.**

- The retire gate (`compartments.py:168`) counts rows whose `document_name` still has a live document —
  **reusing `_document_exists` from `legal_holds.py`** (or its underlying query) rather than defining a
  second notion of "still exists". One predicate, per the standing discipline.
- Retiring **clears** any remaining orphaned tag rows for that compartment, audited as part of
  `compartment.retired` (count in the detail). No dangling rows, no cascade beyond the compartment
  being retired.
- **Purge behaviour is unchanged** — the tag still survives purge. It is harmless (α no longer depends on
  it), and leaving it is a small record of what the document was tagged to.

*Also report:* `document_compartments.document_name` has no foreign key to any documents table, which is
why orphans are possible at all. Worth noting in the handoff; not worth a schema change in this WP.

## 4. What to build

- **α (the main change):** the three-branch gate above on `/documents/{name}/provenance`; refusal bodies byte-identical
  between "cannot cover", "below clearance" and "never existed".
- **β:** no code change — add the assert-only regression guard (acceptance 6 and 7).
- **γ:** retire counts live documents only; clears orphaned tags; audits the count.
- **Clean up the live orphan:** `Indiana Jones.docx` → `cassie`. Report it rather than silently deleting.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| Changing the **display** surfaces | They must keep going dark on dormant/retired — C3-α, deliberately unchanged. |
| Adding a FK to `document_compartments.document_name` | Schema change with migration risk; the orphan is handled behaviourally in γ. |
| Changing purge to clear the tag | Unnecessary once α no longer depends on it, and the surviving row is a small record. |
| A citation table | Phase D (backlog 9d). |
| W1 finding 6 (Condition branch edges) | Unrelated frontend fix, still open. |

## 6. Acceptance criteria — `checkpoint_wp_c6_2.sh`

1. **α live, LEAK-GATED:** a `documents.govern` holder who cannot cover a **live** compartmented document
   gets 404; a **nonexistent** name gets the **byte-identical** 404. (C6.1's line 1, preserved.)
2. **α live positive control:** an entitled, cleared holder gets the full payload. Without this, line 1
   can pass vacuously.
3. **α purged:** a **purged** document's provenance is returned to a `documents.govern` holder who does
   **not** cover its compartment — `sha256`, `purged: true`, `retained_under`, classification from the
   purge audit row.
4. **α purged + dormant compartment:** the same call succeeds when the document's compartment is
   **dormant** — the §3a.2 scenario. **This is the line that would have failed before this WP.**
5. **α purged + retired compartment:** likewise succeeds.
6. **β regression guard:** a legal hold can be **applied and released** on a document whose compartment
   is **dormant**, by a `documents.legalhold` holder, audited both ways. *This passes today — the line
   exists so it cannot silently stop passing.*
7. **β regression guard:** the same for a **retired** compartment.
8. **γ:** a compartment holding **only orphaned tags** (all its documents purged) **can be retired**.
9. **γ:** retiring clears those orphaned tag rows and audits the count; a compartment with a **live**
   document still refuses, naming the count.
10. **Display surfaces unchanged, LEAK-GATED:** a document in a dormant compartment is still absent from
    the register, the query path, citations and chips for **everyone** — `checkpoint_wp_c3.sh` §6 passes
    verbatim. Attestation opening up must not open display.
11. **Regression:** `checkpoint_wp_c6.sh` and `checkpoint_wp_c6_1.sh` pass, except where α/γ deliberately
    supersede them — name the lines and why in the header, as C6.1 did. C0–C5.1 + W1 + UX1 green;
    `tests/acceptance_phase1.sh` green; retrieval eval `--gate` GREEN with the C1 leak gate armed; tsc
    clean; vitest green apart from the known `query-workspace.test.tsx` failure.

**Hand UI:** none — all three are API surfaces. Line 10 is covered by the existing C3 hand check.

## 7. Commit

```
WP-C6.2: attestation survives dormancy — purged-document provenance, hold on dormant, retire past orphans

- legal hold was already ungated on coverage (verified, not changed); regression
  guards added so a preservation surface cannot silently acquire coverage gating
- provenance gate is now state-aware: a LIVE document stays fully coverage-gated
  (C6.1), a PURGED document falls back to documents.govern alone, and a name that
  never existed returns the byte-identical 404. Continuity of possession (C6 §3a.2)
  no longer depends on the compartment still being active
- retire counts only documents that still exist and clears orphaned tag rows as it
  retires (purge leaves them behind; purge behaviour itself unchanged)
- display surfaces are untouched and still go dark on dormant/retired (C3-alpha):
  attestation opening up does not open retrieval
```

**Stop after the checkpoint is green and committed. Report back.**

## 8. Assumptions to confirm before coding

1. **~~Is legal hold apply/release coverage-gated?~~ ANSWERED 2026-08-04 — it is not.** β is assert-only.
2. **How is "purged" best determined** — absence of a `document_classifications` mapping, presence of a
   `document.purge` audit row, or both? α needs a discriminator that cannot be spoofed by a
   never-existed name; recommend requiring an `ingest.upload` row **and** a `document.purge` row.
3. **Does anything else read `user_compartment_set` for a non-retrieval purpose?** α and β are the two
   attestation surfaces we know of; grep for other callers and report any that are neither
   retrieval/display nor attestation, so the §1 table stays true.
4. **Does the retire gate have any other caller** (e.g. a UI pre-check showing the count)? γ changes the
   count's meaning; keep them consistent.
5. **α must not weaken the live branch.** C6.1's coverage gating on live documents stays exactly as
   built. If the state-aware branch cannot be added without loosening the live case, **stop and report**.
