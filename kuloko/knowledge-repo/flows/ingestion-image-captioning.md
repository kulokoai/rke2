# Image captioning & ingestion

Status: implemented (Phases 2-3 of the **Image Responses in Chat** plan).

## Overview

Image assets - both **standalone uploads** (`.png`/`.jpg`/`.jpeg`/`.gif`/
`.webp`/`.bmp`) and **embedded images extracted from PDFs/Office documents**
via Docling - are captioned by a vision LLM, the caption is embedded with the
existing `nomic-embed-text` model, and the chunk is indexed in the existing
`rag-docs` Qdrant collection alongside text content. At query time the chat
pipeline retrieves caption-matched images, asks the 14B model to cite them
with `[IMG-n]` tokens, and the BFF attaches a parallel `images[]` array to
the response so the UI can render them inline or as a carousel.

```
upload zone -> landing/ ----+
                            |  png/jpg/gif/webp/bmp -> image-caption strategy
PDF/Office  -> Docling -----+--> embedded images -> /api/documents/internal/child
                                                  -> rt_image_read

rt_image_read -> rt_vision_caption_call (Ollama /api/generate with images[b64])
              -> rt_image_caption_chunk (parse strict JSON {caption, tags})
              -> aaa001splitchunks -> embed -> aaa004buildqdrant
                 (Qdrant payload extended with media_kind/asset_id/...)
```

## Vision model

| Env var          | Default      | Notes                                                   |
|------------------|--------------|---------------------------------------------------------|
| `VISION_MODEL`   | `llava:7b`   | Any Ollama vision-capable model (e.g. `llava:13b`).     |
| `OLLAMA_BASE_URL`| `http://ollama:11434` | Already set; no change.                          |
| `MAX_IMAGE_HITS` | `6`          | Cap on images surfaced to the 14B prompt per query.     |

Operator command (one-time per host):

```bash
ollama pull llava:7b
```

If the env var is missing the captioning request still goes out using the
default model name; failures fall back to `[caption unavailable]` and the
asset is indexed by filename only (still retrievable but with thin context).

## Caption schema (vision model output)

The prompt asks for strict JSON:

```json
{ "caption": "High-level Azure landing-zone diagram showing hub-and-spoke topology",
  "tags": ["azure", "landing-zone", "hub-spoke", "diagram"] }
```

The chunker is lenient: it strips markdown fences and pulls the first
balanced `{...}` block. Malformed responses degrade to `[caption unavailable]`
with a `node.warn` and the asset is still embedded by filename for crude
retrieval.

## Chunk text shape

A single chunk is emitted per image:

```
Image: 05-azure-landing-zone.png
Caption: High-level Azure landing-zone diagram ...
Tags: azure, landing-zone, hub-spoke, diagram
```

The `nomic-embed-text` embedding of this chunk participates in the normal
retrieval ranking, so a text query like "show me the landing zone diagram"
naturally lands on this image without any separate visual-similarity index.

## Qdrant payload extensions

`aaa004buildqdrant` writes image chunks with the standard `text/source/
chunk_index/chunk_type` payload plus the optional fields below. Non-image
chunks are unaffected.

| Field            | Type     | Notes                                                       |
|------------------|----------|-------------------------------------------------------------|
| `media_kind`     | `string` | Always `"image"` for image-caption chunks.                  |
| `asset_id`       | `string` | The child Document `id` for this image asset.               |
| `mime_type`      | `string` | e.g. `image/png`.                                           |
| `byte_size`      | `number` | On-disk byte length.                                        |
| `width`          | `number` | Pixels (optional; populated when known).                    |
| `height`         | `number` | Pixels (optional; populated when known).                    |
| `page_number`    | `number` | 1-based page in the parent doc (PDF-extracted only).        |
| `parent_source`  | `string` | Parent doc's `vectorSourceKey` (PDF-extracted only).        |
| `caption`        | `string` | Same caption denormalized for fast list views.              |

## Standalone image flow

Routing:

- `rt_set_strategy_upload` / `rt_set_strategy_pending` map all image
  extensions to `"image-caption"` (was `"scaffolded-reject"`).
- The upload router (`rt_kind_switch_upload`) now has a 5th branch that
  copies the image into `pending/` (same as text/tabular). The poller's
  router (`rt_kind_switch_pending`) has a 4th branch that hands the file to
  `rt_image_read`.

Captioning subflow:

1. **`rt_image_read`** — reads bytes via `fs.readFileSync`, base64-encodes,
   builds the Ollama `/api/generate` request with `images: [b64]` and
   `format: "json"`.
2. **`rt_vision_caption_call`** — `http request` POST.
3. **`rt_image_caption_chunk`** — parses caption JSON, synthesizes the chunk,
   stamps `msg.image_meta` for the qdrant writer, emits the standard 1-chunk
   payload array.
4. **`aaa001splitchunks` -> `aaa004buildqdrant`** — same as every other
   strategy. The qdrant writer detects `msg.image_meta` and extends the
   point payload accordingly.

Ingestion callbacks (`landed -> extracting -> embedding -> indexed`) emit
via the existing `cb emit` node, so the Documents board reflects state.

## PDF/Office image extraction flow

Docling option change (node `51bbf359af917365`):

```json
{"to_formats":["md"],"do_ocr":true,"image_export_mode":"embedded","include_images":true}
```

Post-Docling chunker (`0ef066d25335f7f2`):

- Output 1 -> existing text chunk stream (unchanged behavior).
- Output 3 (new) -> one message per extracted base64 image with
  `msg.payload = { b64, mime, ext }` and `msg.parent_source = <parent>`.

Per-image branch:

1. **`rt_pdf_image_save`** — writes the bytes to
   `${RAG_PROCESSED_DIR}/<parent-stem>/images/<sha-prefix>.<ext>`, computes
   the SHA-256 content hash, signs an HMAC POST to
   `/api/documents/internal/child` (uses `INGESTION_CALLBACK_SECRET`).
2. **`rt_pdf_image_register_call`** — `http request` POST.
3. **`rt_pdf_image_to_caption`** — pulls `documentId` from the response,
   stamps `msg.filename`, `msg.asset_id`, `msg.parent_source`, and
   `msg.image_meta`, then sends into `rt_image_read` so the asset is
   captioned and indexed identically to standalone uploads.

The parent PDF still indexes its text content normally; the
`[image omitted]` placeholder remains in the text path so the parent's full
text isn't bloated by repeated base64.

## BFF child-document endpoint

`POST /api/documents/internal/child` (see
`ui/src/app/api/documents/internal/child/route.ts`):

- HMAC-SHA256 verified via `verifyCallbackSignature` (same secret as
  `/api/ingestion/events/internal`).
- Body fields: `parentSource`, `displayName`, `vectorSourceKey`,
  `contentHash`, `byteSize`, `mimeType`, `fileExtension`, `pageNumber?`,
  `width?`, `height?`.
- Resolves parent by `vectorSourceKey`, upserts the child Document with
  `mediaKind=image`, `parentDocumentId=<resolved>`, `state=landed`.
- Returns `{ documentId, isNew }`. Idempotent on `contentHash`.

## Image download for the chat renderer

`/api/documents/<id>/download?inline=1`:

- Sends `Content-Disposition: inline` instead of `attachment`.
- Sets `Cache-Control: private, max-age=3600` so carousel re-renders don't
  re-fetch the asset.
- The existing attachment behavior (used by the documents board "Download"
  button) is unchanged.

## Failure modes & fallbacks

| Failure                          | Effect                                                            |
|----------------------------------|-------------------------------------------------------------------|
| Vision model not pulled          | `[caption unavailable]`; asset still indexed by filename.         |
| Vision model returns non-JSON    | Same fallback.                                                    |
| `INGESTION_CALLBACK_SECRET` unset on Node-RED | PDF-extracted images logged & dropped (standalone images unaffected). |
| Image bytes < 64 base64 chars    | Skipped silently (placeholders / 1x1 pixels).                     |
| BFF child endpoint 5xx           | Image is on disk but won't be indexed; retry on next ingest pass. |
| Docling returns no embedded images | Existing text path runs unchanged.                              |
