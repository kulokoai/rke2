# WP-OR1 — assumptions confirmed (2026-11-06)

Brief: `WP-OR1_OriginalsStayHome_Kickoff.md` (LOCKED, Tery 2026-11-06). Confirmed against the code at
`dfda560` and the flows deployed on the workstation stack. Tery then asked to "complete the coding and
we'll deploy to real appliance for QA" (2026-11-06). So the one live run still owed (A-1's) is
`docs/checkpoint_wp_or1.sh` §4 on the appliance.

| # | Assumption | Result |
|---|---|---|
| A-1 | Search reads only Qdrant and Postgres. | **Confirmed by reading; the run is in the checkpoint.** Every backend reader of `rag-files/` is listed in A-4, and none is on the search path (`/api/query` → `classified_retrieve` → `/query-classified`). In the flows deployed on the workstation stack (`/data/node-red/flows.json`), a graph walk from each `http in` node finds file reads only below `/upload`. `/query` and `/query-classified` reach no `file in` node and no `fs` call. A live run on the workstation was started (a fixture note was found by search, then its original was moved aside), but it was cut off when Windows restarted. Checkpoint §4 repeats it on the appliance: search, sweep, the same search, the same sources. |
| A-2 | The desktop app knows the real path of every file it uploads. | **Failed as written; resolved.** The app's normal upload is the ported web screen, whose `<input type=file>` gives a `File` with no path (WebView2, like any browser). Only Prep (its own dialog) and the window's drag-drop event see paths. **Resolution, inside the locked scope:** in the app, "choose files" now opens the Windows dialog from Rust (`originals.rs` `pick_originals`). Rust records each path and hands the page the bytes once, by a token, never by path; the same pattern as `photo_drop.rs`. Prep's manifest now carries `location`/`location_kind` too. Not covered: a drag-drop onto the Documents drop zone in the app, which did not reach the page before this WP either. |
| A-3 | The flow moves a file landing/ → pending/ → processed/, and finalize hears of the end. | **Confirmed, with three findings.** (1) The flow **copies** landing/ → pending/ (`route landing`, `conditional PDF split`), so **every upload is kept twice** (landing/ and processed/). (2) A split PDF's pages go pending/ → processed/; the whole PDF stays in landing/ only. (3) A JSON upload goes on as `pending/<stem>.flow.txt`. The sweep removes all four shapes (`originals._original_files`). **Timing:** the finalize reconciler tells a re-upload from a crash leftover by whether a copy already sits in processed/ (the 2026-10-04 lost-upload fix). Removing at finalize would re-open that bug. So the sweep waits until the run has been indexed for 15 minutes, past the reconciler's 10-minute window. |
| A-4 | Every reader of an original after ingest. | **Listed; none is search.** Re-ingest (`documents.reingest`) already refuses with 409 "The original file is not kept on the appliance. Upload it again." Case copy-in (`cases.add_case_document`) already refuses with 409. Download and `?inline=1` give the same 404 as a nonexistent document. Purge moves what exists, and now moves the previews too. A legal hold protects the index and the record, not the file. The video queue reads pending/ before finalize, so it is unaffected. The face queue keeps its own copy until its job ends. `reindex_faces.py` can only re-read what the face store holds (see A-5). Prep is unaffected: its sidecar is keyed by SHA-256. Media EXIF is read from the upload's bytes at upload time. |
| A-5 | Face crops live apart in rag-files/faces/. | **Partly wrong; handled.** A video face is stored as a crop. But a face found in a **document photo** stores the **whole photo** in the face store: a second full copy of the original. With the setting off, the face store now keeps the 640 px preview instead, and each face box is scaled to it (`faces.index_image(stored=…)`, `scale_box`). Faces are still found and described on the full image. |
| A-6 | The video worker knows each frame's time and bytes. | **Confirmed.** `VideoItem.start` and `image_bytes()`. Stills are written per frame (`video_queue._write_stills`). |

## Decisions made while building (inside the locked scope)

- **Previews and stills are made whether or not originals are kept.** The cards look the same either
  way, and with the setting on, the viewer still plays from the appliance.
- **The setting is read at upload time and recorded per upload** (`document_origins.original_kept`). The
  sweep acts on that record, so turning the setting on or off never touches uploads already made.
- **The location is never written to the audit log.** Only its kind is. A folder name can name a case
  or a person, and the audit log has its own readers.
- **"Where is the original?" is asked for on a click** in lists (the Sources panel, image viewers),
  because every read is audited (`document.origin`). It is asked for at once in the video viewer when the
  appliance can't play the video. The "Source not tracked" wording stays: it is about the index date,
  not the file.
- **Download links in lists stay.** They work for older documents and kept originals; for a removed
  original they give the same 404 as a missing document. The viewers hide Download when the appliance
  no longer holds the file.
- **API level 10.**
