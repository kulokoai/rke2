# WP-C6 — Compartment lifecycle & evidentiary retention

**Status:** **LOCKED (Mub)** — α–γ 2026-08-01, **θ added 2026-08-02** (the overwrite guard UX1
surfaced and deferred here). **On top of:** `f373bc5` (WP-UX1).
α–γ locked; **§3a evidentiary posture ratified** (Mub, with
Mike), revising δ and ε; **ζ ratified — no break-glass functionality, a documented procedure
instead.** Ready for a Claude Code covering prompt.
**Phase:** closes the lifecycle gap left open by Phase C. **Branch:** `phase1b-value` · local commits
only. **On top of:** `130f119` (+ WP-UX1 if it lands first).
**Source:** raised by Mub 2026-08-01 — *"if a compartment is deactivated but has documents therein,
should we not have a decision process baked in?"* Answer: yes, and the repo already says so.

---

## 1. Why this exists

**The evidence is in our own test script.** `checkpoint_wp_c3.sh` tags the standing fixture into an
ephemeral compartment, deactivates it, and then restores the original tag **via raw `kuloko_admin`
SQL** — its header explains why: *"after deactivation the editor 404s by design — D4 — so the restore
path is kuloko_admin SQL, trap-protected against aborts."*

When a test has to bypass the application to undo something, the design is incomplete. There is
**no supported path to get a document out of a deactivated compartment.**

What C3 actually built (verified in `routers/compartments.py`):

| Behaviour | Status today |
|---|---|
| Deactivate | ✅ soft, audited, tags preserved, dropped from picker, grants → 409 |
| Documents inside a deactivated compartment | ⚠️ **dark to everyone** — admins, former members, all |
| Reactivate | ❌ **does not exist** — line 226: *"One-way: no reactivate endpoint is offered in C3"* |
| Delete a compartment | ❌ no endpoint at all (line 291's DELETE is a group *grant*) |
| Compartment row visible to a manager | ✅ `/compartments/manage` lists all, `active DESC` (line 88) |
| Get documents *out* before retiring | ❌ **the gap** — raw SQL only |

So today: you can see the container but never its contents, and you cannot undo it, empty it, or
remove it. That is a one-way trapdoor.

**Why this is sharper for policing than for most products.** An IA case file does not stop existing
when the case closes. It sits under a records-retention schedule, and it may be subject to a
disclosure obligation or a court production order years later. *"The documents are invisible to
everyone forever, and the only way to reach them is a DBA with psql"* is not an answer a records
manager or Crown counsel will accept — and per Mub: **evidence in an agency's possession cannot be
destroyed until all appeals are exhausted.** Right now the appliance has no way to express that, and
`documents.purge` will happily purge an IA case document today.

## 2. Objective

Give compartments a complete, supported lifecycle, and give documents an evidentiary hold that is
independent of it:

- **dormant** (reversible) replaces today's terminal deactivation;
- **retired** is reachable only once the compartment holds no documents, via a supported
  contents-handling path — replacing the SQL backdoor;
- **legal hold** lives on the **document**, blocks purge, and survives retagging.

## 3. Design decisions — PROPOSED

**C6-α — three states, expressed ADDITIVELY: keep `active`, add `retired_at`.**
`compartments.active` is read by **both enforcement predicates** (`user_compartment_set`,
`assignable_compartments` — both filter `c.active`) and its presence is asserted by
`checkpoint_wp_c0.sh` §B. Do **not** replace it.

| State | Representation | Documents reachable? |
|---|---|---|
| **active** | `active = true`, `retired_at IS NULL` | yes, to coverers |
| **dormant** | `active = false`, `retired_at IS NULL` | no — dark, exactly as today |
| **retired** | `active = false`, `retired_at NOT NULL` | n/a — a retired compartment holds none |

Migration `0019` adds `retired_at timestamptz NULL` (+ `retired_by`). **Both predicates are untouched**
— they filter `active`, which is correctly false for dormant *and* retired. This is the additive,
reversible idiom Phase C ran on, and it keeps C0's column assertions valid.

**C6-β — dormancy is REVERSIBLE; reactivation restores the grants that were never removed.**
Add `POST /compartments/{id}/reactivate`, `compartments.manage`, audited
(`compartment.reactivated`, old→new). Deactivation preserved `group_compartments` rows, so coverage
resumes for exactly the groups that held it before.

*Proposed:* the reactivate call **returns the groups that will regain access** and requires an explicit
confirm, so nobody restores coverage without seeing who gets it. **Retired is NOT reactivatable** —
retirement is the terminal state, and it is only reachable when the compartment is empty.

**C6-γ — retirement requires empty contents, via a supported path. This is the gap.**
`document_compartments → compartments` is **FK RESTRICT** (asserted by `checkpoint_wp_c0.sh` §C), so
the database already refuses to delete a referenced compartment. Make that explicit policy and give
the manager a legitimate way to empty it first:

- **`GET /compartments/{id}/documents`** — what is in here (coverage-checked; a manager sees names
  they are entitled to, and a count of any they are not, never the names).
- **Bulk retag** to another compartment the actor may assign, or **release to uncompartmented** — both
  slug-gated, per-document audited, reusing the C2 editor semantics.
- **Purge**, per-document, via the existing `documents.purge` — **subject to ε below**.
- **`POST /compartments/{id}/retire`** — refuses with a clear count if any document still references
  it. Never cascades, never strands.

`checkpoint_wp_c3.sh`'s SQL restore should then be rewritten to use the supported path — the test
stops needing a backdoor, which is the real proof this WP worked.

**C6-δ — legal hold is a property of the DOCUMENT, not a compartment status. (Mike to ratify.)**

Mub asked whether "archived" should be a compartment state. **Recommend no**, for one reason:
a compartment answers *who may see this*; retention answers *how long must this be kept*. Those are
different lifetimes. Put the hold on the compartment and a document retagged out of it **silently
loses its hold** — the hold would live on the access mechanism rather than on the evidence. That is
exactly the failure a disclosure obligation cannot tolerate.

Phase A already built the right home for document-level metadata: `document_governance`. But per §3a,
**holds must be artifact-typed, not document-only** — the artifacts most at risk are the derivative
ones that exist nowhere else. So add an **append-only `legal_holds`** table keyed by
`(artifact_type, artifact_id)`:

**As shipped (corrected 2026-08-04, WP-C6.1-δ — a pure EVENT LOG, not a row with a mutable release
column).** The draft above specified `released_by`/`released_at` NULL-while-in-force on the SAME row
as `applied_by`/`applied_at` — impossible together, since transitioning `released_at` from NULL to a
timestamp requires an `UPDATE`, and the acceptance line (§6.9 of this brief) forbids the app role any
`UPDATE`/`DELETE` grant on the table. CC caught the contradiction while building and shipped instead:

| Column | Notes |
|---|---|
| `artifact_type` | `document` \| `agent_brief` (Phase D adds `report`, `export` — no migration needed) |
| `artifact_id` | `document_name` for documents; the run id for briefs |
| `event` | `applied` \| `released` — ONE event per row, never both |
| `reason`, `actor_user_id`, `occurred_at` | why, who, when — for THIS event only |

An artifact is **currently held iff its MOST RECENT row (by `occurred_at`) is an `applied` event.**
Releasing a hold is therefore a fresh `INSERT` of a `released` row, never an `UPDATE` of the row that
opened it — the original `applied` row is never touched again. This is pure `SELECT, INSERT` for the
app role (no `UPDATE`, no `DELETE` — stricter than even `prompt_versions`, whose grant includes
`DELETE` only so *its own* parent-row `ON DELETE CASCADE` can fire; `legal_holds` has no such FK, so
no `DELETE` is ever needed). A re-applied hold after a release is simply another `applied` row — the
full apply/release timeline for an artifact is always the complete, unedited history. A
**compartment-level bulk apply/release** is the convenience layer for a whole case file, and it
sweeps **both** the compartment's documents and the briefs derived from them (re-keyed in WP-C6.1 to
the runs' *audited* compartment set rather than the agent's current membership — see
`WP-C6.1_Remediation_Kickoff.md`).

*Typing the table from the start is the whole point:* Phase D's R5 reports and R6 shares are exactly
the "exists only in Kuloko" artifacts §3a is about, and they inherit this table for free.

**Deliberately NOT encoding "until appeals are exhausted" as a rule.** Whether appeals are exhausted
is a determination the records schedule and Crown counsel make — the appliance provides the mechanism
and the audit trail, not the legal judgement.

**C6-ε — purge REFUSES a held artifact, and the asymmetry in §3a is respected.** `documents.purge`
today has **no hold check**; at the right clearance and coverage, an IA case document can be purged.
Mitigating: purge **soft-retains** under `purged/` (WP1a-5), so nothing is truly destroyed — but the
audit row reads "purged", not "refused, under hold", and that distinction is what someone may later
have to attest to.

Per §3a the two artifact classes differ in risk: purging an **ingested document** loses a copy (the
original survives outside Kuloko), while destroying an **agent brief** may destroy unique work product.
So: the hold check applies to both, and **any deletion path for briefs must honour it too** — see
assumption 7, since it is not yet established that a user-facing brief-delete path even exists.

Proposed: a held document's purge is **refused, audited as a refusal, naming the hold**. No-oracle is
not engaged — the actor already holds the slug, the clearance and the coverage to reach the document,
so they know it exists. Releasing a hold is its own audited action with its own slug
(**`documents.legalhold`**), so purge and release cannot be the same click.

**C6-ζ [LOCKED 2026-08-01] — NO break-glass functionality. A documented PROCEDURE instead.**

Break-glass was on the table for the disclosure-order case. **Ratified against building it**, because
α+γ make it unnecessary and §3a makes it unjustifiable. Every scenario it would serve already has a
supported, audited path:

| Scenario | Existing path |
|---|---|
| Court production order; the records officer is not a member | a `compartments.manage` holder grants membership — audited `compartment.membership.granted`, revoked afterwards |
| Orphaned compartment: every member has left the agency | managing ≠ membership, so a manager grants it to a new group (C3) |
| Dormant compartment holds needed material | reactivate (C6-β), audited |
| Exigent circumstances, needed now | **Kuloko is never the only path to source evidence** (§3a) — the originals are in the evidence system. Derivative works are, by nature, not emergency material. |

A break-glass slug is by construction a supported way to **defeat compartment enforcement** — the most
dangerous surface this product could carry, and the first thing an insider or an adversary would reach
for. It would exist to serve needs that membership-granting already serves faster and with better
attribution. **Closing the trapdoor (β, γ) removes the need for a key to it.**

**The deliverable is therefore a document, not a code path:**
`docs/Kuloko_Emergency_Compartment_Access_Procedure.md` — grant membership via a `compartments.manage`
holder, the grant is audited, revoke when the need ends, and the audit query that evidences it. Most
security accreditations require a *documented emergency procedure*, not a bypass mechanism; this
answers that question while keeping **"there is no supported way to bypass compartment enforcement"**
literally true — which is worth more in procurement than break-glass is operationally.

*Revisit only if:* Kuloko becomes a system of record rather than holding copies; a specific
accreditation names a bypass requirement; or audit evidence shows repeated legitimate access delays.
Any such WP needs Mike's explicit sign-off, two-person control, and per-access auditing.

**C6-η — retention *scheduling* is out of scope.** Hold/release is in; automatic disposition,
retention clocks, and destruction certificates are a records-management feature of their own size.

### 3a. Evidentiary posture — RATIFIED 2026-08-01 (Mub, with Mike)

**The governing distinction: Kuloko holds copies; Kuloko creates originals.**

An ingested source document is a **copy** — the authoritative evidence lives in the agency's evidence,
exhibit or records system, outside Kuloko, and is preserved there. A **derivative work** — an agent
brief today, a structured report or export under Phase D tomorrow — is **created here and exists
nowhere else.**

Preservation obligations therefore bite hardest on the derivative side, and the appliance's protections
should be weighted accordingly:

| Artifact | Authoritative copy | Purge risk | Protection |
|---|---|---|---|
| Ingested source document | **outside** Kuloko | low — the original survives | soft-retain (as today) + hold available |
| Agent brief / Phase D report / export | **only** in Kuloko | **high — unique work product** | hold + soft-retain + attestable provenance |

This corrects the draft of δ below, which pointed only at documents. **Holds must be artifact-typed
from the outset** (see the revised δ) so that briefs are covered now and Phase D's reports slot in
without a second migration.

**The four ratified principles.**

1. **Nothing is destroyed by an ordinary action.** Purge means *withdrawn from service*, not
   *destroyed*: the file is soft-retained under `purged/` with a timestamped name (WP1a-5). **Mub
   ratified that soft-retention satisfies disposition requirements** — no true-erasure path is needed
   in this WP.
2. **Integrity is provable, not asserted.** `ingest.upload` already records **sha256** in an immutable
   audit row. Make continuity of possession an explicit property: the hash captured at ingest, carried
   through soft-retain, and surfaced in any disclosure export — so the agency can demonstrate in 2029
   that what Kuloko produces is bit-identical to what it ingested in 2026. The data already exists;
   this is surfacing, not new capture.
3. **Destruction requires a separate, privileged, audited act.** Hold blocks purge (ε); releasing a
   hold carries its **own slug** (`documents.legalhold`), so release-then-purge cannot be one click.
   Ordinary separation of duties.
4. **Attestability — qualified 2026-08-04 (WP-C6.1-δ).** Append-only holds plus the immutable
   `audit_log` (the app role is already denied UPDATE and DELETE on both) let a records officer
   produce a defensible account: who accessed what and when, what was held, by whom, when released,
   and why — for **actions taken through the application**. In production that is everything (no
   fixture script ever runs there), but the claim must say so: the `zz-smoke-*` checkpoint fixture
   scripts (`wpc1_compartment_setup.py` and friends) write `compartments`/`document_compartments` rows
   directly via `docker exec kuloko-api python -`, producing no audit row at all. Measured evidence:
   the standing `ia-case-kestrel` compartment's first `document.compartment.updated` audit row
   (2026-07-24 17:55) *predates* its own `compartment.created` row (2026-07-25 17:58) — tagging
   apparently before creation, explicable only because the compartment was created outside the API.
   **Never derive "this did not exist yet" from an audit date** — see `WP-C6_Findings.md` finding 3
   and `WP-C6.1_Remediation_Kickoff.md` C6.1-γ, which hit this directly when designing the
   compartment-bulk brief sweep's fallback for pre-WP-C4 runs.

**Who holds the slug.** `documents.legalhold` is for **records officers**, not investigators — they
are the ones who know the legal requirements. It is admin-grantable like any slug. *Recommendation:*
do **not** seed a `Records Officer` system group (the only system groups are `All Users` and
`Administrators`, and inventing more is opinionated); instead document it as the recommended
configuration — a customer-created group holding `documents.legalhold` and, typically,
`documents.govern` and `documents.purge`. Applying a hold needs **no notification** — the audit trail
is sufficient.

**Open, and deliberately deferred: an organisation-definable retention rules engine.** Mub's
inclination is that the agency should be able to define its own preservation and destruction rules and
attach them to documents, compartments and so on. Agreed in principle, and there is already precedent
to build on — `appliance_policies` (Phase A: migration-defined keys, `policies.manage`, audited
`policy.updated`) and `document_governance.review_interval_days` / `expiry_date`. But a policy engine
with rule authoring, attachment and scheduled disposition is **phase-sized, not WP-sized**.
**Recommendation: C6 ships the mechanism (hold, release, blocked purge, attestable history); the rules
engine that decides *when* to apply them is its own track.** Shipping the mechanism first is also the
right order — a rules engine with nothing to actuate would be inert.

*One terminology note to keep straight, since the two answers sit slightly oddly together:* if
soft-retention satisfies disposition, then "destruction" in Kuloko means **withdrawal from service plus
retention under `purged/`**, and the future rules engine governs *when* that happens. True erasure of
the retained copy is a separate question nobody needs to answer yet — and the copies-vs-originals
distinction above is what makes deferring it safe.

**C6-θ [LOCKED 2026-08-02] — hoist the upload overwrite guard to the no-choice path (the gap UX1
surfaced and deliberately deferred here).**

`gateway.py:673` already refuses a re-upload into a name whose current tag the uploader cannot see —
**404, indistinguishable from a nonexistent document** — but that guard sits inside
`if comp_choice is not None`, so the **default "No compartment change" path is unguarded.** A
same-clearance non-member who guesses `IA_Case_Kestrel_Brief.txt` can overwrite it. Confidentiality
holds (the tag survives, the content lands inside the compartment, nothing escapes); **integrity does
not.** Logged as a UX1 finding; fixed here because it is an enforcement change.

**Build:** hoist the `prev_comp` lookup and its refusal above the `comp_choice is not None` block so it
runs on **every** upload, and have `_resolve_upload_compartment` return the actor's real assignable set
on the `requested is None` path (it currently returns `set()`, which is what makes the re-check
vacuous there).

**The consequence this WP is what makes acceptable:** nothing is assignable while a compartment is
inactive, so a document in a **dormant** compartment becomes un-re-uploadable by anyone, admins
included. Before C6 that was a trapdoor with no way out. With β it is simply *"reactivate first, then
re-upload"* — an ordinary, audited, reversible sequence. Retired compartments hold no documents, so the
case does not arise there. **α+β+θ only work as a set**, which is why θ belongs in this WP and not in
UX1.

## 4. What to build

- Migration `0019`: `compartments.retired_at`/`retired_by`; append-only **`legal_holds`
  (artifact-typed — see δ)**; slug `documents.legalhold` (admin-grantable, held by Administrators).
- `POST /compartments/{id}/reactivate` (β) with the who-regains-access confirm payload.
- `GET /compartments/{id}/documents` (γ), coverage-checked.
- Bulk retag / release-to-uncompartmented (γ), per-document audited.
- `POST /compartments/{id}/retire` (γ), refusing while any document references it.
- Legal hold apply/release for **documents AND agent briefs**, per-artifact and compartment-bulk (δ);
  hold state surfaced on the register row, on the brief, and in the C5 chip grammar.
- Purge/delete refusal on any held artifact (ε), audited as a refusal.
- **Provenance surfacing (§3a.2):** the ingest `sha256` shown on the register row and carried into any
  disclosure-oriented export — surfacing data already captured, not new capture.
- Admin UI: state shown as active/dormant/retired; reactivate, contents list, bulk retag, retire; hold
  badge and apply/release.
- **Hoist the upload overwrite guard** (θ): `prev_comp` lookup + 404 refusal above the
  `comp_choice is not None` block; `_resolve_upload_compartment` returns the real assignable set on
  the `requested is None` path.
- **`docs/Kuloko_Emergency_Compartment_Access_Procedure.md`** (ζ) — the documented emergency path that
  replaces break-glass functionality, including the audit query that evidences a grant/revoke cycle.
- Rewrite `checkpoint_wp_c3.sh`'s SQL restore to use the supported path.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| **Break-glass / enforcement bypass** | Deliberately not built — see ζ. |
| Retention scheduling, auto-disposition, destruction certificates | η — its own feature. |
| Changing `user_compartment_set` / `assignable_compartments` | α is additive precisely to avoid it. |
| Hard-deleting compartments that hold documents | The RESTRICT FK already refuses; γ makes it policy. |
| Encoding "appeals exhausted" as a rule | A legal determination, not an appliance rule (δ). |
| WP-UX1's display items | Shipped at `f373bc5`. Only the *enforcement* half UX1 deferred — the overwrite guard — comes here, as θ. |

## 6. Acceptance criteria — `checkpoint_wp_c6.sh` + hand UI

1. **α non-regression:** a dormant compartment's documents are dark to everyone including admins —
   `checkpoint_wp_c3.sh` §6 still passes verbatim; both enforcement predicates unchanged (grep-proven).
2. **β reactivate:** dormant → active restores coverage for exactly the pre-existing grant groups;
   the confirm payload names them; audited `compartment.reactivated`; a **retired** compartment
   refuses reactivation.
3. **β live:** a former member retrieves the document again on the **next** query (resolver reads
   live, no cached scope) — the C3 §5 idiom.
4. **γ contents list:** a manager sees the names they are entitled to plus a **count only** of any they
   are not. **LEAK-GATED:** no name of an unentitled document, ever.
5. **γ retire refuses** while documents reference it, naming the count, changing nothing.
6. **γ retire succeeds** once empty; the compartment is terminal thereafter (no reactivate, not a
   write target, absent from every picker).
7. **γ bulk retag** moves documents to a compartment the actor may assign, per-document audited; a
   target the actor may **not** assign → 404 indistinguishable (C2-β).
8. **δ hold survives retagging:** apply a hold, retag the document to another compartment, the hold is
   still in force — the whole reason it lives on the document.
9. **δ append-only:** releasing a hold **adds** a release stamp; history is never destroyed; the app
   role cannot UPDATE or DELETE hold rows (the `prompt_versions` idiom, asserted in SQL).
10. **ε purge refused** on a held document, audited as a refusal naming the hold; the document, its
    vectors and its mapping are **untouched**.
11. **ε purge succeeds** after an audited release by a `documents.legalhold` holder — and a purge
    attempt by someone holding `documents.purge` **without** `documents.legalhold` cannot
    release-then-purge in one action.
12. **ζ:** assert **no break-glass endpoint or slug exists** — the way W1 asserts no execution-shaped
    audit actions.
13. **δ covers derivative works (§3a):** apply a hold to an **agent brief**; any delete/purge path
    that can reach it refuses, audited. If no such path exists, assert its absence instead — the
    protection must not be silently untested.
14. **δ compartment-bulk sweeps both classes:** a bulk hold over a compartment covers its documents
    **and** the briefs derived from them.
15. **§3a.2 provenance:** the ingest `sha256` is retrievable for a purged (soft-retained) document, so
    continuity of possession is demonstrable after withdrawal from service.
16. **θ overwrite guard, LEAK-GATED:** a same-clearance non-member re-uploading over a name tagged
    into a compartment they cannot see gets **404, byte-identical to a nonexistent name** — on the
    *default* no-choice path, not only the assign path. Nothing is written; the existing tag, vectors
    and content are untouched; the refusal is audited.
17. **θ entitled actor unaffected:** a member re-uploading the same name succeeds exactly as today,
    tag preserved, and the γ-branch-one inherited cue still fires.
18. **θ + β together:** a document in a **dormant** compartment refuses re-upload for everyone; after
    reactivation, a member's re-upload succeeds again — the sequence that replaces the old trapdoor.
19. **D3/D8 non-regression:** untagged documents entirely unaffected throughout.
20. **Regression:** C0–C5.1 + W1 + UX1 checkpoints green; full suite + retrieval eval GREEN with the
    C1 leak gate armed. **`checkpoint_wp_c3.sh` must pass using the supported restore path, with its
    `kuloko_admin` SQL backdoor removed.**

**Hand UI (Cassie/Alba).** Cassie (manager): dormant a compartment and see its documents vanish from
her own register; reactivate and see them return; open the contents list; retag the contents out;
retire it; apply a legal hold and watch a purge attempt refuse with an honest reason. Alba: sees no
lifecycle controls, no compartment names, no hold badges, and nothing about documents she does not
cover — at any state.

## 7. Commit

```
WP-C6: compartment lifecycle + evidentiary retention (dormant/retired, legal hold)

- the upload overwrite guard now runs on EVERY path, not only when a compartment
  is selected: a re-upload over a name whose tag the actor cannot see is 404,
  indistinguishable from a nonexistent name (closes the UX1-surfaced integrity gap)
- three states expressed additively: active | dormant (reversible) | retired,
  via a new retired_at; both enforcement predicates untouched (they filter active)
- reactivate restores the grants deactivation never removed, audited, with an
  explicit confirm naming the groups that regain access
- retirement requires empty contents and gains a supported path to get there:
  contents list (coverage-checked), bulk retag/release, per-document purge —
  replacing checkpoint_wp_c3.sh's raw kuloko_admin SQL restore
- legal hold is ARTIFACT-TYPED and append-only, covering ingested documents AND
  the derivative works that exist only here (agent briefs; Phase D reports slot
  in without migration); holds survive retagging, and purge refuses a held artifact
- NO break-glass bypass: reversible dormancy + empty-before-retire means no
  document is ever unreachable, so no enforcement bypass is needed
```

**Stop after the checkpoint is green and committed. Report back.**

## 8. Assumptions to confirm before coding

1. **Grants survive deactivation.** C3 asserts the *tag* row is preserved; confirm
   `group_compartments` rows are likewise untouched, since β's "restore the grants that were never
   removed" depends on it. If they are removed, β must re-grant explicitly and that changes the design.
2. **`checkpoint_wp_c0.sh` §B/§C column and constraint assertions still pass** after migration `0019`
   — `retired_at` is additive, but confirm, and confirm §C's RESTRICT assertion is unaffected.
3. **`document_governance` vs a new table for holds** — confirm the append-only
   `document_legal_holds` shape is right rather than columns on `document_governance`; the
   evidentiary history requirement is what drives it.
4. **How `documents.purge` resolves its target**, so ε's check sits in the one place and cannot be
   bypassed by another route into purge.
5. **Whether any document currently sits in a dormant compartment** — `zz-pixel-check` holds two
   (`C3 Handcheck.pdf`, `S-34_E_092.pdf`). They are the natural migration test case; confirm the plan
   for them (reactivate-and-retag, or leave dormant).
6. **ζ is ratified — do not build a bypass, and do not propose one.** If any part of the work seems
   to need one, stop and report; it means β or γ has a gap, and the gap is the thing to fix.
7. **Is there a user-facing path that deletes an agent brief or run?** `agent_runs` is RESTRICT-
   protected and the C4 checkpoint's trap removes fixture briefs via SQL, suggesting there is **no**
   application delete path. Confirm — but **build the artifact-typed hold for briefs either way**
   (one row, near-zero cost) and assert the absence (acceptance 13). Phase D's reports and exports
   *will* have delete paths, and the check must already exist when they arrive; the assert-absence
   line then fails loudly if brief deletion is ever added without honouring holds.
8. **The retention rules engine is NOT in this WP** (§3a). If the §4 work starts growing rule
   authoring, attachment or scheduling, stop and report — that is the deferred track, and C6 ships
   only the mechanism it would actuate.
