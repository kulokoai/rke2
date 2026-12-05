# WP-AC1 §8 — assumptions confirmed, and what the build found (2026-11-03)

Branch `temilson/access-control` (worktree `C:\Projects\kuloko-access-control`), built on `604cb87`.
Brief: `WP-AC1_SearchPushdown_Kickoff.md`, **go-ahead from Tery 2026-11-03**.

**Verification status:**
- Everything below marked *read* or *local* was done on Tery's Windows workstation. It has no
  Docker engine, so no stack.
- **The stack-dependent items (§8.1 baseline, §8.2 T-9, §8.3 Qdrant limits, the checkpoint) are
  NOT run.** Tery decided (2026-11-03) to verify them in one MUBAI session at the end, using the run
  sheet in brief §9: the starting commit first, then this branch.

**One assumption failed (§8.7) and was handled as the brief provides.** One design detail was
refined (η, below). Nothing stopped the build.

---

## §8.1 Starting state — handoff refreshed; MUBAI baseline PENDING

- The handoff was refreshed to 2026-11-03 at `604cb87` (new §0).
- **Local baselines before any AC1 change** (logs in `docs/run-logs/wp-ac1/`, gitignored):

| Gate | Before AC1 | Log |
|---|---|---|
| backend unit tests (`D:\kuloko-spike\venv-api`) | **132 passed** | `backend-baseline.log` |
| `npx tsc --noEmit` (ui) | clean | `tsc-baseline.log` |
| `npx vitest run` (ui) | **836 passed, 1 failed**: the known `query-workspace.test.tsx` only | `vitest-baseline.log` |

- **The MUBAI suite and eval at the starting commit are not run.** The last MUBAI full run is still
  WP-UX6 (2026-08-27). Brief §9 holds the steps.

## §8.2 T-9 reproduces on today's code — NOT RUN (no stack)

- `tests/wpac1_starvation_probe.py` is written (commit `604cb87`). It has never been run, so its
  first MUBAI run is also its own first test.
- The decision rule changed after the go-ahead discussion. **A NOT REPRODUCED "before" result no
  longer stops AC1.** The pushdown is needed regardless:
  - AC3–AC5 depend on it;
  - it removes the rank leak and the faces score-cut issue (B-4).

  Only the brief's stated motivation would narrow.

## §8.3 Qdrant `v1.17.1` takes a large `must_not` + `match.any` — NOT MEASURED

The version is confirmed (`auto/11-qdrant.yaml:24`; `compose/docker-compose.yml:103`). `match.any`
inside `must_not` is documented (AC0 assumptions §4). The request-size headroom at 1k/5k/20k
hidden names is checkpoint line 10 (T-perf). It is **not** assumed.

## §8.4 How WP-V5 treated `appliance/ragtiny.json` — CONFIRMED, followed exactly

- `0c31fac` changed `appliance/ragtiny.json`, `scripts/patch-flows-video-wait-backoff.cjs` and
  `auto/deploy.sh` together.
- So the precedent is:
  - the idempotent patch script is **run against the repo's flow**, and the result is committed;
  - `deploy.sh` re-runs it on the rendered flow as a no-op safety.
- AC1 did the same.
- **The flow diff is one line**: the `build qdrant req` function body. A second run reports
  "already patched".
- The patch's own backup file was deleted after the diff was checked; git holds the original.
- `compose/deploy.sh` runs it too, beside `patch-flows-image-ingestion.cjs`.

## §8.5 Where the flow stamps chunks, and the parent rule — CONFIRMED

- **One node writes document points**: "build qdrant req" (`aaa004buildqdrant`), upserted by
  "qdrant upsert".
- The other Qdrant nodes either search (Mike's original `/query` path, unused by the gateway) or
  write `rag-code`. `rag-code` is outside the ladder and never searched by `classified_retrieve`, so
  it is not patched.
- In that node, `src = meta.source_file || msg.source_file`. That is the chunk's own file name, so
  for a split page it is `<stem>-page-<n>.pdf`. The stamp therefore derives the parent from `src`
  with the same regex as `governance.PAGE_RE`.
- **One table pins every copy of the rule:** `backend/tests/fixtures/document_name_cases.json`.
  It holds 10 cases, including uppercase, nested `-page-` and non-PDF names. Three things are tested
  against it:
  - Python's `parent_of`;
  - the Postgres form used by the events feed;
  - the JavaScript line shipped in the flow, extracted and run as-is.
- `routers/documents.py:112` already reuses `governance.PAGE_RE` rather than holding a copy.

## §8.6 Every consumer of `/api/ingestion/events` — CONFIRMED: one

- `ui/src/components/upload/IngestPanel.tsx:655`, `:684` and `:699`.
- **The desktop app imports the same component.** `windows-client/app/vite.config.ts:19-22`
  resolves `@/` into `ui/src` ("components are imported straight from `ui/src`, not copied"), so
  one change covers both apps.
- The **document-details route** returned the same global id under the same UI type
  (`IngestionEvent`, `documentTypes.ts:68`; rendered in `DocumentDetails.tsx:186`), so it moved to
  `seq` too.

## §8.7 The C6 checkpoints run the compartment hold as a covering actor — FAILED for one, as anticipated

| Checkpoint | Hold actor | Covers cmp-bulk? | Effect of ι |
|---|---|---|---|
| `checkpoint_wp_c6.sh` line 14 (`:514-520`) | LHO | **No**: cmp-bulk is granted to AGGRP and INVGRP only (`:474`, `:479`) | The reply no longer names DOC_BULK, so the old assertion would fail |
| `checkpoint_wp_c6_1.sh` (`:405-408`) | INV | **Yes**: INVGRP granted at `:336` | Unaffected; the reply still names DOC_BULK |

**`checkpoint_wp_c6.sh` line 14 is superseded, recorded in its header** (the UX6 / C6.1
precedent). It now asserts both halves, which is **strictly stronger** than before:
- the hold **was applied** to DOC_BULK, read from the append-only `legal_holds` history;
- the reply does **not** name DOC_BULK to the non-member.

`checkpoint_wp_c6_1.sh` is unmodified.

Also found while writing that line: **`legal_holds.id` is a random UUID.** "Latest event" must order
by `occurred_at DESC, id DESC`, as `legal_holds.py:47` does, never by `id`. Both new assertions
do.

## §8.8 Faces: the payload `source` is the document name; face-import photos have no Postgres row — CONFIRMED

- Video faces carry `source` = the video's document name (`video_queue.py:356-363`).
- Face-import photos are written with no document row (AC0 assumptions §B-3). So they never appear
  in `document_compartments` and never in the hidden set, and their access is unchanged (payload
  labels).
- `face_records_for_answer` reads printed records from photos only (`faces.py:948-1000`), so it is
  untouched.

## §8.9 Nothing searches Qdrant around `classified_retrieve` — CONFIRMED

Raw `/points/query` or `/points/scroll` calls outside `retrieval.py`, `faces.py` and `purge.py`:
- **`reindex_faces.py:84`**: an operator CLI that copies the legacy faces collection. It is not a
  user read path.
- **`routers/documents.py:549` `_vector_rollup`**: the register's vector counts. It scrolls only
  each point's `source`, and the register drops hidden rows **before** any count reaches the reply
  (agent sweep: totals after both guards). There is no ranking and no text, so it is left as is.

Agents pass their intersected set into `classified_retrieve` (C4), so they get the pushdown with no
change.

---

## η refined: per-document `seq`, not a sealed cursor

The brief's first draft gave each event an opaque HMAC cursor plus `?after=`. Confirming §8.6
showed that `IngestPanel`/`uploadStatus.ts` **compare event numbers**, and always within one
document:
- the upload watermark `sinceId`;
- the guard against applying an older response (`lastEventId > …`);
- the `find` for a failed event's detail.

An opaque token cannot be compared that way. A non-deterministic one (Fernet) cannot even be tested
for equality. **`seq` = the event's position among its own document's events** keeps every one of
those comparisons working unchanged:
- it is gap-free, because it counts only that document's events;
- it says nothing about other documents, because the caller can already see every event of a
  document they can see.

That is the property the cursor was meant to give, with no protected-surface logic rewritten.

Computed per row in SQL: `(SELECT count(*) FROM ingestion_events e2 WHERE e2.display_name =
e.display_name AND e2.id <= e.id)`. `display_name` is indexed. If a purge deletes a document's
events, a later re-upload starts again at 1, after a watermark of 0, which is still correct.

**Behaviour change, deliberate:** events with **no `display_name`** are no longer returned.
Nothing ties them to a document the caller may see, and they were the one anonymous activity signal
left in the feed.

## Other things the build found

1. **`retrieval.py`'s C1 docstring claim was wrong, and is corrected in place.** It said dropped
   candidates "cannot starve top-K" because the 150-cap merge refills. Each collection is fetched
   only `limit` deep per leg (AC0 assumptions §3), so nothing below that is ever there to refill
   from.
2. **The compartment hold reply also dropped `already_held`**, a count that included hidden
   documents. The audit row keeps all three counts. No UI or test reads the reply's count
   (searched).
3. **The governance refusal is audited** like the clearance branch beside it
   (`reason: "compartment not covered"`). Refusal rows are still visible to `audit.view`; that is
   G-7, for a later WP.
4. **The hidden path still returns before the existence check** in `_governance_gate`. The bodies
   are byte-identical; the timing is not yet equalised (AC0 design §4 row 18, a later WP).
5. **`access.prefilter_miss`** is written with no actor (a system row), a count and a mode, and
   never a name. It is expected only for split-page chunks not yet stamped.

## Local results after the build

| Gate | After AC1 | Log |
|---|---|---|
| backend unit tests | **145 passed** (132 + 13 new in `test_access_pushdown.py`) | `backend-1.log` |
| flow tests `node --test` (document-name + video-wait ×2 + image) | **53/53**, 4 new | `flow-tests.log` |
| `npx tsc --noEmit` (ui) | clean | `tsc-final.log` |
| `npx vitest run` (ui) | **836 passed, 1 failed**: the known `query-workspace.test.tsx` only, unchanged from the baseline (three fixtures renamed `id` → `seq`; none added) | `vitest-final.log` |
| `bash -n` on `checkpoint_wp_ac1.sh`, `checkpoint_wp_c6.sh` | clean | — |
| MUBAI suite / eval / checkpoints / T-9 / T-perf | **not run: no stack here** (brief §9) | — |

## Verification on Mike Rosen's k3s appliance (run sheet `WP-AC1_Appliance_RunSheet.md`)

| Part | Result |
|---|---|
| First deploy | **failed** on duplicate-column migrations. Mike fixed `deploy.sh` (`e1af3c9`, `909ba35`, "keep deploy.sh idempotent on schema change") and redeployed |
| §3 click test (Tery, 2026-11-04) | **PASSED, all 5 lines**: Inside sees the tagged document; Outside's search works (positive control) and gets the not-exists reply for the tagged one; Lower clearance sees neither document's uploads; a new upload reaches done |
| §2 deploy checks (Mike, redeploy, 2026-11-04) | **PASSED.** `grep -c ac1-document-name` → `1`; backfill import → `AC1`. (kubectl's "Defaulted container node-red" line is an informational notice; the pod has init containers `seed-flows`, `install-deps`.) Whether the deploy log's "Stamping document_name" step showed a `WARNING`: **not reported** |
| §4 T-9 starvation probe (Mike, 2026-11-04, run id `t91793808446`, collection `rag-protected-b`) | **`VERDICT: NOT REPRODUCED`** — the fix works. Seeded 45 hidden chunks + 1 visible (46 points). **Counterfactual:** unfiltered, the visible chunk ranks **46th on both legs**, below `retrieval_top_k` = 30, so the pre-AC1 post-filter would have starved it; with the pre-filter it is fetched on both legs. **Non-member:** pool 27, visible document present, `compartment_dropped: 0` (Qdrant excluded the hidden chunks, the post-filter had nothing to drop). **Member (positive control):** hidden document in pool (pool 64). **Cleanup `ok: true`.** This was the probe's first run anywhere; no "before" run exists on this box (run sheet decision), so the starvation is shown by the counterfactual rank, not a before/after pair |

**AC1 is VERIFIED on Mike Rosen's appliance (2026-11-04).** The deploy log's "Stamping
document_name" line was not captured, so the backfill was re-run by hand afterwards
(`python -m kuloko_api.backfill_document_name`, idempotent): `missing: 0, stamped: 0, unnamed: 0` in
all five collections (`rag-docs`, `rag-unclassified`, `rag-protected-a/b/c`). Every existing chunk
already carries `document_name`, so the deploy's stamping step had worked. (A zero also holds for an
empty collection; `rag-protected-b` at least held the click-test documents.)

Two bugs outside AC scope surfaced during the click test; logged in handoff §10 (AC-L1, AC-L2).
