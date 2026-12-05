# WP-PV1: video on the appliance, and what Mike's side needs

*Tery + Claude, 2026-10-28; revised the same day after checking it against the code. Branch
`temilson/video-image-handling`. For Mike (appliance). Mub signs off before video is turned on
for a customer.*

> **Superseded in part, 2026-10-29: read `docs/WP-D127_Docling2127_Assumptions_Confirmed.md`
> first.**
> - The whole stack moves to Docling 2.127 (docling-serve v1.33.0), not just video.
> - Video no longer goes through docling-serve at all. It can't set frame sampling or the speech
>   model, so it is stuck with Whisper `tiny` and one frame every 10 s.
> - Video runs Kuloko's own video profile instead: Whisper large-v3-turbo, scene frames plus a
>   30-second floor, and a face check once a second.
> - The v1.33.0 image has no ffmpeg and no Whisper, so Stage 1 below does not work on it as it
>   stands either.
>
> Stage 1's gate step (§3) still applies.

The desktop app (Kuloko Prep) can now prepare a video on the workstation and hand it to the
appliance. That works end to end against the mock appliance
(`windows-client/app/src-tauri/tests/walking_skeleton.rs::a_video_end_to_end`). This note lists what
the **real** appliance needs before a video can go in, in the order to do it.

**Short version:** Stage 1 (transcripts) can be done now on today's appliance. Stage 2 (frames) needs
a newer docling-serve, plus two design decisions that are ours to make, not Mike's (§2.3, §2.4).

## What the desktop app does with a video, and why the server's version still decides it

The desktop app does not pick its own Docling. It stands in for the appliance's docling-serve, and the
appliance accepts its work only if the appliance would have produced the same thing itself:

- **Version:** `CLIENT_POLICY.accepted_docling_versions` in `backend/kuloko_api/routers/prep.py`
  (from `PREP_DOCLING_VERSION`, default `2.99.0`). A desktop app on any other version is not
  trusted, and the appliance parses the original file itself.
- **Profile:** the desktop app converts with the appliance's published request (`PROFILE_OPTIONS`) and
  must match its hash.
- **Fallback:** whenever the desktop app cannot do it (no Whisper, timeout, too big), the appliance
  parses the original with **its own** Docling.

So **the appliance's docling-serve version decides what a video yields**, wherever it is processed:

| docling-serve runs | A video yields |
|---|---|
| Docling 2.99 (`v1.22.0`, today) | **Transcript only.** In 2.99, `.mp4/.avi/.mov` are an AUDIO format; there is no VideoPipeline. |
| Docling 2.127.0 | Transcript **and** representative frames (VideoPipeline). |

On 2.127 the desktop app runs Docling's VideoPipeline with one change, in
`windows-client/sidecar/memory_video.py`. Stock Docling writes the whole decoded soundtrack to a temp
WAV, which the desktop app must never do. The copy lets Whisper decode the video over a pipe instead.
The samples are **bit-identical** to the stock route, and the document matches stock Docling's
(tests in `sidecar/test_sidecar.py`).

## Stage 1: transcripts, on today's appliance (Docling 2.99)

1. **Confirm docling-serve transcribes a video.** Its default request already lists `audio` in
   `from_formats` (`prep.py`), and on 2.99 that covers `.mp4/.avi/.mov`. Transcription needs Whisper
   and ffmpeg inside the image. From inside the network, post a short `.mp4` to
   `http://docling:5001/v1/convert/file` and check that the Markdown contains the speech. If it fails
   because Whisper or ffmpeg is missing, the image needs them. How to add them is your call; the
   service definition is yours.
   - `.mkv` and `.webm` are **not** AUDIO extensions on 2.99. Expect docling-serve to reject them
     until Stage 2, or leave them out of what you test.
2. **Confirm the live Node-RED flow sends a video to docling-serve.** The flow export in the repo is
   old; the live one is patched by scripts. Any extension filter must let `.mp4 .mov .avi .mkv .webm`
   through. Change it only with a new idempotent patch script, never a hand edit (CLAUDE.md §7.4).
3. **Turn the gate on.** Set `KULOKO_VIDEO_INGEST_ENABLED=true` in `compose/.env`, then **recreate**
   the API container. A plain restart does not pick up a changed environment:
   ```
   docker compose -p kuloko up -d kuloko-api
   ```
   `compose/docker-compose.yml` now passes this variable through (default `false`). Before this
   revision it didn't, and setting it in `.env` silently did nothing.
   - Check that it took: `docker exec kuloko-api env | grep VIDEO_INGEST`, then upload an `.mp4` on
     the web.
   - **Off** (the default): nothing changes.
   - **On:** the web upload and Prep both accept the five video types. Each file is checked against
     its container's own header (`backend/kuloko_api/video_types.py`, tested in
     `backend/tests/test_video_types.py`). Prep's published `accepted_types` follows automatically.
4. **Size.** Video is large. The path has no size cap of ours today:
   - Caddy sets no request-body limit.
   - Prep publishes `max_file_bytes: null`.

   The real limits are disk under `rag-files` and docling-serve's memory and time on a long video.
   Decide whether to set a cap before a customer uploads a two-hour interview.
5. **Desktop runtime.** For Prep to transcribe locally (the bypass), the installed runtime needs
   `openai-whisper` plus the checkpoint the profile names, pre-seeded (`tools/build-prep-runtime.ps1`).
   The Docling 2.99 environment on the dev PC has no Whisper. Without it a video simply falls back:
   the appliance parses it, and nothing is lost.

Stage 1 transcripts are searchable as text. They carry **no timestamps** (see §2.3), so search can
find the video but cannot say *where* in it.

## Stage 2: frames (Docling 2.127.0)

1. **docling-serve on Docling exactly 2.127.0**, the release that has `VideoPipeline`. The desktop
   copy of `_process_video` is pinned to 2.127.0 and refuses any other version rather than patching
   it. If the image you can get ships a different Docling, tell Tery: the copy gets re-taken from that
   version and re-tested. Until then, a mismatched desktop app just falls back to the server.
2. **Move everything that names the version, together:**
   - `compose/docker-compose.yml`: the docling-serve image tag.
   - `prep.py`: `PREP_DOCLING_VERSION` / `DOCLING_VERSION`, and `PROFILE_OPTIONS.engine_version`.
   - `prep.py` `_SERVE_DEFAULT_REQUEST`: regenerate it inside the new image with
     `ConvertDocumentsRequestOptions().model_dump(mode="json")`, as the comment there says. Check
     that `from_formats` includes `video`; if the default omits it, decide whether to add it. The
     hash changes, and old desktop apps fall back automatically.
   - The desktop runtime (`tools/build-prep-runtime.ps1`): rebuilt from the new image's `pip freeze`,
     with that image's model weights.
3. **Timestamps: needs a decision first. Ours, not Mike's.** Checked 2026-10-28 on Docling 2.127:
   `export_to_markdown` drops every time, frames and transcript alike. A frame becomes a bare
   `![Image](data:…)` and a sentence becomes plain text. The appliance's hand-off is Markdown at both
   ends:
   - Prep submits `md_content`.
   - Node-RED takes docling-serve's `md`.

   So "van at 1:14" is impossible as things stand. The times exist only in the DoclingDocument
   (`source: [{kind: track, start_time, end_time}]`). Fixing it means carrying them across the
   hand-off: ask docling-serve for JSON as well (`to_formats`), have Prep send the same, and chunk
   from that. That is a design change to the P1 contract and the chunker, so it needs a brief, not a
   step in this list.
4. **Index the frames.** The Visual Media Search plan §6 is the design: describe each kept frame
   (Qwen, via pre-ingest's describe-image), face-index it, and store it as a moment of its video with
   its time offset. This depends on §2.3.
5. **Size: needs a decision.** Docling embeds frames as full-resolution PNG (it has no resize option),
   and the Markdown carries them as base64, about a third larger again. The mock caps a video at 60
   frames; 60 frames of 1080p come to roughly 150–200 MB before base64. That is far over
   `MAX_EXTRACTION_BYTES` (64 MB, `prep.py`), so today a long 1080p video would fall back to the
   server on every upload. Choose the frame cap, the frame interval and that limit together, or
   downscale frames before they are embedded (a change to the memory-only copy, so it needs re-testing
   for parity).

## Not done yet

- Playing a video back in the app (desktop range streaming, WP-F3M), and video moments in search
  results. Both depend on §2.3.
- A licence check on the vision model that would describe frames: `qwen2.5vl:3b` is research-licensed
  (see the Visual Media Search plan).
