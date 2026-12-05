# WP-GPU1 — Kuloko Prep transcribes video on the workstation's NVIDIA GPU

**Date:** 2026-11-06 · **Branch:** `temilson/prep-gpu` (from `MAIN-NEW` @ `22f445f`) · **Status:** BUILT, not yet run on a GPU workstation
**Asked by:** Tery, after Mike Rosen's "what does workstation GPU need" note. Transcription is the
largest share of video Prep time (Tery, 2026-11-06), so Whisper is the target.

## 1. Scope (locked to the part that pays)

| In | Out (and why) |
|---|---|
| Whisper (speech) on CUDA when the runtime has CUDA torch and the PC has an NVIDIA GPU | Frame OCR on GPU: RapidOCR runs on onnxruntime, not torch; `onnxruntime-gpu` + cuDNN is hundreds of MB for a phase that is not the slow one. Stays `device="cpu"` |
| CPU fallback on CUDA out-of-memory, for that video and the rest of the session | YuNet face scan on GPU: pip OpenCV has no CUDA; the model is tiny |
| Device + seconds per phase in the app's log | NVDEC decode: decoding is not the bottleneck |
| A GPU runtime flavour, served by the appliance as pieces | A second runtime served side by side / per-workstation choice (see §4) |

## 2. Assumptions confirmed (read from code, 2026-11-06)

1. **Whisper already follows Docling's accelerator.** `asr_transcriber.py:226` calls
   `decide_device(accelerator_options.device)`; the default is `auto` (`accelerator_options.py`),
   which returns `cuda:0` when `torch.cuda.is_available()`. The native Whisper spec supports CPU and
   CUDA. So with CUDA torch, no Whisper wiring is needed; the sidecar now passes the device
   explicitly only so it can retry on `cpu`.
2. **The runtime is CPU because its venv's torch is the CPU wheel** (`torch_cpu.dll`), not because
   the build strips CUDA: the `cuda` exclusion in `build-prep-runtime.ps1` is the top-level
   `cuda` package (rapidocr's TensorRT engine), not torch's libraries.
3. **CUDA torch carries its own CUDA runtime.** A workstation needs a current NVIDIA driver only,
   no CUDA toolkit.
4. **Size:** CUDA torch is ~2.5–3 GB, past the installer's 2 GB NSIS limit, so a GPU runtime is
   pieces-only (`-Pieces`). The appliance accepts pieces up to 4 GiB
   (`routers/prep_runtime.py: MAX_PIECE_BYTES`) and ignores manifest keys it does not know; the
   desktop downloader has no size cap.
5. **A CUDA runtime still works on a PC without an NVIDIA GPU** (torch reports no CUDA, Docling
   picks the CPU) — so one GPU runtime can serve every workstation, at a bigger download.
6. **Sidecar stderr never reaches a shipped log** (`process.rs`: `debug!`, compiled out of release),
   so the device and timings travel in the response header and the app logs them at `info`.

## 3. What was built

- `windows-client/sidecar/kuloko_video.py` — Whisper device chosen by Docling's own rule
  (`whisper_device()`), passed as `accelerator_options`; on a CUDA out-of-memory (raised, or
  returned as a failed result) the video is redone on the CPU and the process stays on the CPU;
  seconds per phase recorded at each `set_phase`; `timing()` = device, GPU model, fallback, phases.
- `kuloko_prep_sidecar.py` — a prepared video's header carries `timing`.
- `app/src-tauri/src/sidecar/process.rs` — `VideoTiming`; one `info` line per prepared video in
  `%LOCALAPPDATA%\Kuloko\Prep\logs\kuloko-prep.*.log`:
  `video prepared device=cuda:0 gpu=NVIDIA ... cpu_fallback=- total_seconds=... phases=transcribing=..s scenes=..s ...`
  No filename, nothing from the video.
- `windows-client/tools/make-cuda-venv.ps1` (new) — the CUDA twin of `venv-2127`: same packages
  and versions, torch/torchvision from PyTorch's CUDA index (`-CudaIndex`, default `cu126`: torch 2.14 has no cu128 Windows wheel; CUDA 12.6 keeps older drivers and GPUs).
- `build-prep-runtime.ps1 -Gpu` — requires `-Pieces` and a CUDA venv (and a CPU build now refuses
  a CUDA venv); `runtime_id` ends `-cuda`; manifest `accelerator`; fails a piece over 4 GiB;
  the self-test requires Whisper on `cuda` when the build machine has an NVIDIA GPU, `cpu` for a
  CPU build.
- `tools/selftest_prep_runtime.py --expect-device` — prints Whisper's device and phases.

Audio files (not video) also get the GPU through Docling's `auto`, but have no OOM fallback and no
timing line yet.

## 4. Open decision (after the test)

**One runtime for all, or two?** For the test the appliance serves the GPU runtime to everyone
(assumption 5). If it proves out: keep one (simple, every workstation downloads ~3 GB more) or
serve both and let the desktop pick by NVIDIA presence (smaller downloads, two builds to keep
current; needs a desktop + appliance change).

## 5. Test sheet (appliance + real workstations)

**Build (machine with `D:\kuloko-spike`, ideally with an NVIDIA GPU):**
1. `windows-client\tools\make-cuda-venv.ps1` → prints `torch 2.14.x, CUDA 12.x - <GPU name>`.
   (`cu126` by default; `cu130`/`cu132` also carry torch 2.14 but need a CUDA 13 driver and drop older GPUs.)
2. `build-prep-runtime.ps1 -Gpu -Pieces -Venv D:\kuloko-spike\venv-2127-cuda -FFmpeg <ffmpeg folder>`
   → self-test line `whisper device: cuda:0 (...)`; note each piece's MB (python piece must be < 4 GiB).
3. Upload the pieces, then `manifest.json`, on the test appliance (`auto/DEPLOY.md`, "Workstation
   runtime"). The Prep runtime card shows an id ending `-cuda`.

**Per workstation** (one with an NVIDIA GPU, one without if possible):
4. Install the desktop build from this branch; let it fetch the runtime.
5. Prepare the same ~5-minute video on each. Then open the log folder and find `video prepared`.
6. Record: `device`, `gpu`, `cpu_fallback`, `transcribing=` seconds, total. Compare with the same
   video on the CPU runtime (or the GPU-less workstation).

**Pass:** NVIDIA workstation shows `device=cuda:0` and a much shorter `transcribing`; the GPU-less
one shows `device=cpu` and still prepares the video; the appliance accepts the prepared document
(it appears, searchable, with its transcript) on both.

## 6. Verification (Tery's workstation, no GPU run)

| Gate | Result |
|---|---|
| `test_gpu_fallback.py` (new, no Docling needed) | 7 passed |
| desktop `cargo test --lib` | 75 passed (74 + 1 new) |
| PowerShell parse + ASCII check, both scripts | clean |
| sidecar suite against Docling (`test_sidecar.py`), GPU build, GPU run | **not run** — §5 on the appliance |
