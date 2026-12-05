# WP-V5: video moments on the appliance (Kuloko's video profile, end to end)

**Status:** **BUILT on the desktop and in kuloko-api, 2026-10-30; not yet on MUBAI.** Proposed
2026-10-29; Tery directed the build 2026-10-30 (Azure DevOps #61; Mike's half is #60). **Mub
approved the face aspects (V5-ζ) on 2026-10-30.** Mike still ratifies the architecture before it is
deployed. What was built, measured and left open: `docs/WP-V5_Assumptions_Confirmed.md`.

> **Decisions recorded 2026-10-30, after this brief was written:**
> - **V5-ζ: Mub approved option (b).** Faces seen in a video are indexed into the face store,
>   behind `KULOKO_VIDEO_FACE_INDEX`, **off by default** per agency. Each video face is
>   re-checked against its video's *current* classification and compartment on every search
>   and every crop view, and is removed when the video is purged.
> - **V5-ι (new): motion frames.** A fixed CCTV camera has no scene changes, so a passing
>   vehicle fell between two 30-second floor frames. The once-a-second face pass now also
>   measures change against the still background. Each burst of motion keeps its peak frame,
>   which is labelled `motion` and described like any frame.
> - **V5-κ (new): on-screen text.** Every kept frame is read with the RapidOCR models Docling
>   ships, covering signs, plates and captions. Each reading becomes a timed entry: "Text on
>   screen".
> - **V5-λ (new): frames are not stored.** Only their text is kept. The verified document is
>   deleted once its sidecar is written. A result's frame will be cut from the original at its
>   time when it is viewed (#45, gated and audited like the original).
> - **V5-ε, changed:** the appliance publishes the video profile whenever the video gate is on,
>   and the container is an opt-in compose profile. The worker checks the container's
>   `X-Kuloko-Video-Version` on every call; a mismatch or an absent container fails that video
>   with its reason. This replaces "publish only while the container matches", which would
>   have changed the profile hash, and every desktop's handshake, whenever the container
>   restarted.
**Branch:** `temilson/video-image-handling2`, on top of `917a694` (WP-D127, desktop half).
**Builds on:**
- `docs/WP-D127_Docling2127_Assumptions_Confirmed.md` §5, which this WP finishes (§5.2 is its
  scope);
- `docs/WP-P1_PrepBypass_Kickoff.md`, the hand-off this WP reuses;
- `docs/Kuloko_Visual_Media_Search_Plan_PROPOSED.md` §6, where this was WP-V5.

**Gated by** `KULOKO_VIDEO_INGEST_ENABLED`, which stays `false` by default.

---

## 0. What this is, in one paragraph

The desktop app can already turn a video into a Docling JSON document with its times kept:
- the transcript, timed;
- scene frames, plus at least one every 30 s;
- a face crop at each moment a face appears.

The appliance cannot use any of it yet. Its hand-off is Markdown, which drops every time. This WP
makes the appliance turn that document into **timed text** that the existing chunker indexes
unchanged. Each frame gets an AI-written description, and each face moment is recorded. So a
question about "the van" finds the moment, and the answer can say "at 00:01:14". When the desktop's
document is unusable, the appliance makes the same document itself, with the same code, in Mike's
video container. **No new collection, no new chunker, no new permission, and the upload response
does not change.**

## 1. Facts this rests on (read from the repo 2026-10-29, not assumed)

1. **The hand-off is a one-shot sidecar.** `prep.py` verifies a submission and writes
   `meta/<name>.prep.json` (`md_content`, `source_sha256`, …) **before** it forwards the source. The
   flow's `prep check` node (`scripts/patch-flows-prep-bypass.cjs`) then does the following:
   - it consumes the sidecar;
   - it re-hashes the pending file;
   - on a match, it feeds `md_content` into `extract + chunk`.

   Anything else goes to `Read file`, which sends the file to docling-serve.
2. **The upload response is the flow's own reply, passed through** (`gateway.py::ingest_upload`,
   C5.1 §3, pinned). So a video must still be forwarded at upload time. Holding it back in the API
   would change that response.
3. **The poller already leaves files on disk when they must wait.** `function 1` has the
   `[image-ingestion-pacing]` rule: it returns `null`, and the file stays in `pending/` until a later
   tick. A video can wait the same way.
4. **The prep check reads the whole file to hash it:**
   `crypto.createHash('sha256').update(fs.readFileSync(msg.filepath))`.
   - **Over 2 GiB, Node refuses** (`ERR_FS_FILE_TOO_LARGE`). The catch sends the video to
     docling-serve, which on v1.33.0 has no ffmpeg (WP-D127 §4.1), so the video fails.
   - **Under 2 GiB, the whole video sits in Node-RED's memory**, and the flow is blocked while it
     hashes.

   This WP fixes both (V5-γ).
5. **The chunker splits on blank lines,** packs blocks up to `MAX = 1800` characters with a
   200-character overlap, and slices longer blocks blindly. A time mark at the head of a long block
   would be missing from that block's later slices. So the renderer keeps every entry under `MAX`
   (V5-β).
6. **The chunker's thin-text rule retries through Docling** unless the result is marked final
   (`ocr_pass: true` sets `_doclingOcrAttempt = "ocr"`). A short video transcript would otherwise be
   "retried" by sending the video to docling-serve.
7. **The stall detector** (`finalize.py`) marks a file `stalled` after 15 minutes without progress,
   three strikes. A long video waiting for a CPU transcription trips it unless the wait is reported
   as progress (assumption A2).
8. **Faces today are indexed only on purpose.** `POST /api/faces/ingest` (photos someone chooses to
   import for face search) writes SFace embeddings to the Qdrant `faces` collection and AI-written
   face descriptions to `frdescription`. No ordinary document upload is face-indexed. Indexing every
   uploaded video's faces would be a **new kind of biometric processing**, not more of the same
   (Visual Media Search plan §5).
9. **The desktop's video document** (captured by the mock as `extraction.json`) is a DoclingDocument
   in which:
   - each transcript text carries `source: [{kind: "track", start_time, end_time}]`;
   - each picture carries a track source with an `identifier` of `scene:N`, `interval` or `face`;
   - each image is embedded as a `data:` URI.

   Today the frames are PNG.

## 2. Locked foundations this builds on (unchanged)

- **The appliance decides; the desktop only proposes** (P1). Every check is redone on the appliance.
  Fallback is never rejection.
- **One enforcement predicate.** Video chunks are ordinary `rag-*` points with the video as their
  `source`. The existing clearance and compartment predicate covers them with no new code.
- **Flows change only through a new idempotent patch script with a timestamped backup**
  (CLAUDE.md §7.4). Node-RED function nodes have no `fetch`.
- **New services follow the pre-ingest sidecar pattern** (CLAUDE.md §7.6): internal network only, a
  healthcheck, resource limits, no host ports.
- **"Does a 5-user appliance need this?"** No new collection, no new permission slug, no message
  broker. The queue is a directory, as `face_queue.py`'s is.

## 3. Decisions

**V5-α: The hand-off for a video is Docling JSON, verified as P1-δ, plus a structure check.**
A Prep submission for a video carries the desktop's JSON as `extraction`. Every P1-δ check applies:
- token;
- source hash;
- extraction hash;
- Docling version;
- profile hash. The profile now includes the `video` object.

It must also pass a structure check:
- it parses as JSON with `schema_name: "DoclingDocument"`;
- every text and picture has a track source with `0 ≤ start ≤ end`;
- picture identifiers are only `scene:N`, `interval` or `face`;
- images are `data:image/png` or `data:image/jpeg`, and decode.

Anything else is `accepted-fallback` with its reason. A verified JSON is stored as
`meta/<name>.video.json`. That is a different name from the sidecar, so the flow never consumes it
directly.

**V5-β: The appliance turns the document into timed text; the chunker does not change.**
A deterministic renderer, `backend/kuloko_api/video_render.py`, writes Markdown in which every
entry carries its time. Times are `HH:MM:SS` from the start of the video. Entries are separated by
blank lines and each one is kept under the chunker's `MAX`. Long speech is split at sentence
boundaries, and each part keeps its own time.

```
Video: interview.mp4 (length 00:12:04)

[00:00:00–00:00:06] Speech: I saw the van turn onto Elm Street.

[00:01:14] Scene (AI-written description, verify against the video): a yellow van at a gas
station pump at night, one person beside the driver's door.

[00:01:16] A face is visible.
```

Why text and not new payload fields:
- the chunker, embeddings, BM25, the compartment predicate and the answer's citations all work
  unchanged;
- the model can quote the time.

Seeking to the moment in the player (WP-F3M) reads the same `[HH:MM:SS]` marks back out of the
cited chunk.

**V5-γ: The flow holds a video until its sidecar exists, and never sends a video to docling-serve.**
A new patch script, `scripts/patch-flows-video-wait.cjs`, makes three changes.

In `function 1`:
- a video in `pending/` with neither a sidecar nor a failure marker (`meta/<name>.video-failed`)
  is left on disk, using the existing pacing idiom.

In the prep check:
- it hashes **by stream** (`fs.createReadStream` into the hash) for every file, not only videos;
- a video whose sidecar is missing or does not match goes to **failed** with its reason, **never** to
  `Read file`;
- the sidecar's `parser` field, if present, becomes `msg._parser`.

The sidecar's `ocr_pass: true` makes the video's text final, so the thin-text rule never retries it
through Docling.

**V5-δ: One worker, two sources of the document.**
A worker in kuloko-api (`video_queue.py`, the `face_queue.py` idiom: a filesystem queue under
`shared`, `worker_loop` started by the API) takes each video that `ingest_upload` enqueued when the
gate is on, in four steps.

1. **Get the document.**
   - If the desktop's JSON was verified, use it.
   - Otherwise, call the **video container** (V5-ε) on the pending file. Before using the result,
     re-hash that file, which must match the upload's hash.
2. **Describe each `scene:N` and `interval` frame** with pre-ingest's `/v1/describe-image`, as images
   already are. If a description fails, its entry says "Scene (description unavailable)" and its
   time stays. A video is never silently dropped.
3. **Faces,** as V5-ζ decides.
4. **Write the sidecar** with:
   - the rendered `md_content`;
   - `source_sha256` and `ocr_pass: true`;
   - `parser` set to `prep-video` (the desktop's document) or `appliance-video` (the container's).

If the worker runs out of retries, it writes `meta/<name>.video-failed`, and the flow releases the
file as failed.

**V5-ε: Mike's video container runs Kuloko's code, not its own.**
`kuloko-video` is built from `docling-serve:v1.33.0` (Docling 2.127.0) plus:
- ffmpeg;
- `openai-whisper==20250625` with `large-v3-turbo` pre-seeded;
- `opencv-python-headless` with the YuNet file at its pinned SHA-256.

It copies `windows-client/sidecar/kuloko_video.py` and `memory_video.py` **from the same commit**,
so a fallback gives the same document as the desktop.
- **Internal-only API:** `POST /v1/convert {"path", "video"}`, which returns the JSON.
- **Health:** `GET /health` reports the Docling version, `kuloko_video.VERSION` and the detector
  SHA-256.
- **Storage:** it mounts `shared` **read-only**.
- **CPU only by default.** The GPU is the mode-lock's, never a service's (CLAUDE.md §10). See V5-θ.

The appliance publishes the `video` object only while this container reports a matching
`kuloko_video.VERSION`. Otherwise the desktop's document and the fallback could differ.

**V5-ζ: Faces in video. MUB DECIDES.** Two options:
- **(a) Detection only. Recommended for this WP.** Each face crop becomes a timed entry, "A face is
  visible". No embedding is computed and no crop is stored, so the face store is untouched.
  "When is someone on camera?" works, and searching for a particular person does not.
- **(b) Also index each crop into `faces` and `frdescription`,** with the video as the source and the
  time in the payload. A face search could then return "this person at 00:01:16". It extends face
  recognition from chosen photos to every uploaded video, which the plan's §5 says needs the
  agency's own privacy impact assessment (PIA), a per-agency switch, and Mub's sign-off.

If (b): it is off by default, behind its own setting (`KULOKO_VIDEO_FACE_INDEX`), indexed through the
existing `faces.index_image` path under the video's classification and compartment, with
every point audited.

**V5-η: Size.** Frames embedded as PNG make the JSON large. 1536-pixel frames are roughly 1–3 MB each.
A 30-minute video at the 30 s floor plus scene changes is about 100 frames, so 100–300 MB. That is
**an estimate, measured in A4.** Two changes:
- the desktop (and so the container, which runs the same code) re-encodes frames and crops as
  **JPEG, quality 90**, at roughly a tenth of the size. Both run the same code, so parity holds by
  construction; the sidecar tests re-check it;
- a video gets its own cap, `MAX_VIDEO_EXTRACTION_BYTES`, proposed at **256 MB**. A larger document
  falls back to the container, as any oversized extraction already does.

**V5-θ: Where the fallback's speech recognition runs.** It runs on CPU by default:
`large-v3-turbo` at roughly real time on CPU, which is **an estimate, measured in A5**. The desktop
is the main path, and the fallback is the exception. Using the GPU would mean joining the
mode-lock, which is not in this WP.

## 4. Out of scope

- Playing a video and seeking to a moment (WP-F3M).
- A results grid of video moments (WP-V3b).
- SigLIP fingerprints of frames (WP-V2).
- A size cap on the upload itself (WP-PV1 §4, still open).
- Re-describing a video when the vision model changes.
- Moving the Qwen describer to an Apache-2.0 model is **WP-V0 (Mike) and a hard dependency**:
  this WP sends many more frames through it, so it must not ship on `qwen2.5vl:3b`'s
  non-commercial licence.

## 5. Assumptions to confirm before building (write `docs/WP-V5_Assumptions_Confirmed.md`)

- **A1:** Node-RED's `/upload` node. Does it buffer a whole upload in memory (multer memory storage)?
  Measure it with a 2 GB file. If it does, the cap on video size is Node-RED's memory, and that is a
  finding for Mike before any customer video.
- **A2:** The stall detector against a long wait. Find what counts as progress, and make the worker
  report it, or exempt a video with a live job. A video must never be marked `stalled` while its
  job is running.
- **A3:** `describe-image` accepts JPEG frames at 1536 px. Measure the seconds per frame on MUBAI,
  in serve mode and in ingest mode. That sets how long a 100-frame video takes. The plan's §3c
  serve-mode policy applies.
- **A4:** The size of the JSON for a real 30-minute 1080p video, PNG against JPEG. V5-η's numbers
  are estimates until this is measured.
- **A5:** The container's CPU speed with `large-v3-turbo`, as a multiple of real time, on MUBAI.
- **A6:** The live flow, not the repo's export, still has the `function 1` and prep-check node ids
  the patch anchors on (the export in `appliance/` is old). If not, the patch refuses rather than
  guessing.

## 6. Who builds what

| Part | Owner |
|---|---|
| `prep.py`: publish the `video` object when the gate is on and the container matches; V5-α verification and `MAX_VIDEO_EXTRACTION_BYTES` | Tery |
| `video_queue.py`, `video_render.py`, and the `ingest_upload` enqueue for video when the gate is on | Tery |
| Desktop: JPEG frames and crops (V5-η); re-run the sidecar suite | Tery |
| `scripts/patch-flows-video-wait.cjs`, plus its fixture test | Tery writes it; **Mike applies it to the live flow** and checks A6 |
| The `kuloko-video` container: Dockerfile, compose entry in the existing style, healthcheck | Mike |
| The docling-serve v1.33.0 derived image (WP-D127 §4) | Mike |
| V5-ζ | Mub |

## 7. Acceptance

1. **Desktop path.** `face_clip.mp4` through Prep gives `accepted-bypass`. Its chunks in
   `rag-<class>` carry:
   - `[00:00:04]` with a face entry;
   - a scene entry with an AI-written description;
   - parser `prep-video`.
2. **Fallback path.** The same file uploaded on the web gives the same entries, with parser
   `appliance-video`. The rendered Markdown is byte-identical to the desktop path's once the
   descriptions are stubbed, which proves that both sources give the same document.
3. **Tampered JSON** (the extraction hash does not match) gives `accepted-fallback`, and the video is
   still indexed, through the container.
4. **A video never reaches docling-serve.** A video with no sidecar and no job is released as
   **failed** with its reason. The docling-serve log shows no request for it.
5. **A video over 2 GiB** is hashed by stream, with no `ERR_FS_FILE_TOO_LARGE`, and Node-RED's
   memory stays flat while it hashes.
6. **Compartments, paired.** A compartmented video's moments:
   - are found by Cassie (positive control first);
   - are absent for Alba, with the same response as a video that does not exist (D4);
   - are hand-checked in rendered pixels for both.
7. **The gate off** changes nothing: no `video` object in the profile, and a video is refused as
   today.
8. **V5-ζ, if (b):** with `KULOKO_VIDEO_FACE_INDEX` off, nothing is written to `faces`. With it on,
   each crop is a face point with the video's classification and compartment, under the same
   Cassie/Alba pair.
9. `POST /api/ingest/upload`'s response body is byte-identical before and after, for a document
   and for a video.
10. Full regression per CLAUDE.md §4, with the record added to handoff §9a.

## 8. Checkpoint

`docs/checkpoint_wp_v5.sh`. Every refusal or absence is paired with its positive control. Audit
assertions use an `id` watermark, never a `ts` window. Fixtures come from
`windows-client/tools/make_testdata.py` (`face_clip.mp4`, `canary_clip.mp4`, `silent_clip.mp4`).

## 9. Commit message (exact)

```
WP-V5: video moments on the appliance

A video's Docling JSON (the desktop's, verified as P1-delta, or the
kuloko-video container's from the same kuloko_video code) is rendered as
timed text and handed to the existing chunker through the prep sidecar.
Scene frames are described by pre-ingest; face moments per V5-zeta. The
flow holds a video until its sidecar exists, hashes by stream, and never
sends a video to docling-serve. Gated by KULOKO_VIDEO_INGEST_ENABLED.
```

(Built with the 2026-10-30 additions in the status block above. The commit message is kept as
written. The commit body lists the additions.)
