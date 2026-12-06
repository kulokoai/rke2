"""Seed data for migration 0001 — THE single source of truth for permission
slugs, system groups, and classification stubs.

PERMISSIONS is extracted from the wireframe spec
`docs/Kuloko_UI_Prototype_v2_1.html` (Groups & Permissions screen, permission
checklist rows ~lines 1939-1974). The wireframe is the spec: UI and DB must
never drift. admin_only=True corresponds to the greyed-out / disabled
checkboxes ("admin only" chip) — grantable only to the Administrators group
(enforced in WP4).

Three admin-screen slugs (users.manage / groups.manage / audit.view) gate the
wireframe's Users, Groups & Permissions, and Audit Log screens; the checklist
itself only enumerates user-facing capabilities. They are named in the Phase 0
workplan and are all admin_only.

If a slug is added here, it must exist in the wireframe (or the wireframe must
be updated first) — never invent slugs ad hoc elsewhere in the codebase.
"""

# (slug, description, admin_only)
PERMISSIONS: list[tuple[str, str, bool]] = [
    # ── Query & Session ──────────────────────────────────────────────────────
    ("query.run", "Submit queries against active data sources", False),
    ("query.history.view", "View own conversation history and saved sessions", False),
    ("query.history.export", "Export conversation as PDF or text", False),
    ("query.feedback", "Submit thumbs up/down feedback", False),
    ("query.history.admin", "View any user's conversation history", True),
    # ── Prompts ──────────────────────────────────────────────────────────────
    ("prompt.use", "Use System and Org-scoped prompts", False),
    ("prompt.create.personal", "Create personal-scoped prompts", False),
    ("prompt.create.org", "Create organisation-scoped prompts", False),
    ("prompt.create.system", "Create system-scoped prompts", True),
    ("prompt.test", "Run prompts via the test panel", False),
    # ── Data Sources & Ingestion ─────────────────────────────────────────────
    ("source.view", "See name, status, and count of authorised sources", False),
    ("source.upload", "Upload documents to authorised upload sources", False),
    ("source.upload.delete", "Remove uploaded documents", False),
    ("source.upload.reindex", "Trigger re-indexing of an upload source", False),
    # ── Agents ───────────────────────────────────────────────────────────────
    ("agent.run", "Trigger manual execution of permitted agents", False),
    ("agent.checkpoint.resolve", "Approve or reject checkpoints assigned to user", False),
    ("agent.create", "Build custom workflows in Workflow Builder", False),
    ("agent.deploy", "Deploy workflows and templates as live agents", False),
    # ── Administration (screen-gating slugs; workplan §WP2/WP4) ─────────────
    ("users.manage", "Create, edit, deactivate users; reset passwords and TOTP", True),
    # GRP-17: was "... and source assignment" — never built. Migration 0020
    # carries the change to upgraded boxes.
    ("groups.manage", "Manage groups, memberships, permissions, and clearance grants", True),
    ("audit.view", "View and filter the audit log", True),
    # ── Classification (WP1a-1; slug mandated by phase1-decisions.md D3,
    #    not the wireframe — the decisions brief is authoritative here) ──────
    ("classification.downgrade",
     "Classify an upload below own clearance ceiling (down-classification)", False),
    # ── Model catalog (WP1a-4; slug mandated by phase1-decisions.md D4 —
    #    admin-curated catalog; the wireframe has no models screen) ──────────
    ("models.manage",
     "Curate the model catalog: add, edit, enable/disable, group visibility", True),
    # ── Document purge (WP1a-5; slug mandated by phase1-decisions.md D5 —
    #    explicit human action, grantable to e.g. a records-officer group,
    #    every use and every refusal audited) ─────────────────────────────────
    ("documents.purge",
     "Purge a document and its derived vectors (audited, clearance-gated)", False),
    # ── Governance metadata (Phase A; slug mandated by
    #    docs/phaseA-freshness-plan.md D4 — governance stewardship, NOT
    #    reclassification; spec source is the ratified roadmap memo, wireframe
    #    governance panel to follow in WPA-2. Granted to Administrators plus
    #    every holder of documents.purge: records management and governance
    #    stewardship are the same role in practice) ─────────────────────────
    ("documents.govern",
     "Edit document governance metadata: owner, review dates, expiry, "
     "department, tags (audited, clearance-gated; never reclassification)",
     False),
    # ── Appliance policies (Phase A WPA-3; docs/phaseA-freshness-plan.md D3:
    #    a policy is a choice a customer makes VISIBLY — audited runtime
    #    flips, never env config, never a silent default) ──────────────────
    ("policies.manage",
     "Flip appliance-wide policies (e.g. exclude expired documents from "
     "retrieval); every change audited", True),
    # ── Compartments (WP-C0; slugs mandated by
    #    docs/Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md D6 — need-to-know
    #    walls within a clearance level. "Different editors" principle: the
    #    tagging editor is separate from the classification and governance
    #    editors. Seeded to Administrators only; grantable to e.g. a case-
    #    administration group later (documents.govern idiom) ────────────────
    ("compartments.manage",
     "Create, rename and deactivate labels (open or need-to-know); grant labels "
     "to roles (audited)", False),
    ("documents.compartment",
     "Assign or remove a document's labels (audited; separate from "
     "classification and governance editors)", False),
    # ── Evidentiary retention (WP-C6; slug mandated by
    #    docs/WP-C6_CompartmentLifecycle_Kickoff.md §3a — records-officer
    #    function, not investigator or compartment-manager. Grantable to a
    #    customer-created group, same idiom as documents.purge/govern; NOT
    #    admin_only, though Administrators holds it like every slug) ────────
    ("documents.legalhold",
     "Apply or release a legal/evidentiary hold on a document or agent "
     "brief; purge refuses a held artifact until released (audited)", False),
    # ── Structured DB connections (WP-S0; path both live+ingest locked
    #    2026-11-05 — admin registry for external Postgres; query.run lists
    #    and queries, structured.manage creates/tests/deactivates) ──────────
    ("structured.manage",
     "Manage external Postgres connections: create, edit, test, "
     "enable/disable, deactivate (audited; passwords never returned)", True),
    # ── Restricted cases (WP-AC5a). Listed here for install parity (the
    #    suite's seeds-vs-DB pin). Migration 0001 grants every slug in this
    #    list to Administrators on a fresh install, so migration 0034 REMOVES
    #    cases.custodian from Administrators: it is the one slug they must
    #    not hold (AC0 Q-5, separation of duties). See CUSTODIAN_SLUG.
    ("cases.create",
     "Create restricted cases of the types your role may create; the creator "
     "becomes the owner", False),
    ("cases.custodian",
     "See every restricted case's handle, owner, members and state; grants no "
     "reading of case documents (separation of duties)", False),
]

# The one slug Administrators deliberately does NOT hold (AC0 Q-5).
CUSTODIAN_SLUG = "cases.custodian"

# System groups (is_system=True — undeletable, per wireframe Groups screen).
# Administrators holds every slug ("All permissions"); All Users starts empty
# ("0 permissions") — access is opt-in via group membership.
SYSTEM_GROUPS: list[tuple[str, str]] = [
    # GRP-10: was "Every active account" — deactivation keeps memberships.
    ("All Users", "Every account, including deactivated ones. Baseline group; "
                  "holds no permissions by default."),
    ("Administrators", "Full control of the appliance. Holds every permission slug."),
]

# Phase 1a classification ladder (docs/phase1-decisions.md, Decision 1).
# Fixed-depth sensitivity ladder, default 4 rungs. `rank` is the immutable
# ladder position (higher = more sensitive; access is rank <= clearance);
# display_label/description are admin-editable defaults for public-sector
# installs — private-sector installs relabel, they never re-rank. Changing
# the DEPTH is an install-time seed/migration change, never a runtime action
# (the app role holds no INSERT/DELETE on classifications).
# (code, rank, display_label, description)
CLASSIFICATION_LADDER: list[tuple[str, int, str, str]] = [
    ("UNCLASSIFIED", 0, "Unclassified",
     "No formal classification. Releasable to all authenticated users."),
    ("PROTECTED_A", 1, "Protected A",
     "Low sensitivity: compromise could cause limited injury to an individual or organisation."),
    ("PROTECTED_B", 2, "Protected B",
     "Medium sensitivity: compromise could cause serious injury to an individual or organisation."),
    ("PROTECTED_C", 3, "Protected C",
     "High sensitivity: compromise could cause extremely grave injury to an individual or organisation."),
]

# Consumed by migration 0001 (code, name) — derived from the ladder so there
# is exactly one source of truth for the rung set.
CLASSIFICATIONS: list[tuple[str, str]] = [
    (code, label) for code, _rank, label, _desc in CLASSIFICATION_LADDER
]

# WP1a-1 per-level Qdrant collections (phase1-decisions.md D5, leave-and-map):
# collection_name is where NEW ingest at that level lands; legacy_collections
# are additional READ-side collections counted at that level — rag-docs holds
# the pre-Phase-1a Unclassified-equivalent content and is never re-ingested.
# code -> (collection_name, legacy_collections)
CLASSIFICATION_COLLECTIONS: dict[str, tuple[str, list[str]]] = {
    "UNCLASSIFIED": ("rag-unclassified", ["rag-docs"]),
    "PROTECTED_A": ("rag-protected-a", []),
    "PROTECTED_B": ("rag-protected-b", []),
    "PROTECTED_C": ("rag-protected-c", []),
}

# ── WP1a-4 model catalog (phase1-decisions.md D4) ────────────────────────────
# Starter-tier catalog seed. vram_mb is MEASURED on the appliance operating
# point (num_ctx below, OLLAMA_NUM_PARALLEL=6, RTX 4000 Blackwell 24 GB) via
# `ollama ps` — never estimated. num_ctx is the context the figure was
# measured at and the ceiling the appliance runs the model with: the same
# deepseek-coder weights balloon from 17 GB (ctx 4096) to 70 GB total with a
# 70% CPU spill at its 32k default — context length, not weights, dominates.
# Measurement log: docs/gpu-concurrency.md. Shortlist finalized with Mike at
# WP1a-4 (D4 brief: 8B–14B, grounded-RAG strong, police-buyer-acceptable
# provenance/license).
# (tag, name, purpose, vram_mb, num_ctx, provenance, license,
#  enabled, is_default). vram_mb may be None until measured on the box.
MODEL_CATALOG: list[tuple[str, str, str, int | None, int, str, str, bool, bool]] = [
    # single-node 12 GB appliance default: Google Gemma 4 12B QAT Q4_0 GGUF
    # (~6.98 GB weights) via Ollama's Hugging Face pull. num_ctx 32768 is the
    # configured window; vram_mb left unset until `ollama ps` is read on box.
    # Do not seed the assistant/MTP speculative-decoding add-on.
    ("hf.co/google/gemma-4-12B-it-qat-q4_0-gguf:Q4_0",
     "Gemma 4 12B IT QAT Q4_0", "chat",
     None, 32768, "Google", "Apache-2.0", True, True),
    ("qwen2.5:14b-instruct-q4_K_M", "Qwen 2.5 14B Instruct", "chat",
     13300, 4096, "Alibaba Cloud (PRC)", "Apache-2.0", False, False),
    # WP1a-4b pairing candidate on 24 GB: co-resides with a 14B at ctx 4096.
    # Enabled on larger cards; disabled by default on the 12 GB single box.
    ("mistral:7b-instruct-v0.3-q4_K_M", "Mistral 7B Instruct v0.3", "chat",
     7800, 4096, "Mistral AI (France)", "Apache-2.0", False, False),
    ("deepseek-coder-v2:16b-lite-instruct-q4_K_M",
     "DeepSeek Coder V2 Lite 16B", "code",
     17000, 4096, "DeepSeek (PRC)", "DeepSeek Model License", False, False),
    # Code chat: disabled on 12 GB (weights alone exceed the card with Gemma).
    ("qwen2.5-coder:14b-instruct-q5_K_M",
     "Qwen 2.5 Coder 14B", "code",
     None, 4096, "Alibaba Cloud (PRC)", "Apache-2.0", False, False),
    # Infrastructure model: required resident for ingest + retrieval, never
    # user-selectable (enabled=False keeps it out of the picker; it still
    # appears in the admin screen so the VRAM budget is honest).
    ("nomic-embed-text:137m-v1.5-fp16", "Nomic Embed Text v1.5", "embedding",
     330, 2048, "Nomic AI (US)", "Apache-2.0", False, False),
    # Retrieval re-ranker (Phase 1b): CPU ONNX cross-encoder sidecar —
    # vram_mb=0 is a measured truth, not a placeholder (runs in the reranker
    # container on CPU; ~1.1 GiB peak RAM, zero GPU residency, so it coexists with
    # the qwen+mistral+embed 21.5 GB serve pair by construction). num_ctx is
    # the cross-encoder's 512-token pair window. enabled IS the runtime
    # toggle: retrieval re-ranks only while this row is enabled, so a box
    # under memory pressure can switch it off in admin > Models (purpose
    # 'reranker' keeps it out of the chat picker regardless).
    ("Xenova/ms-marco-MiniLM-L-12-v2", "MS MARCO MiniLM L-12 Re-ranker",
     "reranker", 0, 512, "Microsoft Research / Xenova ONNX export (US)",
     "Apache-2.0", True, False),
]

MODELS_MANAGE_SLUG = "models.manage"
