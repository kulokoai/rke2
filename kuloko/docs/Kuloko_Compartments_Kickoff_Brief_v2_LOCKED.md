# Kuloko — Compartments Phase Kickoff Brief

**Version 2 · Status: LOCKED** — decisions D1–D8 confirmed by Mub 2026-07-22.
**Prepared by Claude (advisor) · 2026-07-22 · Branch when built: `phase1b-value` · Rigor: Phase-1a scale (touches the security core).**

> This is the authority for the Compartments phase. WP-C0..C5 build to the D1–D8 decisions below. Markdown copy of the ratified `.docx` for in-repo reference.

---

## 1. Decision confirmed

The next-phase market call went YES: Compartments, driven by a police narrative (law / accounting / customs follow the same pattern). Both ratified foundational phases are complete and hand-verified — Phase A (governance/freshness) and Phase B (read-only research agent) — and the internal demo ran green apart from backlogged UI polish. Compartments is the revenue-blocking, foundation-completing feature the architecture was built to accept.

**Compartment =** a need-to-know wall within a clearance level, scoped to a client/case/file. Non-hierarchical, orthogonal to clearance. Many of them, created continuously. In police terms it is applied to specific documents, not to a whole clearance level.

### The worked example that drives the checkpoints (Internal Affairs)

All sworn members are cleared to Protected B, which includes case files — so by clearance alone every sworn member can see any B case file. But a case file is opened on several members who are themselves under criminal investigation. Those documents must be readable only by the chosen investigators, even though every other sworn member holds the same Protected B clearance.

**Why this is the right test:** it isolates the exact thing clearance cannot do — need-to-know within a level — and it makes the no-oracle rule load-bearing: a non-investigator must not merely be denied the file, they must be unable to infer it exists, because the existence of the investigation is itself the secret.

## 2. The security model becomes three-axis

Today the system enforces two independent axes, both required. Compartments add a third:

| Axis | Question it answers | How it is enforced |
|---|---|---|
| Capability | What may you do? | Permission slug (e.g. `agent.run`, `documents.govern`) |
| Clearance | What level may you see? | Hierarchical rank; one Qdrant collection per level (hard physical segregation) |
| **Compartment (NEW)** | Which clients/cases are you in? | Non-hierarchical membership set; mandatory payload filter inside the single `classified_retrieve` predicate |

Access to any object now requires ALL THREE to dominate simultaneously: you hold the slug, your rank ≥ the object's rank, AND your compartment membership covers the object's compartment tag. Miss any one and you do not get the object — and, where clearance or compartment hides it, you cannot tell it exists.

## 3. Architecture correction: filter, not collections

The July 4 gap analysis said compartments "can be added later as additional collections." **That was correct for a small fixed set of code-word compartments; it is wrong for client-scoped compartments.** A busy service has thousands of files, created daily — a Qdrant collection per file would explode operationally and defeat cross-collection RRF. Keep each mechanism doing what it is good at:

- **Clearance stays collection-based** — `rag-unclassified` / `-a` / `-b` / `-c`. Hard physical segregation of levels is preserved and unchanged.
- **Compartment becomes an in-collection payload filter** — mandatory, membership-derived, applied inside `classified_retrieve`, crossed on top of the clearance fan-out. One gated retrieval path, never a second one.

**Honest trade-off — say this to customers:** the gap analysis argued collections beat payload filtering because a routing bug can only search the wrong collection, whereas a forgotten filter leaks. For compartments we deliberately accept the weaker mechanism because per-file scale forces it. Three things make it acceptable and must be built, not assumed: (1) default-deny on tag presence — a tagged document is invisible unless membership proves coverage; (2) a single centralized predicate — the filter lives once, inside `classified_retrieve`; (3) harness-as-leak-check — every compartment eval question doubles as a cross-compartment leak check with a zero-tolerance gate.

## 4. Locked decisions

Confirmed by Mub on 2026-07-22. The WPs in Section 5 build to these.

| # | Decision (LOCKED) | Rationale / note |
|---|---|---|
| **D1** | Compartment = client/case/file container; non-hierarchical; orthogonal to clearance; label relabelable per vertical (police: *File*). | Matches the "isolation by client" framing and the existing relabelable-label pattern. |
| **D2** | Enforce as a payload filter inside `classified_retrieve`, NOT as new collections. | Per-file scale rules out collection-per-compartment. Supersedes the July 4 note. |
| **D3** | Access rule: object's compartment must be covered by the user's membership. Untagged = visible to all at clearance. | Standard MAC compartment rule. Optional tagging keeps it additive and non-breaking for policies/procedures. |
| **D4** | No-oracle: compartment-hidden objects are absent from results and 404 on direct access. Compartment existence is itself need-to-know — you see only your compartments. | Extends the locked 403-vs-404 rule. In IA, the existence of the investigation is the secret. |
| **D5** | Membership granted via groups, mirroring clearance-via-groups. | One membership mechanism; less admin surface; consistent with locked foundations. |
| **D6** | Two new slugs: `compartments.manage` (create/relabel/deactivate + grant membership) and `documents.compartment` (assign/remove tags). Tagging editor separate from classification and governance editors. | "Different editors" principle already used for governance vs classification. |
| **D7** | Agent scoping: effective compartment set = intersection(agent ceiling, invoker). Creation ceiling must be a subset of the creator's membership. | Extends the locked min() guarantee: an agent can never reach a compartment neither creator nor invoker is in. |
| **D8** | **REVISED:** compartment selector is a first-class control on the upload flow from day one (not deferred). Default value = none (uncompartmented); compartmenting is the exception in policing. Editable after upload by `documents.compartment` holders. | Mub's call: build the selector now so the upload path never needs a retrofit. Default none keeps general uploads working. |

## 5. Staged Work Packages

Each WP is plan-doc → build → hand-checkpoint → one commit, in order. C1 and C4 are the security-critical packages; treat their checkpoints as gates, not formalities. "200 OK ≠ did the right thing" — verify by hand with real accounts, reading actual output.

- **WP-C0 — Data model & migrations (no behavior change).** `compartments`, `group_compartments`, `document_compartments` (name-keyed, one compartment/doc); seed `compartments.manage` + `documents.compartment`. Checkpoint: migration clean, slugs seeded, tables empty, suite + eval unchanged. *(See `WP-C0_Compartments_Kickoff.md` + `checkpoint_wp_c0.sh`.)*
- **WP-C1 — Enforcement core (the security package).** Compartment filter inside `classified_retrieve` (default-deny, coverage rule, over-fetch/refill), caller set as predicate input, Postgres-authority coverage check, no-oracle direct-fetch 404, eval-harness leak checks with zero-tolerance gate. Checkpoint: the IA bar. *(See `WP-C1_Compartments_Kickoff.md` + `checkpoint_wp_c1.sh`.)*
- **WP-C2 — Ingest & tagging path.** Upload compartment selector (default none, D8); governance-style tag/untag editor; write path; no-oracle picker.
- **WP-C3 — Admin / compartment management UI.** Compartment CRUD + relabel + deactivate behind `compartments.manage`; grant/revoke membership via groups; audited (order by `id DESC`).
- **WP-C4 — Agent compartment-scoping (second security package).** Creation ceiling ⊆ creator; run-time effective set = intersection(agent, invoker); audit the cap.
- **WP-C5 — UI surfacing & polish.** Compartment chips (border+glyph+text, print-safe, geometry-probed); register/governance views; brief/download gating; fold in backlogged Agent Studio polish.

**The locked adversarial checkpoint (WP-C1 bar):** two same-level users, different compartments, mutually invisible.

## 6. Locked-FUTURE requirement: Compartment Linking

**Not built in this phase.** Locked as a future requirement (the way compartments themselves were locked-future) so the current schema is built link-ready and it drops in without a retrofit — because compartments are first-class objects (WP-C0), a future `compartment_links` table simply references them. Zero extra build now.

**The need (Mub's example):** investigators working two separate, walled files uncover an association between the two subjects. The files get linked, and a designated top-of-hierarchy role — in policing the Chief Constable or a DCC — can see the combined big picture that no individual investigator could assemble alone.

**Confirmed scope (Mub): option (b)** — the link grants full read of the linked files (the master overview), not merely the fact that an association exists.

**Principles locked now, for when it is built:**

1. A link is its own privileged, audited, classified object — never a blanket compartment-membership grant. Every use of a link to cross a wall is the single most audit-worthy event in the system.
2. Least privilege: the link grants read on the specific linked files only, not everything else tagged into those compartments.
3. The existence of a link is itself need-to-know under the no-oracle rule, gated by its own slug (a link-view capability distinct from a link-author capability).
4. Master overview is link-scoped, not global god-mode: even the Chief/DCC sees across walls only through explicit, individually-audited links — never an unconditional read of every compartment.

**Open design note — sealed compartments (raised by the advisor):** the subject of an internal investigation can be senior. If the master-overview role has unconditional reach, the one role most able to compromise the wall is exactly the one it cannot stop — and the flagship IA use case breaks the moment the subject is the Chief or a DCC. The model must therefore support a *sealed* compartment that excludes even the master-overview role. Decide the sealing mechanism when this feature is scoped; note it now so WP-C0's schema does not preclude it (do not add a `sealed` column now — a later clean `ALTER` adds it).

**Placeholder — WP-CL (future):** `compartment_links` table; link-author and link-view slugs; master-overview surface; sealed-compartment override; saturated audit. Build when a real need shapes the details.

## 7. What this deliberately does NOT change

- The clearance ladder and its collection-per-level segregation — untouched; compartments ride on top.
- The single enforcement point / one gated retrieval predicate — extended, never bypassed.
- The read-only agent line — compartments tighten it (intersection), never loosen it; write-capable agents stay out of scope.
- The R5 aggregation boundary — compartments govern who sees what, not computation across documents. The busiest-day finding still stands.

## 8. Next action

Decisions are locked. Sequence: hand Claude Code WP-C0 with its checkpoint; run the Paul demo around this phase boundary so he co-owns the direction; then proceed WP-C1 → WP-C5, gating hard on the C1 and C4 hand-checkpoints.
