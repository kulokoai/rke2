# WP-AC5 — Assumptions confirmed (restricted cases core)

**Status:** step 2 of the CLAUDE.md §6 rhythm. **No code written.** Read against
`temilson/access-control` @ `5679eda` (2026-11-04).
**Brief:** `docs/WP-AC5_RestrictedCases_Kickoff.md` (DRAFT).
**Scope source:** `WP-AC0_AccessControl_Design.md` §3.1–§3.6, §4 rows 2, 5, 10, 11, 13, 17, 20, 21,
22, 24, 25, 31, 32, §5 (a)–(h), §7, §9, §14 row AC5; decisions Q-1, Q-5, Q-7, Q-9, Q-10, Q-11,
Q-12, Q-14–Q-18, Q-20, Q-23 (all locked by Tery, ratified by Mub 2026-11-03).

**Verdict: no STOP condition.** AC5 is mostly new tables and one predicate extension. The
assumptions it leans on hold; two need a decision (A-6, A-9).

## The assumptions

| # | Assumption AC5 depends on | Verdict | Evidence |
|---|---|---|---|
| A-1 | **The hidden set is computed in one place**, so adding "restricted cases you are not a member of" is one change | **CONFIRMED** | Since AC1/AC4, every list, count, the events feed, date filters, faces and the Qdrant pushdown use `compartments.hidden_document_names`; per-document gates use `document_tags` + `covered()`. AC0 §3.6 moves both into `access.py` with `case_documents` added (the SQL in AC0 §3.4) |
| A-2 | **A case document can be written before the pipeline sees it** (default deny) | **CONFIRMED** | Labels and level already ride the upload transaction (`gateway.ingest_document`); `case_documents` joins the same transaction for "Restrict to…" |
| A-3 | **Identities make copy-in possible** (Q-7) | **CONFIRMED** | AC2 gives every upload its own identity (`document_identity.mint_unused`); a copy is a new identity with the source identity and sha256 recorded, the bytes re-sent through the upload handler |
| A-4 | **The audit log can carry a case scope additively** | **CONFIRMED** | `audit_log` is INSERT/SELECT for the app role (`0001:181`); a nullable `scope_case_ids uuid[]` column is additive; the reader's one filter is `audit_log._where` (`routers/audit_log.py:41`), so absence for non-members is one predicate shared by list and export |
| A-5 | **Notices can ride the existing bell** (Q-20) | **CONFIRMED** | The bell's store is `ui/src/lib/notifications/store.ts` (web and desktop share it). A `notices` table + `GET /api/notices` adds a server source; the bell's no-oracle rules stay |
| A-6 | **AC5 can include the custodian safeguards** (Q-5) | **CONFIRMED, partly outside the WP's natural edge** | Safeguard 3 (no restricted case without a custodian) and 2 (dashboard badge — `routers/dashboard.py` already serves badges) fit AC5. Safeguard 1 ("setup asks") touches the bootstrap CLI (`bootstrap.py`) and `auto/DEPLOY.md`, and AC5F's first run asks the same question. Decision 3 |
| A-7 | **Agents need nothing but `C = ∅`** (Q-14) | **CONFIRMED** | Agent runs pass their own set to `classified_retrieve`; with cases, an agent's hidden set includes every restricted case document (no agent is ever a member) |
| A-8 | **Legal holds can be gated for case documents** (Q-16) | **CONFIRMED** | Per-document hold routes are `routers/legal_holds.py` (`current_hold`, apply/release). They gain the case gate: non-member and non-custodian → treated as nonexistent |
| A-9 | **Conversation history re-check (Q-11, G-11) fits AC5** | **Needs a decision** | Stored answers keep client-supplied sources (`routers/conversations.py:148-165` returns stored `metadata`). Re-checking citations at read time is AC0 §4 row 24; it matters most once case documents exist, but it is a separate surface. Decision 2 |
| A-10 | **The brief re-check on labels (AC4 O-1) fits AC5** | **CONFIRMED** | Brief reads check levels only (`routers/agents.py`); adding the label/case hidden-set check to `get_run`/`download_brief` uses the same predicate |

## What this means for the brief

- **No STOP.** Every AC0 decision AC5 needs is locked.
- **Decisions for Tery:** the split (decision 1), whether the history re-check rides along
  (decision 2), where "setup asks for a custodian" lands (decision 3).
