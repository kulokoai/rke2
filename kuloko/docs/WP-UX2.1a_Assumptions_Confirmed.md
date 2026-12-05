# WP-UX2.1a §8 — assumptions confirmed against HEAD (`ce6fcb5`), 2026-08-11

**STATUS: STOPPED AT §8.1 BEFORE WRITING PRODUCT CODE.** §8.1 resolved to neither of the two branches
the kickoff prompt anticipated, and it changes α's shape. Nothing under `ui/src/` or `backend/` has been
modified. Mub decides scope before implementation starts. Details in §8.1 below.

**Brief sanity check (per the kickoff prompt): PASSED.** `docs/WP-UX2.1a_HonestSignals2_Kickoff.md` §3
carries exactly four decisions — α (line 39), β (54), γ (65), δ (75) — and §6 carries exactly 8
acceptance lines (100–118). Not a stale copy.

**Preamble state.** Branch `phase1b-value` at **`ce6fcb5`**, not the expected `e265a76`. Benign and
explained: `ce6fcb5` is Mub's own `docs: WP-UX2 kickoff brief …` commit — docs-only, 168 insertions,
committing the brief CC flagged as untracked when WP-UX2 closed. `e265a76` (WP-UX2) is exactly `HEAD~1`,
so the brief's "on top of `e265a76`" holds. Local is **ahead 2** of `origin/phase1b-value`; nothing
pushed, and pushes remain Mub's.

Baseline healthy before any work: `tests/smoke_phase0.sh` **81 passed, 0 failed**
(`run-logs/smoke_baseline_ux21a_20260811-143240.log`); all 16 containers up, 13 healthy +
caddy/qdrant/static-files running (no healthcheck by design — confirmed against
`compose/docker-compose.yml`, which also omits healthchecks on the four one-shot init services).
`cp-postgres` is **not** running in the Docker Desktop engine this session, so the host-5432 listener
gotcha (handoff finding #11) does not apply.

**CLAUDE.md drift, recorded not acted on.** `CLAUDE.md` still states "Current mission: **Phase 0**" and
hard rule 7 still says "all work on branch `phase0-control-plane`". Both are stale — this is Phase 1b on
`phase1b-value`, per the brief, the last ~20 commits, and the handoff. Followed the brief and the kickoff
prompt; flagging so the contract file can be refreshed separately.

---

## 8.1 — Which layer is lying? **NEITHER BRANCH. The guard is real but INCOMPLETE, and the gap is in the two cells no test covers.**

**This is the stop-and-report condition. Proven by direct API calls with before/after row inspection —
not by reading the handler.**

The kickoff prompt offered two outcomes. The measured answer is a third:

| | Prompt's branch | Measured |
|---|---|---|
| Client-side only, server would write | "more serious than the audit recorded" | **False for `Administrators`** — it is genuinely refused, 409 |
| Server-side but silently no-ops (200, writes nothing) | "the expected case, proceed with α" | **False** — the unguarded cell does **not** no-op. It **writes and audits success** |

### The full matrix, measured

Actor: run-scoped fixture `zz-smoke-ux21a-adm-ux21aprobe` holding **only** `groups.manage` + `query.run`
(so a failed slug is distinguishable from a failed login). Probe's own positive control passed first:
`GET /api/auth/me` → 200, `groups.manage` present → `True`, `GET /api/groups` → 200.

| Group | `is_system` | Writer | HTTP | Rows changed? | Audited | Covered by `wp4_rbac.py`? |
|---|---|---|---|---|---|---|
| `Administrators` | true | `PUT /permissions` | **409** | no | — | ✅ line 223–224 |
| `Administrators` | true | `PUT /members` | **409** | no | — | ✅ line 221–222 |
| `All Users` | true | `PUT /members` | **409** | no | — | ✅ line 225–226 |
| **`All Users`** | **true** | **`PUT /permissions`** | **200** | **YES** | **`success = t`** | ❌ **never tested** |
| **`All Users`** | **true** | **`PUT /ceiling`** | **200** | not proven¹ | — | ❌ **never tested** |
| `zz-smoke-…-tgt` | false | `PUT /permissions` | 200 | YES | — | (positive control) |

¹ Probed with `{"code": null}` against a group whose ceiling is already null — idempotent by
construction. It returns **200 rather than 409**, so it is not refused; whether it *writes* was
deliberately not proven, because a real ceiling write on `All Users` would raise the clearance ceiling of
every account on the appliance. **Treat as unguarded pending a safe test.**

### The evidence for the one that writes

```
BEFORE slugs: [(none)]
PUT /api/groups/1989cb80-…/permissions   {"slugs":["query.run"]}
HTTP: 200   BODY: {"status":"ok","granted":["query.run"]}
AFTER  slugs: [query.run]
```

And the audit row it produced — a **successful** permission-grant attestation against a system group:

```
 id   | action                    | success | target_group | is_system | detail
 20450| group.permissions.updated | t       | All Users    | t         | {"name":"All Users","slugs":["query.run"]}
```

Restored immediately: the row was deleted, `All Users` is back to **0** slugs, `Administrators` still
holds **29**, and `smoke_phase0.sh`'s two invariant lines — *"system groups All Users + Administrators"*
and *"Administrators granted every slug"* — both **PASS** on the post-probe baseline. All probe fixtures
removed; 0 residual `zz-smoke-ux21a-%` rows.

**Audit row `20450` is permanent.** `audit_log` is append-only by design (the app role holds no
DELETE), so the probe's write is now part of the record. Disclosed rather than hidden; it is correctly
attributed to a `zz-smoke-ux21a-adm-*` fixture actor.

### Where the guard actually is

`backend/kuloko_api/routers/groups.py` references `is_system` at exactly two places — line 130
(`PATCH`, blocks rename) and line 155 (`DELETE`, blocks deletion). The three `PUT` writers at lines
168 (`members`), 237 (`permissions`) and 288 (`ceiling`) contain **no `is_system` reference at all**.
The 409s observed on `Administrators`/permissions, `Administrators`/members and `All Users`/members
therefore come from **some other predicate** — name-specific or membership-derived — and that predicate
does not cover `All Users`/permissions or `All Users`/ceiling. Locating it exactly is implementation
work, deliberately not done yet.

### Why this is materially more serious than the audit recorded

`All Users` is seeded as *"Every active account"* (`seeds.py:103`), and it is real membership, not a
notional label: 4 explicit `group_members` rows for 4 active users. A slug granted there is granted to
**everybody**.

`admin_only` slugs are separately blocked (409, asserted at `wp4_rbac.py:205`), which bounds this — an
admin cannot push `users.manage`, `groups.manage`, `audit.view`, `models.manage`, `policies.manage`,
`prompt.create.system` or `query.history.admin` onto everyone. But the **non-`admin_only`** set is
grantable through the unguarded cell, and it includes the compartment and classification machinery:

> `compartments.manage` · `documents.compartment` · `classification.downgrade` · `documents.purge` ·
> `documents.govern` · `documents.legalhold` · `agent.deploy` · `agent.create` · …

So an actor holding `groups.manage` can, through an API cell that no test exercises, grant **every
account on the appliance** the ability to create and retire compartments, retag documents into and out
of compartments, down-classify below its own ceiling, and purge documents — with the audit log recording
it as a routine success, and the UI presenting system groups as protected.

This is **not** unprivileged privilege escalation (it needs `groups.manage`, an admin slug) and it is
**not** a leak. It is a **missing enforcement guard on the security-administration surface**, in the two
cells the suite happens not to cover, on the compartment/classification model that handoff §6 calls the
spine of the product.

### Two corrections this forces

1. **The audit's F15 was wrong on this point, and it was CC's own report.** F15 states *"the guard is
   doing its job, correctly"*. That is true for `Administrators` and **false** for `All Users`. WP-UX2
   was evaluate-only and UI-scoped by its own §3-β — it never called the API and never read
   `groups.py`, so F15's claim about server behaviour was unfounded rather than merely unlucky. The
   finding's *user-visible* half (a success message where nothing was written) stands exactly as
   written; the reassurance attached to it does not.
2. **The brief inherited that error.** §1 (*"the guard is doing its job, correctly, because
   `checkpoint_wp_c0.sh` requires…"*), §2 (*"No enforcement changes"*) and §5 (*"the system-group guard
   is correct and stays"*) all rest on it. **α as scoped cannot be completed without an enforcement
   change** — closing the `All Users` cells *is* an enforcement change, and it is the opposite of the
   one §5 forbids: it adds a refusal that should already exist rather than relaxing one.

   Also factually: **`checkpoint_wp_c0.sh` contains no system-group assertion.** Grepped for
   `is_system` / `Administrators` / `All Users` across every `docs/checkpoint_wp_*.sh` — no hits. The
   invariants live in **`tests/smoke_phase0.sh:168–171`** (`count(*) FROM groups WHERE is_system = 2`,
   and `Administrators` slug count `= NSLUGS` derived from `kuloko_api.seeds`). §6.4 should point there.

### Recommendation (Mub's call — this is the scope decision)

Split. **`WP-UX2.1a-0`**, small and first: add the missing `is_system` refusal to `PUT
/{group_id}/permissions` and `PUT /{group_id}/ceiling`, plus the two missing `wp4_rbac.py` assertions
that would have caught it. Then run WP-UX2.1a as briefed, with α's server half already true and its UI
half a courtesy — which is exactly the `_resolve_upload_compartment` idiom α cites. Doing it inside
UX2.1a also works, but the brief would need §1/§2/§5 amended to permit the enforcement change, and
mixing a real guard fix into a copy-and-signalling WP makes the commit harder to review.

**Not started either way, pending the decision.**

---

## 8.2 — The silent-discard sites: **five mechanisms across six code locations, in four files. None is out of scope.**

The brief says "six places" and §6.5 says "all six sites". Reconciled honestly against the findings doc:
that count comes from WP-UX2's §3 summary line, while **F9's own title says "four editors"**. Both are
defensible depending on whether F10's two effects are counted separately. The enumeration:

| # | Site | File:line | Mechanism |
|---|---|---|---|
| 1 | Workflow canvas `← Library` | `WorkflowBuilderScreen.tsx:355-357` | navigation discards graph |
| 2 | Prompt Builder `← Library` | `PromptBuilderScreen.tsx:238` | plain `<Link>` discards template |
| 3 | Groups selection change | `GroupsScreen.tsx:169-179` | effect reverts permission ticks; `users` in deps means a background `load()` does it too |
| 4 | Version "Load into editor" | `PromptBuilderScreen.tsx:422-432` | overwrites body, explains after |
| 5 | Picker search resets selection | `PromptPickerModal.tsx:137-161` | keystroke re-selects `prompts[0]` |
| 6 | …and clears filled values | `PromptPickerModal.tsx:163-173` | `selectedPrompt.id` change wipes `values`/`unlockText`/`editedText` |

5 and 6 are one user-visible defect (F10) with two code causes, and F10's fix addresses both. So: **six
code locations, five mechanisms, four files.** β should be applied at all six; the acceptance line should
count sites, not mechanisms, to stay unambiguous.

**Out-of-scope check (`WP-UX2_DesignAudit_Kickoff.md` §3-β): all clear.** None of the four files is
`upload/UploadCue.tsx`, `upload/IngestPanel.tsx`, `ui/CompartmentChip.tsx`, `lib/api/controlPlane.ts`,
`lib/api/queryStreamClient.ts` or `lib/api/documentsClient.ts`. Site 1 is in a file that *contains* a
carved-out region (the compartment `<select>` at `WorkflowBuilderScreen.tsx:797-818`), but the `← Library`
button is not in it and β does not touch it.

---

## 8.3 — Existing dirty-state pattern to reuse: **none. There is nothing anywhere.**

Grepped `ui/src` for `isDirty` / `dirty` / `unsaved` / `beforeunload` / `hasChanges` / `pendingChanges`:
**zero hits** outside tests. Checked the workflow builder first as instructed — it has save/reopen
semantics (`wfId`, `loaded`, `getWorkflow` → `setDef`) but tracks **no** baseline to diff against, so
there is nothing to reuse. `loaded` is a load-completion flag, not a dirty flag.

β therefore has to introduce the mechanism. The cheapest shape that satisfies "one implementation, six
sites" without new dependencies: a small `useDirtyState(current, baseline)` hook returning
`{ dirty, markSaved }`, where the baseline is captured on load and re-captured on save, and a shared
`<ConfirmDiscard>` built on the modal already at `PromptLibraryScreen.tsx:237-260`. `GroupsScreen`
additionally needs `users` dropped from the `:169` effect's dependency array — otherwise a background
refresh keeps clobbering edits regardless of any dirty flag. No `beforeunload`, per β.

---

## 8.4 — The `kubectl` copy: **genuinely end-user-facing. γ is "remove", not "make accurate".**

Lives at `KulokoChatShell.tsx:453-462` and `:468-479`, inside `DashboardAssistantMessage` — rendered as
an ordinary assistant bubble in the chat transcript. Reached by **any** account that can run a query and
picks Output → Dashboard; there is no permission gate and no admin branch. Three strings:
`git pull && ./auto/deploy.sh`, `kubectl -n rag logs deploy/node-red --tail=80`,
`kubectl -n rag logs deploy/ollama --tail=80`, plus "the dashboard flow may not be deployed yet".

Confirms γ's stronger reading. Also confirms γ's own caution about not swapping one stale runbook for
another: the replacement must not name `docker compose` either — it is still infrastructure, and the
audience is a records officer. The operator path is the audit log and container logs, which need no
mention on this surface.

`grep -rniE "kubectl|deploy\.sh|namespace rag|-n rag" ui/src/` currently returns these two blocks and
nothing else, so §6.6 is achievable as a clean scripted line.

---

## 8.5 — Does any test encode the lie? **No — and this is the good news. `wp4_rbac.py` already asserts the CORRECT behaviour; the bug is in its blind spot.**

`tests/wp4_rbac.py:214-226`, "System-group protections", asserts **409** for: `DELETE` Administrators,
`PATCH` rename Administrators, `PUT` Administrators/members, `PUT` Administrators/permissions, `PUT`
All Users/members. Every one of those passes today (re-measured above).

So **nothing needs superseding.** No test asserts 200-on-system-group; no header needs the C6.1
supersession note; `checkpoint_wp_c0.sh` needs no edit. What the suite needs is two **added** assertions
for the cells it never covered — `PUT` All Users/**permissions** and `PUT` All Users/**ceiling** — which
is a pure addition, not a correction.

That the guard is missing precisely where the test is absent is the point worth carrying forward: the
suite's own shape predicted where the hole would be.

**Separate harness hazard found while doing this, worth recording.** `audit_log.ts` runs **~2h54m behind
the database's `now()`** (measured: newest row `12:24:10+00`, `now()` `15:18:50+00`), because rows are
stamped by the application, not the DB default. A first attempt to find the probe's audit row with
`WHERE ts > now() - interval '15 minutes'` returned **0 rows** and would have "proved" the write was
unaudited — a textbook vacuous pass, and the same class of trap as C1's VERIFY 2 and W1's step 42. Any
audit assertion in `checkpoint_wp_ux2_1a.sh` must use an **`id` watermark** (`SELECT max(id)` before,
then `id > watermark`), never a `ts` window. This partly inverts handoff §8's note that checkpoint
headers repeat "misleading `order by id DESC` advice": for *windowing*, id is the reliable key here and
`ts` is the unreliable one.

---

## 8.6 — Hand-check sheets referencing strings this WP changes: **none. No sheet update needed.**

Grepped all seven `docs/*HandCheck*.md` for `kubectl`, `deploy.sh`, `namespace rag`, `Saved "`,
`Save changes`, `system group`, `All Users`, `Administrators`. The only hits are `WP-W1_HandCheck_*`
mentioning `Administrators` as **Cassie's group membership** (clearance/compartment coverage context),
never as a screen under edit. No sheet contains a system-group editing step, a "Saved" assertion, or the
dashboard failure copy.

Unrelated and already known: `WP-W1_HandCheck_Cassie_Alba.md` is independently stale because the
`cassie` compartment was terminally retired (handoff §8 🚩, §10 finding 6a). Not this WP's to fix, and
not touched.

---

## Summary of what changed on disk before stopping

| Path | State |
|---|---|
| `tests/wpux21a_setup.py` | **new** — run-scoped fixture (ADM with `groups.manage`; non-system TGT for the positive control). Written for the §8.1 probe and reusable by the checkpoint. Bails if the two system groups are absent, so line 1 cannot be vacuous. |
| `docs/WP-UX2.1a_Assumptions_Confirmed.md` | **new** — this file |
| `docs/run-logs/smoke_baseline_ux21a_*.log` | **new**, gitignored |
| `ui/src/`, `backend/`, existing `tests/`, existing `docs/checkpoint_*` | **untouched** |

`docs/checkpoint_wp_ux2_1a.sh` is **not yet written** — its line 1 asserts a refusal that does not exist
yet for `All Users`, so writing it now would either encode the current behaviour or ship red. It follows
the scope decision.
