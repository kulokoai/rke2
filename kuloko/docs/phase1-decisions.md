# Kuloko Phase 1 — Locked Decisions (authoritative brief for Claude Code)

**Date:** July 5, 2026
**Status:** Reviewed and agreed by Mub, Mike, Paul. These decisions are FROZEN for Phase 1. They are changed only by an explicit team decision + re-planning — never silently inside a work package (see Decision 6). Read this file in full before executing any Phase 1 work package; it is authoritative over the workplan where they differ.

---

## Decision 1 — Clearance semantics: hierarchical, with configurable labels

A fixed-depth **sensitivity ladder** (default 4 rungs). Access is rank-based: a user cleared to rank N can see all data at rank ≤ N.

- The ladder **depth is fixed per install** (default 4). Not a runtime free-for-all — variable rung count would balloon collection provisioning and fan-out logic for no POC benefit. If a customer needs 5 levels, that is an install-time config value, not a runtime feature.
- The **labels per rung are admin-configurable**: `rank` is immutable (the ladder position); `display_label` and `description` are editable. Seeded with **Protected A / B / C** (+ Unclassified) as defaults for public-sector installs, but relabelable for private sector (e.g. Public / Internal / Confidential / Restricted, or Level 1–4). The hierarchy is the product; the labels are configuration.
- Retrieval and gating key off `rank`; the UI displays `display_label`.
- **Compartmented / non-hierarchical need-to-know siloing is deferred** to a scoped later add-on. The schema should leave room for it but 1a ships hierarchical only.
- **ADDENDUM 2026-07-12 (Mub, at Phase 2 planning) — compartments upgraded from "deferred" to a LOCKED foundational future requirement.** The model must eventually support lateral need-to-know partitions within a level (Classification = e.g. Client Data, compartment = a specific client; law-firm matters; customs importers), orthogonal to rank: same-level users in different compartments are mutually invisible. Required for non-police verticals (law, accounting, customs). Compartments get their OWN deliberate, Phase-1a-scale phase and plan later — NOT built in Phase 2 and the full model is NOT designed yet. Standing obligation from now on: every new access-model surface (starting with Phase 2 prompts) is built **compartment-aware** — access decisions flow through a single predicate per resource type so "level AND compartment" is a future feature-add, never a retrofit. See docs/phase2-prompts-plan.md P1. Extended 2026-07-12 with two design-aware constraints (still deferred build):
  1. **Compartment membership via groups.** When compartments are built, membership is granted through the existing group mechanism — a user's compartments derive from their groups exactly as clearance rank already does (Decision 2's model, same machinery, same cache invalidation). Per-user grants may be a later refinement; group-based is the primary model. Nothing built from now on may assume group-derived access is level-only: the group→access machinery must leave room for group→compartment on the same rails.
  2. **Uniform enforcement across all data-touching capabilities (standing architectural constraint).** Every capability that accesses data — query, prompts, agents (Phase 3), workflows (Phase 3), reports (R5/R6) — enforces the SAME access model (clearance level AND, eventually, compartment) through the SAME server-side access/retrieval layer. Access control is a property of the data-access layer, enforced in one place, never re-implemented per feature — this is what prevents a future capability (e.g. an agent) from becoming an access-bypass vector by handling gating "its own way." Concretely: prompts, agents, and workflows funnel all data access through the native gated-retrieval path (the kuloko-api strangler-pattern enforcement point), never around it. Any future capability whose design cannot funnel through that layer is a design error to be escalated, not worked around.
- **VERIFIED end-to-end 2026-07-12 — relabelable labels work as designed.** Live test: `display_label` of PROTECTED_B changed to "Privileged" (via the app role's UPDATE grant); the new label appeared immediately in `/api/classifications`, `/api/auth/me` clearance, register rows, and live query citations — rank/code/gating unchanged throughout — then reverted cleanly. A non-police customer can relabel the ladder (e.g. Public/Confidential/Privileged). KNOWN GAP: no admin endpoint or UI for relabeling yet — today it is an operator psql action (the suite proves the DB grant). Candidate micro-slice for an admin screen when prioritised.

## Decision 2 — Clearance attaches to the user, granted via groups

A user's **effective clearance = the maximum clearance ceiling across their group memberships** — mirroring the Phase 0 "effective permissions = union across groups" logic, and reusing that machinery (including cache invalidation).

- Clearance is granted and changed by editing **group membership** — the Active Directory model admins already know. Role changes move permissions and clearance together atomically.
- Uses the `group_classifications` stub table from Phase 0 migration 0001 (group → clearance ceiling).
- Per-individual clearance exceptions and AD/Entra group-sync are deferred; the model accommodates both later.

## Decision 3 — Default classification on ingest = uploader's clearance ceiling

New uploads **default to the uploader's own clearance level**.

- Fail-safe rationale: a forgotten classification means over-protection, never a leak. And since clearance derives from role (Decision 2), the default is usually also the *correct* level.
- An **easy override** is available where the user has permission to down-classify. Down-classifying is itself a permission-gated, audited action — introduce a slug (e.g. `classification.downgrade`); not everyone may reduce a document's classification.
- A user can **never classify above their own ceiling**.
- **Bulk uploads** apply the default to the whole batch, with an option to set a batch-level classification before ingesting — so the safe default does not impose per-file friction.

## Decision 4 — Model catalog is tier-bound; Starter tier = small models only

Kuloko is a **tiered product**.

- **Starter / Small-Team tier** (the current target): ~$10K CAD single box — Ryzen 9 9950X (16c/32t), 128 GB RAM, NVIDIA RTX 4000 Blackwell 24 GB, 1 TB OS NVMe + 4 TB vector-DB NVMe + 8 TB file SSD, mid-tower. Sold as HW + Kuloko software + support at a price point (~$2,500 CAD/month) **deliberately within an individual manager's signing authority** — this price ceiling is a first-class design constraint (it determines who can say yes without a procurement committee).
- Starter model catalog is **bounded by 24 GB VRAM (~22 GB usable after KV cache + the resident embedding model)**. Supported configs: **2–3 × 8B (Q4)**, or **2 × ~12–14B (Q4)**, or **1 × ~24B (Q4)**. The trade is concurrent-distinct-models (more simultaneous users on different models) vs. single-model quality. **No 70B-class models on this tier.**
- Larger models / higher concurrency = a future **Enterprise tier** (different hardware, buyer, price). Do NOT build concurrency features Starter hardware can't use.
- Catalog is **admin-curated and VRAM-aware**; each model carries a **provenance/license attribute**, so the same appliance can ship a sovereignty-conscious or best-quality model set per customer without a code change.
- **Specific Starter shortlist finalized with Mike at WP1a-4**, on this brief: 2–3 models in the 8B–14B range that (a) fit the concurrency story, (b) are strong at grounded RAG, (c) have licenses/provenance acceptable to a police buyer. Base VRAM figures on measurement, not estimates.
- **RESOLVED 2026-07-10 (WP1a-4 checkpoint passed by hand): the confirmed
  Starter-tier 8B is Mistral 7B Instruct v0.3**
  (`mistral:7b-instruct-v0.3-q4_K_M`, Apache-2.0, Mistral AI / France) —
  no longer provisional. Basis (docs/gpu-concurrency.md): measured 7.8 GB
  solo at num_ctx 4096; co-resident with Qwen 2.5 14B + the embedding
  model at 21.5 of 24.4 GiB, all 100% GPU, zero reload on switch, both
  models answering grounded questions simultaneously in the hand
  checkpoint; and the acceptance suite's every-enabled-model grounded
  sweep (Part 7) green with the per-model context budgets of 2026-07-08.
  The two-model pairing on the Starter box is Qwen 2.5 14B (general
  default) + Mistral 7B v0.3.

## Decision 5 — Leave-and-map existing data; add safe manual purge (new WP1a-5)

- Existing `rag-docs` stays in place and is **mapped to Unclassified** (pre-Phase-1a test data — the Counterpart set; nothing sensitive). Documented as Unclassified-equivalent. Real customer data is ingested fresh through the classified path from day one.
- **Add WP1a-5: admin document management + purge.** A classification-aware view of ingested documents (size, date, level, collection, chunk count) and a permission-gated (`documents.purge`), fully-audited manual delete that removes vectors from the correct Qdrant collection and metadata from Postgres. Design safely: two-step confirm; soft-delete-with-grace-period before hard removal (accidental-purge recovery); audit rows survive the deletion.
- **No automated/scheduled retention in Phase 1** — dangerous in records-retention environments; an Enterprise-tier feature to design with a customer's records officer.
- Storage note: the 4 TB vector NVMe holds years of small-team ingestion; purge is a hygiene / error-correction tool, not an urgent capacity mechanism.

### Decision 5 — retention clarification (police/regulated context)

Retention rules apply to the **authoritative source data in its system of record** (e.g. Provincial PRIME RMS), NOT to Kuloko's derived vectors/chunks, which are a working index over a *copy*.

- Purging ingested material from Kuloko therefore **does not destroy a record** — it clears a cache-like working set. So purge can be straightforward (still permission-gated + audited for operational traceability; grace-period soft-delete is accident-recovery convenience, not a retention safeguard).
- Conversely, **inference outputs** (reports, analyses) may themselves be records. These are preserved deliberately via Phase 1b's classified, durable **report artifacts (MinIO)** — giving retention-worthy outputs a proper home distinct from the disposable index.
- Onboarding/sales material should state clearly: **Kuloko is an analysis layer over authoritative data, not a system of record for source material; outputs to be retained must be saved to the report store or exported deliberately.**

## Decision 6 — Operating discipline + change-control model

- **All Phase 0 CLAUDE.md rules carry forward unchanged**, and the **two-personal-checkpoints-per-sub-phase** gates hold (1a: A-cannot-see-B, and two-model concurrency; 1b: report *quality*, and share-respecting-classification). "Press toward shipping" speeds the *cadence between* work packages — it does NOT waive hands-on verification of the security claims a customer's data safety depends on.
- The **"does a 5-user appliance need this?"** test applies to every addition, now sharpened by the Starter-vs-Enterprise line (Decision 4): anything only an Enterprise tier needs is out of scope for Starter.
- **Foundational commitments are frozen for the phase** (Compose not K3s; single authenticated backend as the enforcement point; hierarchical classification; groups-carry-clearance; per-level collections; tiered product model) — changed only by explicit team decision + re-planning, never silently in a work package.
- **Deferred migrations proceed by the strangler pattern.** Node-RED is NOT frozen-untouched and NOT relitigated as "was Mike wrong." New capability is built **natively in `kuloko-api` at natural moments** (starting with WP1a-2's cross-collection retrieval logic — new code, built in the right place, not a rewrite of Mike's flows), additively. Node-RED's role shrinks over time; whether it is eventually retired or simply kept is an outcome, not a goal.
- **Classification gating is a server-side claim, always** — like Phase 0 RBAC. UI badges/hiding are convenience; the actual refusal and its audit row happen in `kuloko-api`. Every 1a exit test proves the *server* refuses, not just that the UI hides.
- At each checkpoint, a learning may only: **(1) feed forward** into the next WP, **(2) trigger a scoped fix** within the current phase, or **(3) escalate to explicit foundational reconsideration** (which STOPS cadence for a deliberate team decision + re-plan). A learning must never silently cause a rewrite of settled foundation mid-WP.
- Maintain **`docs/open-architecture-questions.md`** — a running log where potentially-foundational learnings are *written down rather than acted on immediately*, and reviewed with the team at each sub-phase boundary (end of 1a, end of 1b) to decide: feed-forward, scoped-fix, or explicit-reconsideration.

---

**Open items:** token telemetry currently has no sink (the flow POSTs to rag-ui, which HMAC-verifies and returns 204 but persists nothing since WP7) — deferred to `docs/open-architecture-questions.md` OAQ-1; rebuilding it in kuloko-api (Postgres) is a Mike touchpoint.
