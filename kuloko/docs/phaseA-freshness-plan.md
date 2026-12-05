# Kuloko Phase A — Governance Metadata: Freshness & Ownership (LOCKED)

**Date:** July 16, 2026
**Status:** LOCKED — confirmed by Mub 2026-07-16, all three open questions
resolved as proposed: (1) owner has NO default — ownership is a claimed,
affirmative responsibility; auto-assigning the uploader would fabricate the
accountability this layer exists to make honest (uploader already lives in
audit + `classified_by`); (2) the "mark as reviewed now" upload checkbox
STAYS — an explicit, audited human claim captured when it is most likely
true, unchecked by default so there is no fake Green, and without it every
upload would start Amber even when genuinely just reviewed, training users
that Amber is noise; (3) D3 ships its FULL shape now — (a)
always-cite-with-Red-badge default AND (b) `retrieval.exclude_expired` as
an audited admin toggle OFF by default, enforced inside
`classified_retrieve` next to the clearance gate (narrowing only,
deterministic) — built now rather than deferred because the eval harness
exists precisely to gate such changes, and off→baseline-identical /
on→only-the-expired-fixture-disappears is the acceptance proof.
Exclusion ≠ deletion per the retention boundary.
**Mandate:** Paul ratified the roadmap; this is Candidate A from the decision
memo (the read-only research agent follows it). This layer is the keystone
for the future governance features — gap detection, contradiction detection,
executive intelligence — so the schema and scoring must be shapes those can
build on, while this phase itself stays small: metadata capture, an honest
three-colour freshness score, and one carefully-scoped retrieval decision.

**What already exists (build on, don't duplicate):**
- **Document identity is `document_name`** (the ingest-filename basename) —
  PK of `document_classifications`, the key the register, downloads, purge,
  and Qdrant `payload.source` all share. Governance metadata keys on it too;
  no new document-id concept.
- **Identity is `users`** — `document_classifications.classified_by` already
  references `users(id) ON DELETE SET NULL`; owner follows the same pattern.
  No parallel person concept.
- **The UB-3 register** (`GET /api/documents`) already computes one
  clearance-filtered row per document from durable state; freshness/owner
  are additional columns on rows that already exist, not a new screen.
- **The single gated retrieval path** (`classified_retrieve` in kuloko-api)
  and the uniform-enforcement constraint locked in the Phase 2 plan: any
  retrieval-affecting policy lives inside that one path, never a second
  filter mechanism.
- **The retrieval-eval harness** (31 golden questions, zero-tolerance gate,
  baseline 30/31 as of the re-ranker) — the acceptance instrument for D3's
  policy toggle, exactly as it was for the re-ranker.
- **`data_sources` table** — an empty Phase-0 stub (name/kind/config). D1's
  `source_system` stays free text for now; the stub is where a future
  connector phase would formalize it. Noted, not entangled.
- **No governance permission slug exists.** One new slug is proposed below;
  the Part 11 drift pin requires it seeded + enforced together.
- **The wireframe has no governance screens.** Unlike Phases 1–2, the spec
  source is the roadmap memo, not `Kuloko_UI_Prototype_v2_1.html`. The
  wireframe should gain a governance panel when the UI lands — flagged as a
  deliverable, so UI and spec don't drift.

---

## D1 — Metadata fields (proposal)

One new control-plane table, `document_governance`, one row per document,
keyed like the classification mapping. **A row is optional** — a document
with no row is simply "ungoverned/unreviewed" (and honestly Amber, per D2).
Separate table, not new columns on `document_classifications`: the
classification row is a security claim with its own writer (`ingest.*`
path); governance is descriptive metadata with different editors and
lifecycle. Additive, and neither can corrupt the other.

| Field | Type | Meaning |
|---|---|---|
| `document_name` | text PK | same identity as everything else |
| `owner_user_id` | uuid FK → users, `ON DELETE SET NULL` | accountable owner (custodian), a real user |
| `review_date` | date | when a human last affirmed the document is current |
| `review_interval_days` | int > 0 | how often that affirmation is due |
| `expiry_date` | date | hard end-of-validity, if the document has one |
| `department` | text | free text/tag for now — **NOT compartments** (locked future phase; this column carries no access semantics and never will — a future compartment model is its own dimension) |
| `source_system` | text | free text (e.g. "PRIME RMS"); future FK to `data_sources` when connectors exist |
| `tags` | text[] | free labels |
| `updated_at` / `updated_by` | timestamptz / uuid FK | bookkeeping; every write audited |

Both `review_interval_days` and `expiry_date` are supported and independent:
interval drives *review cadence* (from `review_date`), expiry drives *end of
validity*. Either alone is meaningful; if both are set, both are evaluated
and the worst colour wins (D2).

**All fields optional at capture. Ingestion never blocks on metadata** — the
upload path stores whatever was provided in the same transaction that
records the classification mapping, and absence of every field means no row
is written. No fake defaults anywhere: specifically, **owner does NOT
default to the uploader** (the uploader is already recorded — audit row +
`classified_by`; pretending upload = ownership would fake the very
accountability this layer exists to make honest).

**Upload vs. admin-edit-later:**
- **At upload (optional, zero-friction):** `department`, `tags`,
  `expiry_date`, `owner` — things the uploader plausibly knows at capture.
  Plus one explicit action: a **"mark as reviewed now"** checkbox that sets
  `review_date = today` — an explicit human claim (audited), never inferred
  from the mere fact of upload. Unchecked (default), a fresh upload is
  honestly unreviewed → Amber. Bulk uploads: batch-level values, same as
  the D3 (Phase 1a) batch classification idiom.
- **Admin-edit-later (the primary path):** every field, from the register's
  document row — including "mark reviewed" (sets `review_date = today`,
  audited as `document.reviewed`). Gated by a new slug
  **`documents.govern`** (seeded + enforced together, drift-pin
  discipline). Reads ride the existing `source.view` register permission.
  Server-side enforcement as always; the UI only mirrors.

## D2 — Freshness scoring (proposal)

A **pure function, computed at read time** from the governance row (or its
absence). No stored score, no cron, no background jobs — an appliance-sized
answer that is always current and trivially explainable. The same function
returns `(colour, reason)` and every consumer (register, citation badges,
future governance features) calls it — one implementation, one place.

- **Red** — `expiry_date < today`, or review long-overdue:
  `today > review_date + 2 × review_interval_days`.
- **Amber** — review overdue (`today > review_date + interval`), or expiry
  approaching (`expiry_date within 30 days`), or **no basis to say Green**:
  no governance row, or no review_date/interval and no expiry. Unreviewed
  is honestly Amber, never silently Green.
- **Green** — reviewed within interval and not near expiry (or, for a
  document governed only by expiry: expiry comfortably in the future).

One sentence per document, generated by the same function, e.g.:
`Red: expired 2026-06-01` · `Red: review overdue since 2026-03-01 (interval
90d, last reviewed 2025-12-01)` · `Amber: unreviewed (no governance
metadata)` · `Amber: expires 2026-08-01` · `Green: reviewed 2026-07-01,
next review due 2026-09-29`. No opaque scoring; the sentence IS the score's
audit trail.

Two constants — the 30-day expiry warning window and the 2× long-overdue
multiplier — ship fixed and documented. Making them admin-configurable is a
one-column change later if a customer asks; not built now ("5-user
appliance" test).

## D3 — Expired-document policy (the retrieval-touching decision)

**Recommendation: ship (a) as the default; build (b) in this phase as an
explicit admin policy toggle, OFF by default.**

- **(a) Always retrieve, badge honestly (default).** Citations gain a
  freshness badge exactly where they gained classification badges (the
  gateway's `_enrich_sources` enrichment — additive, same shape). An
  expired document still answers questions, visibly Red. Rationale: for a
  police/regulated buyer, silently hiding indexed material is scarier than
  showing it with an honest warning; and retrieval behaviour stays
  bit-identical to today, so the eval baseline is untouched by this phase's
  default configuration.
- **(b) Policy toggle: exclude expired documents from retrieval.** A
  per-box admin policy (`retrieval.exclude_expired`, OFF by default),
  flipped only by an explicit, audited admin action and visible in the
  admin UI — a policy choice a customer makes deliberately and visibly,
  never a silent default.

**Enforcement placement (uniform-enforcement constraint):** the exclusion
lives **inside `classified_retrieve`**, next to the clearance gate — the
single gated path every consumer (query, prompts, future agents/reports)
already flows through. Implementation: when the policy is on, one SQL read
resolves the currently-expired `document_name` set (indexed, tiny) and
retrieval drops those documents' chunks from the merged candidates before
re-ranking. Like the re-ranker, it only ever **narrows** the
clearance-allowed set; unlike the re-ranker there is no model in the loop —
it is a deterministic date comparison. No second filter mechanism, no flow
change, no per-feature re-implementation. Audit rows record the policy
state per query (as they now record `reranked`).

**Harness gates it (the acceptance instrument):**
- Policy OFF (default): the committed baseline is untouched — zero movement
  on all 31 questions.
- Policy ON: **only** expired documents disappear, nothing else moves.
  Concretely: an expired-fixture document (suite-owned, like the WP0
  baseline fixtures) with golden questions proving both sides — found and
  Red-badged with the policy off; honestly not-found with it on; and every
  other question identical to baseline in the same run.
- The toggle round-trip becomes a standing acceptance check (the re-ranker
  toggle idiom in Part 15).

**Retention boundary (phase1-decisions.md D5):** exclusion is not
deletion. Kuloko is an index over copies; an excluded-expired document
remains ingested, downloadable (clearance permitting), and purgeable only
via the existing deliberate `documents.purge` path. No automated retention
enters the product through this phase — that stays the Enterprise-tier
records-officer conversation, unchanged.

## D4 — Permissions (per Mub, 2026-07-16)

**Editing governance metadata is not reclassification.** Classification
changes stay on the existing gated path (`classification.downgrade`,
ceiling rules, reclassification audit + purge-old-level machinery) —
untouched by this phase. `documents.govern` covers governance fields only;
no code path lets a governance edit move a document between levels.

- **Slug seeded via migration together with its enforcement** — the Part 11
  referenced⊆seeded drift pin holds this honest (no fourth missing-slug
  incident).
- **Default holders: Administrators + the records-officer-shaped group.**
  Concretely (verified on the live box): `documents.purge` is held by
  Administrators and `purge-operators`. The migration grants
  `documents.govern` to Administrators and, data-driven, to **every group
  that holds `documents.purge` at migration time** — expressing "governance
  stewardship and records management are the same role in practice" without
  hardcoding a dev-box group name; portable to any install.
- **Every metadata edit audited like any admin action** — actor, timestamp,
  and **old → new per changed field** in the audit detail
  (`document.governance.updated`; the explicit review action audits as
  `document.reviewed`). Denials audit as `authz.denied` via the existing
  machinery.

## D5 — Stale-document visibility without egress (per Mub, 2026-07-16)

Owner notification must work air-gapped. The appliance's core promise is
zero egress; a core feature cannot quietly depend on SMTP.

- **In-app stale-documents review queue**: an admin/governance view listing
  Red and Amber documents with their one-sentence reasons, **filterable by
  owner** (and by colour/department). NOT email — external notification
  integrations are a later, separate item for connected sites.
- **No cron, nothing to scan** (adopted per Mub, superseding the memo's
  scheduled-scan idea): because D2 scoring is a pure read-time function,
  the review queue is just the UB-3 register filtered to
  non-Green — computed on demand, always current, no scheduler, no stored
  scan results to go stale themselves.
- Same clearance discipline as the register it filters: the queue shows a
  caller only documents their clearance already lets them see; `source.view`
  to look, `documents.govern` to act from it.

---

## Staging (proposed, three small WPs)

**WPA-1 — Schema + capture + API.** Migration: `document_governance` +
`documents.govern` slug (seeded + granted per D4: Administrators plus every
holder of `documents.purge`). Gateway
upload accepts the optional governance fields (same multipart form as
classification, stored in the same transaction — never blocking, never
defaulting). Endpoints: governance read rides the register; PATCH
`/api/documents/{name}/governance` + POST `.../reviewed`, gated by
`documents.govern`, every write audited. Exit tests (new acceptance part):
row CRUD + audit rows, 403 without the slug (audited), upload with and
without metadata both ingest identically, no-row documents unharmed.

**WPA-2 — Freshness function + register/UI + review queue.** The
`(colour, reason)` function (pure, unit-tested against a date matrix);
register rows gain owner/department/freshness columns + the one-sentence
explanation; the document panel gets the governance editor + "mark
reviewed"; the **D5 review queue** (register filtered to Red/Amber,
owner/colour/department filters — a view, no scheduler). Exit tests:
scoring matrix (all colour transitions, exactly the documented sentences),
unreviewed-is-Amber, queue lists exactly the non-Green set with reasons and
respects clearance, register discipline unchanged.

**WPA-3 — Citation badges + the (b) policy toggle + harness.** Freshness
badge joins the classification badge on citations (SSE frame + enriched
sources). The `retrieval.exclude_expired` policy (admin surface + audited
flip + enforcement inside `classified_retrieve`). Expired-fixture golden
questions added to the eval; baseline refreshed only if any committed
answer legitimately moves (expected: none with the policy off). Exit
tests: the harness gates above; toggle round-trip; policy state in query
audit rows.

**Standing guardrails, all three WPs (Mub, 2026-07-16):** schema stays
compartment-aware (nothing precludes a future compartment column; no access
decision hardcoded level-only); all enforcement server-side; every
governance change audited; the retrieval-eval harness and all
clearance/leak checks stay green throughout; suite green per WP; and
**existing documents backfill to no-row = honestly Amber** — no backfill
migration writes fabricated review dates (D2 delivers this by design: the
absence of a row *is* the honest state).

Suite discipline as always: each WP appends and re-runs everything; a WP is
not done until the whole suite is green and the WP0 baseline still passes.
All storage additive; no new containers; no new dependencies.

## Hand-verification checkpoints (Mub, by hand)

1. **End of WPA-1:** upload a document with zero metadata — it ingests and
   answers exactly as today; set owner/interval via the API as a user with
   `documents.govern`; a user without the slug gets an audited 403.
2. **End of WPA-2:** the register shows honest colours — a fresh unreviewed
   upload is Amber with the sentence saying why; "mark reviewed" flips it
   Green; hand-set an expiry in the past and see Red with the date. The
   review queue lists exactly those non-Green documents, filters by owner,
   and a second user sees only what their clearance allows.
3. **End of WPA-3:** ask a question answered only by the expired fixture:
   policy off → answered, citation badged Red; flip the policy (audited) →
   honestly not-found; flip back → answered again. Confirm a normal
   question is bit-identical throughout.

## Explicitly deferred (future phases — enabled by this layer, not built)

- Gap detection, contradiction detection, executive intelligence (the
  keystone consumers — they read this schema; none of their logic lands now).
- External notification integrations (email/SMTP/webhooks) for stale
  documents — a later, separate item for connected sites; the D5 in-app
  queue is the air-gapped core feature.
- Compartments (locked future phase; `department` is inert text, never an
  access dimension).
- Review reminders/notifications, freshness dashboards, bulk governance
  tooling beyond batch upload values.
- `source_system` as a real FK to `data_sources` / connector framework.
- Configurable scoring constants; any scoring beyond the three colours.
- Automated retention of any kind (D5 boundary, unchanged).

## As-built notes (dated addenda; the locked decisions above are unchanged)

**WPA-2 as built (2026-07-17):**
- The freshness function lives in `kuloko_api/governance.py` (`freshness()`),
  with the full colour/sentence matrix pinned by
  `tests/wpa2_freshness_matrix.py` (a Part 16 standing check). One wording
  nuance beyond the plan's examples, decided during build: when both bases
  agree on a colour, the sentence tie-break is expiry at Red/Amber (the
  harder fact) and review at Green (the actionable next-due date).
- The review queue shipped as server-side filters on the register endpoint
  (`freshness=red|amber|green|needs-review`, `owner=`, `department=`) plus
  `freshness_counts` for the header chips — exactly the D5 "filtered
  register view", no new endpoint, no scheduler.
- Owner picker: `GET /api/documents/governance/owner-candidates`
  (documents.govern-gated, ACTIVE users, id/username/display_name only) —
  deliberately not the admin-only `/api/users` surface. All owner displays
  use the UB-1 `formatIdentity()` convention (checkpoint-1 feedback:
  surname-only display was not acceptable).
- Upload capture UI: the "Governance (optional)" section takes owner as a
  typed USERNAME (resolved fail-open server-side) rather than a picker —
  uploaders without `documents.govern` cannot list users, and capture must
  not require that slug.
- **Wireframe drift (open):** `Kuloko_UI_Prototype_v2_1.html` still has no
  governance panel; the shipped UI (register Freshness/Owner columns,
  Govern editor, queue filters, upload governance section) is currently
  specified by this plan, not the wireframe. Flagged for the next wireframe
  revision with Mub — tracked here so the drift stays visible.

**WPA-3 as built (2026-07-17):**
- Policy storage: `appliance_policies` (key/value JSONB; keys are
  migration-defined — the app role can UPDATE values but never INSERT
  keys), one policy today: `retrieval.exclude_expired = false`. Admin
  surface `GET/PUT /api/admin/policies*` behind a new `policies.manage`
  slug (admin_only; the D3 "visible choice" — audited old→new flips,
  never env config). The toggle card lives on the Models admin screen
  ("Appliance policies") rather than a new nav item — one toggle does not
  justify a screen on a 5-user appliance.
- Enforcement: inside `classified_retrieve`, beside the clearance gate —
  chunks of governance-expired documents (page files inherit the parent's
  expiry via the shared PAGE_RE) are dropped from each search leg BEFORE
  the merge; scroll/billing path filtered identically. Pure narrowing,
  deterministic date comparison. Every query audit row records
  `exclude_expired` + `expired_dropped`.
- Citation badges: the gateway's source enrichment (JSON `sources[]` and
  the SSE classification frame) now carries per-source freshness from the
  same scoring function; the chat source drawer renders Red/Amber chips
  with the verbatim sentence (Green omitted — citations stay calm).
- Harness: permanent expired fixture `tests/fixtures/Expired Procedures
  Notice.txt` (Unclassified, governance expiry pinned 2025-01-01; Part 16
  self-provisions it, WP0 idiom) + golden question `expired-falcon-code`
  (scored with the policy OFF, the gate's only state — baseline 31/32,
  agg-busiest-day still pinned failing). Part 16 proves the full D3 shape:
  OFF → answered + Red badge with the verbatim reason; ON (audited API
  flip) → the fixture alone goes retr=MISS while a control question is
  unmoved and the query audit shows dropped chunks; OFF again → answered
  again. Policy is always restored OFF.

## Resolution record

D4 (permissions) and D5 (air-gapped review queue, no cron) were supplied by
Mub 2026-07-16. The three remaining questions (owner default,
mark-reviewed-at-upload, D3 shape) were confirmed as proposed by Mub
2026-07-16 — full reasoning recorded in the Status header. The plan is
LOCKED; build proceeds WPA-1 → WPA-2 → WPA-3 with a hand checkpoint at the
end of each.
