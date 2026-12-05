# WP-D127: Docling 2.127 everywhere (server and desktop), assumptions confirmed

*Tery + Claude, 2026-10-29. Branch `temilson/video-image-handling2`. Decision (Tery, 2026-10-28):
the desktop does the processing, including video, and the whole stack moves to one Docling version,
2.127.0, so there is one runtime and one profile. Mike changes the server image; Mub signs off.*

Everything below was measured, not read from release notes, unless it says otherwise. Run logs and
outputs are in `docs/run-logs/wp-d127/` (gitignored).

## 1. The target image

`ghcr.io/docling-project/docling-serve:v1.33.0` is the release that ships **docling-slim 2.127.0**
(releases page; confirmed inside the image). Newer releases exist (v1.38.2 = Docling 2.142). 2.127.0
is the version `windows-client/sidecar/memory_video.py` is pinned to, and the image's
`VideoPipeline._process_video` source is **identical** to the copy that module was taken from.

| | v1.22.0 (today) | v1.33.0 |
|---|---|---|
| docling-slim | 2.99.0 | **2.127.0** |
| docling-core | 2.79.0 | 2.96.1 |
| docling-jobkit | 1.21.0 | **3.6.0** |
| docling-ibm-models | 3.13.3 | 4.0.2 |
| docling-parse | 6.2.0 | 7.19.1 |
| torch | 2.12.0 | 2.14.0 |
| Model weights | 740 MB | 871 MB (adds `docling-layout-heron-onnx`) |

## 2. What the desktop depends on in jobkit still exists

`serve_profile.py` drives the service's own jobkit. All of it is present in jobkit 3.6.0, with the
same signatures: `DoclingConverterManager(Config)` with `artifacts_path` and the four batch/queue
fields, `convert_documents(sources, ConvertDocumentsOptions)`, `get_pdf_pipeline_opts`,
`get_converter`, `_cache_lock`, and `docling.datamodel.service.options.ConvertDocumentsOptions`, which
is still the very class docling-serve validates requests with.

**One change:** jobkit's Markdown recipe (`results.py::_export_document_as_content`) now also passes
`compact_tables=md_compact_tables`. `serve_profile.convert` passes it when the request carries that
field, so the same code is right for both versions.

## 3. Parity: 21 of 22 documents byte-identical

The 25-document test corpus (`tools/make_testdata.py`), converted with the v1.33.0 default request.
**Server:** inside the image, offline, by jobkit's own manager and its own
`_export_document_as_content`. **Desktop:** Windows, `serve_profile.convert`, in an environment
built from the image's `pip freeze` (`D:\kuloko-spike\venv-2127`; only `ray-haproxy`, which is
Linux-only and server-side, could not be installed) with the image's own weights copied out
(`D:\kuloko-spike\models\docling-2127`).

- **21 identical**: every scan, PDF, Office and text format, including OCR on four image formats and
  three scanned PDFs. `corrupt.pdf` fails on both, as it should. Audio, video and containers were
  tested separately.
- **1 different: `text-native-25pp.pdf`.** Same words; the paragraph breaks differ (the server
  merges a page's lines into one paragraph, the desktop keeps them separate). **Not a regression and
  not batching:** the server at the desktop's batch sizes gives its own output unchanged, and on
  **today's 2.99 pair this document also differs** between Linux and Windows. The 2.99 desktop's
  output is byte-identical to the 2.127 server's. It is a Linux/Windows numeric difference in the
  layout model on an evenly spaced synthetic page. The appliance trusts the desktop by profile hash
  and version, not by comparing output, so the effect is slightly different chunk boundaries over
  the same text.

## 4. Findings Mike needs before he upgrades

1. **The stock image cannot do audio or video.** It has no `ffmpeg`, no `ffprobe` and no
   `openai-whisper`, and no Whisper weights. Every audio or video conversion fails as it stands. A
   derived image is needed, as `docling-gpu/` already is: ffmpeg, `openai-whisper==20250625` (the
   version the desktop runs), and the Whisper checkpoint pre-seeded. On an air-gapped box Whisper
   otherwise tries to download its model on first use.
2. **The default `image_export_mode` changed from `embedded` to `placeholder`.** On v1.22 a
   document's Markdown carried its pictures as base64; on v1.33 it carries `<!-- image -->` instead.
   Anything downstream that reads pictures out of docling's Markdown stops getting them. A13 found
   the flow's options blob is ignored by v1.22. Whether v1.33 still ignores it has to be checked
   before relying on the flow to ask for `embedded`.
3. **Other default changes:**
   - `pdf_backend` is now `threaded_docling_parse`.
   - New `from_formats` include `video`, `doc`, `rtf`, `epub` and `xls`, among others.
   - New request fields: `md_compact_tables`, `do_pdf_heading_hierarchy`, `chunking_*`.
   - OCR `auto` now tries `nemotron_ocr` first on Linux. It is not installed in the image, so RapidOCR
     (ONNX) is still what runs, as on the desktop. `tesserocr` is installed but not part of `auto`.
4. **GPU image:** `docling-gpu/Dockerfile` pins torch to a CUDA 12.8 build for MUBAI's WSL driver.
   v1.33.0 brings torch 2.14.0, so that pin has to be redone and the card checked again.
5. **API changes since v1.22** (from release notes, v1.31+ only):
   - Bad options now return 422 instead of 500.
   - The deprecated openapi-3 endpoint was removed.
   - `/metrics` is served only with Prometheus export.

   Check them against the Node-RED flow.
6. **Licences:** every docling package is MIT, as on 2.99. The image still carries `easyocr` 1.7.2
   and with it `python-bidi` 0.6.11 (LGPL), exactly as v1.22 did, so the desktop runtime built from
   it does too. Nothing new, but scan the final derived image with `pip-licenses`.

## 5. Video does NOT go through docling-serve

docling-serve v1.33.0 exposes **no** setting for frame sampling or for the speech model: none of
the 49 request fields, and nothing in docling-serve's or jobkit's own code. Through it, a video
always gets Docling's defaults: **Whisper `tiny`** and **one frame every 10 seconds**. Since the
desktop must produce what the server would, it would be held to the same.

Decision (Tery, 2026-10-29): video gets **Kuloko's own video profile**, on the same Docling 2.127,
published by the appliance and applied by the desktop. It is processed on the server by the video
container Mike proposed, running the same Kuloko module, so a fallback gives the same document. The
settings:

- Whisper `large-v3-turbo`.
- **Two rates:**
  - **Scene frames** for description, taken on every scene change plus at least one every 30 s.
  - **A face check once a second**, with the appliance's own detector: OpenCV YuNet 2023mar,
    MIT-licensed, the same pinned file and SHA-256 as `face-recognition/model_assets.py`.

  Only moments with a face are kept, as face crops with their times, so a long video's upload stays
  small.

Documents keep going through docling-serve's request exactly as above.

### 5.1 Built on the desktop (2026-10-29)

- `windows-client/sidecar/kuloko_video.py` holds the profile, its validation, and the face pass.
- `memory_video.py` gains one marked block, KULOKO (3), which runs only when the options carry the
  profile. With stock options the document is still stock Docling's
  (`test_video_document_is_the_stock_pipelines_document`, which now compares the memory-only
  pipeline with stock directly, with identical plain options).
- **The profile is the `video` object in the appliance's extraction profile,** for either profile
  style. An empty object means all defaults, and its presence is what turns video on. With no
  `video` object the desktop does not decode video at all, and the source goes up alone. The old
  per-field `video_enabled` / `video_frame_*` settings from WP-PV1 are removed.
- **A profile asking for video on a computer that cannot run it is refused at handshake:** missing
  memory-only pipeline, missing Whisper checkpoint, or missing YuNet file or wrong checksum. It does
  not fall back quietly video by video. **Superseded by WP-V5 (2026-10-30):** that refusal would
  have stopped every installed app's documents too, since the installer ships no video models.
  Now VIDEO alone is refused (`video_refusal` in the probe), each video goes up as it is, and the
  appliance's video container prepares it (`WP-V5_Assumptions_Confirmed.md` §3.2). The YuNet file is pre-seeded at
  `<KULOKO_PREP_MODELS>\opencv\face_detection_yunet_2023mar.onnx`, with its MIT licence beside it.
- **Measured on the new fixture `face_clip.mp4`** (`tools/make_testdata.py`): a real face from
  4 s to 10 s, NASA's public-domain portrait that scikit-image ships. It gives exactly one face
  moment, at 4.0 s, score 0.93. The face-free test pattern gives none.
- **The floor walks the timeline.** Wherever the next scene frame, or the end, is more than a floor
  from the last picture, a frame is taken one floor later. The first version (keep a fixed-grid frame
  unless a scene frame is within half a floor) left an 8.4 s gap under a 6 s floor;
  `test_the_floor_leaves_no_gap_longer_than_itself` caught it.

### 5.2 Not built yet: the appliance side (a decision first)

The real appliance must not publish a `video` object until something on it consumes what the
desktop then sends: a Docling JSON document with timed transcript, scene frames and face crops.
Today the Prep hand-off is Markdown (`md_content`) into the Node-RED chunker. Video needs:

- its own hand-off (JSON, kept with its times);
- a consumer that chunks the transcript with times, describes scene frames (pre-ingest's
  describe-image) and face-indexes the face crops (the face service);
- the server-side video worker, Mike's container, running the same `kuloko_video` for fallbacks.

That is the Visual Media Search plan's video stage, and it needs its own brief. Until it lands, the
appliance publishes no `video` object and a video goes up as its source.

**The brief is `docs/WP-V5_VideoMoments_Kickoff.md`** (PROPOSED 2026-10-29, for Mike to ratify; its
face decision is Mub's).

## 6. Other findings on the way

- **The sidecar tests leaked workers.** Tests that started a `Sidecar` directly never closed it. Each
  kept a worker (Whisper loaded, for video) alive to the end of the session, and a full run ran out
  of memory partway through the video tests. An autouse fixture now closes every one.
- **The canary sweep had a stale corpus assumption.** It converted every file in the corpus, and the
  generated corpus also holds containers (`.zip`, `.pst`, which have their own tests) plus
  `corrupt.pdf` and `blank.pdf`, which by design must not convert or hold no canary. Those are now
  skipped explicitly.
- **No environment can open Outlook mailboxes: `pypff` (libpff) is not installed anywhere.** That
  includes the 2.99 and 2.127 environments and the shipped runtime (`build/prep-runtime`). The app
  refuses a `.pst` cleanly ("cannot open Outlook mailboxes on this computer"), and the three mailbox
  tests fail on 2.99 exactly as on 2.127. **Pre-existing, not caused by this WP.**
- **The quick probe is not quick for an ASR-enabled legacy profile** (the mock's). It still runs
  the Whisper deployment check, which imports `transformers` (4.5 s) and `torch` through Whisper
  (2.2 s): about 7 s warm, and a cold start has twice gone past the parent's 60 s probe timeout (a
  walking-skeleton test that passes on a re-run). Pre-existing; the real appliance's docling-serve
  profile does not reach it, and the video check imports nothing heavy. Worth a static checkpoint
  table so the quick form imports neither.
- **`command_surface` must run with `--test-threads=1`.** Its tests share one mock appliance, and
  one sets a forced "unsupported" verdict while others are mid-flight. In parallel, 3 fail.
