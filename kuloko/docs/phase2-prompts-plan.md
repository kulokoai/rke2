# Kuloko Phase 2 — Prompts: Decisions + Plan (LOCKED)

**Date:** July 12, 2026
**Status:** LOCKED — confirmed by Mub 2026-07-12, with P1 revised (enforced
prompt classification, not the deferred-column option) and the compartment
foundational requirement recorded (see P1 and phase1-decisions.md D1
addendum). Lighter than the Phase 1 workplan by design: prompts are
lower-risk than classification (no clearance ladder changes, no pipeline
changes, no GPU contention beyond existing query paths). Phase 2 precedes
Agent Studio / Workflow Builder because agents and workflows build on
prompts (dependency + risk ordering).

The wireframe (`docs/Kuloko_UI_Prototype_v2_1.html`, Prompt Library and
Prompt Builder screens) is the spec, as it was for the permission slugs.

**What already exists (build on, don't duplicate):**
- Five `prompt.*` slugs seeded since migration 0001, deliberately unenforced
  (per `docs/permission-slug-audit.md`): `prompt.use` ("Use System and
  Org-scoped prompts"), `prompt.create.personal`, `prompt.create.org`,
  `prompt.create.system` (admin-only), `prompt.test`. **Phase 2 activates
  them** — moving them from the audit's "deliberate future stubs" table to
  the enforced table, covered by the Part 11 drift pin automatically.
- UI hooks that survived the B4 cleanup because they are live:
  `PromptPickerModal` (the composer's Prompts button, renders today against
  an endpoint that 404s), `lib/api/promptClient.ts` (a typed client
  expecting a `PromptTemplateRecord` shape), and `lib/prompts/template.ts`
  (`extractPromptTokens` / `renderPromptTemplate` — pure client-side
  variable helpers).
- The model catalog (Phase 1a D4) with per-group visibility and measured
  per-model context budgets — "Test Prompt" reuses it wholesale.
- No prompt tables exist yet (verified against the live DB and migrations).

---

## Decision P1 — LOCKED (Mub, 2026-07-12): prompts carry an ENFORCED classification, composed with scope

Prompts carry a **mandatory classification level, enforced from day one**
(Mub revised the original Option-C recommendation of a deferred nullable
column). The rules mirror the document model wherever the semantics
genuinely transfer, and reuse the existing machinery — `classifications`
ranks, `effective_clearance`, the D3 default — never a cloned copy of
document-specific apparatus (no per-level prompt tables, no collection
fan-out; prompts are Postgres rows, one table, one predicate).

- **Default = the author's clearance ceiling** (the D3 fail-safe: a
  forgotten classification over-protects, never leaks).
- Classifying **below** ceiling requires `classification.downgrade` (same
  slug, same rule as documents); **above** ceiling is never allowed.
- **Visibility/use = scope-visible AND rank ≤ caller's clearance.** A
  Protected-B org prompt is invisible to an A-cleared user: absent from
  every list, and a direct GET returns **404, not 403** — the same
  no-existence-oracle discipline as documents.
- **Scope × classification compose; neither substitutes for the other:**
  - *personal*: owner only, AND rank ≤ owner's clearance. Edge case,
    fail-safe by design: if an author's clearance later drops below one of
    their own prompts, that prompt disappears for them too (an admin
    re-grant or a cleared editor's down-classification restores it).
  - *org*: requires `prompt.use`, AND rank ≤ clearance.
  - *system*: same as org; only `prompt.create.system` may author.
- **One access predicate.** All prompt visibility decisions go through a
  single server-side predicate (one function, one place), not scattered
  rank comparisons. This is deliberate: it is the future insertion point
  for compartments (below), which will extend the predicate to
  "level AND compartment" — a feature-add, not a hunt through the codebase.

### Foundational requirement (LOCKED, build later): compartments / sub-classifications

Recorded here and as a dated addendum to Phase 1a Decision 1: the
classification model must eventually support **lateral need-to-know
partitions within a level** — e.g. Classification = Client Data,
compartment = a specific client; law-firm matters; customs importers.
Orthogonal to hierarchical rank: two users at the same level in different
compartments are **mutually invisible**. Required for non-police verticals
(law, accounting, customs).

**Explicitly NOT built in Phase 2** — compartments get their own
deliberate, Phase-1a-scale phase and plan later. Phase 2's obligation is
only to be **compartment-aware**: the single-predicate rule above, no new
access decision hardcoded to level-only in a way that resists an AND-clause,
and no schema choice that forecloses a future compartment dimension. Do
not design the compartment model itself now.

Two locked design-aware constraints extend this (Mub 2026-07-12; full text
in the phase1-decisions.md D1 addendum — deferred build, binding design):

- **Compartment membership will flow via groups**, on the same machinery
  as clearance (D2): a user's compartments derive from group membership as
  their rank already does; per-user grants are at most a later refinement.
  Phase 2 consequence: nothing may assume group-derived access is
  level-only — the prompt predicate takes the caller's *effective access*
  (today: rank; later: rank + compartments) as one input from the shared
  clearance machinery, not from its own group walk.
- **Uniform enforcement (standing architectural constraint for ALL future
  capabilities).** Query, prompts, agents, workflows, reports enforce the
  same access model through the same server-side access/retrieval layer —
  one enforcement point (kuloko-api, the strangler-pattern gate), never
  per-feature re-implementations. A capability that gates data "its own
  way" is an access-bypass vector by construction. Phase 2 consequences:
  prompt *records* are gated by the shared predicate built on the shared
  clearance machinery; prompt-composed queries and Builder tests reach
  data ONLY through the existing gated `/api/query` retrieval path (P3/P4
  already require this — this constraint makes it permanent policy for
  Phase 3+ too).

## Decision P2 — Storage lives in the control plane

Prompts are control-plane data: tables in the kuloko-api Postgres
(`prompts`, `prompt_versions`), endpoints on kuloko-api under `/api/prompts`,
enforcement server-side via the existing `require()` machinery. The UI is a
client only (the B4 rule: the UI never enforces). This also means the
existing `promptClient.ts` needs only its URL expectations confirmed — the
API response is shaped to `PromptTemplateRecord` so the surviving picker
and client are reused, not rewritten.

Versioning per the wireframe ("Version History (3)"): **immutable version
rows** — every save appends to `prompt_versions`; restore = save of an old
body as a new version. No branching, no diffing in Phase 2.

## Decision P3 — Prompts are text templates, never executables

A prompt is a text body with `{variable}` tokens plus stored variable
definitions (name, type: text/select/date, required, options). Rendering
happens **client-side at use-time** (the existing `renderPromptTemplate`),
producing plain text into the composer. The server stores and serves text;
it never interprets, executes, or auto-runs a prompt. Anything that acts —
scheduled prompts, chained prompts, tool use — is Agent Studio (Phase 3),
not Phase 2.

Consequence worth stating: **prompts must not alter retrieval gating.** A
query submitted via a prompt goes through the identical `/api/query` path —
same clearance filtering, same collection fan-out, same citation
classification badges. Exit tests prove this explicitly (a prompt-composed
query by an A-cleared user still cannot surface B content).

## Decision P4 — "Test Prompt" = a normal query with bookkeeping

The Builder's Test Prompt runs the rendered prompt through the existing
`/api/query` (SSE) path against a model the user's groups can see —
honoring catalog visibility, per-model context budgets, and the GPU
mode-lock (tests are serve-mode queries like any other; nothing new touches
the GPU arbitration). Gated by `prompt.test`; audited (`prompt.test` row
with prompt id + model + question hash). No sandbox, no special path — the
test IS the product path, which is exactly what a prompt author needs to see.

## Decision P5 — Industry Packs and usage counters are metadata only

The wireframe shows packs (Forensics/Insurance/Aviation) and usage stats
("Used 142 times · Last used today"). Phase 2 ships: `category` (the four
wireframe values), free `tags[]`, and a `pack_label` **text field** — no
pack installer, no pack versioning, no marketplace. Usage stats are two
columns (`used_count`, `last_used_at`) incremented when a prompt is used
into the composer — deliberately NOT built on the token-telemetry sink
(OAQ-1 stays open and unentangled).

## Decision P6 — Slug semantics on activation

- `prompt.use` — list/read/use **org and system** prompts. Personal prompts
  are always visible to their owner regardless (creating without being able
  to see your own would be absurd).
- `prompt.create.personal` / `prompt.create.org` / `prompt.create.system`
  (admin-only) — create/edit/delete at that scope. Editing an org prompt
  requires `prompt.create.org` (org prompts are shared property, not
  owner-locked); system prompts require `prompt.create.system`.
- `prompt.test` — the Builder's test actions.
- Foreign **personal** prompts: direct GET returns 404 (not 403) — same
  no-oracle discipline as documents, cheap to do from day one.
- Every create/edit/delete/test is audited; denials audit as `authz.denied`
  via the existing machinery.

---

## Staging

**WP2a — Data model + Prompt Library (activates the slugs).**
Migration: `prompts` (id, name, description, body, scope
[personal|org|system], owner_user_id, category, tags[], pack_label,
variables JSONB, classification_id FK **NOT NULL** per P1 — default =
author's ceiling at creation, used_count, last_used_at, timestamps) + `prompt_versions` (prompt_id, version_no, body,
variables, saved_by, saved_at). Idempotent slug inserts are NOT needed
(slugs exist since 0001) — activation is enforcement code only; the B1
Part 11 pin then counts them as referenced-and-seeded. Endpoints: list
(scope+search filters per the wireframe), get, create, update, delete —
scoped per P6, shaped to `PromptTemplateRecord`. Library screen: wireframe
layout (filters: All/System/Organisation/My Prompts, category chips,
Use/Preview/Edit/Delete per card) in the established k-theme vocabulary.
Exit tests: new Part 12 — CRUD per scope, 403s without slugs (audited),
foreign-personal 404, **clearance gating** (B-classified prompt absent
from an A-user's list AND direct GET 404; below-ceiling creation without
`classification.downgrade` refused), drift pin still green.

**WP2b — Prompt Builder (authoring).**
Builder screen per wireframe: template editor with live char/~token count
against the selected model's measured `ctx_char_budget` ("✓ Well within
context"), auto-detected variables grid (type/required editing, add
variable), scope selector (options greyed by held slugs — server still
enforces), category picker, system-prompt component (stored as part of the
body composition, still just text per P3), version history, Save to
Library. Test Prompt per P4 against the user's visible catalog models.
Exit tests: version append/restore, test-gated-by-slug, test honors model
visibility, char-budget indicator matches catalog values.

**WP2c — Query-flow integration.**
The composer's existing Prompts button goes live: picker lists usable
prompts (P6 visibility), variable fill-in form (typed inputs), rendered
text lands in the composer for the user to see and edit **before** sending
— no invisible prompt injection. `used_count`/`last_used_at` update on use.
Exit tests: end-to-end prompt-composed query returns a grounded, cited,
correctly-badged answer; **clearance unchanged** (A-cleared user using an
org prompt still gets zero B-content — the P3 guarantee, proven); picker
hides what `prompt.use` doesn't grant.

Suite discipline as always: each WP appends to the acceptance suite and
re-runs everything; a WP is not done until the whole suite is green and the
WP0 baseline still passes. All storage additive; no new containers; no new
dependencies without asking; self-hosted assets only, no egress.

## Hand-verification checkpoints (Mub, by hand)

1. **End of WP2a — scoping + clearance enforcement.** As a user WITHOUT
   `prompt.create.org`: creating an org prompt fails (403, audited). As
   user A: create a personal prompt; as user B: it appears in no list and
   direct GET is 404. As a user WITHOUT `prompt.use`: org/system prompts
   invisible, own personal prompts still work. **Clearance:** a B-cleared
   author's org prompt (defaulted to Protected B) is invisible to an
   A-cleared user with full prompt slugs — no list entry, direct GET 404
   (no oracle); the same A user CAN see an Unclassified org prompt.
2. **End of WP2b — authoring + test.** Build the wireframe's Morning
   Briefing Digest by hand; variables auto-detect; Test Prompt runs against
   BOTH catalog models (Qwen 14B + Mistral 7B) and respects a group with
   restricted model visibility; version history shows the saves.
3. **End of WP2c — the full click-through.** Pick a prompt in the composer,
   fill variables, run the query: grounded answer, citations carry correct
   classification badges, and an A-cleared user running the same prompt
   gets no B content. This is the "prompts don't bypass clearance" proof.

## Boundary note — R5 / structured data (explicitly out of scope)

Per the RAG capability boundaries (`docs/Kuloko_RAG_Capability_Boundaries.md`,
added to the repo 2026-07-12): structured-data analysis is
**R5/future** — "querying data *as data* (SQL-like), not retrieving it
*as text*". Phase 2 must not drift into "make spreadsheets answerable":
XLSX ingestion (Phase 1b allowlist) extracts cell *text* for retrieval, and
that is all. No Phase 2 prompt, seed example, category, or Builder
affordance may promise numeric/tabular analysis (sums, trends,
cross-spreadsheet joins). If a demo prompt would imply it, the demo prompt
is wrong, not the boundary.

## Explicitly deferred (Phase 3+ / future)

- Agent Studio, Workflow Builder, Checkpoints (`agent.*` slugs stay dormant).
- Compartments / sub-classifications (locked foundational requirement,
  own future phase — see P1; Phase 2 is compartment-aware only).
- Pack installer / pack versioning / prompt import-export tooling.
- Prompt analytics beyond used_count/last_used_at (no telemetry-sink
  dependency; OAQ-1 unchanged).
- Scheduled or auto-applied prompts (that's agency — Phase 3).
