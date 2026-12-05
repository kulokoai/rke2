# WP-W1 §8 — assumptions confirmed against HEAD (90a0279), 2026-07-29

(Lock status: Mub's kickoff message locks W1-α/β/γ as written. The
`frontend-design` skill referenced by the brief is NOT installed in this
session's environment; its intent — build in the app's own design system —
is satisfied by working directly from `ui/src/styles/kuloko-theme.css`
(the ported wireframe tokens ARE the design system) and the migrated
screens' idioms. See #6.)

1. **Canvas approach — hand-built SVG + positioned divs; NO new
   dependency.** The UI stack has no graph/canvas library (deps: Next,
   React, Radix primitives, Tailwind, recharts). Adding React Flow fails
   the prime directive twice: a new dependency needs Mub sign-off, and a
   5-user appliance authoring ~10-node graphs does not need a pan/zoom
   virtualised graph engine. The wireframe itself renders the canvas as
   absolutely-positioned node divs over one SVG edge layer
   (`docs/Kuloko_UI_Prototype_v2_1.html` screen 6) — W1 implements exactly
   that grammar with pointer-event drag, click-to-connect handles, and
   quadratic-bezier edges, so the build matches both the repo and the spec.

2. **Agent Studio relationship (W1-β) — no existing workflows list; the
   library is NEW.** `AgentStudioScreen.tsx` header comment explicitly
   excludes "templates/deploy/schedules/checkpoints/workflows" as locked
   D5 exclusions, and nothing else in `ui/src` mentions workflows. W1 adds
   a sibling screen (`/workflows` route + `WorkflowBuilderScreen`), with
   its own library list view and the mockup's "← Library" back nav inside
   the screen (list ↔ canvas), plus a sidebar entry beside Agent Studio.

3. **Authoring slug — `agent.create`, already seeded for exactly this.**
   `seeds.py:42` reads `("agent.create", "Build custom workflows in
   Workflow Builder", False)` — the slug was extracted from THIS wireframe
   screen (the drift-pin idiom). WP-B3 activated it for agent manage; the
   builder is the same authoring persona. No new slug, no C3-pattern
   drift; `POST /{id}/deploy` (the stub) sits behind the same gate.

4. **Persistence — yes, migration 0018 `workflows`.** Per the kickoff
   order ("Save/load definitions to the Postgres workflows table"):
   `id, name, status ('draft', CHECK'd), definition JSONB (nodes+edges),
   classification_id FK (stamped like agent briefs), created_by FK SET
   NULL, created_at/updated_at`, kuloko_api full DML — the 0015 pattern.
   **Spike scope call (no-oracle):** list/read/update are OWNER-SCOPED
   (`created_by = caller`, 404 otherwise — the agents-runs per-invoker
   idiom). A shared library needs a definition-visibility model
   (definitions embed compartment labels the viewer may not cover); that
   design belongs to the execution-phase WP, not the spike. Cross-author
   leak is structurally impossible this way.

5. **Node config fidelity — minimal-but-real, mapped to REAL primitives.**
   Configs per the mockup shapes, but where the mockup shows fake data
   sources ("Policy Library" checkboxes) W1 uses the appliance's actual
   data-scoping primitives: classification rung + compartment. Per node:
   Manual→description; Schedule→interval; New Document→trigger criterion;
   Webhook→hook name; RAG Query→prompt + guardrail threshold + top-k +
   classification + compartment; Classify→category set + classification;
   Extract Fields→field list; Generate Draft→instructions; Human
   Checkpoint→assignee + escalation hours; Condition→branch labels (drive
   dashed/labelled branch edges); Send Notification→target + classification
   + compartment; Route to User→target + classification + compartment.
   W1-γ nodes (RAG Query/Classify/Notify/Route) all carry
   classification/compartment context in the saved definition.

6. **Design system — kuloko-theme.css tokens, not the wireframe's raw
   look.** The builder composes existing vocabulary: `k-card`, `k-btn-*`
   (gold = primary action per the wireframe header), `k-chip-amber` for
   the Draft pill, `k-chip-navy` reserved for compartment labels (locked
   C5-β grammar via `CompartmentChip`), `k-input/k-select`, Rajdhani
   headings/DM Sans body, the `--navy/--gold/--blue/--mid` palette for
   node type accents and edge strokes. New CSS lives in kuloko-theme.css
   under a `k-wf-` prefix (the established namespacing).

**W1-γ enforcement is server-side, not just picker-side:** on save, every
compartment referenced anywhere in the definition is validated against
`assignable_compartments` (the C2-β set — members' compartments, or all
active for `compartments.manage`); an unassignable reference is refused
with the upload path's no-oracle 404 ("compartment not found"). Node/
workflow classification codes are validated against the ladder and capped
at the author's effective clearance (the upload selector idiom). The
compartment picker feed is the EXISTING `GET /api/compartments` — no new
oracle surface. Deploy is honestly stubbed at BOTH layers: UI button
disabled with "execution not yet available", and `POST
/api/workflows/{id}/deploy` returns 501 with the same message, changes no
state, and audits the refused attempt.
