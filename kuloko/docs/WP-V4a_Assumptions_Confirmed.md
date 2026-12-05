# WP-V4a — Photo capture context — Assumptions Confirmed

*2026-10-19 · Tery (with Claude Code) · branch `temilson/video-image-handling`*
*Plan: `docs/Kuloko_Visual_Media_Search_Plan_PROPOSED.md` (v2), WP-V4, first half.*

## Scope (as built)

Capture time and operator context for **photos** (PNG/JPEG), end to end:

- **kuloko-api:** reads EXIF from the bytes it received (time, offset, camera make/model, GPS, size).
  It also accepts optional upload fields `media_case_number`, `media_camera_label`, `media_timezone`,
  `media_clock_offset_s` and `media_captured_at`, parsed fail-open. It resolves a capture time with
  its provenance and writes one `media_assets` row per photo in the upload transaction. Purge removes
  the row.
- **Desktop app:** an optional "Photo details" section in the review dialog, shown only when the
  batch holds photos. It carries case number, camera or location, time zone (defaulting to this
  computer's) and clock correction. The values travel as `manifest.media` on photos only.

**Not in this WP** (V4b and later): previewing EXIF in the desktop app, chunked/resumable upload,
the same fields on the web upload form, search over capture time (V3), and video.

## Assumptions

| # | Assumption | Status | Evidence |
|---|---|---|---|
| 1 | Optional upload metadata already has a pattern to follow | **Confirmed** | `governance.parse_upload_governance`: fail-open, invalid fields named in audit, provided-only upsert, keyed on `document_name`; purge removes it (`purge.py`) |
| 2 | Every direct caller of `ingest_upload` passes every `Form` parameter explicitly | **Confirmed, both updated** | `prep.py` submit (passes `manifest.media`) and `documents.py` reindex (passes `None`, which keeps the stored context). An omitted `Form()` default arrives as a Form object, not `None` (comment at `prep.py`, P1-β) |
| 3 | Alembic head is 0023 | **Confirmed** | only `0024_media_assets.py` has `down_revision = "0023"` |
| 4 | Capture time must come from the bytes the appliance received, not from the client | **Confirmed, design decision** | Same stance as the prep bypass re-hashing the source. **This moves plan item V0(d) (EXIF in pre-ingest) to here; Mike doesn't need to build it.** His `images.py` strip-before-model stays as it is. |
| 5 | No new dependency is needed | **Confirmed** | `backend/requirements.txt` has no imaging library. A bounded TIFF/IFD walk (JPEG APP1, PNG eXIf) reads the handful of tags needed. CLAUDE.md §1: ask before adding a dependency, and none was needed. |
| 6 | The kuloko-api image has an IANA zone database (`America/Toronto` resolves) | **NOT verifiable here** | On Windows, tzdata only arrives via psycopg's Windows-only dependency. `python:3.12-slim` is believed to ship OS tzdata. **Checkpoint part A checks it on MUBAI.** Fixed offsets (`-04:00`) work either way. |
| 7 | The manifest change is compatible in both directions | **Confirmed** | The appliance reads manifest keys by name, so an older appliance ignores `media`. An older client sends none, which means no operator fields. `media` is omitted for non-photos and for empty forms, so those manifests are byte-identical. `profile_hash` is unaffected (the manifest isn't part of the profile). |
| 8 | No wireframe change is needed | **Confirmed** | No new screen, route or permission slug. The fields ride `source.upload`. |
| 9 | Node-RED is unaffected | **By construction; needs a run** | The forward to `/upload` is unchanged (same multipart; the stream is rewound after the EXIF head read). CLAUDE.md §6: "unaffected" needs a run, so the checkpoint's C1–C7 go through the live pipeline. |

## Honesty rules implemented

- A camera time with no known offset is stored as local time with `capture_ts` NULL. It is never
  assumed to be UTC.
- Time and offset each record their source (`exif` / `operator`), and `unknown` is explicit.
- IFD0 `DateTime` (last-modified) is never used as a capture time.
- Zeroed or epoch camera dates are rejected (years outside 1990–2100).
- The audit row carries provenance only. It holds no GPS coordinates and no camera make or model.

## Verification on this machine (Windows dev box, no Docker engine)

| Gate | Result |
|---|---|
| `tests/media_unit.py` (new, 44 checks; EXIF built byte by byte, including truncation, garbage and IFD-cycle inputs) | PASS |
| `tests/query_filters_unit.py` | PASS |
| kuloko-api import with the new handler signature | OK |
| `cargo test --lib` (windows-client) | 45 passed, 0 failed (3 new) |
| `tsc` (windows-client app) | clean |
| `ui`: `npx tsc --noEmit` | clean |
| `ui`: `npx vitest run` | 631 passed, 1 failed: the known `query-workspace.test.tsx` failure only |
| Smoke / acceptance suite / retrieval eval / checkpoint | **Not run: no appliance stack on this box. Run on MUBAI.** |
| Hand check, desktop half (2026-10-19, dev build against the remote QA appliance, which runs pre-V4a code) | **PASS:** "Photo details" appeared for a batch of 1 PDF + 2 photos; the batch ingested (JPG and PNG via workstation prep, the blank PDF processed by the appliance as designed). The server half could not be observed there: the QA appliance ignores `manifest.media`. |

## For Mub to run on MUBAI

```
docker compose -p kuloko up -d --build kuloko-api kuloko-api-migrate
UPLOADER=<source.upload account> PURGER=<documents.purge account> \
  bash docs/checkpoint_wp_v4a.sh 2>&1 | tee docs/run-logs/v4a_checkpoint_$(date +%Y%m%d-%H%M%S).log
```

Then run the full regression per CLAUDE.md §4, compared against handoff §9a. Hand check: in the desktop
app, select 1 PDF and 2 JPEGs. Photo details must appear, showing "2 photos". Select only PDFs and
the section must not appear.
