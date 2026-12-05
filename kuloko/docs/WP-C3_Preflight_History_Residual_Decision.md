# WP-C3 §0 pre-flight — conversation-history residual: finding + decision

**Date:** 2026-07-25 · **Branch:** `phase1b-value` @ `c601880` (WP-C2.1) · **Status:** RESOLVED — per-user / audit-legitimate; **no WP-C2.2 required**; C3 proceeds.

This settles the WP-C2.1 wrap-up sentence cut off by the editor freeze
(*"Conversation history: a document … ultimately queried … it leaves its
[name/trace]…"*), re-derived from the code at HEAD, per the three §0 questions.

## 1. Does a queried compartmented doc's name persist anywhere?

**Yes — in exactly two places, both owned by the querying account:**

- **Conversation history.** The UI persists each assistant turn to
  `POST /api/conversations/{id}/messages` including `metadata` (the
  `sources` citation array — document names — plus images/model), so the
  sources pill survives a page refresh (`ui/src/lib/types/conversation.ts`).
  The answer text itself may also quote the name. Stored in control-plane
  `conversation_messages` (`routers/conversations.py`).
- **Agent run history.** `agent_runs` / `agent_run_briefs` persist findings
  and the brief's numbered source registry, which carries source names
  (`brief.py: build_source_registry`).

**Where it does NOT persist:**

- **Audit log:** `query.run` rows carry a sha256 question-hash (never text),
  compartment **ids** only, and result *counts* — no source names
  (`routers/gateway.py` audit_extra). By design since WP-C1: "the log must
  not become a labels oracle."
- **No "recent documents / recently queried" surface exists.** The only
  register/list/count/picker/search/events surfaces are the ones C2.1
  consolidated and compartment-filters live (`routers/documents.py
  list_documents`, `/api/ingestion/events`).

## 2. Per-user or cross-user?

**Strictly per-user.**

- Every `/api/conversations` route scopes by the session's `user_id`
  (`WHERE c.user_id = :uid`; non-owned ids 404). No admin/cross-user reader
  endpoint exists.
- Agent runs: `list_runs` is `WHERE r.invoked_by = :caller`; `get_run` and
  brief download are owner-scoped with the 404 no-oracle idiom, plus a
  per-fetch clearance re-check.
- ⚠ **Recorded caveat:** the seeded slug `query.history.admin` ("View any
  user's conversation history", `seeds.py:27`) is offered in the Groups
  admin UI but is **implemented by no endpoint** — there is no live path.
  Whenever it IS wired (future WP), that surface will expose other users'
  citation names to its holders: it must be built as a privileged,
  per-access-audited admin surface (lawful-audit idiom, like audit.view),
  and its interaction with compartments decided then — not silently.

## 3. Does revocation open an enumeration path?

**No.** After revocation:

- The revoked user's **own** history still shows the doc's name/citation —
  a frozen record of what that account **legitimately accessed while a
  member**. That is the paper-notebook fact: access already happened; the
  register guard was never designed to un-ring that bell.
- They gain nothing **new**: retrieval, register/list/counts, picker,
  search, events (C2.1 guard) and **download** all re-check membership
  live per request — `download()` resolves `user_compartment_set` on every
  call and 404s (no-oracle) on non-coverage, so a `documentId` kept from
  an old conversation cannot fetch content post-revocation.
- **No other account** can reach that history: the surfaces in §2 are
  owner-scoped, so there is no cross-user enumeration path, before or
  after revocation.

## Decision (per the §0 decision rule)

Persistence is **strictly per-user history of legitimate at-the-time
access** → **audit-legitimate**. This is NOT a C2.1-class cross-user
no-oracle leak; **WP-C2.2 is not opened.** WP-C3 proceeds.

Consciously accepted, not built (per §4): no retroactive scrub of
conversation/agent history on revocation. Rationale: scrubbing a user's own
record of legitimate access destroys audit lineage and defends against
nothing (the user already read the content); the live-coverage re-checks
above are the real control. Revisit only if a cross-user history surface
(`query.history.admin`) is ever implemented.
