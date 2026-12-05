# WP-VPERF: video preparation speed (notes and measurements)

Kuloko Prep's video conversion (`windows-client/sidecar/kuloko_video.py`,
`memory_video.py`, `frame_captions.py`). The appliance's video worker runs the
same modules (`video-worker/Dockerfile` copies them).

## Where the time went (Belfast, 98 min, workstation RTX 3060 12 GB)

| step | seconds |
|---|---|
| transcribing | 292.9 |
| scenes | 368.5 |
| scanning | 289.9 |
| reading-text | 160.5 |
| describing (330 frames) | 876.0 |
| **total** | **1,988** |

The steps ran one after another. The GPU sat idle through scenes, scanning and
reading text.

## What changed

1. **The frame work runs beside Whisper.** `FramesJob`, a thread, makes one
   software-decoded pass over the video. That pass gives the scene thumbnails,
   the face and motion probe, and each second's sharpness. Every frame's moment
   is then known: the scene pick is the sharpest probe sample in the middle 40%
   of the scene, plus motion picks and floor picks. The frames are grabbed in
   one parallel wave (4 `ffmpeg -ss` runs at a time, scaled inside ffmpeg).
   Before, there were about 330 runs one after another, plus a second decode
   for the scenes.
2. **Each frame's own work starts the moment it exists** (`FrameWork`): its
   JPEG, its OCR (bounded backlog), and its place in the describing queue
   (`CaptionStream`). Results are keyed by the JPEG's sha256, which is how
   `finish()` finds them.
3. **OCR on the GPU.** RapidOCR's PyTorch backend runs on the CUDA torch the
   runtime already ships, with the `.pth` models Docling ships next to the
   ONNX ones (both are in the built runtime). It takes 90 ms a frame against
   460 ms on the CPU, and gave identical text on 40 of 40 frames. It needs
   about 200 MB of GPU memory and runs in the same process as Whisper. When a
   piece is missing it falls back to the CPU; `ocr_device` in the log says
   which ran.
4. **Whisper's Linear and Conv1d weights are stored in half precision**
   (`whisper_ready`). openai-whisper casts each of those weights to the
   input's dtype on every call, and on a GPU the input is float16, so this is
   the same arithmetic. Segments, text and times were identical on 10 minutes
   of speech. Whisper then needs 1.7 GB of GPU memory instead of 3.2 GB, and
   runs 24% faster (35.3 s → 26.8 s).
5. **No per-word timings for video.** Nothing reads them; a transcript is one
   timed item per sentence. openai-whisper finds them with a second alignment
   pass over every window (its Triton kernels fall back to slow ones on
   Windows). Without them Whisper is 43% faster (35.3 s → 20.2 s); with half
   precision as well, 18.9 s. The words were 98.75% identical; most
   differences were number style ("eight" against "8"). A sentence may start
   up to ~0.4 s earlier. This is the one change that alters the output. The
   appliance runs the same code, so the two still agree.
6. **Describing:**
   * **One frame at a time, two requests in flight.** Ollama refuses to run
     this model in parallel ("model architecture does not currently support
     parallel requests", qwen3vl), so the earlier `OLLAMA_NUM_PARALLEL=2` did
     nothing. A second request waiting has its picture prepared while the
     first is answered: 11% faster (2.30 s → 2.05 s a frame). A third adds
     nothing. Running Ollama's bundled `llama-server` directly with 3 slots
     reached 1.82 s, but the captions no longer matched Ollama's (2 of 24),
     and it would depend on Ollama's internals. Rejected.
   * **Flash attention** (`OLLAMA_FLASH_ATTENTION=1`): same captions on 12 of
     12 frames, and the picture is read 17% faster (0.72 s → 0.60 s).
   * **No prompt cache in system memory** (`LLAMA_ARG_CACHE_RAM=0`; Ollama
     passes its environment to its llama.cpp runner). By default the runner
     keeps every finished frame's state, about 200 MB each. It grew to
     13.9 GB in the middle of a video, and Windows ran short of memory: three
     benchmark runs were stopped for low memory on 2026-11-09. Every frame is
     a new picture, so the cache never helped: with it off, the captions were
     the same (24 of 24) and no slower (2.28 s against 2.35 s), and the runner
     stayed at 5.7 GB.
   * **Large GPU (≥ 10 GB, `BIG_GPU_MB`):** the model loads while Whisper
     transcribes, and stays loaded from one video to the next. Loading took
     5–35 s on every video before.
   * **Small GPU:** Whisper's weights leave the card when it finishes
     (`whisper_rest`, about a second each way). Before this, the vision model
     did not fit beside Whisper on a 6 GB card (5,978 of 6,144 MiB used); it
     spilled into system memory and both crawled.
7. **A frame that repeats one sent shortly before takes that frame's results**
   (`REPEAT_MAX_CHANGE`). Typical cases: a static shot's floor frames, a CCTV
   view where nothing moves, a title card held on screen. The test is strict:
   under 0.05% of a 320-px grey copy may change by more than
   `motion_pixel_delta`. That is about a 21 × 21 patch of a 1280-px frame, so
   anything that moves or appears is still described on its own.

## Two findings that shaped the design

* **A GPU decoder beside Whisper made Whisper 25 times slower** (20 s →
  507 s). On Windows (WDDM), separate processes on one GPU take turns very
  coarsely. So the scan and the grabs decode in software, and **no frame is
  described until Whisper is done**, on any GPU. Ollama is a separate
  process. OCR runs inside Whisper's own process, and does not cause this.
* **On the 6 GB laptop, any busy CPU slows Whisper by about 40%**: Whisper
  took 23 s alone and 33.5 s beside the scan, whether the scan ran in a
  thread or in a separate process, at normal or below-normal priority, and
  whatever the GIL switch interval. So it is the hardware: a laptop shares one
  power budget and one memory bus between CPU and GPU. Overlapping still wins
  (the 25 s scan disappears behind Whisper). A desktop workstation should
  lose less. Not yet measured there.

## Measurements (RTX 3060 Laptop 6 GB, 32 GB RAM)

Test films, made by `D:\kuloko-bench\make.sh` and `make2.sh`, never anyone's
footage. Each is 10 minutes, 1080p24, about 3 Mbit/s.

* `film10.mp4`: 30 scenes from 6 sources, a tone for audio.
* `film10s.mp4`: the same picture with 10 minutes of synthesized speech
  (Windows text-to-speech reading project docs).
* `film10d.mp4`: 24 distinct scenes (fractal zooms, automata, title cards
  with text) plus a 2-minute static "CCTV" shot, with the speech track.

| run (describing off) | total | transcribing | scenes | scanning | reading-text |
|---|---|---|---|---|---|
| before, film10 | 133 s | 21 | 66 | 19 | 26 |
| after, film10 | 47–49 s | 20–21 | 27–31 (beside Whisper) | 6–7 | 3–8 |
| after, film10s (speech) | 51–52 s | 38–39 | 25–27 (beside Whisper) | 6 | 3–4 |

Describing, 24 frames, Ollama 0.32.6, qwen3-vl:4b-instruct:

| setting | s a frame | captions |
|---|---|---|
| before (no flash attention, 1 in flight) | 2.78 | — |
| flash attention | 2.60 | same 12/12 |
| + 2 in flight | 2.05 | same 24/24 |
| + prompt cache off (distinct frames) | 2.28 (vs 2.35 with cache) | same 24/24 |

**Still to measure:** a full run with describing on, on `film10d.mp4`. The
run was stopped by the prompt-cache memory growth before the fix. Also the
workstation's numbers on real footage.

## Not done (considered)

* A batched Whisper backend (faster-whisper / CTranslate2, or HF transformers
  with batching) could transcribe several times faster still. It would mean
  new runtime dependencies and a model conversion, and the appliance would
  need the same.
* Fewer picture tokens (a smaller `caption_max_edge`) or shorter answers would
  speed describing directly. Both are profile settings the appliance owns, and
  they change the captions.
