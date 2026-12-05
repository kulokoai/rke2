# Kuloko Phase 1 Workplan — The Road to POC Release 1 (for Claude Code)

**Date:** July 5, 2026
**Predecessor:** Phase 0 complete — authenticated control plane (FastAPI `kuloko-api` + Postgres + Redis + MinIO), local accounts + TOTP, groups/permissions/RBAC, append-only audit, single authenticated gateway in front of the pipeline, serve-mode cutover verified by reboot. Baseline: 15 healthy containers, `tests/acceptance_phase0.sh` green on `:443`.
**Mandate (from Mub, Mike, Paul):** Phase 0 works — press toward shipping. Do not relitigate prior architecture choices. Node-RED remains the pipeline engine; new capability lands natively in `kuloko-api` where it's cleanest, per the strangler pattern, without a rewrite crusade.
**Goal of Phase 1:** turn the governed RAG box into the two things that close the POC deals — a police agency that can put *classified* data on it safely (1a), and a small org that gets curated AI-generated reports and shareable outputs from its own data (1b). Completing 1b = **shippable POC Release 1**.

This document covers Phase 1a (work packages 1a-0 … 1a-4), Phase 1b (1b-0 … 1b-5), and a Phase 2 outline. Same operating rules as Phase 0 apply — CLAUDE.md is unchanged and authoritative; every WP ends with its exit tests appended to a cumulative suite, the Phase 0 baseline re-verified, and a WP-tagged commit on a new branch.

---

## Cross-cutting decisions to lock BEFORE 1a starts (human sign-off, not Claude Code defaults)

These are the "don't relitigate later" calls. Mub confirms each; they go into a short `docs/phase1-decisions.md` that Claude Code reads first.

1. **Clearance semantics: hierarchical.** A user cleared to Protected C sees C + B + A + Unclassified (C is most sensitive). This matches Canadian Protected A/B/C practice and the fan-out retrieval design. Compartments (need-to-know silos that *aren't* hierarchical) are explicitly deferred — the schema will allow them later, but 1a ships hierarchical only. *If a POC customer needs compartments, that's a scoped add-on, not a 1a expansion.*
2. **Clearance attaches to the user, granted via groups.** Reuse the Phase 0 group model: a group carries a clearance ceiling (via the `group_classifications` stub already in migration 0001); a user's effective clearance is the max across their groups. No new parallel identity concept.
3. **Segregation mechanism: one collection per level, not payload-tag filtering.** Physical separation so a routing bug fails safe (searches the wrong *set* of collections, never leaks across a forgotten filter). One Qdrant instance, multiple collections.
4. **Default classification on ingest: the most restrictive sane default** — new uploads default to the uploader's *own* clearance ceiling (not Unclassified), so nothing is ever accidentally under-classified. The uploader can lower it explicitly if permitted. *This is a safety-over-convenience call; confirm it's acceptable for the POC workflow.*
5. **Model catalog: admin-curated, VRAM-aware.** Ship 2–3 small models resident concurrently (general 8B, a reasoning-tuned variant, and — for 1b — a SQL/code-tuned model). No 70B on this hardware tier; the catalog UI states VRAM footprint. Confirm the specific model shortlist with Mike (procurement note: the existing Qwen deployment is a dev choice; police customers may require a different base model — the catalog makes that a config swap, not a rebuild).
6. **Re-ingestion of existing data.** The current `rag-docs` collection holds already-ingested Unclassified-equivalent content. Decision: leave it in place mapped to `Unclassified`, OR re-ingest into the new per-level collections. Recommend **leave-and-map** for the POC (no reprocessing cost); document that pre-Phase-1a data is treated as Unclassified.

---

# PHASE 1a — Classified Retrieval + Model Choice

**Branch:** `phase1a-classification`
**Exit criterion for the phase:** a Protected-A-cleared user demonstrably cannot retrieve Protected-B content (proven by hand and in the audit log); ingestion tags classification; a user can pick from a governed model catalog; two users can query concurrently on two different models with documented GPU limits.

### WP1a-0 — Decisions, schema fill, branch (½ session)
Read `docs/phase1-decisions.md`. Create branch. Migration 0002 (or next): fill the Phase 0 stub tables — `classifications` already seeded (Unclassified, Protected A/B/C with an explicit `rank` integer for hierarchy), `group_classifications` (group → clearance ceiling), and add `classification_id` to whatever tracks ingested documents/sources. Add `document_classification` mapping so retrieval and download both know a document's level. Extend `/api/auth/me` to return the user's effective clearance rank. **No behavior change yet** — schema + `/me` field only, so it's independently testable.
*Exit:* migration idempotent; `/me` returns clearance; existing queries unaffected.
*Difficulty:* **Low.**

### WP1a-1 — Per-level Qdrant collections + ingest classification (1–2 sessions)
Provision `rag-unclassified` / `rag-protected-a` / `rag-protected-b` / `rag-protected-c` collections (same vector params as `rag-docs`; map existing `rag-docs` → Unclassified per decision 6). Ingestion gains a **mandatory classification selection** (UI dropdown on the Data Ingestion screen, defaulting per decision 4, permission-gated so a user can't classify above their ceiling). The gateway's `/api/ingest/upload` records the chosen classification, and the ingest path (Node-RED write target, via patch script — backup first) routes the embedding into the matching collection. Audit the classification choice on every upload.
*Exit:* a file uploaded as Protected B lands in `rag-protected-b` and nowhere else (verified by direct collection inspection); the classification is in the audit row; a user cannot select a level above their clearance.
*Difficulty:* **Moderate** — the Node-RED write-path change is the fiddly bit (follow the WP5 proxy discipline; do not rewrite Mike's flow, patch the collection target).

### WP1a-2 — Clearance-gated query fan-out + cross-collection merge (2–3 sessions, the core)
The query gate resolves the user's clearance rank, computes the set of collections at-or-below it, fans the hybrid search across exactly that set, and **merges results across collections with RRF** (this cross-collection merge is new — Phase 0/Mike's RRF is within a single collection). Every result carries its source collection's classification for display. A query never touches a collection above the user's clearance — enforced server-side in `kuloko-api`, not in Node-RED or the UI. Audit every query with the clearance level and the collection set searched. **This is the natural first piece of pipeline logic to implement natively in the backend** (per the strangler pattern) rather than patching into Node-RED — building new, not rewriting old.
*Exit (the phase's headline test):* Protected-A user asks a question whose answer lives only in Protected-B content → gets "no results / not found," NOT the B content; the same query as a B-cleared user returns it. Both events in the audit log with clearance recorded. Verified by hand.
*Difficulty:* **Moderate-High** — the cross-collection RRF and the airtight server-side gating are where correctness matters most. Budget test time.

### WP1a-3 — Classification in retrieval UI + authenticated download gating (1 session)
Query results and citations show a classification badge (reuse the wireframe's visual language). The WP6 authenticated download route (`/api/documents/{…}`) gains a **clearance check**: a user can only download a document at-or-below their clearance, even with a direct link. Audit denied downloads.
*Exit:* a citation to Protected B is invisible/inaccessible to an A user; the download route refuses an over-clearance direct link with an audit row.
*Difficulty:* **Low-Moderate** (rides on 1a-2's clearance resolution).

### WP1a-4 — Model catalog + picker + concurrency testing (1–2 sessions)
Postgres `model_catalog` (stub already exists): tag, display name, VRAM footprint, allowed-roles, enabled flag. Admin CRUD screen (small; can reuse admin-screen patterns). Query UI model picker reads the catalog (the dropdown already exists — wire it to the catalog, role-filtered). Then the **empirical work**: on MUBAI, measure concurrent residency of the shortlisted models (`OLLAMA_MAX_LOADED_MODELS`), document the real "N users × M models on 24 GB" limits, and set catalog VRAM figures from measurement, not guesses. Interaction with the GPU mode-lock: confirm serve-mode multi-model residency coexists with the ingest/serve lock (don't break `mode.sh`).
*Exit:* admin adds/removes catalog models; a non-admin sees only role-permitted models; two users query on two different models concurrently; documented VRAM/concurrency table in `docs/gpu-concurrency.md`.
*Difficulty:* **Low-Moderate** for code; the concurrency testing is measurement, not engineering.

**Phase 1a total:** ~7–11 Claude Code sessions. Personal checkpoints: **end of WP1a-2** (the A-cannot-see-B test, by hand — this is the trust claim the whole product rests on) and **end of WP1a-4** (two-model concurrency, by hand).

---

# PHASE 1b — The Value Layer (completes shippable POC Release 1)

**Branch:** `phase1b-value`
**Exit criterion for the phase:** the small-police-agency demo end to end — import a PRIME RMS extract, run a curated monthly-crime report, share it to a supervisor account with classification respected; plus the Prompt Library/Builder live per wireframe.

### WP1b-0 — Branch, schema, decisions (½ session)
Branch. Migration for: `prompt_templates` (scope: system/org/personal, owner, category, body, variables, usage_count, visibility-by-role), `datasets` (imported structured data: name, source, schema-profile JSON, classification_id — datasets inherit the 1a classification model), `reports` (owner, title, classification_id, content/spec, created_at), and report-share tables (report → user/group grants). Reuse 1a's classification everywhere it touches data.
*Exit:* migration idempotent; tables present; no behavior change.
*Difficulty:* **Low.**

### WP1b-1 — Prompt Library + Builder (2 sessions)
Build the wireframe's two screens (`s-prompt-lib`, `s-prompt-builder` — both fully drawn, so build-to-mock). CRUD with system/org/personal scoping and role visibility (reuse Phase 0 permission slugs: `prompt.use`, `prompt.create.personal/org/system`, `prompt.test`). Variable substitution (`{variable}` pills) at query time; the builder's test-run panel calls the existing `/api/query`. Injection of a selected template into the query pipeline. Usage counters. **This is the most Claude-Code-friendly feature in Phase 1** — the wireframe is a complete spec.
*Exit:* create/scope/use a template; variables substitute; test-run returns a grounded answer; a curated "answer directly and cite" system prompt visibly tightens hedgy answers (fixes the Phase-0 incorporation-date hedge).
*Difficulty:* **Low-Moderate.**

### WP1b-2 — Structured-data import + schema profiling (1–2 sessions)
Accept a PRIME RMS extract (CSV first; SQL dump optional) via an authenticated upload, load into a per-dataset Postgres schema, and **profile it** (column names, types, sample values, row counts) stored as metadata. Classification tagging applies (a crime dataset is Protected data — inherits 1a). **Do NOT route rows through the embed/chunk pipeline** — this is a parallel path (per the reference architecture; aggregation needs computation, not retrieval).
*Exit:* import a sample crime CSV; schema profile stored; dataset classified; querying documents still works unchanged.
*Difficulty:* **Moderate.**

### WP1b-3 — NL→report generation, template-first (2–3 sessions, the quality-risk one)
The report path: question → LLM generates SQL against the profiled schema → execute under a **read-only DB role with statement timeout** → results → LLM narrative + chart spec → rendered report. **Mitigations are mandatory, not optional** (small local models are mediocre at SQL): route to the SQL-tuned model from the 1a catalog; prompt with the profiled schema + few-shot examples; **validate generated SQL (parse, SELECT-only whitelist) before execution**; show the SQL to the user for transparency. **The headline strategy: admin-curated, human-verified report templates** (via the Prompt Library) whose SQL is parameterized and vetted once — free-form NL→SQL ships as a clearly-labelled *beta*. Curated templates are what demo safely; free-form is the "look what else it can do" with a caveat.
*Exit:* a curated "monthly crime summary by district" template runs verified SQL and produces a narrative + chart; free-form NL→SQL works on simple questions and is labelled beta; no generated SQL can mutate data (proven — DELETE/UPDATE attempts blocked at the DB role).
*Difficulty:* **Moderate** plumbing / **High** for reliable open-ended NL→SQL — the template-first strategy converts most of that risk into curation.

### WP1b-4 — Report artifacts, sharing, PDF export (1–2 sessions)
Persist reports as artifacts (MinIO for rendered/PDF — finally uses the WP1 bucket); share-with-user/group respecting **both** permissions **and** classification (a Protected-B report cannot be shared to an A-only user — reuse 1a + the WP6 download-gating pattern); "Shared with me" view; PDF export. Email deliberately out of scope (sovereign appliance) — in-app share + PDF download covers the small-agency case.
*Exit:* generate a report, share to a supervisor account, verify an under-cleared account is blocked; PDF exports; artifact lands in MinIO.
*Difficulty:* **Moderate.**

### WP1b-5 — Release 1 acceptance, demo refresh, cutover (1 session)
Consolidate 1a+1b exit tests into `tests/acceptance_phase1.sh` (regression gate). Refresh `DEMO.md` into the **Release 1 sales walkthrough**: login → classified query (A-can't-see-B) → curated crime report → share respecting clearance → audit trail. Re-verify serve mode after reboot.
*Exit:* full acceptance green on `:443` after reboot; the police-agency demo runs end to end.
*Difficulty:* **Low-Moderate.**

**Phase 1b total:** ~7–11 sessions. Personal checkpoints: **end of WP1b-3** (the report quality — is the curated report good enough to show a police chief? this is a *judgment* call, not a pass/fail) and **end of WP1b-4** (share-respecting-classification, by hand).

---

## Phase 1 overall

| Sub-phase | Sessions | The claim it unlocks | Ends with |
|---|---|---|---|
| 1a | 7–11 | "Put your classified data on it — cleared staff see only what they're cleared for." | A-can't-see-B, proven |
| 1b | 7–11 | "Get curated AI reports from your own data and share them safely." | Police-agency demo, end to end |

Total ≈ **14–22 sessions**, ~3–5 weeks part-time. **Completing 1b = shippable POC Release 1.**

Sequencing rationale (unchanged from the gap analysis): 1a before 1b because classification is the trust precondition — a police agency won't load real Protected data until segregation is proven, and 1b's datasets and reports must *inherit* that model. The model catalog lands in 1a because 1b's report feature needs the SQL-tuned model in it.

---

# PHASE 2 — Release 2 (outline only; plan in detail after Release 1 ships)

**Theme:** internal agents and workflows that process data with a human in the loop. Anchor: the **customs-broker flow**.

- **Workflow engine** — purpose-built, lightweight, in `kuloko-api` (steps in Postgres, a worker loop, human-checkpoint states). Recommended over exposing Node-RED as a customer-facing multi-tenant substrate; Node-RED stays the internal ingest/query engine. *This is where the Node-RED question finally settles — by addition, not confrontation: customer-facing workflows are new native code; Mike's internal pipeline is untouched.*
- **Workflow Builder** — the wireframe's `s-agent-builder` screen: trigger → ingest → prompt-step → human checkpoint → output nodes, compiling to the native engine's step definitions.
- **Checkpoints inbox** — the wireframe's `s-checkpoints`: the human-review queue; falls out naturally as a workflow step-state.
- **Agent Studio** — the wireframe's `s-agents`: packaging vetted workflows as deployable internal agents.
- **Anchor deliverable — customs broker:** ingest bill of lading + invoice → extract line items → tariff-code lookup against an ingested tariff schedule → calculate charges → **human review/accept (Checkpoint)** → generate customer-ready output. Ends at **human-initiated send** (a person clicks Send from their own mail client with the generated artifact) unless a customer explicitly wants appliance-originated mail — an outbound-email policy decision for a "data never leaves the network" product.

Phase 2 exercises every Release 1 component (ingestion, classification, prompts, structured data, reports, sharing) plus the new engine — which is why it's Release 2, and why Release 1 must be solid first.

---

## How to run Phase 1 with Claude Code

Everything from Phase 0 carries: additive-only, patch-don't-edit Mike's flows (with backups), alongside-mode until each phase's cutover, per-WP commits on the phase branch, cumulative acceptance suite, and the **"does a 5-user appliance need this?"** test on every proposed addition. Two Phase-1-specific guardrails:

1. **Classification gating is a server-side claim, always.** Like Phase 0's RBAC — the UI badge/hide is convenience; the actual refusal (and its audit row) happens in `kuloko-api`. Every 1a exit test must prove the *server* refuses, not just that the UI hides. Verify the headline A-can't-see-B test from a real logged-in session, by hand.
2. **1b's NL→SQL is the first "is it good enough" risk, not an "is it wired" risk.** Hold the template-first line. When WP1b-3 returns, judge the *quality* of a curated report yourself — that's a checkpoint no smoke test can pass for you.

**Kickoff for the first session (WP1a-0):**
> Read CLAUDE.md and docs/phase1-decisions.md, then the Phase 1 workplan. Phase 0 is complete, committed, and verified on serve mode. Execute WP1a-0 on a new branch `phase1a-classification`: fill the Phase 0 stub tables (classifications with hierarchy rank, group_classifications as clearance ceiling, document classification mapping), extend /api/auth/me to return effective clearance rank — schema and /me only, no behavior change yet. Follow CLAUDE.md exactly. Finish by appending WP1a-0 tests to a new cumulative tests/acceptance_phase1.sh, re-verifying the Phase 0 baseline, and committing as "WP1a-0: classification schema + clearance in /me".
