# WP-C5.1 — Compartments: management & UX surfacing (agent-member display + uploader cue)

**Phase:** Compartments · **Package:** WP-C5.1 — the batched follow-on to C5: close two surfacing gaps that are completeness/UX, not leak-sensitive.
**Branch:** `phase1b-value` · **local commits only, never push.**
**Depends on:** WP-C5 committed (`5138d04`). C1–C4 + C5 all in place and hand-confirmed.
**Parent brief:** `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` (D1–D8).
**Origin:** the two items deferred out of C5 by risk class, plus the WP-C3 hand-check finding 1 (`WP-C3_HandCheck_Findings.md`).

---

## 1. Why this is separate from C5 (and lower-risk)

C5 was leak-sensitive — every chip was a potential name-leak, so it earned a zero-tolerance
leak gate. C5.1 is the opposite class: two surfacing gaps that **add no new visibility of any
compartment to anyone not already entitled**. The agent-member display shows a manager the
members of a group they already manage; the uploader cue echoes back to an uploader a compartment
**they themselves just chose**. Neither reveals a name to someone who couldn't already see it.
So C5.1 is a normal checkpoint, not a leak-gated one — but it still respects the one no-oracle
line that applies (below).

## 2. Objective

Two things:

- **Agent-member display + edit.** WP-C4 made agent↔group membership real but **API-only**
  (`agent_ids` on `PUT /api/groups/{id}/members`); nothing renders it. Surface agent members in
  the admin Groups/Compartments UI, and let a manager add/remove an agent through the same control
  users already use — closing the C4 gap so agent compartment grants are UI-complete, not
  API-only.
- **Uploader cue.** After an upload that assigns a compartment, tell the uploader what happened —
  directly fixing the WP-C3 finding where a successful compartment-tagged upload looked, from the
  uploader's seat, exactly like a lost document.

## 3. Design decisions — LOCKED (confirmed by Mub 2026-07-27)

**C5.1-α — uploader cue: echo-only, self-scoped, visibility-accurate. LOCKED.** After an
upload, if a compartment was assigned, show an immediate confirmation that (a) names the
compartment **the uploader just assigned** — safe, because by C2-α they held the slug and were
entitled to assign it, so it's not new information to them — and (b) states the resulting
visibility. Crucially, **if the uploader is not themselves a covering member** of that compartment
(e.g. a `compartments.manage` manager who can *assign* it but doesn't *belong* to it), the cue says
so plainly: *"This document is now visible only to members of [X]. You are not a member, so it will
not appear in your own register."* That sentence is the actual fix for the C3 confusion — it
pre-empts "did my upload vanish?" by naming the managing-≠-membership rule at the moment it bites.
No compartment selected ⇒ no cue (uncompartmented upload behaves exactly as today, D8).
*(Rejected: a generic "upload complete" with no compartment context — that's the status quo that
produced the finding; and: echoing any compartment the actor did not themselves assign — that
would be a leak.)*

**C5.1-β — agent membership rides the existing group-members editor. LOCKED.** Agents appear
in, and are added/removed through, the **same group-members control users already use** — listed
alongside user members, **visually distinguished** as agents. The write path is the C4 `agent_ids`
field on `PUT /api/groups/{id}/members` (already server-enforced by `groups.manage`, already
audited) — C5.1 is the **UI** for it, no new endpoint. *(Rejected: a separate agent-only
management screen — needless divergence from the user-member idiom, and a second surface to keep
in sync.)*

## 4. What to build

- **Agent members in the Groups/Compartments admin UI:** render the group's agent members
  (from `agent_group_members`) alongside user members, clearly labelled as agents; add/remove an
  agent through the existing members editor, writing via the C4 `agent_ids` PUT path. `groups.manage`
  enforced server-side (already is — the UI must not be the only gate). Audited (already is).
- **Uploader cue:** on upload completion where a compartment was assigned, surface the C5.1-α
  confirmation, computing the "are you a member?" branch from the same coverage resolver (C1) so the
  visibility sentence is accurate. Reuse the locked chip grammar for the compartment name in the cue
  if a chip is shown.
- **Do not touch** coverage, retrieval, counts, the C5 chip gate, or `classified_retrieve` (C1–C5).
  C5.1 is management-UI + one post-upload message. The uploader cue is **display of the actor's own
  action**, not a new read of anyone else's data.

## 5. Out of scope

| Deferred / not this WP | What |
|---|---|
| Product decision (still open) | `skipped_empty` signal + whether to OCR image-only PDFs (`WP-C3_HandCheck_Findings.md` finding 2) — needs a scope call from Mub; not surfacing, does not ride C5.1 |
| — | Any change to coverage, retrieval, counts, chips, or the C4 intersection logic |
| — | Editor-side cue parity — C2's tag/untag editor already shows the current tag; if a "now hidden from you" note there is wanted too, note it but keep C5.1 scoped to the *upload* path that produced the finding unless trivially shared |

## 6. Acceptance criteria — `checkpoint_wp_c5_1.sh` + hand UI

**Scripted:**

1. **Uploader cue — member case:** a user who *is* a member of compartment X uploads a doc tagged X →
   cue confirms "tagged to X, visible to members of X" and does **not** claim it's hidden from them
   (they're a member; it will appear in their register).
2. **Uploader cue — manager-not-member case:** a `compartments.manage` holder who is **not** a member
   of X tags a doc into X on upload → cue names X **and** states it won't appear in their own register.
   (This is the exact C3-finding scenario.)
3. **Uploader cue — uncompartmented:** upload with no compartment → **no cue**, behaviour byte-identical
   to today (D8).
4. **Cue no-oracle:** the cue only ever names a compartment the actor was entitled to assign; there is
   no path to a cue naming a compartment the actor could not assign.
5. **Agent-member display:** a group with an agent member (grant one via the C4 path) shows that agent
   in the admin UI, labelled as an agent, distinct from user members.
6. **Agent-member edit:** add an agent to a group and remove it **through the UI** → reflected in
   `agent_group_members`; audited; a user without `groups.manage` gets **403** (server-side, not just a
   hidden button).
7. **No-oracle on the admin surface:** a viewer sees agent members only for groups they're entitled to
   manage; no group/compartment name surfaces to someone not entitled (inherits existing admin gating).
8. **Regression:** full suite + retrieval eval GREEN, C1 leak gate armed; `checkpoint_wp_c1/c2/c2_1
   (6/6)/c3/c4/c5` all still pass. No change to coverage, retrieval, counts, or the C5 chip behaviour.

**Hand UI (Cassie/Alba, rendered pixels):** a manager sees agent members rendered in the group editor
and can add/remove an agent cleanly; an uploader who tags on upload sees the accurate cue (member vs
not-a-member wording); an uncompartmented upload shows no cue. As before, a non-entitled viewer sees no
admin surface and no name they shouldn't.

## 7. Commit

```
WP-C5.1: surfacing — agent-member display/edit + post-upload compartment cue

- agent↔group membership surfaced in the Groups/Compartments admin UI (from
  agent_group_members), added/removed via the existing members editor using the
  C4 agent_ids PUT path; groups.manage server-enforced, audited — closes the C4
  API-only gap
- post-upload cue names the compartment the uploader assigned and states resulting
  visibility; when the uploader is not a covering member it says the doc won't appear
  in their own register (fixes the WP-C3 uploader-confusion finding); no cue for
  uncompartmented uploads (D8); cue echoes only a compartment the actor could assign
- presentation/management only: coverage, retrieval, counts, C5 chips, and
  classified_retrieve untouched (C1–C5)
```

**Stop after the WP-C5.1 checkpoint is green and committed. Report back.** (This closes the deferred
C5 companions; `skipped_empty`/OCR remains a separate product decision, not a queued WP.)

## 8. Assumptions to confirm before coding

1. **The upload response/flow** — does the upload path already return (or can it cheaply return) the
   assigned compartment and enough to compute the uploader's membership, so the cue is accurate without
   a second round-trip?
2. **The group-members editor component** — the exact control C5.1-β reuses; confirm it can list and
   edit two principal types (users + agents) via the C4 `agent_ids` field without a new endpoint.
3. **Visual distinction** for agents vs users in the members list (reuse an existing idiom if one
   exists; don't invent a new one).
4. **`groups.manage` vs `compartments.manage`** — confirm `groups.manage` is the correct gate for the
   agent-member editor (C4 used it for the `agent_ids` PUT); keep them consistent.
5. **The coverage resolver is callable at upload-completion** to compute the member/not-member branch of
   the cue (C5.1-α), reusing C1 — no bespoke membership check.
6. **Where the cue renders** — the upload flow's completion UI; confirm it can carry a short message
   without disturbing the uncompartmented path.
