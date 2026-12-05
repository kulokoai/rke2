# WP-W1 hand check — QA findings (Condition edges + upload signalling)

**Date:** 2026-07-31 · **Raised by:** Mub + Cassie, during the WP-W1 rendered-pixels hand check.
**Updated 2026-08-10** — the sheet is now **COMPLETE** and reconciled against this document; findings 4
and 5 and the closing section were added then. **Reconciled against:** `3b315a8`.
**Verdict up front:** **no leak, no data loss, no security defect.** WP-W1 stands green and committed
at `130f119`. Three findings — all **UX / trust gaps**, none blocking — plus one corpus observation
that sharpens an existing product decision, and two corrections to the project notes. The 2026-08-10
reconciliation adds two more: a **fixture defect that makes the sheet's one leak-sensitive line a
vacuous pass**, and a housekeeping claim that turned out to be half true.

---

## Context

W1 was committed at `130f119` after a full regression sweep on 2026-07-31: additive-only diff empty,
all eight C-series checkpoints green, retrieval eval 34/34 with the leak gate armed (twice,
independently), full acceptance suite 19/19 exit 0, typecheck clean, vitest 122/123 (known
pre-existing failure only). The hand check then ran against that commit.

**Two of the three findings were invisible to all of it.** 491 automated checks and eight green
checkpoints did not surface them; a non-technical tester clicking through the screen did, in minutes.
That is the argument for the rendered-pixels discipline, restated.

---

## Finding 1 — Condition branch edges don't render (dashed gold + labels)

**Severity:** 🟡 cosmetic. Hand-check steps **22 and 23 both ❌**. Frontend only.

The Condition node's two outgoing branches should render as **dashed gold lines** with their
**branch labels** visible on or beside them. Neither renders.

The failure is precisely localised by the checkpoint: `checkpoint_wp_w1.sh` §1 asserts
`PASS branch labels preserved` and `PASS 5 edges back`, so **the saved definition is correct and
round-trips faithfully** — the labels are in the JSON graph. Only the *drawing* is missing. Scope is
`ui/src/components/workflows/WorkflowBuilderScreen.tsx` and/or the `kuloko-theme.css` additions
(where the branch-edge styling would live alongside the `k-chip` print rules).

This is a W1 defect found by W1's own hand check, so it belongs to W1 rather than a new backlog
family. It cannot leak anything and does not affect the persisted artifact a future execution engine
would consume.

## Finding 2 — the upload row treats `ok:true` as an outcome, not a receipt

**Severity:** 🟡 UX / trust. **This is a recurrence of `WP-C3_HandCheck_Findings.md` Finding 2 —
same finding, same file, five days later, because it was logged and never fixed.**

`POST /api/ingest/upload` returns, immediately on acceptance:

```json
{"ok":true,"filename":"C3 Handcheck.pdf","size":1182833}
```

That `ok:true` means **"received"**, not **"indexed"** — it is returned before extraction runs. The
UI renders it as a ✓ and then **never updates the row** when the pipeline concludes ~2 seconds later.

For `C3 Handcheck.pdf` (an image-only PDF of screenshots) the pipeline correctly emitted
`queued → extracting → no_content`, `chunk_count 0`, `status: skipped_empty`. The uploader saw a
green tick. The API log then shows `GET /api/documents?q=C3+Handcheck.pd` polled every ~15 seconds
from 00:13 to 00:17 — four minutes of a tester hunting for a document the system had quietly decided
not to index.

**The pipeline is already honest.** `ingestion_events` records `stage = no_content` with
`chunk_count = 0`, and the acceptance suite's assertions
(`register shows 'no-content', never 'indexed'`, `completion event is no_content`) both pass. So this
is a **display-mapping gap at one surface**, not missing plumbing.

**Aggravating detail — the messaging is inconsistent between identical attempts.** The same file, the
same upload, produced *"upload failed"* on one attempt and a bare ✓ with no message at all on two
later attempts. Whatever the eventual wording, it should be deterministic.

**Correct wording is already prescribed** by standing finding #1: *"no extractable text — this
document won't be searchable."* Not "failed" (it uploaded fine) and not a bare ✓ (it isn't
searchable).

## Finding 3 — the C5.1 cue doesn't fire for an *inherited* compartment tag

**Severity:** 🟡 UX / trust. A gap in C5.1's coverage, not a C5.1 regression.

Cassie uploaded with **"None (uncompartmented)"** selected. The document retained its **pre-existing**
`zz-pixel-check` tag from 2026-07-26, so it stayed invisible to her — and **no cue fired**, because
the C5.1 cue triggers on a compartment the uploader *assigns*, not one the document already carries.

Net effect is exactly the "did my doc vanish?" problem C5.1 was built to solve, arriving through a
path C5.1 doesn't cover: **inherited tag rather than assigned tag.** Selecting "None" also arguably
reads as a promise that the document *will be* uncompartmented, which is not what happened.

Note the tag correctly **survived** a simultaneous down-classification (PROTECTED_B → UNCLASSIFIED,
audit `16885`), so there is no leak in either direction — the doc stayed dark throughout.

## Finding 4 — step 42, the sheet's only leak-sensitive line, **passed vacuously**

**Severity:** 🟠 test-fixture defect, **not a product defect and not a leak**. Raised 2026-08-10 during
reconciliation, from the audit log — **not** from anything the tester saw or marked.

Step 42 is the sheet's one 🔴 line that tests the no-oracle rule directly: *the compartment Cassie is
**NOT** a member of must not appear anywhere — not in the list, not greyed out, not in a tooltip, not
in an error message.* It is marked ✅, as are steps 41 and 43.

**The fixture it needs did not exist.** Reconstructing group grants at the run window (workflow audit
rows `16868`–`16876`, 2026-07-31 23:32–23:52) from the `compartment.membership.*` history:

| Compartment | State then | Granted to | Cassie covers? |
|---|---|---|---|
| `ia-case-heron` | active | Administrators (`14318`), Classification Two (`15298`) | **yes** |
| `ia-case-kestrel` | active | Administrators (`15311`) | **yes** |
| `ia-ultra-secret` | active | Classification Two (`15823`) | **yes** |
| `cassie` | active | Manager, Administrators, Classification Two (`15826`/`15827`/`15833`) | **yes** |
| `zz-pixel-check` | **dormant** since 2026-07-26 (`14319`) | **no group at all** | no — but see below |

Cassie is in `Administrators`, `Manager` **and** `Classification Two`, so she covered **every active
compartment on the box.** The only compartment she did not cover was `zz-pixel-check` — and that one is
dormant and granted to nobody, so **the picker filters it out on `active` regardless of membership.**

So whichever name was written on the setup sheet, the ✅ cannot distinguish *"the no-oracle rule hid a
compartment Cassie isn't in"* from *"the dormancy filter hid a compartment nobody is in."* The line
proves the second, which was never in question. **This is the vacuous-pass hazard the project already
knows about** (handoff §12, and C1's VERIFY 2 passing while unauthenticated on the same day) landing on
the one line where it costs the most.

**It was foreseen and not closed.** The sheet's own setup note 2 says *"worth confirming she has a
compartment she is genuinely not in, or Step 11 can't be tested"*, and the handoff's next-actions entry
repeats it as a prerequisite *"not to be assumed."* The prerequisite was never actually verified before
the run.

**Still true today, and `cassie`'s retirement is not the cause.** The three surviving live compartments
— `ia-case-heron`, `ia-case-kestrel`, `ia-ultra-secret` — are all granted to a group Cassie is in.
Retiring `cassie` on 2026-08-07 removed a compartment she *was* in; it did not create this gap, which
predates it by a week.

**Recommended fix — a standing fixture, not a one-off.** Create a live compartment granted to a group
Cassie is **not** a member of (Alba's group, or no group at all *while remaining active* — dormancy is
what makes the test vacuous, so it must stay active), name it on the setup sheet, and **re-run step 42
alone.** Then keep it: every future round needs it, and its absence has now silently weakened one hand
check. Worth adding the two prerequisites as an explicit, evidenced precheck at the top of the sheet
rather than a note in the margin.

**Not a leak, and no reason to doubt the product.** The same rule is proven non-vacuously elsewhere —
`checkpoint_wp_c5.sh`'s leak gate (non-member payloads carry no compartment field), C2.1's
enumeration close, and the retrieval eval's `comp-kestrel-nonmember-leak` canary all test genuine
non-membership and are green. What is missing is the *rendered-pixels* proof for this one screen, which
is exactly the thing the hand check exists to supply and the thing scripts have repeatedly failed to
substitute for.

## Finding 5 — the corpus was not left as found: two workflows survive

**Severity:** 🟢 housekeeping. Raised 2026-08-10 during reconciliation.

The sheet's closing box *"delete Cassie's `Cassie W1 Handcheck` workflow and the two throwaway uploads,
so the corpus is left as found"* is marked **Done**. It is half done.

- **Uploads: genuinely cleaned.** `Indiana Jones.docx` and `Claude Code Log Instructions Before Reboot
  on July 22 2026.docx` were both purged 2026-08-01 00:12 (audit `16887`, `16888`).
- **Workflows: not deleted.** No `workflow.deleted` row exists for either, and both are still live in
  `workflows`: **`Indiana Jones`** (created 23:32:09, audit `16868`) and **`Test Suite Cassie`**
  (created 23:50:14, audit `16875`), both `draft`.

The name search missed them because **neither was named `Cassie W1 Handcheck`** — step 27 says *"change
it to something you'll recognise, e.g. `Cassie W1 Handcheck`"*, and the tester reasonably chose her own
names. The closing instruction then quoted the example name as if it were the actual one.

**Action for Mub:** delete both via the UI (audited as `workflow.deleted`). **Fix for the sheet
template:** the housekeeping line should say *"the workflow you named in step 27"*, not repeat the
example — a checklist that names a placeholder invites exactly this.

*Connective detail worth keeping:* `Indiana Jones.docx` — Part 3's step-17 upload, tagged into the
`cassie` compartment — is the document whose purge left the live orphan tag that **WP-C6.2's γ later
cleaned up**, which is why `cassie` was retired on 2026-08-07. The hand check created the fixture
condition that a work package five days later was written partly to resolve.

## Observation — 15 documents in the corpus are permanently unsearchable

Not a defect; **ammunition for the standing OCR scope call** (backlog #1), which is a Mub/Mike
decision and not a bug.

`ingest_files` holds **15** rows at `status = skipped_empty`, all silently non-retrievable:

- 12 × `wcglp_E-page-{003,004,007,380–388}.pdf` — pages of the Unclassified governance fixture
- 2 × `Hardrod.rtf`, `Sweetcheeks.rtf`
- 1 × `C3 Handcheck.pdf`

This is no longer a hypothetical about scanned paper: it is a measurable slice of the current corpus
that ingested, audited cleanly, and can never be retrieved, with nothing telling anyone.

*Minor open thread:* the two `.rtf` rows sit oddly against the suite's `RTF rejected at the gateway
(415)` assertion. Almost certainly they predate that rule — worth one query to confirm they're legacy
rather than a bypass: `select filepath, first_seen_at from ingest_files where filepath ilike '%.rtf';`

---

## Hypotheses investigated and **disproved** — do not re-chase these

Recorded deliberately, because each cost real time and each looked plausible:

1. **"A silent drop with no audit row."** False. Every upload attempt is fully audited (`16885`,
   `16889`, `16890`, all `success = t`) and every one produced a complete
   `queued → extracting → no_content` event sequence. Nothing was swallowed.
2. **"A UNIQUE `filepath` collision on re-upload."** False for the same-name/same-path case.
   `ingest_files` kept **one** row (`e8c6808a-1ffa-480b-8779-b4a6ccf01b55`) with `first_seen_at`
   advancing 00:10:25 → 00:30:44 — it **upserts cleanly**. See correction B below.
3. **"`C3 Handcheck.pdf` is missing from the register — a second defect."** False, and it is
   *correct* behaviour: the doc is tagged into `zz-pixel-check`, which is `active = f` and granted to
   **no group at all**. A deactivated compartment covers nobody, so the doc is dark to every account
   including admins — exactly what `checkpoint_wp_c3.sh` §6 proves ("member of deactivated
   compartment: doc dark (default-deny holds)"). **C3-α working as designed.**
4. **"The suite's host-listener check found a Kuloko port leak."** False. `cp-postgres` — an
   unrelated container in the **Docker Desktop engine** (`docker.exe ps`, invisible to the WSL
   engine's `docker ps`) — held host `0.0.0.0:5432`. Kuloko publishes nothing; the
   `only caddy publishes host ports` assertion passed throughout. See handoff finding #8.

---

## Corrections to the project notes (both were wrong in the handoff)

**A. `audit_log` *does* have a timestamp.** It has `ts timestamptz not null default now()`, indexed
as `ix_audit_log_ts`. The old note ("no `created_at` → order by `id DESC`") is true as far as it
goes, but `ts` exists and is a perfectly good ordering and range-filter key. Several checkpoint
headers repeat the misleading form.

**B. `ingest_files.filepath` UNIQUE is less fragile than documented.** Re-uploading the same filename
does **not** collide destructively — it upserts the existing row in place, same UUID, advancing
`first_seen_at`. The old note's "silent-drop risk to watch" is not what happens on this path. (A
*different* path to the same pending filepath may still behave differently; only the same-name
re-upload case is now evidenced.)

---

## Disposition

| # | Finding | Severity | Owner / next step |
|---|---------|----------|-------------------|
| 1 | Condition branch edges don't render | 🟡 cosmetic | **still open** — small W1 follow-up (`WP-W1.1`), frontend only. The sheet's **only** two ❌ (steps 22, 23) |
| 2 | `ok:true` receipt rendered as outcome | 🟡 UX/trust | **RESOLVED in WP-UX1 (`f373bc5`)** |
| 3 | C5.1 cue silent on inherited tags | 🟡 UX/trust | **RESOLVED in WP-UX1 (`f373bc5`)** |
| 4 | step 42 (🔴 no-oracle) passed **vacuously** — no genuine non-member compartment existed | 🟠 fixture | **build a standing fixture and re-run step 42** — see finding 4 |
| 5 | two of Cassie's workflows never deleted | 🟢 housekeeping | Mub: delete via UI; fix the sheet's wording |
| — | 15 `skipped_empty` docs | 📋 evidence | strengthens the Mub/Mike **OCR scope call** |

**Nothing here blocks `130f119`.** No leak, no data loss, no security regression; the C-series
security properties were all re-verified green on the same day.

**Recommendation.** Findings 2 and 3 belong with standing backlog items #1 and #2 (`skipped_empty`
silent; session-expiry gives no cue). All four are the **same defect family — correct behaviour,
missing or wrong signal** — and all four live in the same few UI surfaces. That is a coherent, small,
self-contained work package rather than four scattered fixes. Propose it as **`WP-UX1 — honest
signals`**, sized to run while Phase D awaits its Mub + Mike lock.

Keep the **OCR question separate**: whether the appliance should OCR image-only PDFs is a product
scope decision for Mub and Mike. *Signalling* `skipped_empty` is UX1's job and does not depend on how
the OCR question is answered.

---

## Closing reconciliation — 2026-08-10 (supersedes the "still outstanding" note)

**The hand check is COMPLETE.** Cassie's steps 24–46 and all of Alba's Part 2 — outstanding when this
document was first written — were run on 2026-07-31/08-01 and are marked on the sheet.

**Final tally: 70 pass · 2 fail.** The 70 counts 67 literal ✅ plus the three steps answered in words
rather than ticks, all of them passes (step 6 *"No"* — nothing missing from the palette; step 33
*"No"* — nothing came back different after save/reopen; step 39 *"None"* — no hint anything deployed).

**Every failed step: 22 and 23. Both are already covered by finding 1** (Condition branch edges: not
dashed gold, labels not drawn). **Nothing new needed adding on the ❌ axis** — the tester's two
failures were logged the day they were found and remain the only ones.

**Does any failure sit on a 🔴 leak-sensitive line? NO — none.** Stated explicitly because the sheet's
closing instruction makes a 🔴 finding a C2.1-class leak requiring log → fix → re-run
`checkpoint_wp_w1.sh` before closure. All four 🔴 lines are marked pass: **step 39** (nothing deployed)
· **step 42** (compartment picker no-oracle) · **step 51** (Alba reaching a usable builder) · **step
53** (Alba seeing Cassie's workflow name). **There is nothing to escalate.** Steps 22 and 23 are 🟡
cosmetic and cannot leak: the checkpoint proves the branch labels persist correctly in the saved
graph, so only the drawing is missing.

**The one caveat, and it is a real one: step 42's pass is not evidence** — see finding 4. It did not
*fail*, so no 🔴 escalation is triggered and nothing about the product is in doubt; but the line has
not actually been tested, and it should not be counted as proven until it is re-run against a genuine
non-member compartment. **Treat step 42 as UNTESTED, not as passed.**

**Two findings were closed by WP-UX1 (`f373bc5`) between the run and this reconciliation** — findings 2
and 3. **Finding 1 is still open** and is the natural companion to any small frontend follow-up.

**What this round is worth remembering for:** W1 passed 8/8 scripted checks and 491 suite checks; the
hand check found two real defects in minutes — and the *reconciliation* then found a third thing
neither had caught, that the one line most worth testing had been testing nothing at all. A green
checkpoint is not a green screen, and a ticked box is not a run test.
