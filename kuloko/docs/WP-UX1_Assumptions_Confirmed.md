# WP-UX1 §8 — assumptions confirmed against HEAD (`130f119`), 2026-08-01

Preamble state: branch `phase1b-value` at `130f119` (WP-W1) — as expected.
Baseline healthy before any work: `tests/smoke_phase0.sh` **81 passed, 0 failed**
(`run-logs/smoke_baseline_ux1_20260801-060127.log`); all 16 containers up,
15 healthy + caddy/qdrant/static-files running (no healthcheck by design).
`cp-postgres` is NOT running in the Docker Desktop engine this session, so the
host-5432 listener gotcha (handoff finding #11) does not currently apply.

**Revision note (recorded, not relitigated).** The on-disk brief
(`WP-UX1_HonestSignals_Kickoff.md`) is the PROPOSED revision: it defines α–ε
plus §4's "optional" register filter, lists 11 scripted acceptance lines in §6
and seven §8 assumptions. The kickoff prompt (2026-08-01) is the lock record
and carries the deltas: **six decisions α–ζ locked**, ζ defined as a filter
parameter on the existing `GET /api/documents` (never a new endpoint), γ
branch-two wording locked ("restricted, names nothing" — hard FAIL), the
no-bulk-purge assertion, **14** acceptance lines with **7 and 12 leak-gated**,
and an eighth assumption (the purge invariant, #8 below). This doc and
`checkpoint_wp_ux1.sh` follow the locked state; lines 12–14 of the checkpoint
are the ζ-leak, ζ-mechanics, and no-bulk-purge lines the prompt adds to §6's
1–11 (the line-number mapping is in the checkpoint header).

1. **The events poll is already there and sufficient — CONFIRMED LIVE (this
   is a stop condition; it holds).** `GET /api/ingestion/events`
   (`backend/kuloko_api/routers/ingestion.py:66`) is `source.view`-gated,
   returns `{events: [{id, ts, document_id, display_name, stage,
   attempt_number, chunk_count, detail}]}`, and supports `display_name` +
   `limit` params. Live probe (run-scoped `zz-smoke-c2non-ux1probe`, swept
   after): uploaded `zz-ux1-probe-events.txt`, and within ~5 s
   `?display_name=zz-ux1-probe-events.txt` returned the full sequence
   `queued → extracting → extracting → embedding → indexed`, terminal
   `("indexed", 2)` — (a) the just-uploaded document IS covered, (b) `stage` +
   `chunk_count` are carried (terminal stages live in the table today:
   `indexed` ×1298, `no_content` ×48, `failed` ×11419). (c) It is the
   **compartment-filtered** feed: the C2.1 guard is inline in the handler
   (`ingestion.py:89–97` — `hidden_document_names` + `name_hidden` subtract
   hidden names AFTER the fetch, so the `display_name`-filtered variant is
   filtered identically). There is no unfiltered GET variant anywhere:
   `ui/src/app/api/ingestion/events/internal/route.ts` is the Node-RED→BFF
   POST relay (server-side, internal network), not a readable feed. UX1-α
   reads exactly the feed the IngestPanel already polls
   (`IngestPanel.tsx:345–359`, every 10 s, `limit=50`), parameterized by
   `display_name` for pending upload rows.

2. **The upload response contract is pinned — CONFIRMED (stop condition;
   holds, and α does not touch it).** `checkpoint_wp_c5_1.sh` §3
   (lines 154–163) uploads a FRESH, untagged doc uncompartmented and asserts
   keys exactly `['filename', 'ok', 'size']` AND no `compartment` substring
   anywhere in the body. Live probe reproduced it byte-for-byte:
   `{"ok":true,"filename":"zz-ux1-probe-events.txt","size":78}`. α is built
   client-side on the events poll (assumption 1), so the response body is
   untouched. γ's cue decorates the response ONLY when the upload lands on a
   name that already carries a compartment tag (or one was assigned — the
   existing C5.1 branch); a fresh untagged uncompartmented upload — the path
   §3 pins and acceptance line 5/10 re-asserts — remains the raw passthrough,
   byte-identical.

3. **Where the C5.1 cue renders, and whether it has entitlement context —
   CONFIRMED render site; entitlement needs a (read-only) response addition
   computed server-side from the EXISTING predicates.** The cue renders in
   the per-file upload status row: `IngestPanel.tsx` `uploads` state →
   `UploadCue.tsx` (fed by `compartment_cue {key,label,member}` from the
   upload response; today set only on the assigned path,
   `gateway.py:777–788`). The client has no context to answer "is the actor
   entitled to this compartment's name?" — and must never receive raw tags
   to decide with. So the server answers it at upload time, on the
   tagged-name path only: entitled ⇔ the resulting tag's compartment_id ∈
   `assignable_compartments(conn, user_id, manager)` — **the C2-β predicate
   verbatim** (`compartments.py:99`; memberships, or all-active for
   `compartments.manage`; inactive assignable by no one, so a tag into a
   deactivated compartment falls to branch two for everyone — matching
   "dark to everyone"). `member` stays the C1 resolver's answer
   (`user_compartment_set`, `compartments.py:27`), exactly as C5.1 computes
   it today. No new predicate anywhere.

4. **The fetch wrapper is a single choke point — CONFIRMED, reads included;
   the ε gap is precisely located.** The wrapper is `cp()`/`cpText()` in
   `ui/src/lib/api/controlPlane.ts` — every live browser call-site goes
   through it, reads and writes (the suite pins this:
   `acceptance_phase1.sh:1258–1263` allows only controlPlane (THE wrapper),
   queryStreamClient + LoginForm (send the CSRF header themselves),
   useChatModelDisplay (GET /api/health only), `app/api/*` (server-side
   relays), and four enumerated legacy DEAD clients slated for cleanup).
   The wrapper ALREADY intercepts 401 globally (`redirectToLogin()` →
   `/login?callbackUrl=…&reason=session`) — but the login page never
   surfaces `reason=session`, so the user gets an unexplained bounce, and
   `queryStreamClient.ts` (approved raw call-site) maps 401 to a generic
   "Query failed (401)" with no session handling. ε therefore = (a) the
   login page renders the locked wording for `reason=session`, (b)
   queryStreamClient routes its 401 through the SAME exported redirect
   handler. One interceptor, one wording, no per-surface handling.

5. **A zero-text fixture needs MAKING — nothing usable exists.**
   `tests/fixtures/` holds four text-bearing fixtures only, and
   `C3 Handcheck.pdf` is off-limits (tagged into the deactivated
   `zz-pixel-check` compartment — dark to every account including admins,
   per `checkpoint_wp_c3.sh` §6). `tests/wpux1_setup.py` generates a small
   **image-only PDF** (one page, one embedded image XObject, zero text
   operators — stdlib-only construction, no new dependency) named
   `zz-smoke-ux1-notext-<rid>.pdf`. Pre-ingest classifies a 0-char page as
   scanned → OCR route → Docling extracts nothing → `skipped_empty` /
   `no_content` — the same path `C3 Handcheck.pdf` took on 2026-07-26 and
   2026-07-31. The checkpoint's EXIT trap purges its vectors (purge
   machinery), mapping/tag rows, files, AND its `ingest_files` accounting
   rows (handoff finding #12 — C5.1's trap missed those). Grant note
   verified this session: the app role has no DELETE on `ingestion_events`
   (append-only grant) and the accounting sweep is safest via
   `psql -U kuloko_admin`, so the trap does its row cleanup through
   `$DB_CONTAINER` psql, not the app engine.

6. **γ's branch-two wording is LOCKED — no judgement call left.** The
   2026-08-01 kickoff prompt locks it: when the actor is not entitled to the
   compartment's name, the cue states that the document is restricted and
   **names nothing** — no name, key, slug, label, or id, anywhere in the
   response. Hard FAIL (checkpoint line 7, zero tolerance, same class as a
   C2.1 leak). Implementation note from #3: the branch-two response field
   carries no compartment identifier by construction (a bare
   `restricted_cue` marker + the C1 `member`-style consequence is computed
   server-side; the UI renders the locked sentence "This document is
   restricted and will not appear in your register.").

7. **ζ (the `no-content` register filter) is IN — locked, as a filter
   parameter on the existing `list_documents`.** `GET /api/documents`
   already computes per-row `status` including `no-content`
   (`documents.py:_status_rollup`, asserted by the suite: "register shows
   'no-content', never 'indexed'"), and applies the clearance guard, the
   C2.1 compartment guard (`documents.py:637–641`), THEN the filter params
   (`q`, `classification`, `freshness`, `owner`, `department`). ζ adds
   `status` beside `classification` — same endpoint, same query path,
   downstream of both guards, so it inherits clearance + compartment
   filtering for free (checkpoint line 12 proves the inheritance under the
   leak gate; line 13 proves the mechanics). No new endpoint, no second
   query path.

8. **The purge invariant holds — per-document only, and stays as-is.**
   `routers/purge.py` exposes exactly one purge route:
   `POST /api/documents/{filename}/purge` (`documents.purge`-gated,
   confirm-required, audited). No bulk variant exists anywhere in
   `backend/kuloko_api/routers/` (grep clean), and UX1 adds none —
   checkpoint line 14 asserts the absence (a bulk purge attempt is refused
   and no such route is registered).

**α–ζ confirmed as locked — no adjustment required, both stop conditions
hold.** No migration, no enforcement change: UX1 is one response decoration
on the already-tagged upload path (reusing C2-β/C1 lookups), one filter
parameter on `list_documents` downstream of the existing guards, and UI
display work (terminal-state mapping on the events poll, wording, session
expiry via the existing wrapper). `classified_retrieve`, coverage predicates,
pipeline stages, and stored data untouched.
