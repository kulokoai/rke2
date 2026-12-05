# Kuloko — Visual Media Search — PLAN v2 (PROPOSED)

*Drafted 2026-10-19 by Tery for Mike Rosen. v2 supersedes v1 of this file and builds on Mike's commit
`6d98bef` "process images" (`origin/infra`). Not locked: decisions in §9 go to Mub.*

**The target query:** *"Show me all images/videos with a yellow van on the evening of October 18, 2026."*

---

## 1. Summary

1. **Mike's describer stays as layer 1.** Qwen writes a text description, nomic-embed indexes it, and
   it works with the Tauri prep path. It lives in **pre-ingest**, and the rest of the media work goes
   there too. We are not adding a separate media sidecar.
2. **Four fixes before it ships** (§3). The biggest: `qwen2.5vl:3b` is under the **Qwen Research
   Licence (non-commercial)**. Swap it for `qwen3-vl` (Apache-2.0).
3. **Add layer 2, visual fingerprints (SigLIP 2).** A description only contains what the model chose
   to mention. Fingerprints find "yellow van" even when the caption says "gas station at night".
4. **Add capture time from EXIF** (read before the strip that `images.py` already does). Without it,
   "evening of Oct 18" can't work.
5. **Face recognition** (§5): the models really are tiny, but they do a different job. They match
   faces; they don't describe scenes, so they can't replace Qwen. Matching is legally sensitive in
   Canada. v1 does face *detection* only; matching is a Mub/customer decision.
6. **Video comes after images work**, as keyframes through the same two layers.
7. **Work split:** Mike takes the appliance ingest side (pre-ingest, flows, models, Qdrant). Tery
   takes the Tauri client, the kuloko-api query/thumbnail endpoints, and the UI.

## 2. What `6d98bef` does (confirmed by reading it)

```
image → pre-ingest /v1/describe-image → Ollama qwen2.5vl:3b → text description
      → appended to OCR text ("Visual description (AI-generated; verify…)")
      → chunker → nomic-embed (768-d) + BM25 → Qdrant rag-<class>
```

Good, and keep it:
- the local-only URL lock and `:cloud` refusal
- the decompression-bomb guard
- the EXIF strip before the model
- fall back to OCR on any failure
- an idempotent patch script with backup and fixture tests

**Prepped images are covered:** the prep-bypass node (`prep001bypasscheck`) feeds the same chunker
that holds the merge, so desktop-app uploads also get descriptions. Captions use the parent's
`source`, so the existing compartment predicate covers them unchanged.

## 3. Fixes before it ships (WP-V0, Mike)

| # | Problem | Fix |
|---|---|---|
| a | **Licence.** `qwen2.5vl:3b` is under the Qwen RESEARCH LICENSE (§2.b: "If you are commercially using the Materials, you shall request a license from us"). | Use `qwen3-vl:8b-instruct` (6.2 GB q4) or `qwen3-vl:4b-instruct` (3.3 GB q4). Both are Apache-2.0. The WP-V1 benchmark picks between them. |
| b | **Batch drop.** Concurrency 1 with a 1 s queue wait, while uploads forward 4 at once (`INGEST_MAX_INFLIGHT=160`). Image 2+ gets `busy`, falls back to OCR, and a photo with no text is then **silently skipped as empty**. | Wait for a slot (queue ≈ timeout), or mark the image "description pending" and retry. Never skip silently. **Test: 10 textless photos at once, all 10 described.** |
| c | **GPU / reloads.** `keep_alive: 0` loads and unloads the model *per image*, in serve mode, beside the chat model. | Keep the model loaded for the length of a batch. Decide the serve-mode policy: the 4b fits beside the 14B chat model (13 GB), but not beside the 14B+7B pair (21.5 GiB). Otherwise defer descriptions to ingest mode. |
| d | **Capture time thrown away.** The EXIF strip is correct for the model, but nothing reads EXIF first. | **Done in WP-V4a (Tery), no change needed from Mike.** kuloko-api reads EXIF from the uploaded bytes and stores it in `media_assets`. |

## 4. Layer 2: visual fingerprints (SigLIP 2)

**What it is:** a model that turns a picture into ~768–1152 numbers (a position on a "map of
meaning"). Its text half puts the words "yellow van" at the same spot as a *photo* of a yellow van.
Search is "nearest pictures to these words". Nothing has to be captioned correctly, and any future
question works without re-ingesting.

- **Model:** Google **SigLIP 2**, Apache-2.0. Variants run from base (~375M total; Qualcomm's ONNX
  image encoder is 352 MB fp32 / 93 MB int8) to so400m (~1B total). The WP-V1 benchmark picks one.
- **Not served by Ollama.** It runs under ONNX Runtime inside pre-ingest, for image embeddings. Query
  time needs the *text* encoder, which runs on CPU in serve mode in milliseconds. It goes behind an
  internal endpoint (`/v1/embed-text`) that kuloko-api calls.
- **Storage:** new collections `media-unclassified`, `media-protected-a/b/c`. Qdrant can't add a
  vector to an existing collection without recreating it, and one collection per classification is
  our fail-safe pattern. Payload: `doc_id, source, frame_id, media_kind, capture_ts` (indexed),
  `offset_ms, tile`.
- **Small objects:** a van taking up 3% of a wide CCTV frame vanishes at 384 px. Also embed a 2×2 /
  3×3 grid of **tiles** per frame. This costs 5–10× more fingerprinting, still cheap.
- **Rejected:** MobileCLIP2 (Apple AMLR research licence). Plain OpenCLIP is fine on licence but
  weaker per byte.

## 5. Face recognition — the answer to Mike's question

**Mike is right that face models are much lighter than Qwen:**

| Model | Job | Size | Speed (OpenCV Zoo, Intel CPU) | Licence |
|---|---|---|---|---|
| YuNet | *detect* faces (where are they) | 233 KB | ~1.5 ms | MIT |
| SFace | *recognise*: a 128-number face fingerprint | 38.7 MB (9.9 MB int8) | ~9 ms per face | Apache-2.0 |
| qwen3-vl 4b / 8b | *describe* the whole scene | 3.3 / 6.2 GB | seconds on GPU | Apache-2.0 |

**But a face model is not an LLM and can't describe anything.** It answers one question: *is this the
same face as that one?* It can't find a yellow van, a red truck or a person in a hoodie, so it
doesn't replace Qwen. It would be an extra layer, and it really comes in three levels:

1. **Detection:** "this frame has 2 faces". Low risk and useful: a "has people" filter, and later
   auto-blurring for disclosure. **Proposed for v1** (YuNet, 233 KB).
2. **Within-case matching:** "the same person appears in photo 3 and at 1:14 in the video". This is
   biometric processing.
3. **Identification:** matching against a mugshot database. High risk.

**Why 2 and 3 aren't defaults:**
- The federal Privacy Commissioner found the **RCMP's use of Clearview AI violated the Privacy Act**
  (2021).
- In 2022, the federal, provincial and territorial commissioners issued police guidance requiring
  lawful authority, necessity and proportionality, a privacy impact assessment (PIA), and oversight.
- Ontario's IPC published mugshot-database guidance for police (Jan 2024; under review after Bill 97,
  2026).
- Toronto Police rated their own facial-recognition mugshot program **high risk**.

If an agency wants levels 2 or 3, they should be: off by default, a per-agency switch, their own
permission slug, every match audited, and only after the agency's own PIA. **This is Mub's call, not
v1 scope.**

## 6. Video

- **ffmpeg** in pre-ingest. Take 1 frame every 2 s plus scene changes. Drop near-duplicates by
  SigLIP similarity (a static CCTV scene collapses to a handful of frames per hour).
- Every kept frame gets a fingerprint (cheap). **Only the deduplicated keyframes get a Qwen
  description.** Each frame is a point with `offset_ms` and `capture_ts = start + offset`.
- Qwen3-VL can read video natively with timestamps. That's tempting, but it's token- and VRAM-heavy.
  Keyframes keep cost bounded; revisit after the benchmark.
- It needs chunked, resumable upload (Tery) and a decision on where originals live (§9).

## 7. Workstations vs. appliance (agreed direction)

| Where | Does what |
|---|---|
| **Tauri workstation** | Hashing (already). EXIF read for preview plus a batch metadata form (case #, camera/location, timezone, clock correction). **Later:** frame extraction and SigLIP image fingerprints on CPU, with the model's hash in the extraction profile (the existing `profile_hash` handshake). Memory-only, per ADR-001. |
| **Appliance** | Qwen descriptions (GPU), the SigLIP text encoder at query time, and re-embedding a random sample of client fingerprints to catch a buggy or tampered client. |

**Order:** the appliance does everything first. Workstation offload is an optimisation for later
(WP-V6), kept off the critical path. When a verified client result is present, the appliance skips
redoing that work, the same way the prep bypass already skips Docling.

## 8. Query side (Tery)

1. Parse the time **deterministically** ("evening" = a configurable range). Show it as editable
   chips: `Oct 18 2026 · 17:00–21:00 · images + video · "yellow van"`.
2. SigLIP text encoder → search `media-*` at or below clearance, with a `capture_ts` pre-filter.
3. In parallel, search caption hits in `rag-*`, then merge with RRF (K=60, as today).
4. Apply the **existing `_drop_uncovered` compartment predicate**. One predicate, reused.
5. Group frames into their videos ("van at 1:14, 1:32").
6. Show a **results grid** with thumbnails, capture time and its source, and a "Candidate matches —
   verify visually" banner. No LLM-written answer.
7. New `GET /api/documents/{id}/thumbnail` and `?inline=1` inside the existing `documents.py` ACL:
   same 403 / identical-404 / audit behaviour.
8. Counts and "no capture time" notes are computed **after** access filtering (D4).

## 9. Decisions for Mub

1. Face matching / identification (§5 levels 2–3): confirm it's out of v1 and behind a per-agency PIA.
2. Where originals live: the `rag-files` volume or MinIO. Video makes this real.
3. Agency timezone, and the time ranges for morning/afternoon/evening/night.
4. UI entry point (a Media screen or a query scope). It needs a wireframe change first; the wireframe
   is the spec.
5. Serve-mode policy for descriptions (§3c).

## 10. Work packages

| WP | Owner | Scope | Exit check |
|---|---|---|---|
| **V0** | Mike | §3 fixes a–c on `6d98bef` | 10 textless photos at once, all described; Apache-2.0 model |
| **V1** | Both | Benchmark on MUBAI: qwen3-vl 4b vs 8b, SigLIP 2 base vs so400m, tiling on/off, CPU timings on a typical office PC. Build a ~200-image eval set (vehicles and colours, day/night, IR, CCTV quality) in `tests/retrieval-eval`. | recall@10 and timings recorded; models picked |
| **V2** | Mike | SigLIP image fingerprints and tiles in pre-ingest; `media-*` collections; `capture_ts` payload; `/v1/embed-text` | images searchable by text in Qdrant; Cassie/Alba checkpoint |
| **V3a** | Tery | **Built 2026-10-21.** "Photo taken between" filter (camera clock), gated `?inline=1` photo view, capture time on photo sources; uses Mike's descriptions as the "what". Mike's image commits cherry-picked onto this branch. See `docs/WP-V3a_Assumptions_Confirmed.md`. | `docs/checkpoint_wp_v3a.sh` green |
| **V3b** | Tery | Results grid and time chips (after the wireframe update); fingerprint-search fusion once V2 lands; `media_frames` with video | the target query works for photos and video from the query box |
| **V4a** | Tery | **Built 2026-10-19.** Server reads photo EXIF; `media_assets` table (0024); optional `media_*` upload fields; "Photo details" in the desktop app's review dialog. See `docs/WP-V4a_Assumptions_Confirmed.md`. | `docs/checkpoint_wp_v4a.sh` green on MUBAI |
| **V4b** | Tery | Tauri: EXIF preview per row, chunked resumable upload, the same fields on the web upload form | 1 GB upload survives a network drop |
| **V5** | Both | Video: ffmpeg keyframes and dedup (Mike), seek and range streaming in the UI (Tery) | the target query returns video moments with timestamps |
| **V6** | Later | Workstation fingerprint offload; YuNet face detection; anything decided under §9.1 | — |

## Sources (checked 2026-10-19)

- Qwen2.5-VL-3B licence: https://huggingface.co/Qwen/Qwen2.5-VL-3B-Instruct/blob/main/LICENSE
- Qwen3-VL (Apache-2.0): https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct ·
  https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct · Ollama tags: https://ollama.com/library/qwen3-vl/tags
- SigLIP 2: https://huggingface.co/google/siglip2-so400m-patch16-384 · ONNX sizes:
  https://huggingface.co/qualcomm/SigLIP2
- YuNet (MIT): https://huggingface.co/opencv/face_detection_yunet · SFace (Apache-2.0):
  https://huggingface.co/opencv/face_recognition_sface
- MobileCLIP licence: https://github.com/apple/ml-mobileclip
- OPC on RCMP and Clearview: https://www.priv.gc.ca/en/opc-news/news-and-announcements/2021/nr-c_210610/
- Ontario IPC police guidance: https://www.ipc.on.ca/resource/facial-recognition-and-mugshot-databases-guidance-for-police-in-ontario/
