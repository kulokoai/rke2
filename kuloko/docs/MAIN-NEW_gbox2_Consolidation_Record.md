# MAIN-NEW — consolidating kulokoai/gbox2 into Synciant-Systems-Inc/kuloko

**Date:** 2026-10-05 · **Branch:** `MAIN-NEW` (local, not pushed) · **Base:** `origin/main` @ `ceda3f0`
**Merged:** `gbox2/postg` @ `10ae5df` (Mike Rosen, 2026-10-05)

Synciant-Systems-Inc/kuloko is to be the only repo. This merge brings the gbox2 history into it so
gbox2 can be frozen and archived.

## 1. What gbox2 actually held

- **`gbox2/main` was already fully contained in `origin/main`** (it is an ancestor; merging it is a
  no-op). The two repos share history — gbox2 was not an independent codebase.
- All unique gbox2 work is on **`postg`**: `single` ⊂ `newif` ⊂ `postg`. `cxo_ui` and `newifbak`
  are already in Synciant branches. So merging `postg` merges everything.
- `postg` forked from `origin/main` at `6c83df6` (2026-07-02) and carries 129 commits
  (103 Mike Rosen, 26 PTKuloko). `origin/main` has 107 commits since that fork.

## 2. Why most of postg's code changes do NOT land in the tree

The two lines diverged architecturally after the fork. `origin/main` moved auth and data into
`kuloko-api` (Postgres control plane) and **removed next-auth + Prisma entirely** (`d552d34`, B4:
"47 browser-unreachable API routes" — Caddy sends every `/api/*` to kuloko-api). `postg` kept
building on that removed layer (Prisma/SQLite, plus a new Prisma "hot store" in Postgres) and on
the K3s deploy path.

Resolution rule applied: **anything that changes runtime behaviour, the security model, or agent
instructions keeps `origin/main`'s version.** Every postg commit is still an ancestor of the merge
commit, so nothing is lost — any file is recoverable with `git show 10ae5df:<path>`.

| Area | Kept | Why |
|---|---|---|
| `ui/` (whole tree) | main | postg's edits target the B4-deleted data layer (33 files main deleted were edited on postg). New UI routes are browser-unreachable by construction. `instrumentation.ts` imports the deleted `@/lib/prisma` (build break). `QueryModelSelector` reintroduces the hardcoded model list WP1a-4b replaced with the role-filtered catalog (gateway would 403). `documentsClient.ts` adds an irreversible hard delete (§6: soft-deactivate only). |
| `appliance/ragtiny.json` | main | 15 function nodes rewritten by both sides (incl. `build qdrant req`, `build prompt`, `finalize ingest`) — where classification tagging lives. Not mergeable blind without the stack. postg's flow work is preserved as its `scripts/patch-flows-*.cjs` (inert until run). |
| `compose/` | main | postg adds `postgres-hot-init` with default password `password` (§7.8) for the removed Prisma hot store; also tunes `QDRANT_TOP_K` 30→60 and upload concurrency 4→2 (would move the eval gate). |
| `pre-ingest/server.py` | main | Fast-path thresholds coupled to postg's flow (`PDF_SPLIT_MIN_PAGES`), which did not land. |
| existing `scripts/patch-flows-*.cjs` | main | Modified on postg; they must keep producing the committed flow. |
| `AGENTS.md` | main | postg's addition says edit `ragtiny.json` directly, "no patches" — contradicts CLAUDE.md §7.4. |
| Event/telemetry internal routes | main | main relays to kuloko-api; postg writes SQLite. |

**Landed from postg (inert on the Compose path):** K3s deploy updates under `auto/`, `bin/` ops
scripts, 16 new `scripts/patch-flows-*.cjs` + `apply-flow-custom-conf.cjs` (only `auto/deploy.sh`
invokes these), `integrations/` lockfiles, notes (`INGESTION_FIX.md`, `diagnose_backpressure.md`,
`knowledge-repo/…`), `rag-local.crt` (public cert only), removal of `fibonacci_to_million.py`, and the
`.gitignore` entry for `.vscode/mcp.json`.

**Verified:** `ui backend compose pre-ingest appliance tests docs flows.json sparse-embed reranker`
are byte-identical to `origin/main` @ `ceda3f0` (`git diff ceda3f0 MAIN-NEW -- <those>` is empty
apart from this file). The §4 gates were **not run** — this machine does not host the stack. Run
them on MUBAI before pushing.

## 3. Security findings — act on these regardless of the merge

1. **`.vscode/mcp.json` with a live `GBOX_API_KEY` is in `origin/main`'s current tree**, and in
   history on both repos (`8a6d31d`, `f3c0823`; also on Synciant `fix/ingestion-callback-and-reindex`).
   This merge deletes the file from the tip, but **history still holds the key — rotate it.**
   History is not rewritten (§7.1).
2. `compose/deploy.sh` on postg writes `HOT_STORE_PASSWORD=password` into `.env`. Not merged; do not
   port as-is.

## 4. Port backlog — postg features that need real work to land on main's architecture

Each needs its own WP (brief → assumptions → build → checkpoint), not a merge:

- ~~**Advanced query filters**~~ — **landed via `ui-update` (`3a3696e`)**, merged into MAIN-NEW with
  `temilson/windows_client` (`18ec14a`): `backend/kuloko_api/query_filters.py` applies them after
  `classified_retrieve`, and its `patch-flows-advanced-filters.cjs` / contract doc superseded postg's.
  Still to do: run `patch-flows-advanced-filters.cjs` against the live flow and hand-check D4.
- **Ingest throughput / OCR-on-GPU** (`patch-flows-ingest-phase2/4/5`, `fastpath-multipage`,
  `mixed-pdf-ingest`, `split-threshold`, pre-ingest fast-path thresholds, in-flight semaphore).
  Re-target against main's flow; each node that touches point payloads must keep classification
  and compartment tagging. Retrieval eval must stay GREEN.
- **Query resilience** (`hybrid-dense-fallback`, `query-dense-retry`): dense-only fallback when
  sparse-embed is down.
- **Ingest reliability** (`callback-reliability` outbox, `callback-timeout`, `docling-failure-detail`,
  `chunkcount-and-ocr-floor`). main's relay acks 204 regardless; an outbox only helps if kuloko-api
  returns non-2xx on a failed write.
- **Duplicate-filename view, document detail attempts** — needs kuloko-api endpoints.
- **`ingestion_events` retention** — `auto/retention.sh` prunes the retired SQLite DB, so it is
  a no-op and `RETENTION_DAYS` has no effect; the Postgres `ingestion_events` table grows
  unbounded. Needs its own WP: `audit_log` is append-only for `kuloko_api` (INSERT/SELECT only),
  so any prune runs as `kuloko_admin`, and whether `audit_log` is pruned at all is a
  retention-policy call, not a script change.
- **Qdrant `doc_id` backfill** — `scripts/reconcile-qdrant-doc-ids.cjs` (removed) resolved
  `payload.source` → `doc_id` via the SQLite `Document` table. Legacy points predating the
  upsert-time stamping have no backfill path; re-ingest is the only fix today. Reimplement
  against the Postgres document tables if a corpus needs it.
- **Re-upload outcome report** — `scripts/report-reupload-outcomes.cjs` (removed) summarised
  which documents would skip vs retry on duplicate upload, via Prisma. Useful diagnostic; needs
  a kuloko-api endpoint or a psql query.
- **Ingestion-callback durability** — see the `callback-reliability` outbox item above. The rag-ui
  relay returns `204` even when the forward to kuloko-api fails, so events can be dropped under
  load. Indexing is unaffected; only the events feed loses rows.
- **Not to port:** Prisma hot store, hard delete, hardcoded model list, K3s as the product path.

## 5. Open decisions for Mub

- Freeze gbox2 now (Mike is still committing to `postg` as of 2026-10-05) and archive it once this
  lands — otherwise this merge goes stale immediately.
- Whether the K3s `auto/` path stays in the repo at all (CLAUDE.md §11 says remove from production
  images).
- Pushing `MAIN-NEW` is Mub's call (§3).
