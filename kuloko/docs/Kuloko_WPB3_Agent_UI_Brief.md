# Phase B — WP-B3: Research-Agent UI (final slice of Phase B)

WP-B1 (agent security model) and WP-B2 (brief generator + comparative
guardrail) are complete and hand-verified. WP-B3 is the last slice: the UI that
lets people create, run, and read research agents from the interface instead of
the API. Write a short plan section (or extend the Phase B plan doc, marked
PROPOSED) and STOP for confirmation before building.

## Core principle
The backend already produces every trust signal — clearance enforcement,
audit, brief classification, source freshness (Red/Amber/Green), grounded
citations, and the comparative "unverified" chip. **WP-B3 surfaces these; it
must not reimplement, weaken, or bypass any of them.** The UI is a window onto
the gated backend, nothing more. No enforcement logic moves into the client;
the server remains the single source of truth (re-check on every action, as
everywhere else).

## Permission-gated surfaces (the two slugs, enforced server-side; the UI
merely reflects them)
- **`agent.create`** — controls visibility/access of the create & manage-agent
  UI (create form, edit ceiling/bounds, enable/disable). A user without it
  never sees these controls, AND the server refuses the calls regardless of
  what the client shows (defense in depth — never trust the UI to gate).
- **`agent.run`** — controls the run + view-brief + download UI. A user without
  it can't invoke an agent or fetch a brief; server enforces independently.
- A user with neither sees no agent UI at all (or a disabled/empty state — your
  call on which is clearer).

## What to build (propose the exact shape)
**1. Agent management (behind `agent.create`):**
   - List existing agents (name, description, clearance ceiling, enabled state).
   - Create form: name, description, **clearance ceiling picker capped at the
     creator's own clearance** (the ceiling ≤ creator rule — the picker must not
     even OFFER levels above the creator; and the server still enforces it if
     the client is bypassed). Bounds (sub-questions / retrievals) with the
     locked defaults.
   - Enable/disable toggle. (No hard delete — runs are immutable records;
     disable removes from the run picker, consistent with the API.)
   - Owner display and any identity uses `formatIdentity()` (full name +
     username — the UB-1 rule; do not regress to surname-only).

**2. Run an agent (behind `agent.run`):**
   - Pick an agent, enter a research question, run.
   - **Progress feedback** — a run takes 1-15 min (planning → per-sub-question
     retrieval → synthesis). Show live/polled status (planning, gathering N of
     M, synthesizing) so the user isn't staring at a dead screen. Surface the
     bounds legibly ("used 4 of 5 sub-questions").
   - Enforce one-run-per-user (the backend returns 409; the UI should reflect
     "a run is already in progress" gracefully, not error cryptically).

**3. Read/download the brief — surface EVERY backend trust signal:**
   - Render the brief in-app (or open the generated HTML), showing:
     the **classification banner**, run metadata (agent, run-by via
     formatIdentity, effective clearance, model, coverage line), grounded
     **[n] citations**, the **sources list with per-source classification
     chips + freshness dots (Red/Amber/Green)**, and the **amber "unverified
     comparison" chip** on computed claims. These already exist in the brief
     HTML — the UI must display them faithfully, including in any in-app
     rendering (don't strip them by re-rendering through a different path).
   - Download gated on BOTH axes (already enforced server-side): `agent.run`
     capability AND clearance ≥ brief_classification. The UI reflects a refusal
     gracefully.

**4. Audit visibility (if in scope for this WP, else note as deferred):**
   - Agent creations, runs (with capped_by / effective clearance), and brief
     downloads already audit. Consider surfacing agent activity in the existing
     Audit Log view; at minimum don't hide it.

## Rendering discipline (learned the hard way this phase)
- Any chip/badge in the UI (classification, freshness, unverified-comparison)
  must be **text-label + shape/glyph, never colour-only**, must render in the
  in-app view AND any print/PDF path, and **must not clip** (the citation-chip
  CSS-clip bug: a long filename or narrow panel pushed chips out of view). If
  the brief is rendered in a constrained panel/drawer, verify chips stay visible
  with long source names — reuse or extend the geometry-probe approach
  (brief_chip_probe.js / the citation probe) for any new render surface.
- Use the frontend-design skill for the UI; match the existing navy/gold
  design system and k-* tokens. Don't introduce a new visual language.

## Guardrails (standing)
- Server-side enforcement is the source of truth; the UI never gates on its own.
  Both slugs and both clearance rules (creation ceiling ≤ creator; download
  clearance ≥ brief classification) enforced server-side; the UI reflects, never
  replaces.
- Read-only agent unchanged — the UI exposes create/run/read/download only; no
  action-taking, no corpus writes, no external calls (Phase B scope).
- The eval harness, all clearance/leak checks, WP-B1 security tests, and WP-B2
  guardrail tests stay green. Add UI-level tests where practical (vitest for
  component logic; note that chip-clipping needs the headless geometry probe,
  since jsdom can't see CSS clipping).
- Suite green; commit as WP-B3.

## Hand checkpoint (propose; likely all-clicks, finally)
The first fully click-through checkpoint of Phase B. Likely:
- As a user WITHOUT the slugs → no agent UI / no access (both axes).
- As admin (`agent.create`+`agent.run`) → create an agent, ceiling picker
  capped at own clearance; run the NVPRS busiest-day+falcon question; watch
  progress; read the brief in-app with banner, citations, freshness dots (Red on
  the expired source), and the amber unverified-comparison chip on the
  busiest-day conclusion; download it; confirm chips render in print.
- Re-prove (by UI this time) the clearance cap: a lower-cleared user running a
  higher-ceiling agent gets a brief capped to their level (no over-clearance
  content) — the WP-B1 min() rule, now visible in the UI.
- formatIdentity full-name+username everywhere an identity shows.

Write the proposed WP-B3 shape and stop for confirmation before building.
