# WP-V5: video moments on the appliance — assumptions confirmed, and what was built

*Tery + Claude Code, 2026-10-30. Branch `temilson/video-image-handling2`. Brief:
`docs/WP-V5_VideoMoments_Kickoff.md`. Azure DevOps #61 (this, Tery) and #60 (Mike). Built and
tested on the Windows dev PC with a local Docker engine. **Not on MUBAI and not on QA:** nothing
here is deployed, and §5 lists what only the appliance can show.*

## 1. Decisions taken while building (2026-10-30)

| | Decision | Who |
|---|---|---|
| V5-ζ | Faces seen in a video are indexed into the face store (option b). This is a per-agency switch, `KULOKO_VIDEO_FACE_INDEX`, **off by default**. | **Mub approved** (via Tery) |
| V5-ι | **Motion frames** on a fixed camera (see §3.1). | Tery ("do it all") |
| V5-κ | **On-screen text**: OCR on every kept frame. | Tery |
| V5-λ | **Frames are not stored on the appliance.** Only their text is kept; a result's frame is cut from the original at view time (#45). | Tery |
| V5-ε′ | The video profile is published whenever the gate is on; the container is an opt-in compose profile (brief status block). | build |
| V5-μ | **A desktop that cannot run video loses video, not the profile** (§3.2). | build, a correction of WP-D127 |

## 2. Assumptions (brief §5)

| | Assumption | Result |
|---|---|---|
| A1 | Does Node-RED's `/upload` hold a whole upload in memory? | **NOT MEASURED** — needs MUBAI. Mike's ticket #60 asks for it. Until it is measured, keep test videos small. |
| A2 | Could the stall detector mark a waiting video `stalled`? | **CONFIRMED NO, by reading.** `finalize.py`'s reconciler acts only on `ingest_files` rows in `accumulating`, the state the flow creates once chunks are being counted. A video held in `pending/` by `[video-wait]` has no such row until its sidecar arrives. |
| A3 | `describe-image` speed on 1536 px JPEG frames | **NOT MEASURED** — needs MUBAI (#60). The worker describes frames one at a time; a frame that fails says "(no description available)". |
| A4 | JSON size with JPEG instead of PNG | **Measured on the test clips:** `face_clip` fell from 0.6 MB (PNG) to **0.11 MB** (JPEG q90); the 60-second CCTV clip is 0.17 MB. A real 30-minute 1080p video is still unmeasured; the cap is 128 MiB, and a larger document falls back to the container. |
| A5 | The container's CPU speed | **Measured on the dev PC (Docker Desktop, CPU)**, cold and warm: the 60 s CCTV clip took 66 s cold and 15 s warm; the 6 s speech clip 42 s cold. A real video's speed on MUBAI is part of #60. |
| A6 | Is the live flow the repo's flow? | **CONFIRMED.** Compose seeds `/data/node-red/flows.json` from `appliance/ragtiny.json` on every boot (`compose/docker-compose.yml`, node-red entrypoint). So the patch is applied to the repo file (§4) and deploys when Node-RED is recreated. |

## 3. Findings while building

### 3.1 A fixed camera needs motion frames, and a motion frame needs its peak

On `cctv_clip.mp4`, Docling's scene sampler gives frames at 11 s and 51 s, and the 30 s floor adds
none. The van, on screen from 37 s to 41 s, was in **no kept frame**.
`test_without_motion_frames_the_van_is_missed` proves that.

The first motion rule kept the first changed sample, at 37 s, when only a sliver of the van was on
screen, so the plate was not read. The rule now compares each sample with the last **still**
picture and keeps each burst of motion at its **peak** (39 s, the van fully in view): OCR reads
"KULOKO DINER VAN 4471". A burst longer than `motion_min_gap_seconds` is cut there and the
background re-taken, so a lasting change (a light switched on) cannot count as motion forever.

### 3.2 WP-D127's whole-profile refusal would have stopped every installed app

WP-D127 refused the **whole** extraction profile at handshake when a computer could not run video.
The installer ships no Whisper, no ffmpeg and no face detector (§3.6). So the moment QA turned
video on, every installed app would have refused every file, **documents included**.

Now that the container prepares any video the desktop cannot, a computer that cannot run video:
- reports VIDEO as refused, with the reason (`video_refusal`, a new probe field the app ignores
  safely);
- refuses each video per file, so the source goes up alone and the appliance prepares it
  (`accepted-fallback`, with the reason);
- keeps preparing documents.

`test_a_computer_that_cannot_run_video_still_takes_the_profile` proves it end to end through the
sidecar.

### 3.3 The prep check read whole files

`fs.readFileSync(msg.filepath)` refuses a file over 2 GiB, and its catch sent the file to Docling.
Below 2 GiB, the whole file sat in Node-RED's memory while the flow waited. It now hashes **by
stream** for every file. `[video-wait]` also routes a video without usable text to **failure**,
never to `Read file`.

### 3.4 Face store: labels copied at index time, and purge did not know it

The face store filters on classification and compartment **copied into each point** when it was
indexed, and purge never touched it. For a face that belongs to a video:
- every search result and every crop view is re-checked against **the video's current**
  classification mapping and compartment guard (`faces.video_source_visible`, the predicates
  retrieval uses), so a reclassified or re-compartmented video's faces follow it;
- a video's face points and crops are removed when it is purged or uploaded again;
- the reindex tool keeps a video face's labels and time.

Photo face-imports are unchanged.

### 3.5 OCR models: the check must load them

The user-level `KULOKO_PREP_DOCLING_ARTIFACTS` on this PC still points at the 2.99 weights, whose
RapidOCR files are not 2.127's. The quick check (does the folder exist?) passed, and the failure
came mid-video. `kuloko_video.check` now builds the OCR reader, so a wrong folder refuses the
video before it is opened.

### 3.6 The installer cannot carry video yet — a decision

The desktop runtime zip is 1.16 GB on 2.99. The NSIS installer cannot embed a file of 2 GiB or
more. Adding what video needs would cross that limit:
- Whisper `large-v3-turbo`: 1.5 GB, and checkpoints barely compress;
- ffmpeg and ffprobe;
- YuNet: 0.2 MB.

**So the installed app does not prepare videos.** Per §3.2 it reports that and the appliance
prepares them, which is correct but slower. The options are for Tery and Mub:
- (a) a separate video pack installed beside the app;
- (b) the app fetches the video models from the appliance (local, so air-gap-safe), verified by
  SHA-256;
- (c) a smaller Whisper for the desktop only. This **breaks parity** with the container unless
  both change.

What was done: the runtime's Docling folder is now version-neutral (`models\docling`), and
`build-prep-runtime.ps1` defaults to the 2.127 pair.

### 3.7 ffmpeg licence in the container — for Mub

CentOS Stream 9, the base of the docling-serve image, has no ffmpeg with the H.264 decoder most
`.mp4` files need. `video-worker/Dockerfile` takes it from **RPM Fusion**, a GPL-enabled build. A
shipped appliance image would then distribute GPL binaries, so source availability applies; H.264
also carries patent licensing for commercial distribution. Add it to the `pip-licenses` review
(#60) **before a customer image**. Mike's derived docling-serve image (#60) faces the same
question for audio.

### 3.8 Smaller ones

- **No video length in the rendered text.** The document knows its last moment, not where the
  video ends; a wrong length would be worse than none.
- **The worker sends the shared-volume path,** never its own view of it. Found when a local run
  with a Windows path got a 404 from the container, which correctly refuses anything outside
  `pending/`.
- **kuloko-api's memory limit is 512m → 1g.** A video's document (capped at 128 MiB) is parsed in
  the API, and it is **streamed to disk** at submit, never held whole.
- **`prep.py` moves to Docling 2.127** (docling-serve v1.33.0's default request, dumped from the
  image). **It must ship together with Mike's image upgrade.** Before that, it publishes a
  profile the server does not run. `compose/docker-compose.yml`'s docling-serve tag is Mike's
  definition and was not touched.
- **Pre-existing:** `tests/test_postgres_secret_deploy.py` and `tests/test_windows_install_kit.py`
  fail 21 tests on this Windows PC. The failures are identical on a clean HEAD worktree (Linux /
  Kubernetes scripts).

## 4. What was built

**Desktop (`windows-client/`)**
- `sidecar/kuloko_video.py` v2: motion frames (peak against the background), frame OCR with
  Docling's own RapidOCR, JPEG pictures, `unavailable_reason()`.
- `memory_video.py` KULOKO (3): motion frames before the floor, labelled `motion`.
- `kuloko_prep_sidecar.py`: `video_refusal` in the probe; a video that cannot run is refused per
  file.
- `extraction_profile.py`: no whole-profile refusal for video.
- `tools/make_testdata.py`: `cctv_clip.mp4`.
- `tools/video_preview.py`: shows motion and on-screen text.
- `dev-qa.bat 2127`.
- `build-prep-runtime.ps1` / `selftest_prep_runtime.py` / `commands/mod.rs`: `models\docling`.

**Appliance**
- `backend/kuloko_api/video_profile.py`: the published profile and the document check.
- `video_render.py`: timed text.
- `video_queue.py`: the worker.
- `routers/prep.py`: Docling 2.127, the video key, and video verification (streamed).
- `routers/gateway.py`: clear stale markers and enqueue a video; the response is unchanged.
- `faces.py`, `routers/faces.py`, `routers/purge.py`, `reindex_faces.py`: §3.4.
- `config.py`, `main.py`.
- `scripts/patch-flows-video-wait.cjs`, applied to `appliance/ragtiny.json` (backup written,
  gitignored); `patch-flows-prep-bypass.cjs` leaves it alone.
- `video-worker/` (Dockerfile and server) and the `kuloko-video` compose service (profile `video`,
  internal only, `shared` read-only, 8g).
- `KULOKO_VIDEO_FACE_INDEX` in compose and `.env.example`.

**Tests and record**
- `backend/tests/test_video.py` with real fixtures (`backend/tests/fixtures/video/`: three clips
  and the desktop's own documents for them).
- `tests/video_wait_flow.test.cjs`, and the two image-flow tests updated for the third output.
- New sidecar tests.
- `docs/checkpoint_wp_v5.sh` (for MUBAI).

## 5. Only the appliance can show (MUBAI, then QA)

1. Mike's #60 slice 1: the v1.33.0 image, the flow redeployed (recreate Node-RED), the gate on,
   and the measurements (A1, A3).
2. `docker compose -p kuloko --profile video up -d --build kuloko-video`, then
   `bash docs/checkpoint_wp_v5.sh` (seed `tests/wpp1_setup.py` with `SMOKE_RUN_ID=v5chk` first).
3. Full regression per CLAUDE.md §4, then a §9a record.
4. The rendered-pixels hand check (Cassie / Alba) of a video's answer and, with the face switch
   on, of a face search hit.
