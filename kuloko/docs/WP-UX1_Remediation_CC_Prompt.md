# WP-UX1 remediation → commit — Claude Code prompt

*Before pasting: make sure the current briefs are on disk, since CC noted the on-disk copy was the
pre-lock draft.*

```
cp /mnt/c/Users/MUB/Downloads/WP-UX1_HonestSignals_Kickoff.md ~/gbox2/docs/
cp /mnt/c/Users/MUB/Downloads/WP-C6_CompartmentLifecycle_Kickoff.md ~/gbox2/docs/
```

*Then paste everything below the line into the existing Claude Code session (no `/clear` — keep the
UX1 context).*

---

Resume WP-UX1. The implementation is complete and unverified-for-commit on disk; **one change is
required before it commits**, then the regression and the commit.

**The change: remove `restricted_cue` entirely (UX1-γ branch two). Mub's decision, 2026-08-01.**

**Why** — two reasons, both of which the codebase already answers on the sibling path:

1. **It is a filename-probe oracle.** `restricted_cue: true` fires when an uploaded filename already
   carries a tag the actor cannot see, and no cue fires for a genuinely new filename. Those two cases
   are therefore **distinguishable**, so uploading a decoy named `IA_Case_Kestrel_Brief.txt` reveals
   whether that name exists and is compartmented. Checkpoint line 7 does not catch this — it asserts
   no compartment *name* leaks, and the oracle here is the presence of the cue itself.
2. **It contradicts the established idiom.** `gateway.py:673` already handles the *same act* on the
   assign path: re-upload into a name whose current tag the uploader cannot see → **404 "document not
   found"**, commented *"no-oracle (D4) — refuse exactly like a nonexistent document, editor
   semantics."* Two paths, same actor, same filename, opposite disclosure.

**Make the non-entitled case produce NO decoration at all** — not a muted message, no key. The
response must fall through to the existing raw passthrough and be **byte-identical to a fresh untagged
upload**. That closes the oracle rather than hiding it.

**Edits:**

1. `backend/kuloko_api/routers/gateway.py` — in the UX1-γ block, delete the
   `else: body["restricted_cue"] = True` branch. When the inherited tag is **not** in `entitled_ids`,
   fall through to the existing `return Response(...)` with the body untouched. Update the block
   comment to record the two branches as: entitled → the named inherited cue; **not entitled → no
   decoration, indistinguishable from a fresh upload (D4)**, with a one-line note that the *overwrite*
   itself is a pre-existing gap tracked for WP-C6.
2. `ui/src/components/upload/IngestPanel.tsx` — remove `restricted` from `UploadState`, from the
   upload-response type, from the `setUploads` call, and from the `<UploadCue>` props.
3. `ui/src/components/upload/UploadCue.tsx` — remove the `restricted` prop and its render branch;
   restore the doc comment to describe only the entitled cue (assigned or inherited).
4. `docs/checkpoint_wp_ux1.sh` — **replace** acceptance line 7 with the stronger positive assertion:
   *a non-entitled inherited tag yields an upload response **byte-identical** to a fresh untagged
   upload* (same keys exactly `{filename, ok, size}`, no `compartment` substring, no
   `restricted_cue` key). Keep it leak-gated. Renumber nothing else.

**Do NOT:**

- touch **γ branch one** — the named inherited cue is what standing finding #8 actually needed, and it
  stays exactly as built;
- touch or hoist the `gateway.py:673` guard. Extending that guard to the no-choice path was considered
  and **deferred to WP-C6** — it is an enforcement change and does not belong in a display-only WP;
- change the upload response body on any path.

**Then log the finding.** Append to `docs/WP-W1_HandCheck_Findings.md` (or create
`docs/WP-UX1_Findings.md` if you prefer it separate) and add to the handoff's §10 backlog:

> **Pre-existing: a same-clearance non-member can overwrite a compartmented document by guessing its
> filename.** The `gateway.py:673` no-oracle guard (404, indistinguishable) runs only inside
> `if comp_choice is not None`, so the default "No compartment change" path is unguarded.
> **Confidentiality holds** — the tag survives, the content lands inside the compartment, nothing
> escapes — but **integrity does not**: the overwrite is audited and unblocked. Predates UX1;
> UX1 declined to signal it (see above). **Fix belongs in WP-C6**, where the deactivated-compartment
> edge case is resolved and the guard can be hoisted safely.

**Verify, in this order** (`tee` each into `docs/run-logs/`, read the log not the terminal):

1. `docs/checkpoint_wp_ux1.sh` — green, with the rewritten line 7.
2. `docs/checkpoint_wp_c5_1.sh` — the pinned `{filename, ok, size}` contract; §3 must pass unmodified.
3. The rest of the C-series + `checkpoint_wp_w1.sh` — re-seed fixtures first.
4. `tests/acceptance_phase1.sh` — `docker.exe stop cp-postgres` first if it is running; restart after.
5. Retrieval eval `--gate` — GREEN, C1 leak gate armed.
6. `npx tsc --noEmit` and `npx vitest run` — clean apart from the known `query-workspace.test.tsx`
   failure.

Expected failures that are **not** yours: `checkpoint_wp_c0.sh` Sections D and E (handoff findings #9
and #10 — run C0 as `NONADMIN_USER=alba`).

**Then commit** with this message — it is the §7 message with the third bullet amended for the dropped
branch:

```
WP-UX1: honest signals — terminal upload state, no-content wording, inherited-tag cue, session expiry

- upload row resolves to the TERMINAL pipeline state via the existing events poll;
  ok:true is treated as a receipt, not an outcome (upload response body unchanged)
- three distinct terminal states: indexed / no-content / failed; a zero-text document
  reads "no extractable text — this document won't be searchable", never "failed"
- compartment cue fires on the RESULTING tag (assigned or inherited) when the actor is
  entitled to its name (C2-β); a tag they could not assign produces NO decoration at
  all, byte-identical to a fresh upload (D4 — no probe oracle)
- "None" no longer implies clearing an existing tag; clearing stays in the C2 editor
- session expiry surfaces once, globally, on the existing fetch wrapper
- no-content filter + count served by the EXISTING list_documents (inherits C2.1
  coverage filtering; no new enumeration surface, no bulk purge)
- display only: no enforcement, pipeline, or stored-data change; C1-C5.1 + W1 untouched
```

Local commit only — **never push**. Then report back and **STOP**. Do not start WP-C6.
