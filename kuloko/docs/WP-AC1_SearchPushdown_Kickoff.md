# WP-AC1 — Search skips hidden documents before it looks; three listing leaks closed

**Status:** **LOCKED — go-ahead from Tery, 2026-11-03** (α–ι as written, η refined in
`WP-AC1_Assumptions_Confirmed.md`). **BUILT** on `temilson/access-control`; MUBAI verification pending
(§9). This is the first build WP of the WP-AC0 design (**LOCKED**, ratified by Mub 2026-11-03).
**Standing direction (Tery, 2026-11-03): backwards compatibility is not a goal.** Old API shapes and
old clients get no shims. **The data rules still hold** (CLAUDE.md §6, §7.5): never hard-delete;
freeze, don't drop.
**Branch:** `temilson/access-control`. Local commits only, **never push**.
**Source:** `WP-AC0_AccessControl_Design.md` §3.4, §4 (rows 1, 8, 13, 19, 20), §12 (T-9, T-perf), §14;
`WP-AC0_Assumptions_Confirmed.md` §3, §12 (G-4, G-5, G-6), §B (B-1, B-4).

---

## 1. Why this exists

**Compartment-hidden chunks are removed after retrieval, not before** (AC-§3).
- Each Qdrant collection is fetched 30 deep per leg, and `_drop_uncovered` then drops the hidden
  candidates (`retrieval.py:441-445`).
- If enough hidden chunks outrank the best visible one, a collection contributes **nothing
  visible**. The subject of a hidden matter, asking about themselves, gets a thinner or "not found"
  answer that nobody else gets. **That difference is an oracle.**
- RRF ranks are also computed with hidden candidates still in the pool.
- Face search has the same shape: its score cut runs before the video post-check (B-4).

**Three listing leaks are already in the 2026-10-02 audit (K-6) and still open:**
- **The events feed** has no clearance filter, and filters after `LIMIT` (G-6).
- **The governance gate** has no compartment check (G-4).
- **The compartment-wide hold** returns every document name in the compartment (G-5).

**This WP changes no model.** The predicate is today's: clearance by collection, plus
`hidden_document_names`. It is only applied **earlier**. Every later AC WP pushes labels and cases
through the same mechanism, so it has to be right first.

## 2. Objective

For a caller who cannot see a document, these responses are **the same as if the document did not
exist**:
- retrieval;
- face search;
- the events feed;
- governance writes;
- the compartment-hold reply.

**Proven by T-9, run before and after.**

## 3. Design decisions — PROPOSED

**AC1-α — Push the hidden set into every Qdrant search. (RECOMMENDED.)**
- Every dense leg, sparse leg and billing scroll in `classified_retrieve` carries:
  ```json
  "filter": {"must_not": [{"key": "document_name", "match": {"any": H}}]}
  ```
  with `H = hidden_document_names(conn, compartments)`, **the existing helper: no new predicate**.
- **One clause, no transition shim.** Deploy stamps every existing point (δ) right after the rollout.
  Until that finishes, the post-check (β) keeps results correct.
- An empty `H` sends no filter.

**AC1-β — Keep the post-check. (RECOMMENDED.)**
- `_drop_uncovered` stays exactly as it is: Postgres-authoritative and fail-closed.
- If it drops anything after the pushdown, the run writes an audit row `access.prefilter_miss` with a
  **count only, no names**. The only expected cause is a split page that has not been stamped yet.

**AC1-γ — A `document_name` payload field on every new chunk. (RECOMMENDED.)**
- The field holds the governing document: the parent for a split page, the file itself otherwise.
- It is computed with the **same regex** as `governance.parent_of` (`^(stem)-page-\d+(\.pdf)$`, case
  insensitive). A unit test pins the two together.
- It is written by a new idempotent `scripts/patch-flows-document-name-payload.cjs`, which:
  - edits node "build qdrant req";
  - takes a timestamped backup first (CLAUDE.md §7.4);
  - is run by `auto/deploy.sh` against the rendered flow, exactly as WP-V5's
    `patch-flows-video-wait-backoff.cjs` is.
- **It is not an access attribute and never changes after ingest**, so C1-α (no access data in
  Qdrant) holds.

**AC1-δ — Backfill existing points. Deploy runs it. (RECOMMENDED.)**
- New CLI `python -m kuloko_api.backfill_document_name`, following the `reindex_faces.py` CLI
  precedent:
  - scrolls each document collection;
  - sets `document_name` where it is missing;
  - is idempotent and resumable;
  - `--dry-run` prints counts per collection.
- **No re-embed.**
- `auto/deploy.sh` runs it after the API rollout, so a server update needs no manual step.

**AC1-ε — Payload indexes. (RECOMMENDED.)**
- Keyword indexes on `document_name` and `source` in `rag-docs`, `rag-unclassified` and
  `rag-protected-a/b/c`.
- A keyword index on `source` in both face collections.
- Added to the shared init scripts (`compose/init/qdrant-init.sh`, `qdrant-classified-init.sh`,
  `qdrant-faces-init.sh`), which `deploy.sh` mounts as ConfigMaps. Idempotent: 409 counts as success.

**AC1-ζ — Faces get the same pushdown. (RECOMMENDED.)**
- `model_access_filter` gains `must_not source ∈ H` on the image path (`faces.py:848`) and the text
  path (`:1032`, `:1042`).
- The best-score/gap cut then runs on a list that is already filtered.
- `drop_unseen_video_faces` stays as the post-check.

**AC1-η — Events feed: filter in SQL before `LIMIT`, and stop exposing the global id.
(RECOMMENDED.)**
- Clearance (the mapping rank ≤ the caller's) and `H` both move into the SQL `WHERE`.
- A page of 50 is then 50 **visible** events, and above-clearance events disappear (G-6).
- **The global `id` leaves the response.** *(Refined while confirming assumptions, 2026-11-03; see
  `WP-AC1_Assumptions_Confirmed.md` §η. The first draft said a sealed cursor plus `?after=`.)* Each
  event carries **`seq`**: its number among **its own document's** events (1, 2, 3 …, gap-free).
  - `IngestPanel` and `uploadStatus.ts` compare event numbers, and every comparison is within one
    document (`IngestPanel.tsx:390`, `:701-717`). So `seq` keeps that logic unchanged.
  - `seq` counts only events of a document the caller can already see, so it says nothing about
    any other document. That is the property the cursor was meant to give.
  - The document-details route (`/documents/{f}/details`) returned the same global id under the
    same UI type, and moves to `seq` too.
- **Watermark plumbing only.** `IngestPanel` is a protected surface (UX2-β). Its locked wordings and
  terminal states stay **byte-identical**, and `deliberate-by-design.test.ts` must stay green.
- No old-shape shim: the UI and the API change together.

**AC1-θ — Governance gate checks coverage. (RECOMMENDED.)**
- `_governance_gate` (`documents.py:293-313`) adds the compartment check after clearance.
- A hidden document returns the **identical 404** on `PATCH /governance` and `POST /reviewed`
  (G-4).

**AC1-ι — Compartment hold reply names only what the caller can see. (RECOMMENDED.)**
- `POST /api/compartments/{id}/hold` and `/hold/release` **still act on every document** in the
  compartment. C6-β stands: records officers hold what they cannot read.
- The reply's `documents_held` and `documents_released` list **only** documents the caller can see.
  It gives no count of the rest.
- *Alternative:* counts only. That would supersede `checkpoint_wp_c6.sh:514` and
  `checkpoint_wp_c6_1.sh:405`, which assert a name. See §8.7.

## 4. What to build

| File | Change |
|---|---|
| `backend/kuloko_api/retrieval.py` | α, β |
| `backend/kuloko_api/compartments.py` | One helper, `qdrant_exclusion_filter(hidden)`, used by retrieval and faces. This is the seed of `access.py` (AC0 §3.6) |
| `backend/kuloko_api/faces.py` | ζ |
| `backend/kuloko_api/routers/ingestion.py` | η (SQL filter before `LIMIT`, per-document `seq`) |
| `backend/kuloko_api/routers/documents.py` | θ; and η's `seq` on the details route |
| `ui/src/components/upload/IngestPanel.tsx`, `uploadStatus.ts`, `documentTypes.ts`, `DocumentDetails.tsx` | η: `seq` instead of `id` (watermark plumbing and row keys only); no wording change |
| `backend/kuloko_api/routers/documents.py` | θ |
| `backend/kuloko_api/routers/legal_holds.py` | ι |
| `backend/kuloko_api/backfill_document_name.py` *(new)* | δ |
| `scripts/patch-flows-document-name-payload.cjs` *(new)* | γ |
| `auto/deploy.sh` | Run γ on the rendered flow; run δ after the API rollout |
| `compose/init/qdrant-init.sh`, `qdrant-classified-init.sh`, `qdrant-faces-init.sh` | ε |
| `auto/DEPLOY.md` | One paragraph on the backfill |
| `backend/tests/test_access_pushdown.py` *(new)* | Filter construction; empty `H` sends no filter; flow regex ≡ `parent_of` |
| `tests/wpac1_setup.py` *(new)*, `docs/checkpoint_wp_ac1.sh` *(new)* | §6 |

**Not in this WP:** no schema migration, no new container, no new dependency. **The only UI change
is η's watermark plumbing.**

## 5. Out of scope

- Labels, restricted cases, levels as tags, and per-upload identity (AC2–AC7).
- **G-1**, the lower-level overwrite (AC2, Q-13).
- The clearance 403 (Q-22).
- The sparse-IDF residual (AC0 §13 R-3).
- The `rag-code` collection, which is outside the ladder and never searched.

## 6. Acceptance criteria — `docs/checkpoint_wp_ac1.sh`

**Positive controls are written first.** Audit assertions use an **`id` watermark**, never a `ts`
window.

**The fixture** (`tests/wpac1_setup.py`, run-scoped `zz-smoke-ac1-*`):
- a compartmented document with **≥ 40 chunks** dense in a run-unique token;
- a visible document carrying the same token once;
- a member account and a same-clearance non-member account;
- a video with one face, tagged into the compartment.

| # | Assertion |
|---|---|
| 1 | **T-9, before: on the starting commit**, by `tests/wpac1_starvation_probe.py` (already written; run sheet §9). It must print `VERDICT: REPRODUCED`. Record the result honestly whichever way it falls (§8.2). After AC1, the same probe must print `NOT REPRODUCED`, which is assertion 3's quick form |
| 2 | **Positive:** the member retrieves the hidden document for the token |
| 3 | **T-9, after:** the non-member's retrieved set equals the set retrieved with the hidden document removed, so the visible document is present |
| 4 | After the backfill, the post-check drops **0** for the fixture: `audit_log` `query.run` → `compartment_dropped = 0`, id watermark |
| 5 | Faces: the member's face search finds the tagged face (**positive**); the non-member's does not, and a visible face that scores below it is still returned |
| 6 | Events feed: the member and a cleared user see the fixture's events (**positive**); the non-member and a lower-clearance user see none; **no response carries the global `id`**; each document's events carry a gap-free `seq` ending at 1 |
| 7 | `PATCH /governance` and `POST /reviewed` on the hidden document: **byte-identical** 404 to a random missing name; the member gets 200 (**positive**) |
| 8 | Compartment hold: a covering caller's reply lists the document (**positive**); a non-covering caller's lists nothing of it; the hold is applied in both cases (`legal_holds` rows) |
| 9 | Backfill: `--dry-run` count = the points missing the field; after the run, a Qdrant count with `is_empty(document_name)` = 0 in every document collection; a second run changes nothing |
| 10 | **T-perf** (reported, not gated): request size and p50/p95 query latency with \|H\| = 0 / 1k / 5k / 20k synthetic names, with a go/no-go note for AC4 and AC5 |

**Full regression on MUBAI** (CLAUDE.md §4), against the latest §9a record:
- `smoke_phase0.sh`;
- `acceptance_phase1.sh` (both numbers);
- the retrieval eval, `GATE: GREEN` with 0 fail and 0 skipped;
- **C0–C6.2, W1 and UX checkpoints unmodified and green**;
- `tsc` clean;
- `vitest`, with only the known failure;
- backend unit tests.

**Hand check (rendered pixels):**
- **Alba** (outside): search, register and events show nothing of the fixture.
- **Cassie** (inside): sees it.

## 7. Commit

```
WP-AC1: search skips hidden documents before it looks; feed, governance and hold leaks closed
```

## 8. Assumptions to confirm before coding → `docs/WP-AC1_Assumptions_Confirmed.md`

1. **Starting state:**
   - The handoff is refreshed (AC0 assumptions §0); branch and HEAD match it.
   - **The MUBAI baseline is green at the starting commit** (CLAUDE.md §12).
   - The handoff is refreshed **before** any code.
2. **T-9 reproduces on today's code.** If it does not, α's main motivation narrows to rank leakage
   and B-4. **Stop and report before building.**
3. **Qdrant `v1.17.1`** (`auto/11-qdrant.yaml:24`) accepts `must_not` + `match.any` with ~20k keyword
   values in one request, under its request-size limit. Measure; do not assume.
4. **How WP-V5 treated `appliance/ragtiny.json`** alongside its deploy-time patch. Follow it exactly.
   CLAUDE.md §7.4 forbids editing flow JSON directly.
5. **At "build qdrant req", `meta.source_file` is the page's file name for split pages.** Confirm
   where the parent is known (the documentId is copied at `ragtiny.json:1514`). The stamp must
   produce exactly what `parent_of` produces, pinned by a unit test.
6. **Every consumer of `/api/ingestion/events` is found and changed in this WP**:
   `IngestPanel.tsx:655`, `:684`, `:699`, plus any desktop caller (search `windows-client/`). Each
   moves to the cursor, with no old-shape shim.
7. **`checkpoint_wp_c6.sh:514` and `checkpoint_wp_c6_1.sh:405` run the compartment hold as an actor
   who covers the compartment.** If they do not, ι supersedes those lines, recorded in the script
   header per the UX6 precedent.
8. **Faces:** for video faces, payload `source` equals the name in `document_compartments`.
   Face-import photos never appear in `document_compartments`.
9. **Every caller of `classified_retrieve` gets the pushdown without change.** Agents already pass
   their intersected set (C4), and nothing calls Qdrant search around it. Grep for `/points/query`
   and `/points/scroll` outside `retrieval.py`, `faces.py` and `purge.py`.

## 9. Run sheet — the MUBAI baseline and the T-9 "before" probe (before any AC1 code)

> **Superseded for location (Tery, 2026-11-03):** AC1 is verified on **Mike Rosen's k3s
> appliance**, not MUBAI, by a normal deploy, a click test and the T-9 probe. Follow
> **`WP-AC1_Appliance_RunSheet.md`**. §9 and §9b are kept as the full Compose procedure; they are
> not run for AC1.

**Who and where.** Mub, on MUBAI, against the **Compose** stack (`docker ps` shows `kuloko-*`).
- The gate scripts use `docker exec` and never `kubectl`, so they **cannot** test a k3s appliance.
- This workstation has no Docker engine running.
- §9a's WP-P1 record shows the stack failing on a Windows laptop (memory, an unpullable MinIO image,
  a port clash).
- **MUBAI is the reference box**, and its last full run was WP-UX6 (2026-08-27).

**0. Get the code onto MUBAI.**
- `temilson/access-control` exists only on Tery's PC. **CC never pushes.** Tery (or Mub) pushes it.
- Then, on MUBAI, check out the **starting commit** `604cb87` (`0c31fac`, the video line, plus docs
  and the probe; AC1 itself is `c12f142`, run in §9b):
  ```bash
  cd ~/kuloko && git fetch origin && git switch temilson/access-control && git checkout 604cb87
  mkdir -p docs/run-logs/ac1-baseline
  cd compose && FORCE_REBUILD=1 ./deploy.sh 2>&1 | tee ../docs/run-logs/ac1-baseline/deploy.log
  docker restart kuloko-node-red
  docker exec kuloko-node-red grep -c ac1-document-name /data/node-red/flows.json   # prints 0 here
  ```
- **`FORCE_REBUILD=1` is required.** Without it `deploy.sh` reuses any existing `kuloko-api` and
  `ragtiny-ui` image (`compose/deploy.sh:117-129`), so the run would test whatever was built last.
- **Restart Node-RED.** It copies the flow from `appliance/ragtiny.json` only when it boots, and
  `up -d` does not recreate it for a changed file. The grep printing `0` is the positive control for
  §9b, where it must print `1`.

**1. Pre-flight.**
- `docker.exe stop cp-postgres`. Its host `:5432` breaks Part 1 (harness finding #11).
- `docker ps` shows the stack healthy.
- No leftover `zz-p13-*` / `zz-p14-*` fixtures (the WP-UX6 poisoning lesson; recipe in
  `WP-UX6_Findings.md` §6).

**2. The suite: detached, never under a foreground timeout** (WP-UX6). Part 1 *is* the smoke test.
```bash
cd ~/kuloko && mkdir -p docs/run-logs/ac1-baseline
nohup tests/acceptance_phase1.sh > docs/run-logs/ac1-baseline/acceptance.log 2>&1 &
# wait for it to finish, then read the LOG, not the terminal
```

**3. The eval**, after the suite finishes:
```bash
RID=ac1b$(date +%s)
docker exec -i -e EVAL_RUN_ID=$RID kuloko-api python - < tests/retrieval-eval/eval_setup.py
python3 tests/retrieval-eval/run_eval.py --gate 2>&1 | tee docs/run-logs/ac1-baseline/eval.log
```

**4. The UI gates** (these can also run on Tery's PC):
```bash
cd ~/kuloko/ui && npx tsc --noEmit && npx vitest run 2>&1 | tee ../docs/run-logs/ac1-baseline/vitest.log
```

**5. The T-9 "before" probe**, after everything above. It seeds, measures and cleans up its own
run-scoped fixture.
```bash
cd ~/kuloko
docker exec -i -e AC1_RUN_ID=t9b$(date +%s) kuloko-api python - all \
  < tests/wpac1_starvation_probe.py 2>&1 | tee docs/run-logs/ac1-baseline/t9-before.log
```
Read the last line:
- **`VERDICT: REPRODUCED`**: the defect is real on today's code.
- **`NOT REPRODUCED`**: record it and carry on. **Superseded rule:** this no longer stops AC1
  (`WP-AC1_Assumptions_Confirmed.md` §8.2); only the brief's stated motivation narrows.
- **`INCONCLUSIVE`**: the probe's own positive control failed. This is its first run anywhere, so
  send the log back; it is a probe bug until shown otherwise.

Also confirm the cleanup line, `{"compartment_key": …, "names": […], "ok": true, "step": "cleanup"}`.

**6. Compare and report.** Compare against the **WP-UX6 record in handoff §9a**:

| Gate | WP-UX6 |
|---|---|
| Part 1 | 81 + WP7 26 |
| Parts 2–19 | 385 |
| Eval | 34/34 `GATE: GREEN`, 0 fail, 0 skipped |
| Vitest | the known `query-workspace.test.tsx` failure only. The count has grown since; the video branch ran 806 + 1 |

- **Any other failure must be explained before §9b** (CLAUDE.md §12: an unhealthy baseline means
  STOP). A baseline failure is not AC1's, and §9b cannot tell them apart.
- Step 4 (the UI gates) and the backend unit tests are already recorded on Tery's PC for both
  commits (`WP-AC1_Assumptions_Confirmed.md`); MUBAI may skip them.

## 9b. Run sheet — after AC1 (`c12f142`), same session, after a clean §9

**0. Switch and rebuild.**
```bash
cd ~/kuloko && git switch temilson/access-control     # HEAD = c12f142
mkdir -p docs/run-logs/ac1-after
cd compose && FORCE_REBUILD=1 ./deploy.sh 2>&1 | tee ../docs/run-logs/ac1-after/deploy.log
docker restart kuloko-node-red
docker exec kuloko-node-red grep -c ac1-document-name /data/node-red/flows.json   # must print 1
```
- **If the grep prints `0`, stop.** New uploads would carry no `document_name`, and checkpoint
  line 6 fails on `access.prefilter_miss` rows.
- `deploy.log` ends with the backfill: one JSON line per collection, then a `{"summary": …}` line.
  `WARNING: backfill failed` is a stop. Re-run it by hand:
  `docker exec kuloko-api python -m kuloko_api.backfill_document_name`.

**1. The suite**, detached, exactly as §9 step 2, logging to `ac1-after/acceptance.log`.

**2. The eval**, as §9 step 3, with a fresh `RID` and logging to `ac1-after/eval.log`.

**3. The AC1 checkpoint**, after the suite finishes; never alongside it. Its line 1 is the T-9
"after" probe.
```bash
cd ~/kuloko
docker exec -i -e SMOKE_RUN_ID=ac1chk kuloko-api python - < tests/wpac1_setup.py
yes "<smoke-pw>" | bash docs/checkpoint_wp_ac1.sh 2>&1 | tee docs/run-logs/ac1-after/checkpoint.log
```
- The smoke password is in handoff §3 (*Smoke passwords*).
- Exit 141 is SIGPIPE from `yes`, not a failure. The `RESULT` line is the verdict.

**4. The earlier checkpoints**, one at a time, each straight after its own setup: the suite's
Part 1 teardown sweeps every `zz-smoke-*` account. Pattern:
```bash
docker exec -i -e SMOKE_RUN_ID=<rid> kuloko-api python - < tests/<setup>.py
yes "<smoke-pw>" | bash docs/checkpoint_wp_<n>.sh 2>&1 | tee docs/run-logs/ac1-after/<n>.log
```

| Checkpoint | Setup, run id |
|---|---|
| `c0` | none. **5 failures by design** (CLAUDE.md §5) |
| `c1` | `wpc1_compartment_setup.py`, `c1chk` |
| `c2` · `c2_1` · `c3` · `c5` | `wpc2_compartment_setup.py`, `c2chk` · `c21chk` · `c3chk` · `c5chk` |
| `c4` | `wpc4_agent_setup.py`, `c4chk` |
| `c5_1` | `wpc2_compartment_setup.py` **and** `wpc4_agent_setup.py`, both `c51chk` |
| `c6` | `wpc6_setup.py`, `c6chk`. **Line 14 is superseded by AC1** (script header) |
| `c6_1` · `c6_2` | `wpc61_setup.py` `c61chk` · `wpc62_setup.py` `c62chk` |
| `w1` | `wpw1_setup.py`, `w1chk` |
| `ux1` · `ux3` · `ux4` · `ux5` · `ux6` | `wpux<n>_setup.py`, `ux<n>chk` |
| `ux2_1a` · `ux2_1a_1` | none (they seed their own) |

A cold failure is usually a missing fixture: re-run the setup, then the script, before calling it
a regression.

**5. T-perf** (§6 line 10, reported, not gated). **Not scripted yet.** Either CC adds a probe
before the session, or it is recorded as deferred; AC4 and AC5 need it before they start, AC1 does
not.

**6. Hand check (rendered pixels)**, on the standing Kestrel fixture (`IA_Case_Kestrel_Brief.txt`,
compartment `ia-case-kestrel`, canary phrase in handoff §3 *Fixtures*):
- **Cassie** (covers Kestrel): a query for the canary cites the brief; the Documents list shows it;
  its upload activity shows.
- **Alba** (does not): the same query answers as if nothing exists; the brief is absent from the
  Documents list and from upload activity.

**7. Report.** Send `ac1-baseline/` and `ac1-after/` (or each log's summary and `RESULT` lines)
back to CC, which records them in `WP-AC1_Assumptions_Confirmed.md` and handoff §9a.
**`ac1-after` must match `ac1-baseline` on every gate**; any difference is AC1's until explained.
