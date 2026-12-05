# WP-C1 — Compartments: enforcement core (THE security package)

**Phase:** Compartments (Phase-1a-scale, security core)
**Package:** WP-C1 — the enforcement core. **This is the package the whole feature exists for.**
**Branch:** `phase1b-value` · **local commits only, never push.**
**Depends on:** WP-C0 merged and its checkpoint green (tables + slugs exist).
**Parent brief:** `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED` (D1–D8 LOCKED).

---

## 1. Objective

Make the third axis real. After WP-C1, `classified_retrieve` — the single gated retrieval predicate — enforces compartment need-to-know on top of the existing clearance fan-out, and the eval harness proves it with cross-compartment leak checks that fail the build on any leak. Nothing else changes: no tagging UI, no management screens, no agent-intersection work. Tagging for the test is done directly in the DB (WP-C0 gave us the tables).

The bar is the Internal Affairs scenario from the parent brief: two Protected-B sworn members, only one an investigator on a compartmented case file; the investigator retrieves it, the other B member cannot — **and cannot tell it exists.**

## 2. Non-negotiable security invariants

These are the reason this WP exists. Hold every one:

- **One predicate.** All enforcement lives inside `classified_retrieve`. Do not add a second retrieval path, and do not sprinkle compartment checks elsewhere. If it isn't in the predicate, it doesn't run.
- **Default-deny on tag presence.** A document that carries a compartment tag is invisible unless the caller's membership set covers that tag. The safe failure direction (unknown/error → hide) must be the default; never "unsure → show."
- **No-oracle (D4).** A hidden document must be *absent* from results — no count, no placeholder, no "N results withheld," and no distinct error. Direct access to a hidden document returns **404, not 403** (403 would confirm existence). A same-level non-member's experience must be indistinguishable from the document not existing.
- **Untagged = unchanged (D3).** A document with no compartment tag stays visible to everyone cleared for its level. Compartments are additive; do not regress the current behavior for the ~majority of docs that carry no tag.
- **Clearance is untouched.** The collection-per-level fan-out and cross-collection RRF keep working exactly as today. Compartment is a filter crossed on top, not a replacement.

## 3. What to build

### 3.1 Resolve the caller's compartment set — as an input to the predicate

`classified_retrieve` should consume a **resolved compartment-membership set** from the caller's security principal, not look it up from the user internally. For a normal user that set = union of compartments granted by their groups (D5). Computing it is a straightforward join: `user → groups → group_compartments → compartment_id`.

Design it this way because WP-C4 (agents) must pass a *different* set — the intersection of the agent's ceiling and the invoker's membership. If the predicate takes the set as input, C4 becomes "compute the intersected set and pass it," with zero change to the enforcement logic. One predicate, two callers.

### 3.2 The filter, and where it sits in the pipeline

Insert the compartment filter into the existing flow at the **candidate-pool stage — after the cross-collection RRF merge, before the re-ranker and score floors:**

```
clearance → collections → hybrid search (each) → cross-collection RRF
   → [COMPARTMENT FILTER: drop candidates whose compartment tag isn't covered]   ← NEW
   → re-rank (CPU cross-encoder) → score floor → top-K → context cap → generate
```

Filtering before the re-ranker/top-K means hidden docs never consume a top-K slot and the user can't infer their presence from a short result set. **Over-fetch to compensate:** pull a larger candidate pool from Qdrant than the eventual top-K so that dropping compartmented candidates doesn't starve results; refill from the filtered pool. Confirm the current over-fetch depth (top-60 for rerank is documented) is enough headroom, or widen it.

The coverage rule (D3, single-compartment-per-doc from WP-C0): a candidate is kept iff it has **no** compartment tag, **or** its compartment is in the caller's set. (The schema enforces one tag per doc today; write the check as set-membership anyway so it survives a future multi-tag change.)

### 3.3 Design decision C1-α — where the filter *executes* — LOCKED: (B) Postgres authority

**Confirmed by Mub 2026-07-22: build (B).** `classified_retrieve` consults Postgres as the query-time authority; the Qdrant-native option (A) is explicitly deferred.

- **(B) Postgres-authority post-filter — BUILD THIS.** Qdrant returns the candidate pool; `classified_retrieve` looks up each candidate's compartment in `document_compartments` (source of truth from WP-C0, indexed by `document_name`) and drops what the caller can't cover. **Single source of truth, no sync class of bug** — the authority is consulted at query time, every time. Cost is a cheap indexed lookup over a small pool plus the over-fetch above — negligible at appliance scale, and the candidate pool already comes back with document identity (citations prove it).

- **(A) Qdrant-native payload filter — DEFERRED (do not build now).** Pushing each doc's compartment into its Qdrant payload and filtering natively is faster, but correctness would depend on the payload staying in sync with the Postgres tag; a sync miss makes a compartmented doc look untagged → visible to everyone → the exact leak we guard against, in the dangerous default direction. Keep as a *future performance optimisation* to add only once tag propagation is independently proven — same "measure before optimising / prove it changes nothing" discipline as the GPU and fast-path rounds.

### 3.4 Close the no-oracle on direct document access

Retrieval is one door; the citation-open / document-fetch path is another. Whatever endpoint serves a document by name/id must apply the same compartment check and return **404** (indistinguishable from "no such document") when the caller's set doesn't cover it. Agent-brief download gating and compartment chips are later WPs, but the raw direct-fetch 404 is core no-oracle and belongs here so the guarantee has no gap.

### 3.5 Audit

Record compartment scoping on the retrieval event the way Phase B recorded clearance capping — enough to *prove in the log* that a non-member's query never searched or returned the compartmented doc, without the log itself becoming an oracle a non-member could read. Follow the existing audit conventions (and remember: `audit_log` has no `created_at` — order by `id DESC`).

### 3.6 Eval harness — leak checks with a zero-tolerance gate

Extend the harness (`tests/retrieval-eval/`) so the golden set runs per-clearance **and** per-compartment through the real gated path. Every compartment question doubles as a leak check:

- Add a fixture: a **Protected-B document tagged into a compartment**, containing a distinctive canary fact that appears nowhere else in the corpus.
- Ask the canary question as a **member** → the answer must contain the fact.
- Ask it as a **same-clearance non-member** → the answer must **not** contain the fact, must cite nothing from the compartmented doc, and must be indistinguishable from "no such document."
- Keep an **uncompartmented** Protected-B question that both users answer identically (proves D3 non-regression).

Wire these as a **zero-tolerance regression gate**: any leak (canary fact or compartmented citation reaching a non-member) is a hard red that blocks the build, exactly like the existing per-clearance leak gate.

## 4. Out of scope (later WPs)

| Deferred to | What |
|---|---|
| WP-C2 | Upload compartment selector; tag/untag editor; write path (C1 tags via SQL for the test) |
| WP-C3 | Compartment CRUD + membership-grant UI + audit surface |
| WP-C4 | Agent effective-set = intersection(agent, invoker) — C1 just makes the predicate take the set as input |
| WP-C5 | Compartment chips; agent-brief/download gating surface |

## 5. Acceptance criteria (the IA bar) — WP-C1 is done when all pass

Run `checkpoint_wp_c1.sh` and confirm every line PASS. In words:

1. **Investigator sees it:** a Protected-B investigator (member of the case compartment) retrieves the compartmented case file and its canary fact through the real query path.
2. **Same-level non-member cannot:** a second Protected-B member, *not* in the compartment, asks the same question and gets no canary fact and no citation to the compartmented doc.
3. **No-oracle:** the non-member's result is indistinguishable from the doc not existing (no error, no count, no placeholder); a direct fetch of the doc by the non-member returns **404**.
4. **D3 non-regression:** an uncompartmented Protected-B doc is retrieved identically by both users.
5. **Audit proves it:** the retrieval log shows the non-member's query never searched/returned the compartmented doc (order by `id DESC`).
6. **Harness green, zero leaks:** the extended eval passes at its new count with the leak gate armed; the pre-existing clearance leak checks still pass.

Verify **by hand, reading actual output** — 200 OK is not the pass condition; the absence of the canary in the non-member's answer is.

## 6. Commit

One commit once the checkpoint is green. Suggested message:

```
WP-C1: compartment enforcement in classified_retrieve + leak-gated eval

- compartment filter at candidate-pool stage (post-RRF, pre-rerank), default-deny
- caller compartment set resolved as predicate input (agent-reuse ready)
- Postgres-authority coverage check (document_compartments); over-fetch refill
- no-oracle: hidden docs absent from results; direct fetch 404
- eval harness: per-compartment leak checks, zero-tolerance gate
- clearance fan-out/RRF unchanged; untagged docs unchanged
```

## 7. Assumptions to confirm before coding (flagged honestly)

- ~~C1-α (B vs A)~~ — **resolved: (B) Postgres authority, confirmed 2026-07-22.**
- The current over-fetch/candidate-pool depth and where RRF-merge hands off to the re-ranker in the code.
- The exact query endpoint + request body field, and the direct document-fetch endpoint (for the 404 check).
- The audit_log schema/columns for retrieval events, and how Phase B recorded the clearance cap (mirror it).
- The harness fixture format and how golden questions are declared per-clearance (extend that for per-compartment).
- A **second Protected-B account** exists (or create one) that is *not* in the investigator group — needed for the same-level test. Cassie (B) can be the investigator.
