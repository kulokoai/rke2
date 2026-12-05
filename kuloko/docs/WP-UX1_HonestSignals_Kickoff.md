# WP-UX1 — Honest signals (tell the user what the system already knows)

**Status:** **PROPOSED** — awaiting Mub lock (α–ε below; γ is the one that needs real thought).
**Phase:** housekeeping/trust WP, sits outside the lettered phases. Runs while Phase D awaits its
Mub + Mike lock.
**Branch:** `phase1b-value` · local commits only. **On top of:** `130f119` (WP-W1 committed).
**Source:** standing findings **#1 (signal half), #2, #7, #8** in `Kuloko_Project_State_Handoff.md`
§10, and `WP-W1_HandCheck_Findings.md` findings 2 and 3.

---

## 1. Why this exists

Four separate-looking findings are one defect: **the appliance does the right thing and doesn't say
so.** In every case the backend already holds the truth, correctly, in an audited row — and the screen
either says nothing, says the opposite, or says something different on each attempt.

| # | What happens | What the system actually knows |
|---|---|---|
| 7 | Upload shows ✓; document is never searchable | `ingestion_events.stage = no_content`, `chunk_count 0` |
| 1 | No mention that a scanned PDF has no extractable text | `ingest_files.status = skipped_empty` |
| 8 | Tagged doc silently invisible to its own uploader | `document_compartments` row + the C1 coverage predicate |
| 2 | Controls silently vanish mid-task | `GET /api/auth/me → 401` |

Two things make this worth a WP rather than a backlog line.

**It keeps recurring.** `skipped_empty` was documented on 2026-07-26 in `WP-C3_HandCheck_Findings.md`
(Finding 2), and on 2026-07-31 the *same file* cost another investigation — a tester polling
`GET /api/documents?q=C3+Handcheck.pd` every 15 seconds for four minutes, hunting a document the box
had quietly declined to index. Logging it twice hasn't fixed it.

**It is a trust defect, not a cosmetic one.** The product's entire pitch is "Your Data, Your Control."
For a police customer, "I uploaded the file and the appliance ate it" is precisely the failure mode
that loses the room — and it's worse than a visible error, because the user has no idea anything went
wrong. Eight work packages went into proving the box doesn't *leak*; this one proves it doesn't
*lie by omission*.

Note what this WP is **not**: it changes no enforcement predicate, no pipeline stage, and no stored
data. Every fix is "surface a state that already exists."

## 2. Objective

Close findings #1 (signal half), #2, #7 and #8 by making four surfaces report the terminal truth:
the post-upload row, the no-extractable-text case, the compartment cue on **inherited** tags, and
session expiry. Additive display work only, on top of `130f119`.

## 3. Design decisions — PROPOSED (Mub to lock)

**UX1-α — the upload row reflects the TERMINAL pipeline state, not the acceptance receipt.
(RECOMMENDED.)** `POST /api/ingest/upload` returns `{"ok":true,"filename":…,"size":…}` the moment the
file is accepted, before extraction. `ok` is a **receipt**, and the UI currently renders it as an
**outcome** and never revisits it. Fix on the **client** by reusing the polling the Data Ingestion
screen already does (`GET /api/ingestion/events?limit=50`, observed firing ~every 15s), advancing the
row when the document reaches a terminal stage.

*Rejected: making the upload endpoint block until extraction completes* — it would turn a fast
acknowledgement into a multi-second hang and change a contract the C5.1 checkpoint pins.
**Constraint: the upload response body must stay byte-identical** — `checkpoint_wp_c5_1.sh` §3 asserts
`response keys exactly {filename,ok,size}` and *no `compartment` substring* on the uncompartmented
path. UX1 must not touch it.

**UX1-β — three distinct terminal states, and "no content" is NOT "failed". (RECOMMENDED.)** The row
resolves to exactly one of:

| State | Wording (proposed) | Treatment |
|---|---|---|
| `indexed` | "Indexed — N chunks, searchable" | success |
| `no_content` | **"No extractable text — this document won't be searchable."** | warning, **not** error |
| `failed` / `stalled` | names the failure honestly | error |

The `no_content` string is the one standing finding #1 already prescribes. It must **not** read
"upload failed" — the upload succeeded; the *extraction* found nothing. And it must be
**deterministic**: the same file produced "upload failed" on one attempt and a bare ✓ on the next two,
which is its own bug.

*Also proposed:* the register already renders `no-content` status (asserted by the suite), so the
vocabulary exists — reuse it rather than inventing a second one.

**UX1-γ — the compartment cue fires on the RESULTING tag, assigned or inherited — but never names a
compartment the actor could not have assigned. (RECOMMENDED — this is the sharp edge; please read.)**

C5.1's cue triggers on a compartment the uploader **assigns**. If a document already carries a tag,
re-uploading it with "None" keeps that tag, fires no cue, and can leave the doc invisible to its own
uploader — the exact problem C5.1 exists to solve, via a path it doesn't cover.

The fix has a genuine no-oracle edge. The resulting tag may be a compartment the uploader **cannot see
the name of**. So, two branches:

- **Actor is entitled to that compartment name** (they could have assigned it — the C2-β predicate) →
  cue names it, exactly as C5.1 does today, including the "won't appear in your own register" warning
  when they aren't a member.
- **Actor is NOT entitled to the name** → the cue states the *consequence* without the name: e.g.
  *"This document is restricted and will not appear in your register."* **It must never name, key,
  slug, or otherwise identify the compartment.** This is a hard FAIL line in the checkpoint.

*Rationale for saying anything at all in the second branch:* the uploader already knows the document
exists (they just uploaded it), so confirming *its* restricted status reveals nothing about the
compartment's existence. **Mub: this is the judgement call to lock.** The conservative alternative is
to say nothing in branch two, accepting that a small number of uploads still look "lost" — safer, less
helpful. Recommend the branch-two wording above; flag if you'd rather be stricter.

**UX1-δ — "None (uncompartmented)" must stop implying it will clear an existing tag. (RECOMMENDED.)**
Relabel the control so the default reads as *no change* rather than *no compartment* — e.g.
**"No compartment change"** with the current tag shown when one exists and the actor is entitled to see
it.

*Rejected: making "None" actually clear the tag.* That would let an actor strip a compartment they may
not cover or even be able to see — a privilege and leak problem, not a UX improvement. Clearing stays
where C2 put it: the explicit tag/untag editor, slug-gated and entitlement-checked.

**UX1-ε — session expiry is handled ONCE, globally. (RECOMMENDED.)** A single interceptor on the
existing UI fetch wrapper turns any `401` into a visible *"Your session expired — please sign in
again"* state, instead of controls silently disappearing. One place, not per-surface — the same
"one predicate, reused everywhere" discipline that Phase C ran on. The suite already asserts
`no unapproved raw fetch call-sites in the UI`, so a wrapper exists to hang this on.

## 4. What to build

- **Terminal-state resolution on the upload row** (α/β): consume the existing events poll; map
  `indexed` / `no_content` / `failed` to three distinct, deterministic treatments with the §3-β
  wording. No change to the upload response body.
- **Cue on the resulting compartment** (γ): extend the C5.1 cue to fire on inherited tags, with the
  two-branch entitlement rule. Reuse the **existing C1/C2-β predicates** — no new predicate.
- **Relabel the compartment default** (δ), and show the current tag where the actor is entitled to it.
- **Global 401 handling** (ε) on the existing fetch wrapper.
- **Optional, Mub's call:** a register filter or count for `no-content` documents, so the 15 already in
  the corpus are discoverable rather than merely present. Cheap, and it turns a latent gap into a
  visible list.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| **OCR for scanned PDFs** | The *scope* question (should the appliance OCR?) is a Mub/Mike product call. Signalling is independent of the answer — this WP tells the truth about today's behaviour either way. |
| Retro-fixing the 15 existing `skipped_empty` docs | Surfacing them is optional (§4); re-ingesting them is OCR work. |
| Any enforcement change | No change to `classified_retrieve`, coverage predicates, C1–C5.1, or W1. |
| Clearing compartments via the upload control | Stays in the C2 editor (see δ). |
| The pre-existing `query-workspace.test.tsx` failure | Separate housekeeping (finding #3). |
| Harness findings #9–#13 | Test-script hygiene, not product. Do them as a separate half-hour. |

## 6. Acceptance criteria — `checkpoint_wp_ux1.sh` + hand UI

**Scripted.** Reuse the `zz-smoke` idiom and a **new zero-text fixture** (a small image-only PDF —
do *not* reuse `C3 Handcheck.pdf`, which carries a deactivated-compartment tag and is dark to
everyone):

1. **Terminal state, no-content:** upload the zero-text fixture → the surface the UI reads reports a
   terminal `no_content` with `chunk_count 0`; the row's final state is **warning, not error, not ✓**.
2. **Terminal state, indexed:** upload a normal text doc → resolves to `indexed` with its chunk count.
3. **`no_content` ≠ `failed`:** the two are distinguishable in the payload the UI consumes; nothing
   renders the word "failed" for a zero-text document.
4. **Determinism:** the same fixture uploaded **twice** produces the **same** terminal state and the
   same wording both times.
5. **Response-shape non-regression (hard):** the uncompartmented upload response is still exactly
   `{filename, ok, size}` with no `compartment` substring — i.e. `checkpoint_wp_c5_1.sh` §3 still
   passes unmodified.
6. **Cue on inherited tag, entitled actor:** re-upload a doc already tagged into a compartment the
   actor **is** entitled to → cue fires and names it, with the non-member warning where applicable.
7. **Cue on inherited tag, NON-entitled actor — LEAK-GATED, zero tolerance:** re-upload a doc tagged
   into a compartment the actor is **not** entitled to → cue states the restriction and **names
   nothing**. Any compartment name, key, slug, label, or id anywhere in that response is an **instant
   gate failure**, same class as a C2.1 leak.
8. **"None" wording:** the default control no longer asserts it will clear a tag; an existing tag is
   surfaced only where the actor is entitled to see it.
9. **Session expiry:** an expired/invalid session on a state-changing call yields the visible
   expired-session state, not a silent control drop. Verified through the wrapper, not per-screen.
10. **D3/D8 non-regression:** an untagged, text-bearing upload behaves **exactly** as today —
    same response, same register row, no cue, no compartment mention anywhere.
11. **Regression:** full suite + retrieval eval GREEN with the C1 leak gate armed;
    `checkpoint_wp_c{0,1,2,2_1,3,4,5,5_1}.sh` + `checkpoint_wp_w1.sh` all still pass.

**Hand UI (Cassie/Alba, rendered pixels).** Cassie: upload a scanned/image-only PDF and confirm she is
*told* it won't be searchable, in plain language, without the word "failed"; upload a normal doc and
confirm it reads as indexed; re-upload an already-tagged doc and confirm the cue explains why it may
not appear in her register; leave a tab idle until the session expires and confirm the app **says so**
instead of quietly losing controls. Alba: confirm she never sees a compartment name in any cue, and
that nothing about the restricted document's compartment reaches her screen.

> **Testers' note to carry into the sheet:** "no extractable text" is the system being *honest*, not
> broken. The defect would be silence.

## 7. Commit

```
WP-UX1: honest signals — terminal upload state, no-content wording, inherited-tag cue, session expiry

- upload row resolves to the TERMINAL pipeline state via the existing events poll;
  ok:true is treated as a receipt, not an outcome (upload response body unchanged)
- three distinct terminal states: indexed / no-content / failed; a zero-text document
  reads "no extractable text — this document won't be searchable", never "failed"
- compartment cue fires on the RESULTING tag (assigned or inherited), reusing the
  C1/C2-β predicates; never names a compartment the actor could not assign (D4)
- "None" no longer implies clearing an existing tag; clearing stays in the C2 editor
- session expiry surfaces once, globally, on the existing fetch wrapper
- display only: no enforcement, pipeline, or stored-data change; C1-C5.1 + W1 untouched
```

**Stop after the checkpoint is green and committed. Report back.**

## 8. Assumptions to confirm before coding

1. **The events poll is already there and sufficient.** DevTools shows `GET /api/ingestion/events?limit=50`
   firing repeatedly on the ingestion screen. Confirm it (a) covers the just-uploaded document, (b)
   carries `stage` + `chunk_count`, and (c) is compartment-filtered per C2.1 — a poll that returned
   hidden documents would be an enumeration leak, so verify UX1 reads the *filtered* feed.
2. **The upload response contract is pinned.** Confirm `checkpoint_wp_c5_1.sh` §3's
   `response keys exactly {filename,ok,size}` assertion, and build α without touching it.
3. **Where the C5.1 cue is rendered**, and whether it already receives enough context to answer "is
   the actor entitled to this compartment's name?" — or whether that needs a (read-only) addition to
   the payload. If the latter, it must reuse the existing predicate, not a new one.
4. **The fetch wrapper's shape** — the suite asserts writes go through a wrapper; confirm it's a single
   choke point suitable for a global 401 interceptor, and that reads go through it too.
5. **A zero-text fixture exists or needs making** — a small image-only PDF, run-scoped
   (`zz-smoke-ux1-*`), with a trap that purges it. Do **not** reuse `C3 Handcheck.pdf`.
6. **γ's branch-two wording is a locked decision, not CC's to choose.** If Mub hasn't locked it, stop
   and ask — it is a no-oracle judgement, and guessing on a no-oracle line is exactly the class of
   error the C2.1 remediation existed to fix.
7. **Whether §4's optional `no-content` register filter is in or out** — it changes the scope by a
   meaningful amount and is Mub's call.
