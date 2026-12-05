# WP-V3a — Photo search, first usable version — Assumptions Confirmed

*2026-10-21 · Tery (with Claude Code) · branch `temilson/video-image-handling`*
*Plan: `docs/Kuloko_Visual_Media_Search_Plan_PROPOSED.md` (v2). Builds on WP-V4a (capture time)
and Mike Rosen's image describer, cherry-picked here from `origin/infra`.*

## What "first usable" means

The target query, for **photos**, using what already exists. No fingerprint model (SigLIP) yet.

> "yellow van" + **Photo taken between** 2026-10-18 17:00 and 21:00

- **What:** Mike's describer turns each photo into searchable text ("a yellow cargo van at pump 3"),
  indexed like any document.
- **When:** WP-V4a stored each photo's capture time; this WP lets a question be limited to a
  capture-time range.
- **Seeing it:** photo sources show the photo itself (through the gated download route) and when
  it was taken.

## Scope (as built)

| Piece | Where |
|---|---|
| Mike's commits `6d98bef`, `75693de`, `0f1043d`, cherry-picked with `-x` as `c336a61`, `0654c1a`, `7f005c3`. The last needed conflict resolution, recorded in its commit message. | pre-ingest, flows, ui |
| `captured_from` / `captured_to` filter: a day or a local minute, on the camera's clock | `query_filters.py`, `gateway.py` `QueryFiltersBody` |
| `GET /api/documents/{filename}?inline=1`: real PNG/JPEG bytes only, `nosniff` and sandbox CSP, audited `inline: true` | `documents.py` |
| Source capture time (`local`, `source`, `camera`), from the already-gated set, on both the JSON and SSE paths. Never GPS or camera identity. | `gateway.py` `_source_captures` |
| "Photo taken between" in Advanced filters, a photo thumbnail and "Taken … by the camera's clock" in the source drawer | `AdvancedQueryPanel.tsx`, `KulokoChatShell.tsx`, `queryStreamClient.ts` |

## Assumptions

| # | Assumption | Status | Evidence |
|---|---|---|---|
| 1 | The date filters already provide a D4-safe allow-list to reuse | **Confirmed** | `resolve_allowed_sources` subtracts clearance and hidden compartments before building the list; an empty list means zero hits. The capture range joins the same query, so the same subtraction applies. |
| 2 | Filtering on the camera's **local** clock is the right semantics | **Decision** | "Evening of Oct 18" is a local-time idea. `capture_local` is filled even when the zone is unknown; `capture_ts` (UTC) is often NULL. The help text says "by the camera's own clock". |
| 3 | A photo with no recorded time must never match a capture range | **Confirmed in code and test** | `_in_local_range(None, rng)` is False; the UI says "Time taken not recorded" rather than inventing one |
| 4 | Setting the capture range searches photos only | **Accepted, stated in UI** | The allow-list holds only names with a capture time, so non-photos drop out. The help text says so. |
| 5 | Inline serving opens no side door | **By construction; checkpoint E** | Same handler, same clearance 403, same compartment 404, same audit row. Only the response disposition changes, and only for verified PNG/JPEG bytes. |
| 6 | No new screen or permission slug, so no wireframe gate | **Confirmed** | A field in the existing Advanced filters and a block in the existing source drawer |
| 7 | The `[IMG-n]` inline-image code (MessageContent) was pointed at a route that never existed on kuloko-api | **Confirmed, repointed** | `documentInlineUrl` now builds the real route. Two `message-content` tests updated to match. The live flow still emits no `images[]`, so that path stays dormant. |
| 8 | Mike's flow changes merge cleanly into this branch's flow | **Confirmed** | `patch-flows-image-ingestion.cjs` reports the merged `ragtiny.json` "already patched"; flow tests 30/30 |
| 9 | A failed capture-time lookup must not fail an answer | **Confirmed** | `_source_captures` logs and returns `{}`. A failed range resolution follows the existing date-filter fallback (term filters only, logged). Migration 0024 must be applied with this build. |

## Verification on this machine (Windows dev box, no Docker engine)

| Gate | Result |
|---|---|
| `tests/query_filters_unit.py` (extended: boundaries, ranges, fake-DB allow-list including a hidden-compartment photo) | PASS |
| `tests/media_inline_unit.py` (new: HTML/SVG/PDF disguised as `.jpg`/`.png` refused) | PASS (11 checks) |
| `tests/media_unit.py` | PASS (44 checks) |
| kuloko-api import | OK |
| Mike's flow tests `tests/image_ingestion_flow.test.cjs` | 30/30 |
| Mike's `pre-ingest/test_images.py` | 17/17 |
| `ui`: `npx tsc --noEmit` | clean |
| `ui`: `npx vitest run` | 645 passed, 1 failed: the known `query-workspace.test.tsx` failure only (new: `photo-search.test.tsx` 7/7; Mike's `upload-status` 5/5 and `ingest-panel-retry` 2/2) |
| windows-client `tsc` | clean |
| Smoke / acceptance / retrieval eval / `checkpoint_wp_v3a.sh` / `checkpoint_wp_v4a.sh` | **Not run: no appliance stack here. Run on MUBAI or the local stack.** |

## For Mub

1. Run the stack with this branch's `kuloko-api` and **migration 0024**, then:
   `UPLOADER=… OUTSIDER=… bash docs/checkpoint_wp_v3a.sh` and the V4a checkpoint.
2. **The model licence is still open:** Mike's default `qwen2.5vl:3b` is under the Qwen Research
   (non-commercial) licence. Set `IMAGE_VISION_MODEL=qwen3-vl:4b-instruct` or `:8b-instruct`
   (Apache-2.0) in `compose/.env` before any customer box. Also on Mike's list: per-photo model
   reloads (`keep_alive: 0`), and the Compose deploy has no describer self-test.
3. **Mike's UI change needs a decision:** an upload row's "failed" is no longer final. It follows
   automatic retries, which changes WP-UX1's "three terminal states". That's sensible, but it is a
   locked-decision change.
4. Hand check (Cassie/Alba): ask "yellow van" with an evening range. Cassie sees the photo and its
   time; Alba, outside the compartment, gets the same empty answer as for a van that doesn't exist.
