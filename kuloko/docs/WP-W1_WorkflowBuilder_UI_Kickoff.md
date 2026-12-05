# WP-W1 — Workflow Builder UI (definition authoring; no execution)

**Status:** PROPOSED — awaiting Mub lock on the decisions in §3.
**Phase:** Release-2 "Workflow Builder" (gap analysis Phase 2), **pulled forward as a front-end
spike** to run in parallel with Phase D planning. Not part of Phase D.
**Branch:** `phase1b-value` · local commits only. **On top of:** `90a0279` (compartments complete).
**Spec:** Screen 6 "WORKFLOW BUILDER" in `Kuloko_UI_Prototype_v2_1.html` (`#s-agent-builder`).

---

## 1. Why this exists (and where it stops)

The v2.1 wireframe fully specifies a visual workflow builder: a canvas of nodes wired together, a
palette of trigger/AI/control nodes, and Save/Deploy. This WP builds the **authoring** half of that —
the UI to compose and save a workflow *definition* — and deliberately **stops before execution.**

The reason is the same wall the compartments phase spent eight packages building. Every node that
would *run* (RAG Query, Classify, Route to User, Send Notification) is a live surface that must
inherit the full access model — clearance, compartments, no-oracle, the C4 agent intersection. That
execution-side security design does not exist yet. So W1 delivers a builder that authors and persists
definitions (validating the UX and producing the artifact a future engine consumes) and treats the
**execution engine as explicitly out of scope**. This is a UI/authoring spike, not a working
automation engine.

## 2. Objective

Build the Workflow Builder screen from the mockup as a real, usable front-end on `phase1b-value`:
place nodes on a canvas, connect them, configure each node, name the workflow, and **Save / load a
workflow definition** that round-trips faithfully. Match the existing app's design system (per the
`frontend-design` skill and the locked chip grammar), not the raw mockup styling. **Deploy is present
but stubbed** with a clear "execution not yet available" state.

## 3. Design decisions — TO LOCK before coding (recommendations below)

**W1-α — authoring only; no execution. RECOMMENDED (the scope line).** Save persists a workflow
definition (graph of nodes + edges + per-node config). **Deploy is a visible, disabled/stubbed
control** that states execution isn't available yet — never a silent no-op and never a fake success.
No node performs any real action; nothing runs, schedules, or fires. *(Rejected: building any part of
execution now — it requires the unbuilt security-inheritance model and risks a half-working automation
touching classified data.)*

**W1-β — new dedicated screen, sibling to Agent Studio. RECOMMENDED.** A standalone Workflow Builder
screen reached from a workflow library/list, matching the mockup's separate screen + "← Library" back
nav — not an extension of the WP-B3 Agent Studio research-agent UI. *(Confirm in §7 whether an Agent
Studio "workflows" list already exists to hang this off, or whether the library list is also new.)*

**W1-γ — security-aware definitions from day one. RECOMMENDED (the continuity point).** Even with no
execution, node configs that will eventually touch data (RAG Query, Classify, Route to User, Send
Notification) **capture classification/compartment context in the saved definition**, and any config
that references a compartment or data source reuses the **C2-β no-oracle picker discipline** (author
sees only what they may assign). This means the eventual execution engine *inherits* the security
model instead of retrofitting it — the definition is born security-aware. *(Rejected: a
security-blind definition that a later engine has to re-model.)*

## 4. What to build

- **Palette** (left), three groups exactly as the mockup: **Triggers** (Manual, Schedule, New
  Document, Webhook); **AI Actions** (RAG Query, Classify, Extract Fields, Generate Draft); **Control**
  (Human Checkpoint, Condition, Send Notification, Route to User).
- **Canvas:** drag a palette item to place a node; move nodes; draw/delete edges between nodes;
  select a node; delete a node. Condition nodes support branch edges (the mockup shows a dashed
  branch path). Keep interactions smooth at pixels.
- **Per-node config panel** (minimal but real, shaped to the mockup): e.g. RAG Query → prompt/library
  + guardrail threshold; Classify → category set; Human Checkpoint → assignee role; Condition → branch
  labels; Route to User → target; New Document → trigger criterion. Enough to make the definition
  meaningful, not exhaustive.
- **Header:** editable workflow name, a Draft status pill, **← Library**, **💾 Save**, **🚀 Deploy**
  (stubbed per W1-α).
- **Persistence:** a `workflows` table storing the definition (JSON graph) + name + status + owner +
  classification, plus a simple library/list screen to open/create. Authoring **server-gated** by an
  appropriate capability slug (see §7). *(If Mub prefers a pure front-end spike with no persistence,
  W1-α still holds; say so and Save becomes local-session only — but persistence is recommended so the
  definitions are real.)*
- Reuse the **frontend-design system** and locked chip grammar; the builder should look like the app,
  not the wireframe.

## 5. Out of scope

| Not this WP | What |
|---|---|
| Execution engine | Running, scheduling, or triggering workflows; any node performing a real action |
| Deploy | Deploy does nothing beyond the stubbed "not available yet" state |
| Execution-time security | There is no execution to enforce — but definitions are security-aware (W1-γ) |
| Backend node semantics | How a RAG Query / Classify node would actually run is a later design |

## 6. Acceptance criteria — `checkpoint_wp_w1.sh` (where scriptable) + hand UI

**Scripted / structural:**

1. **Round-trip:** author the mockup's "Compliance Review Agent" graph (New Document → RAG Query w/
   guardrail → Classify → Condition → Human Checkpoint → Route to User), **Save**, reload → the graph,
   node configs, and edges come back **faithfully**.
2. **Palette completeness:** all twelve node types present in the three groups; each places, connects,
   configures, and deletes.
3. **Deploy is honestly stubbed:** present, disabled/marked, with a clear "execution not yet available"
   message — no silent no-op, no fake success (W1-α).
4. **Security-aware definition (W1-γ):** a saved RAG Query / Route / Classify node carries its
   classification/compartment context; any compartment/data-source picker shows only what the author
   may assign (C2-β), leaking no name they aren't entitled to.
5. **Authoring gate:** if persisted, create/save is server-enforced by the capability slug (403
   without), not just UI hiding.
6. **Regression / additive-only:** no change to `classified_retrieve`, the query path, C1–C5.1, or any
   existing screen; full suite + UI typecheck green. This is additive UI.

**Hand UI (Cassie/Alba, rendered pixels):** the builder renders in the app's design language and is
usable — place/connect/configure/save reads cleanly; Deploy visibly signals "not yet"; a non-entitled
user sees no authoring surface.

## 7. Commit

```
WP-W1: Workflow Builder UI — visual definition authoring (no execution)

- canvas node-graph editor from the v2.1 mockup: triggers/AI/control palette,
  place + connect + configure + delete nodes, editable name + Draft status
- Save/load workflow definitions (JSON graph); Deploy stubbed (execution out of
  scope pending the execution-time security model)
- node configs capture classification/compartment context; compartment/data-source
  pickers reuse the C2-β no-oracle rule (definitions born security-aware)
- additive UI only; classified_retrieve, the query path, and C1–C5.1 untouched
```

**Stop after the checkpoint is green and committed. Report back.**

## 8. Assumptions to confirm before coding

1. **Canvas approach / library:** does the UI stack already include a graph/canvas lib, or add one
   (e.g. React Flow), or hand-build lightweight SVG like the mockup? Confirm what fits the repo.
2. **Agent Studio relationship (W1-β):** is there an existing Agent Studio "workflows" list this hangs
   off, or is the library/list also new here?
3. **Authoring capability slug:** which slug gates workflow authoring — reuse an existing one (an
   agents-/authoring-related slug) or admin-only for the spike? Keep consistent with the C3 slug
   pattern.
4. **Persist now vs front-end-only spike (W1-α tail):** confirm a `workflows` table is wanted now
   (recommended), or whether this stays session-local for the spike.
5. **Node config fidelity:** minimal-but-real (recommended) vs full per-node configuration — set the
   bar so CC doesn't over- or under-build the config panels.
6. **Design system:** confirm the builder follows the app's existing tokens/components (the
   `frontend-design` skill), not the wireframe's raw look.
