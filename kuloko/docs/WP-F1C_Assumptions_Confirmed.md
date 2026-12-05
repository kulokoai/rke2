# WP-F1C — Faces API contract + mock — Assumptions Confirmed

*2026-10-26 · Tery (with Claude Code) · branch `temilson/video-image-handling` on `55c8386`*
*Plan: `docs/Kuloko_Multimodal_Desktop_Build_Plan_PROPOSED.md` §4 (WP-F1C). For Mike to review: the
contract is what `kuloko-api` implements; the tests are how both sides know they agree.*

## Scope (as built)

| Piece | Where |
|---|---|
| The contract, `faces-contract/1`: probes, searches (face, manual box, pivot by `face_id`, description), paged re-checked reads, crops, `generate: false` on `/api/query`, errors, audit actions, and what changes from today's `/api/faces/*` | `docs/Kuloko_Faces_API_Contract_PROPOSED.md` |
| Executable contract: every endpoint, mounted into the Prep mock (same sessions), with mock-only controls (reclassify, expire probes, calibration on/off, audit, ground truth) | `windows-client/mock-appliance/faces_mock.py` |
| Synthetic fixtures: **drawn** faces in six photos and three probe pictures, across the mock's ladder and compartments. No real person, no model | `windows-client/mock-appliance/faces_fixtures.py` |
| A third mock user, `clerk`, without `face.search` (for the 403 path) | `windows-client/mock-appliance/fixtures.py` |
| Conformance suite: 29 tests. 11 run against any appliance; 17 need the mock's known faces; 1 (`generate: false`) needs a real query pipeline | `windows-client/mock-appliance/test_faces_contract.py` |
| The suite runs in `test.bat` (step 1, beside the Prep contract) and is listed in the client README | `windows-client/test.bat`, `windows-client/README.md` |
| Typed UI client: `createFaceProbe`, `createFaceSearch`, `readFaceSearch`, `faceCropUrl`, `isFaceNotFound`, all through `cp()` | `ui/src/lib/api/facesClient.ts` |

## Assumptions

| # | Assumption | Status | Evidence |
|---|---|---|---|
| 1 | The UI can be built against the mock without a GPU or face model | **Partly.** Corrects the plan | The mock serves the Prep and faces contracts only: no `/api/auth/me`, `/api/query` or conversations, so **the full web UI cannot run against it**. Components get built in vitest against fixtures **captured from the mock** (as `faces-client.test.ts` does, so `tsc` checks the types against real responses). Rendered pixels need a real appliance. **WP-F1F decision:** either add `/api/auth/me` plus minimal stubs to the mock, so the app can render the lens against it, or wait for Mike's endpoints on the local stack |
| 2 | Permission refusal is `403 {"detail": "forbidden"}` | **Confirmed** | `backend/kuloko_api/rbac.py:114` (`require()`). It refuses the feature, not data, so it is not an oracle |
| 3 | Candidate document fields can reuse the query-source shapes | **Confirmed** | `SourceClassification` `{code, rank, display_label}`, `SourceCompartment` (only when covered), `SourceCapture`, in `ui/src/lib/types/query.ts` |
| 4 | Ranks must be renumbered at read time | **Decision, tested** | Ranks kept from creation would have gaps where a hidden photo was, which counts what the caller can't see. The mutant "ranks keep gaps" fails 4 tests |
| 5 | Cursors must not be offsets | **Decision, tested** | An offset into the full list jumps over hidden items. The mock's cursor names the last face the caller was shown |
| 6 | Retrieval-only is cheap for kuloko-api | **By reading** | `routers/gateway.py` `query()` already retrieves and classifies natively before handing off to `/query-classified`. `generate: false` returns at that point |
| 7 | The drawn fixtures carry no licence or consent question | **By construction** | Ovals and dots in flat pastel colours; descriptions are marks and features only. A real detector won't find them, so 17 tests stay mock-only until Mike has a real fixture set (contract §8) |
| 8 | The mock's PNG crops carry no metadata | **Tested** | Chunks are only `IHDR` / `IDAT` / `IEND` (`test_a_crop_is_reencoded_without_metadata_and_never_cached`) |
| 9 | Adding `clerk` and the faces router doesn't disturb the Prep contract | **Confirmed** | Prep contract 46/46 before and after |

## Proving the tests have teeth

Five copies of the mock, each breaking one rule, run on their own ports (the real files are untouched;
`run-logs/f1c-mutants.log`):

| Broken rule | Tests that failed |
|---|---|
| visibility ignores compartments | 2 (D4 each-user, re-check on read) |
| ranks keep gaps from hidden items | 4 |
| crop skips the visibility check | 1 (D4 crop) |
| invisible `face_id` pivot answers 404 instead of empty | 1 (D4 pivot) |
| reads not re-checked | 2 (re-check on read, paging through a reclassification) |

## Verification on this machine (Windows dev box; no Docker engine running)

| Gate | Result | Log (`docs/run-logs/`) |
|---|---|---|
| Prep contract (mock) | 46 passed (baseline 46) | `f1c-baseline-prep-contract.log`, `f1c-final-prep-contract.log` |
| Faces contract (mock) | **28 passed, 1 skipped** (real-only `generate: false`) | `f1c-faces-contract.log` |
| `test.bat quick` | all suites passed: contract 46, faces 28 + 1 skip, `cargo test --lib` 45, no-egress | `f1c-testbat-quick.log` |
| ui `faces-client.test.ts` | 7 passed | `f1c-faces-client.log` |
| ui `npx tsc --noEmit` | clean | `f1c-final-ui-tsc.log` |
| ui `npx vitest run` | **683 passed, 1 failed**: the known `query-workspace.test.tsx` only (WP-F0D 676 + 7 new) | `f1c-final-ui-vitest.log` |
| windows-client `pnpm typecheck` | clean | `f1c-final-wc-tsc.log` |
| Against `kuloko-api` | **Not run.** The endpoints don't exist yet | — |

## For Mike

1. Review the contract's shapes and rules. Field names are proposals; the behaviour in §1 is not.
2. When the endpoints exist, run
   `set KPREP_BASE=https://query.rag.local` + the three `KPREP_FACE_*` accounts, then
   `pytest test_faces_contract.py`. The 11 fixture-free tests should pass, plus the `generate: false`
   test once §4.5 exists.
3. A seeding script and a consented or synthetic **photoreal** fixture set would let the other 17 run
   against the real appliance too.

## For Mub

The contract carries two of your open decisions: probe retention (UX §10.5; the mock uses 30 min) and
the `face.search` / `face.enroll` slugs, which need the wireframe first (UX §10.8, WP-F1W).
