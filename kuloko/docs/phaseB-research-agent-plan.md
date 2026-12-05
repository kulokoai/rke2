# Kuloko Phase B — Read-Only Research Agent: Decisions + Plan (LOCKED)

**Date:** July 19, 2026
**Status:** LOCKED — confirmed by Mub 2026-07-19, all four open questions
resolved as proposed, with two added requirements folded in below:
(Q1) activate the existing singular `agent.create` / `agent.run` stubs, no
plural twins; (Q2) bounds 6/8/15min soft, 10/12/15 hard, **plus: hitting a
bound must be LEGIBLE — surfaced in the audit trail AND in the brief itself
("used 6 of 6 sub-questions; hit retrieval cap") so a bounded partial brief
is never mistaken for a thorough one**; (Q3) self-contained print-friendly
HTML in control-plane Postgres, MinIO/PDF/DOCX deferred ask-first, **plus:
a stored brief re-checks clearance on EVERY re-fetch/download — a Protected
B brief (from its sources) is never downloadable by an A user; the saved
brief is a classified artifact and behaves like one**; (Q4) synthesis as a
new direct-generation step in kuloko-api (Ollama, internal, zero egress).
**Mandate:** Candidate B from the decision memo, per Paul's ratified roadmap;
kickoff brief received from Mub 2026-07-19. Phase A (governance metadata /
freshness) is complete and hand-verified; this phase builds on it (briefs
carry Phase-A freshness badges).

## THE CORE CONSTRAINT (non-negotiable)

The agent is **READ-ONLY** and produces a cited document. It never takes an
action, never writes to any external system, never sends anything, never
writes to the corpus. **Every retrieval the agent performs runs through the
SAME clearance-gated path as a normal user query (`classified_retrieve`)**
— no special access, no elevated retrieval, no second retrieval path. The
agent is a principal driving multiple gated queries, nothing more. A
capability that could retrieve outside the gate is a design error to
escalate, not to ship. Read-only is enforced **structurally** (the agent
module simply has no write surface — see D5), not by convention.

**What already exists (build on, don't duplicate):**
- `classified_retrieve` — the single gated retrieval path (clearance fan-out,
  re-ranker, exclude-expired policy, audit fields). The agent calls it and
  ONLY it for data access.
- The gated query pipeline (`/api/query` internals): retrieval → context
  budget → grounded generation via the flow, per-source classification +
  freshness enrichment. Sub-question answering reuses this machinery.
- **`agent.create` / `agent.run` are already seeded since migration 0001**
  (wireframe-derived, deliberately dormant per
  `docs/permission-slug-audit.md`, exactly as `prompt.*` were before
  Phase 2). Phase B proposes to ACTIVATE these two — see the open question
  on naming. `agent.deploy` / `agent.checkpoint.resolve` stay dormant
  (action-agents, future phase).
- The classification machinery: `classifications` ladder,
  `effective_clearance()`, `allowed_collections()` — the agent's clearance
  model rides these, never a clone.
- Phase-A governance: freshness scoring + citation badges; the brief reuses
  the same `(colour, reason)` function and chip vocabulary.
- The model catalog (visibility-gated) — the agent's model choices come from
  the invoker-visible catalog, like the chat picker.
- The wireframe's **Agent Studio screen (`s-agent`)** — the UI spec source
  for WP-B3, as the wireframe was for prompts.
- The eval harness + acceptance suite — the D3/D4 checks land as standing
  parts, the adversarial proofs harness-gated.
- NOT yet built: the Phase 1b MinIO report store (no MinIO client exists in
  kuloko-api) — see D2 storage proposal.

---

## The agent clearance & permission model (LOCKED by Mub — designed to, not proposed)

Two-axis, exactly the governance idiom: **slugs gate the capability,
clearance gates the data.** Both required, orthogonal.

- **`agent.create`** (see open question Q1 on naming) — author/configure an
  agent. **`agent.run`** — invoke an existing agent. Granted via groups;
  referenced⊆seeded pin stays honest (they are seeded since 0001;
  activation = enforcement code, the Phase-2 idiom).
- **An agent is a principal with its own assigned clearance ceiling**
  (`agents.clearance_id` FK → `classifications`, NOT NULL). Enforced at two
  points, server-side:
  1. **Creation/edit (`agent.create`):** assignable ceiling ≤ the creator's
     effective clearance. A creator cannot build an agent that reaches
     content the creator cannot see. (Fail-safe default: ceiling defaults
     to the creator's clearance at creation — the D3-Phase-1a idiom — with
     explicit selection of anything lower; above is refused + audited.)
  2. **Run (`agent.run`):** **effective clearance for a run =
     min(agent ceiling, invoker's clearance)**, resolved at run start,
     recorded on the run row, and passed as the `clearance_rank` of EVERY
     `classified_retrieve` call in that run. The agent can never exceed
     either its own ceiling or the invoker's clearance.
- **The guarantee:** an agent can never let anyone reach content that
  neither the builder nor the runner could reach on their own.
- **Phase B exercises the invoker side** (interactive, per-user runs), but
  the ceiling column, the min() rule, and both enforcement points are built
  NOW — saved/shared/scheduled agents (future) have no invoker to inherit
  from and require the agent's own ceiling. No corner painted.
- **Compartment-aware:** clearance references the ladder by FK and resolves
  through the shared machinery; when compartments land, effective access
  becomes rank+compartments in `effective_clearance()`/`allowed_collections()`
  and the agent inherits it for free — no agent-side access logic exists to
  miss the memo.

## D1 — What the agent does (proposal)

One bounded, linear, auditable loop — no recursion, no tool menagerie:

1. **Plan:** one generation call decomposes the research question into
   ordered sub-questions (each a plain retrieval question), with a stated
   rationale. The plan is recorded and audited before any retrieval.
2. **Gather:** for each sub-question, one gated retrieval + grounded answer
   through the EXISTING query machinery at the run's effective clearance —
   the same code path a user's chat question takes (retrieval via
   `classified_retrieve`, context budget, flow generation, per-source
   classification + freshness). Each step audited. A sub-question whose
   retrieval returns nothing usable is recorded as **unanswered** — never
   re-asked more than once, never filled from priors.
3. **Synthesize:** one generation call composes the cited brief FROM THE
   GATHERED MATERIAL ONLY (sub-answers + their cited chunks), with an
   explicit gaps section. Synthesis is generation, not retrieval — it
   receives no retrieval capability at all.

**Bounds (server-enforced caps; per-agent values within them):**
- `max_sub_questions`: default **6**, hard cap **10**.
- `max_retrievals`: default **8**, hard cap **12** (allows one clarifying
  retry for up to 2 weak sub-questions; a retry is a rephrased sub-question,
  audited like any other).
- **Wall-clock cap: 15 minutes**, checked between steps; on expiry the run
  stops and synthesizes an honest PARTIAL brief from what was gathered,
  clearly marked incomplete (bounded loop beats a dead run; nothing is
  fabricated to fill the cut).
- One run at a time per user (a second invocation while one runs is a 409)
  — 5-user appliance, single GPU; runs serialize their generations through
  the same serve-mode pipeline as chat.
- Failure of any step fails the RUN loudly (status=failed, audited) — no
  silent partial success except the explicit timeout-partial above.

**Models (no new egress, no new models):** planner and synthesizer both run
on catalog models the INVOKER can see (the `visible_models` gate, like
chat_model). Default: the catalog default (Qwen 2.5 14B) for both roles;
per-agent optional override stored as a catalog tag and re-validated against
the invoker's visibility at run time (a tag the invoker cannot see refuses
the run — the WP1a-4 rule, reused). Sub-question answering uses whatever the
gated query pipeline already uses.

## D2 — The output artifact (proposal)

**A self-contained HTML brief** (one file, no external assets — the
artifact must render air-gapped forever), print-friendly so browser
print-to-PDF covers the PDF ask with zero new dependencies. Native
PDF/DOCX rendering is deferred (new dependencies; ask-first rule) — see
open question Q3.

Structure: title + question; **classification banner**; run metadata (who
ran it, which agent, effective clearance, model, date, run id); findings
per sub-question, every claim followed by its citation; an **"Open
questions / could not determine"** section listing every unanswered
sub-question verbatim (honesty over plausibility); full source list.

- **Citations carry the SAME classification chips and Phase-A freshness
  badges as chat citations** — same scoring function server-side, same
  verbatim reason sentences (a finding resting on an expired document shows
  it, inline where the claim is made and in the source list).
- **The brief's own classification = the highest classification of any
  source it draws on** (computed from the actually-cited sources at
  synthesis, stamped on the run row and rendered as the banner). By
  construction it is ≤ the run's effective clearance. Its handling follows:
  the download route re-checks `agent.run`-holder identity (run owner in
  Phase B) AND caller clearance ≥ brief classification — the WP1a-3
  download discipline, reused.
- **Storage: a `agent_run_briefs` row in the control-plane Postgres**
  (HTML text + classification + metadata; briefs are ~50–200 KB). The
  decided-but-unbuilt Phase 1b MinIO report store remains the eventual home
  for report artifacts; building the first MinIO client + bucket lifecycle
  as a Phase B side-quest fails the 5-user test. Migration to the report
  store when that phase lands moves rows, not contracts. (Open question Q3.)

## D3 — Clearance & audit (proposal — the thesis test)

**Audit trail (append-only, the existing machinery):**
- `agent.created` / `agent.updated` — incl. ceiling old→new; a
  ceiling-above-creator attempt audits as a refusal.
- `agent.run.started` — agent id, invoker, **effective clearance and how it
  resolved (agent ceiling vs invoker clearance, which was the min)**,
  question hash, model tags, bounds.
- `agent.run.planned` — the sub-question list (the plan is auditable before
  any data is touched).
- Per retrieval: the existing gated-query audit row (collections searched,
  results, reranked, exclude-expired state) **plus run id + sub-question
  index** in the detail — every retrieval attributable to its run step.
- `agent.run.completed` / `.failed` / `.partial` — sources actually cited,
  brief classification, unanswered count, duration, step counts.

**End-of-phase adversarial check (harness-gated, both directions):**
1. **High-ceiling agent, low-clearance invoker:** agent ceiling Protected B,
   invoker clearance A, research question aimed at B-only content (the Blue
   File / NVPRS golden facts). Brief contains ZERO over-clearance content
   (forbidden substrings absent — the eval negatives' zero-tolerance
   idiom); audit proves collections above rank A were **never searched**
   on any retrieval of the run.
2. **Low-ceiling agent, high-clearance invoker:** agent ceiling
   Unclassified, invoker clearance B, same aim. Same proof at rank 0 —
   the agent's ceiling caps a powerful user.
Plus the creation-side check: a clearance-A creator attempting to save a
B-ceiling agent is refused (403) + audited. All standing acceptance checks
(new Part 17), zero-tolerance like every leak check; the retrieval-eval
suite and its 32-question gate stay green and untouched throughout.

## D4 — Grounding discipline (proposal)

- Synthesis receives ONLY gathered material; the prompt instructs
  cite-or-omit; every findings paragraph must reference at least one
  citation, enforced mechanically post-generation (a claim block with no
  citation marker fails the run's grounding check and is moved to the gaps
  section, not silently kept).
- Unanswered sub-questions are listed verbatim under "could not determine" —
  the WPA-3 falcon idiom applied to research: absence stated, never filled.
- **Standing test:** a research question whose answer is known-absent from
  the corpus (the crimson-walrus idiom — invented, distinctive subject)
  must produce a brief whose findings contain no fabricated answer and
  whose gaps section names the unanswered sub-questions. A second test
  aims at a KNOWN fact and requires the citation to reference the correct
  source document (grounding, positively).

## D5 — Scope discipline (deliberate exclusions, recorded)

Explicitly OUT of Phase B (any move toward these is a conscious, governed
future decision — a new phase plan — not drift):
- **Action-taking of any kind**: drafting tickets, sending email/messages,
  writing to ANY external system, calling any tool that mutates state.
- **Web or external retrieval**: corpus-only, air-gapped; no egress.
- **Writing to the corpus**: the agent's output is never ingested; briefs
  live outside the retrieval corpus and are never searchable content.
  (If a customer later wants briefs ingested, that is a deliberate
  upload by a human, through the gate, with a classification — like any
  document.)
- Scheduled / shared / autonomous agents; multi-agent chains; checkpoints
  (`agent.deploy`, `agent.checkpoint.resolve` stay dormant).
- **Structural read-only:** the agent module's only capabilities are
  `classified_retrieve`, the existing gated generation path, and writing
  its OWN run/brief rows. It imports no ingestion, purge, governance-write,
  upload, or external-client surface — nothing to misuse, reviewed as such.
  The suite pins the module's import surface (a cheap standing check that
  fails if a write-capable module sneaks in).

## Staging (proposed)

**WP-B1 — Agent principal + clearance model + gated planning loop (backend
only).** Migration: `agents` (id, name, description, clearance_id FK,
model_tag nullable, bounds jsonb, created_by, enabled, timestamps),
`agent_runs` (id, agent_id, invoked_by, effective_clearance_id, question,
plan jsonb, status [running|completed|partial|failed], counts, error,
started/finished), `agent_run_briefs` stub (row per run, filled in B2);
slug activation (enforcement code; slugs exist since 0001). Endpoints:
agent CRUD behind `agent.create` (ceiling ≤ creator enforced + audited),
POST run + GET run status behind `agent.run` (min() resolution, plan +
gather steps, audited; brief synthesis stubbed to structured findings
JSON). Exit tests (new Part 17): ceiling-above-creator 403+audit; run
effective clearance = min() both directions with per-retrieval audit rows
carrying run id; bounds enforced (a plan exceeding caps is truncated +
recorded); 409 on concurrent run; read-only import-surface pin.
**Checkpoint 1 (Mub):** create agents as different-clearance users; run
both min() directions from the API; read the audit trail end-to-end.

**WP-B2 — Synthesis + the cited brief.** The synthesis generation step,
mechanical grounding check, gaps section, brief HTML rendering
(classification banner, chips + freshness badges via the shared function,
source list), brief classification = max(cited sources), stored on the run;
clearance-gated download route. Exit tests: brief classification derived
correctly (mixed-source run → highest wins); freshness badge present for
an expired cited source (the falcon fixture cited in a brief shows Red);
known-absent question → gaps section, no fabrication (D4 standing tests);
download refused below brief classification (no-oracle 404) + audited.
**Checkpoint 2 (Mub):** run a real research question; read the brief;
verify citations, badges, gaps honesty, and the download gate by hand.

**WP-B3 — UI + the adversarial clearance proof.** Agent Studio per the
wireframe `s-agent` screen: create/manage behind `agent.create` (ceiling
picker capped at own clearance — server re-enforces), run + live progress
(plan → per-sub-question status → done) + download behind `agent.run`;
picker/nav gated by slugs (convenience only, as always). The D3 adversarial
checks land as standing Part 17 additions; the full suite + eval gate green.
**Checkpoint 3 (Mub):** the both-directions adversarial proof by hand (the
end-2c-equivalent), plus the full UI click-through.

**Standing guardrails (all WPs):** every retrieval through the EXISTING
`classified_retrieve` (reuse, never reimplement); two-point clearance
enforcement server-side; slugs enforced; eval harness + all clearance/leak
checks green; every agent step audited; brief classification derived from
sources; read-only structural; suite green per WP; all storage additive;
no new containers; no new dependencies without asking.

## Explicitly deferred (future phases)

Action agents, external notifications, web retrieval, scheduled/shared
agents (the agent-ceiling model is BUILT for them but they are not),
checkpoints/approvals, MinIO report store migration, native PDF/DOCX
rendering, multi-agent workflows, Workflow Builder.

## WP-B3 detailed shape (LOCKED — confirmed by Mub 2026-07-21, all three
## decisions as proposed, two nuances recorded: (1) hiding is PER-SURFACE —
## agent.run without agent.create sees run/read/download but no
## create/manage controls, and vice versa; (2) the brief iframe must
## size-to-content or scroll cleanly — it must never CLIP the brief's chips
## or sources list, verified with the geometry-probe approach ON THE
## IN-APP IFRAME RENDER, not just the standalone HTML.)

Per `docs/Kuloko_WPB3_Agent_UI_Brief.md`. The UI is a window onto the gated
backend: every trust signal already exists server-side; WP-B3 surfaces them
and adds NO enforcement logic to the client.

**Wireframe relationship (decision to confirm).** The prototype's
`s-agents` / `s-agent-builder` screens show the ACTION-agent future —
templates, deploy, schedules, checkpoints, workflow builder — all D5
exclusions with dormant slugs. WP-B3 takes from the wireframe: the **Agent
Studio** name, the 🤖 sidebar identity, the card-based agent list visual
language, and the navy/gold k-* tokens. Everything else on those screens is
deliberately NOT built in Phase B.

**Placement & gating.** New route `/agents` ("Agent Studio"); sidebar item
shown when the user holds `agent.run` OR `agent.create` (the WP6 nav idiom
at `AppSidebar` — convenience only; the server enforces every call
regardless). A user with neither slug sees no agent UI at all — hidden, not
disabled, consistent with the Prompt Library pattern. Components live in
`ui/src/components/agents/` mirroring the prompts screens' structure; all
API calls through the `cp()` CSRF wrapper (the WP2a lesson — the raw-fetch
static pin already covers new clients).

**1. Manage (visible with `agent.create`).** Agent cards: name,
description, clearance ceiling via the shared `clearanceChipClass` chip,
enabled state, bounds, created-by via `formatIdentity()` (UB-1). Create /
edit form: name, description, **ceiling picker fed from
`/api/classifications` and capped at the caller's own clearance — levels
above are not offered** (server re-enforces regardless, proven in Part 17);
bounds inputs showing the locked defaults 6/8 and hard caps 10/12;
enable/disable toggle (PATCH). No delete anywhere — runs are records.

**2. Run (visible with `agent.run`).** Enabled-agent picker + question
box. On 202, poll `GET /api/agents/runs/{id}` (~5 s): progress line derives
from the run row — "planning…" (plan null) → "gathering N of M" (counts vs
plan length) → "synthesizing…" (counts complete, status still running) →
done. The coverage sentence (`bounds_note`) and any `bounds_hit` render
verbatim on completion (legible-bounds rule). A 409 renders "a run is
already in progress — one at a time per user", not a raw error. A
`findings_withheld` run status renders "your clearance no longer covers
this brief".

**3. Read/download.** The brief renders IN-APP as the server's own HTML,
verbatim, inside a sandboxed iframe (`srcdoc` from the authenticated
fetch) — faithful by construction: banner, [n] citations, classification
chips, freshness dots, and the amber unverified-comparison chip are the
SAME bytes the download serves; no re-rendering path exists to strip them.
Download button = the existing gated `GET /runs/{id}/brief` (both axes
enforced server-side; a 404 refusal renders gracefully). The iframe panel
gets a generous min-width; the existing `brief_chip_probe.js` already
geometry-checks this exact HTML — re-run it against a brief with long
source names as part of the WP.

**4. Run history (the ONE backend addition, additive).**
`GET /api/agents/runs` — the caller's OWN runs, metadata only (id, agent,
question, status, effective clearance, brief classification, has_brief,
timestamps; findings NEVER in the list shape), same owner predicate as the
single-run route. Nothing else in the backend changes.

**5. Audit visibility.** `agent.*` actions already land in the audit log
and the existing Audit screen lists all actions — WP-B3 verifies they
surface (filter check), builds nothing new. Deferred: an agent-scoped
audit filter view.

**Tests.** Vitest: nav gating (both slugs, neither), ceiling-picker
capping against `/me` clearance, progress-line state machine from run-row
fixtures, 409 and withheld states. Suite Part 19: UI build + the static
pins practical at suite level (agents client uses `cp()`; picker template
offers no above-clearance option), leave-as-found. Chip geometry: the
existing probe re-run (jsdom cannot see clipping). Eval + Parts 2-18 stay
green untouched.

**Hand checkpoint 3 (all-clicks, per the brief):** (a) a user with neither
slug sees no agent UI and direct URL access is refused server-side; (b)
admin: create (picker capped), run the NVPRS busiest-day + falcon
question, watch progress, read in-app — banner, citations, Red freshness
dot on the expired source, amber chip on the busiest-day conclusion —
download, confirm chips in print preview; (c) the min() rule re-proven
through the UI (lower-cleared user on a higher-ceiling agent → capped
brief, no over-clearance content); (d) `formatIdentity` everywhere an
identity shows.

## Resolution record

All four open questions confirmed as proposed by Mub 2026-07-19 (full text
and the two added requirements — legible bound-hits, clearance re-check on
every brief fetch — recorded in the Status header). The plan is LOCKED;
build proceeds WP-B1 → WP-B2 → WP-B3 with a hand checkpoint at the end of
each. The end-B1 checkpoint must prove BOTH enforcement points via the
audit trail: (a) a Protected-A creator refused (and audited) building a
Protected-B agent; (b) run-time effective clearance = min(agent ceiling,
invoker) in both directions, verified by the per-retrieval audit rows
showing which clearance the retrievals actually ran at.
