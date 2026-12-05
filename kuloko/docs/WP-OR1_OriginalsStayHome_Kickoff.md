# WP-OR1 — Originals stay home (kickoff brief)

**Status: LOCKED — Tery, 2026-11-06.** Option A (the desktop app plays the original from where it
lives). Q-1 yes · Q-3 a setting · Q-4 nothing for existing documents · Q-5 allow (§8). The
assumptions in §2 are confirmed in `WP-OR1_Assumptions_Confirmed.md` before any code.

**BUILT 2026-11-06** (handoff §9a "WP-OR1"). As built, beside this brief:
`WP-OR1_Assumptions_Confirmed.md`. A-2 failed as written: the app's upload screen never saw a path. It
was resolved by having the app's own dialog pick files, so paths are recorded. Originals are removed
by a sweep 15 minutes after indexing, not at finalize: the reconciler's re-upload check needs the
processed/ copy for 10 minutes. The face store keeps a preview, not the whole photo. Appliance QA:
`docs/checkpoint_wp_or1.sh`.

## 1. In plain words

**Today:** every uploaded file is kept on the appliance, in `/mnt/data/shared/rag-files/processed/`,
for good. That includes PDFs, photos and whole videos. A photo in a result is the full original
scaled down by the browser. A video plays from the appliance's copy (`GET /api/documents/{name}`).
Even a purge only moves the file to `rag-files/purged/`.

**Wanted (Tery, 2026-11-06):** the appliance does **not** keep the documents themselves. Search
works exactly as now. Results still show pictures: the yellow van, faces, the moment in a video.
Someone who wants the original is shown **where it lives**, and the desktop app can play or open it
from there.

**The hard rule:** this change does not alter search results in any way. Same hits, same order, same
text, same access decisions. Only what a result card displays, and what happens when someone clicks
it, can change.

## 2. Assumptions to confirm before any code (`WP-OR1_Assumptions_Confirmed.md`)

| # | Assumption | Why it matters |
|---|---|---|
| A-1 | Search reads only Qdrant and Postgres. No search, rerank or answer step opens a file under `rag-files/`. | It's what makes the hard rule achievable. Prove it with a run: search with `processed/` renamed away. |
| A-2 | The desktop app knows the real path of every file it uploads. It picks files with `dialog:allow-open`, and Rust reads and sends the bytes (`api_proxy.rs`, `appliance/client.rs`). | Path capture happens in the desktop app. A browser never reveals a path. |
| A-3 | The flow moves a file `landing/ → pending/ → processed/`, and `routers/finalize.py` hears about the end (`processed_path`). | Where to make the preview and remove the original, without editing flow JSON (CLAUDE.md §7.4). |
| A-4 | List every reader of an original after ingest: re-ingest, split-PDF page files, purge, legal hold, the video queue retry, the face queue, `reindex_faces.py`, Prep's verified-document path. | Each one breaks or changes when the original is gone. None of them may be search. |
| A-5 | Face crops already live apart, in `rag-files/faces/`, and search shows them, not the original. | Faces keep working with no change. |
| A-6 | The video worker knows each frame's time and can save a still for the frames it describes. | The fallback picture for a video result. |

If A-1 fails, **stop and report**: the hard rule can't be met as designed.

## 3. Scope

### 3.1 What the appliance keeps

| Kind | Kept | Removed after ingest succeeds |
|---|---|---|
| Photo | A **preview**: long side 640 px, JPEG, metadata stripped | The original |
| Face | The face crop (as today) | n/a |
| Video | One **still** per described frame (or per indexed moment), small JPEG | The video |
| PDF, Word, other | Nothing beyond the index | The original |
| Every document | **Location** (the path as recorded, §3.2), **SHA-256**, size, original file name, recorded-by | n/a |

Previews and stills sit under `rag-files/previews/`, keyed by document identity (WP-AC2). They're
served by a new `GET /api/documents/{name}/preview`, which applies the **same gate as the download**:
the same level and topic checks, the same byte-identical 404, and an audit row
(`document.preview`). A failed or refused ingest keeps its file in `failed/`, as now, so an
administrator can see why it failed.

**A yellow van in a video (Tery, 2026-11-06).** It's found today and it stays found: the video worker
describes sampled frames ("[1:21] Scene: a yellow van parked…"), and that timed text is what search
matches. So the hit, its time and its excerpt are unchanged. What changes is the card. Today a video
moment shows a film icon and "1:21" (`SearchResults.tsx:520`). It will show the still for that
moment, the frame the description was written from. The still is chosen by the hit's own `moment`, after
search has answered, so it can't change what is found. Clicking it opens the original at 1:21 in the
desktop app, or shows the larger still plus "Copy path" in a browser.

### 3.2 The location record

- **Desktop app:** Rust records the full path at the moment the file is picked. A mapped drive
  (`Z:\…`) is converted to its network form (`\\server\share\…`) where Windows can do so, because a
  drive letter means nothing on a colleague's machine. A local path (`C:\Users\…`) is recorded
  as is, flagged "on this computer only".
- **Web browser:** the location is "Not recorded" unless the uploader types one. The field is
  optional free text, marked as typed by the uploader.
- **The location is sensitive.** A folder name can reveal a case or an informant. It is returned
  only to someone who passes the document's gate, in the same response as the details. Anyone else
  gets the same 404 as for a document that doesn't exist (D4).
- Stored in a new table, `document_origins` (document id, location, location_kind
  local/network/typed/none, sha256, size_bytes, recorded_by, recorded_at). It's append-only: a
  corrected location adds a row, and the latest row wins.

### 3.3 Opening the original (option A)

**Desktop app.** On a result or in the Sources panel, **"Open original"**:
1. The UI asks Rust to open the document, giving its **identity, not a path**. Rust asks the appliance
   for that document's location and fingerprint, using the same gate. The UI never hands Rust a path,
   so a compromised page can't make the app read an arbitrary file.
2. Rust reads the file, hashing it as it reads (`sha2` is already a dependency), and hands the bytes to
   the page as a `blob:`, as the appliance video is today. The CSP already allows `media-src blob:`.
   Videos start at the matched moment. The 512 MB in-place cap stays. Above it, the app offers
   "Open in Windows", which uses the existing `opener:allow-open-path` but can't jump to the
   moment.
3. Only video and image types play in place. Any other type opens in its Windows program.
4. **Fingerprint check:** if the hash differs from the one recorded, the app shows "This file has
   changed since it was indexed" next to the player and doesn't hide it. If the file isn't there:
   "The original isn't at this location any more", and the still or preview is shown.
5. The app reports `document.original.opened {at, fingerprint_matched}` to the appliance. This is
   advisory: anyone can copy the path into Explorer, and the file server's own access log is the
   record for that.

The frontend still gets **no `fs` capability**. Reading stays in Rust behind a single command that
accepts only a document identity. That keeps the capability file's "no fs" promise and the no-egress
chokepoint as they are.

**Web browser.** It shows the preview or still, the location, and **"Copy path"**. Nothing plays from
the original.

### 3.4 Downloads

"Download" disappears where there's no original, replaced by "Open original" (desktop) or "Copy
path" (browser). `GET /api/documents/{name}` keeps its gate and returns the same 404 for a document
whose original is gone. That's the same answer as "doesn't exist", so it isn't a new oracle.

## 4. What this costs (Tery has seen these, 2026-11-06)

1. **No re-processing without the file.** "Re-ingest" needs the original uploaded again. The screen
   says so instead of failing.
2. **The audit trail of viewing the original is advisory** (§3.3 step 5).
3. **The appliance is no longer the evidence store.** If the original is moved or deleted at its
   location, the fingerprint can show a replacement isn't the same file, but it can't bring the
   original back. A legal hold protects the index and the record, not the file. The hold screen
   says so.
4. **Turning face search on later can't scan old photos.** Faces are found from the original at
   ingest time, so `reindex_faces.py` and any future backfill can only re-read photos that are still
   kept (see Q-3).

## 5. The hard rule, made testable

- Retrieval eval: `GATE: GREEN`, `0 fail`, `0 skipped`, with **identical per-question hits** before
  and after (store the before-run's ranked sources and diff them).
- A new checkpoint search fixture covers a yellow van photo, a face and a video moment. It runs as
  an inside account and as an outside account, before and after the originals are removed. The
  search response bodies must be **equal**, except for the new preview fields on the card.
- A-1's run: search still answers with `processed/` empty.

## 6. Out of scope

- The appliance reading from the file server (option B, rejected 2026-11-06).
- Moving or renaming files at their location, or watching a folder for changes.
- Anything for documents ingested before this WP (Q-4): no previews, no removal, no location.
- Any change to retrieval, chunking, embeddings, the answer prompt, or refusal sentences.

## 7. Build outline (after the assumptions are confirmed)

1. Migration: `document_origins`. The app role gets INSERT and SELECT only.
2. Upload: an optional `location` part. The desktop sends the recorded path and fingerprint.
3. Previews and stills: made where the photo is already decoded (pre-ingest / face path) and by the
   video worker. Served from the new gated preview route.
4. Removing originals: done in `finalize.py`, after the index write is confirmed, never in the flow
   JSON. If a flow change turns out to be unavoidable, it goes in a new idempotent
   `scripts/patch-flows-*.cjs` with a backup.
5. UI: result cards and Sources use the preview route. "Open original" / "Copy path"; the location
   line replaces "Source not tracked".
6. Desktop: the `open_original(document_id)` Rust command, the hash-while-reading check, and
   mapped-drive conversion.
7. Checkpoint `docs/checkpoint_wp_or1.sh` covering §5, plus a rendered-pixels hand check on desktop
   and phone (Cassie sees the location and opens the file; Alba gets nothing).

## 8. Decisions (Tery, 2026-11-06)

- **Q-1. Previews and face crops stay on the appliance: yes.**
- **Q-2. Video: play from the original in the desktop app (option A); a still otherwise.**
- **Q-3. A setting:** `documents.keep_originals`, shown as "Keep original files", default **No**. With
  it on, the appliance behaves as today: it keeps the original, plays from it, allows re-ingest and
  face backfill. With it off, §3 applies. The location and fingerprint are recorded either way.
- **Q-4. Existing documents: nothing.** "We don't need backwards compat." No migration, no previews
  made for them, and no originals removed. They stay exactly as they are, served as today. The UI
  falls back to today's behaviour for any document with no preview.
- **Q-5. Browser uploads with no location: allowed**, recorded as "Not recorded". The uploader may
  type one.
