# WP-UX1 finding — a pre-existing overwrite gap on the no-choice upload path

**Date:** 2026-08-02 · **Raised by:** Mub, during WP-UX1 implementation review.
**Severity:** 🟡 integrity gap, no confidentiality impact. **Not caused by UX1** — pre-existing since
WP-C2; UX1 declined to add a signal for it and the reasoning is recorded here.

## Context

Building UX1-γ (the inherited-tag compartment cue), the first draft answered the non-entitled case
with a `{"restricted_cue": true}` marker on the upload response — "state the consequence, name
nothing." Reviewing it surfaced two problems, both closed the same way: **remove the marker
entirely; the non-entitled response is now byte-identical to a fresh untagged upload.**

## Finding 1 (fixed in this WP) — `restricted_cue` was itself a filename-probe oracle

`restricted_cue: true` fired exactly when an uploaded filename already carried a compartment tag the
actor could not see; it was absent for a genuinely new filename. Those two cases are distinguishable
by the mere PRESENCE of the key — so uploading a decoy under a guessed name (e.g.
`IA_Case_Kestrel_Brief.txt`) would have revealed whether that name exists and is compartmented,
without ever learning which compartment. `checkpoint_wp_ux1.sh`'s original line 7 did not catch
this: it asserted no compartment *name* leaked, but the oracle was the cue's existence, not its
content.

**Fix:** the non-entitled branch produces NO decoration at all. Line 7 now asserts the response is
**byte-identical** to a fresh untagged upload (exact keys `{filename, ok, size}`, no `compartment`
substring, no `restricted_cue`/`compartment_cue`/`inherited` key anywhere).

## Finding 2 (NOT fixed here — tracked for WP-C6) — the no-choice path has no overwrite guard

Reviewing the fix surfaced the reason a "safe" branch-two cue seemed necessary in the first place:
**a same-clearance non-member CAN overwrite a compartmented document by guessing its filename.**

`gateway.py`'s `_resolve_upload_compartment` has a no-oracle guard for the *assign* path: re-upload
into a name whose current tag the uploader cannot see raises `404 "document not found"` —
indistinguishable from the name not existing (`gateway.py:673`, comment: *"no-oracle (D4) — refuse
exactly like a nonexistent document, editor semantics"*). That guard runs **only inside
`if comp_choice is not None`** — i.e. only when the uploader explicitly selected a compartment.

The default **"No compartment change"** path (`comp_choice is None`) has no equivalent check. A
non-member who knows or guesses a compartmented document's exact filename can re-upload new content
under that name, and the upload succeeds:

- **Confidentiality holds.** The existing tag survives untouched (the transaction only writes a tag
  when `comp_choice is not None`); the new content lands inside the SAME compartment as the old, so
  nothing becomes visible to anyone who couldn't already see it.
- **Integrity does not.** The overwrite is real, audited (`ingest.upload`, `success: true`), and
  unblocked. The actor never learns the compartment's name or contents — but they can silently
  replace a case file they cannot read.

## Why this WP did not fix Finding 2

Hoisting the `gateway.py:673` guard to run unconditionally (i.e. checking the existing tag against
`assignable_compartments` even when the uploader made no compartment selection) is an **enforcement
change** — new refusal paths, a new interaction with `compartments.manage`, and a decision about
what happens to a document tagged into a **deactivated** compartment (dark to everyone, including
admins — C3-α) on this path. UX1 is scoped to display/signalling only; this is a write-path
control change and belongs in its own work package.

**Recommendation:** WP-C6 — extend the no-oracle overwrite guard to the no-choice upload path,
resolving the deactivated-compartment edge case at the same time (a deactivated compartment's tag
should almost certainly still block an overwrite from a non-covering actor, but this needs the same
care C3 gave the read side, not a guess folded into an unrelated WP).

## Disposition

| # | Finding | Severity | Owner / next step |
|---|---------|----------|--------------------|
| 1 | `restricted_cue` was a filename-probe oracle | 🟡 (closed in WP-UX1) | fixed: no decoration on the non-entitled branch, checkpoint line 7 rewritten |
| 2 | No-choice upload path has no overwrite guard | 🟡 integrity, no confidentiality impact | **WP-C6** — hoist/adapt the `gateway.py:673` no-oracle guard; resolve the deactivated-compartment interaction |

Also recorded in `Kuloko_Project_State_Handoff.md` §10 (Product / UX findings).
