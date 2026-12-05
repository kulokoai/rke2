# Image Responses QA Checklist

Operator-facing verification for the **Image Responses in Chat** feature.
Run after deploying any change that touches `flows.json`, the BFF query
routes, or the chat renderer.

## 0. Prerequisites

- [ ] Vision model pulled on the Ollama host:
      `ollama pull llava:7b` (or whatever `VISION_MODEL` is set to).
- [ ] Node-RED has these env vars (restart Node-RED after changing):
      - `VISION_MODEL` (default `llava:7b`)
      - `MAX_IMAGE_HITS` (default `6`)
      - `INGESTION_CALLBACK_SECRET` (must match the BFF)
      - `BFF_CALLBACK_URL` (e.g. `http://kuloko-ui:3000`)
      - `OLLAMA_BASE_URL` / `QDRANT_BASE_URL` (existing)
      - `RAG_PROCESSED_DIR` / `RAG_PENDING_DIR` / `RAG_LANDING_DIR`
        (existing; the BFF download endpoint and the PDF image writer use
        them).
- [ ] BFF has the matching `INGESTION_CALLBACK_SECRET`.
- [ ] Latest `flows.json` from the repo is imported into Node-RED via
      **Import -> Replace** (do NOT re-run patch scripts on top of the
      committed file).
- [ ] Prisma client regenerated (`pnpm prisma generate`) and the
      `add_image_asset_fields` migration applied (`pnpm prisma migrate deploy`).

## 1. Pure UI smoke (no Node-RED required)

- [ ] Visit `/dev/message-preview` as any signed-in user.
- [ ] The default text/manifest renders one inline image and one 4-image
      carousel (after substituting real document ids).
- [ ] Click an image -> lightbox opens centered, dimmed backdrop.
- [ ] `Esc` closes the lightbox; left/right arrow keys step through a
      carousel set inside the lightbox.

## 2. Standalone image ingestion

- [ ] Generate the test images:
      `node scripts/generate-test-images.cjs knowledge-repo/test-data/image-uploads/assets`
- [ ] Upload all 18 PNGs via the Documents board.
- [ ] Documents board shows each image moving through
      `landed -> extracting -> embedding -> indexed` within ~15s per asset
      (depends on vision model latency on the host).
- [ ] In Qdrant, confirm at least one image-caption point exists:
      ```bash
      curl -s "${QDRANT_BASE_URL}/collections/rag-docs/points/scroll" \
        -H "Content-Type: application/json" \
        -d '{"limit":3,"filter":{"must":[{"key":"chunk_type","match":{"value":"image_caption"}}]}}'
      ```
      Payload should include `media_kind: "image"`, `asset_id`, `caption`,
      `mime_type`.

## 3. End-to-end chat (run [`test-prompts.md`](../test-data/image-uploads/test-prompts.md))

- [ ] Prompt 1 (storefront) -> single inline image; caption matches photo.
- [ ] Prompt 2 (Azure landing zone) -> single inline image.
- [ ] Prompt 3 (all products) -> 5-image carousel; nav buttons + 5 dots
      work; lightbox shows "1 of 5" etc.
- [ ] Prompt 4 (charts) -> two images (inline or grouped carousel).
- [ ] Prompt 5 (handbook diagram) -> PDF-extracted image; caption shows
      page number; parent doc appears in the source drawer.
- [ ] Prompt 6 (logo) -> small image renders at natural size, not stretched.
- [ ] Prompt 7 (upload + ask) -> just-uploaded image appears in the answer
      within seconds of `indexed`.

## 4. Source drawer integration

- [ ] After running any prompt that returns images, the source drawer
      contains an **Images** group (alongside any other media kinds).
- [ ] Each image entry has a downloadable link (small arrow glyph).
- [ ] Clicking the link downloads the original file (not the inline copy).

## 5. Stability + refresh

- [ ] Refresh the chat tab; previously rendered images still load.
- [ ] Open browser devtools -> Network tab -> request for
      `/api/documents/<id>/download?inline=1` returns
      `Cache-Control: private, max-age=3600`.
- [ ] Repeated navigation through the same carousel does NOT re-fetch the
      image bytes (devtools shows `(disk cache)` after the first load).

## 6. Negative / edge cases

- [ ] Query with no image hits -> answer renders without any image
      blocks; no stray `[IMG-?]` text.
- [ ] Stop the Ollama process, upload an image, restart Ollama. The
      image is captioned `[caption unavailable]` and still queryable by
      filename. (Optional: only test if a maintenance window allows.)
- [ ] Archive an image via the Documents board, then run a query that
      previously cited it. The image asset still appears in the answer
      manifest (so the model isn't misled by missing context) but the
      download badge marks it non-downloadable.

## 7. Telemetry sanity

- [ ] Query usage dashboard reflects the new prompts under `query_*`
      events.
- [ ] Audit log shows `upload_succeeded` entries for each image,
      including ones registered via `/api/documents/internal/child` for
      PDF-extracted assets.

If every box above is ticked, the feature is shippable.
