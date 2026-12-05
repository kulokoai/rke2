# WP-V6 — video frames described on the workstation; smaller video documents

Status: built 2026-11-08 on `temilson/access-control`, asked for by Tery after a
lab report from Mike: Prep videos were bounced to the appliance ("The video's
prepared document was larger than this appliance accepts"), and even a video
prepared locally waited minutes while the appliance described every frame.
**Not yet deployed or published.** Needs Mike's WP-V0 sign-off on the model
(below) before a customer box ships.

## 1. What was wrong

1. **The 128 MB cap.** `routers/prep.py` turns away a prepared video document
   over `video_max_extraction_bytes` (128 MB, sized to the API's 1 GiB memory
   limit). Every frame was embedded as a 1536 px JPEG at quality 90, and busy
   footage added a motion frame every 5 s. A long body-worn video passed the
   cap, and the appliance then prepared the whole video itself, Whisper on its
   CPU included.
2. **Description was always on the appliance.** WP-V5 by design: the
   workstation transcribed, sampled, read text and found faces; the
   appliance's pre-ingest described each frame (about 2.6 s a frame on the lab
   appliance, one video at a time for every user).
3. **The vision model's licence.** `qwen2.5vl:3b` is under the Qwen Research
   licence (non-commercial). It must not ship on customer appliances, and
   copying it to workstations would be distribution.

## 2. What changed

**Video profile v3** (`backend/kuloko_api/video_profile.py` =
`windows-client/sidecar/kuloko_video.py` `DEFAULTS`, held equal by
`test_video.py`):

| Setting | v2 | v3 |
|---|---|---|
| `frame_max_edge` | 1536 | 1280 |
| `image_jpeg_quality` | 90 | 80 |
| `motion_min_gap_seconds` | 5 | 15 |
| `max_document_bytes` | — | 2 GiB (= `video_max_extraction_bytes`; Mike raised it from 128 MiB on MAIN-NEW, with the API memory limit to 8 Gi) |
| `caption_model` | — | `qwen3-vl:4b-instruct` |
| `caption_prompt`, `caption_max_edge`, `caption_num_ctx`, `caption_num_predict`, `caption_max_chars` | — | pre-ingest's own (`images.py`) |
| `captioned_frame_max_edge` | — | 640 (the still's size) |

- **The document fits.** Over `max_document_bytes`, the sidecar shrinks every
  frame to 640 px and tries again; if it still does not fit, the conversion
  fails with both sizes in the reason and the row says it.
- **Captions on the workstation** (`sidecar/frame_captions.py`). With the
  runtime's vision piece and a usable NVIDIA GPU, each frame's own JPEG is
  described with the profile's model, prompt and settings. The result goes in
  the picture's `meta.description` (`created_by` = the model) and the frame
  shrinks to 640 px. The runtime's Ollama is started on 127.0.0.1 at a free
  port, with no pull and no prune. A Windows job object ties it to the sidecar,
  so Stop or a crash takes it and its runners along (tested by hard-killing
  the sidecar with the model loaded: GPU memory freed). Every frame is tried,
  however long the video. A frame that fails is skipped. The rest stop only
  after three failures in a row, when the server dies, or near the desktop
  app's own time limit for the video (`kuloko_video.caption_deadline`, which
  mirrors `process.rs`). No piece, no GPU, or one of those stops: the
  frames left are described on the appliance, as before. Never a failure of
  the video. (The first build had a fixed 10-minute budget and stopped at
  the first failed frame. On a 98-minute film that left most frames to the
  appliance; removed 2026-11-08.)
- **The appliance skips captioned frames** (`video_queue.prepare`). It does
  this only for a Prep-verified desktop document, never the container's, and
  only for captions from the profile's model. A malformed caption refuses the
  document. Audit detail gains `described_on_workstation`.
- **Runtime:** an optional fourth piece, `vision-<hash>.zip` (Ollama minus the
  AMD ROCm libraries, plus the model: about 5 GB unpacked). `runtime.rs`,
  `client.rs` and `prep_runtime.py` accept it, and a `current.json` written
  before v3 still reads. `build-prep-runtime.ps1 -Vision <folder>` writes it,
  and the self-test then requires every frame of its test video captioned on
  the build machine's GPU.
- **UI:** the step "Describing frames on this computer…". A sent video that
  went through it reads "Frames described on this computer. The appliance
  describes any it missed, then indexes the video."
- **Appliance model:** `IMAGE_VISION_MODEL` (and the face describer's
  default) is now `qwen3-vl:4b-instruct`, Apache-2.0, in `auto/`, pre-ingest,
  `config.py` and `offline/`. `compose/` is unchanged (workstation stack;
  CLAUDE.md §1).

## 3. Why `-instruct`

The plain `qwen3-vl:4b` tag is the *thinking* build. It reasons before
answering and timed out at 120 s on the first frame (measured 2026-11-08).
`qwen3-vl:4b-instruct` is the same model without the reasoning step. This
matches the Visual Media Search plan's own candidate.

## 4. Measured (RTX 3060 Laptop, 6 GB; 2026-11-08)

- Model fully on the GPU: 3,365 MB.
- Load: 8–12 s with the file cached. It was 60–107 s while two orphaned
  `llama-server` processes from manual tests held 8 GB of RAM; `stop()` now
  terminates the whole job.
- A 1280×720 frame: about 2.7 s (1,197 prompt tokens at ~420 tok/s, then
  ~60–90 output tokens at ~22 tok/s). A desktop RTX 3060 12 GB should be
  faster. The point is less the speed per frame than that every workstation
  now describes its own videos in parallel, instead of one queue on the
  appliance.

## 5. Deploy order

1. `auto/deploy.sh` from this commit: API (profile v3, skip logic), pre-ingest
   (new model; the deploy pulls it, and offline boxes must pre-seed
   `qwen3-vl:4b-instruct`), and the kuloko-video image (v3 module).
2. Build and publish the runtime **from the same commit**, with `-Vision`.
   An old runtime refuses a v3 profile ("Update from the appliance") and
   updates itself at the next start.
3. Existing descriptions keep the old model's text until re-described.

## 6. Open

- **WP-V0:** Mike signs off the model.
- **Licences:** the Ollama binaries are MIT. The model's Apache-2.0 licence
  travels inside its Ollama manifest (license layer).
- **Rendered check** of the new row texts. These need the deploy, a run on a
  GPU workstation, and a screenshot.
- `pre-ingest/test_images.py` was not run here (no venv on this PC has
  PyMuPDF and FastAPI together). The change there is the model string only.
