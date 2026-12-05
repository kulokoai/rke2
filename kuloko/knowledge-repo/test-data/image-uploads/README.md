# Image upload test assets

Test images for the **Image Responses in Chat** feature (Phase 4). These
exercise the full ingestion -> caption -> retrieve -> render path:

```
standalone .png/.jpg upload  ->  Node-RED image-caption subflow
                             ->  llava:7b caption + nomic-embed-text
                             ->  Qdrant (chunk_type=image_caption)
                             ->  chat query retrieves + cites [IMG-n]
                             ->  UI renders ImageBlock / ImageCarousel
```

The repo does **not** check in binary image fixtures (keeps the tree light).
Instead, run the generator below to produce 18 labelled placeholder PNGs the
first time you set up a workstation. They are tiny (~2 KB each), reproducible
across machines, and have enough distinctive captions to drive the prompts in
[`test-prompts.md`](./test-prompts.md).

## Generate the test images

From the repo root:

```bash
node scripts/generate-test-images.cjs knowledge-repo/test-data/image-uploads/assets
```

This creates 18 PNGs in `assets/` using `sharp` (already a `ui/` dep).
Re-run is idempotent: existing files are skipped unless `--force` is passed.

## Test image inventory

| # | filename                   | purpose                                      |
|---|----------------------------|----------------------------------------------|
| 1 | `01-storefront.png`        | Single-subject photo, inline image render    |
| 2 | `02-server-rack.png`       | Same as above, different topic               |
| 3 | `03-team-meeting.png`      | Same as above, third topic                   |
| 4 | `04-network-diagram.png`   | Diagram screenshot, concept retrieval        |
| 5 | `05-azure-landing-zone.png`| Diagram, exercises long-phrase keyword hit   |
| 6 | `06-pipeline-flow.png`     | Diagram, generic                             |
| 7 | `07-bar-chart-q3.png`      | Chart, exercises numeric-question pairing    |
| 8 | `08-line-chart-uptime.png` | Chart, second example                        |
| 9 | `09-pie-chart-spend.png`   | Chart, third example                         |
|10 | `10-logo-square.png`       | Brand asset, small image edge case           |
|11 | `11-logo-wide.png`         | Brand asset, wide aspect ratio               |
|12 | `12-product-a.png`         | Carousel set: shared "product catalog" theme |
|13 | `13-product-b.png`         | Carousel set                                 |
|14 | `14-product-c.png`         | Carousel set                                 |
|15 | `15-product-d.png`         | Carousel set                                 |
|16 | `16-product-e.png`         | Carousel set (5 total = one full carousel)   |
|17 | `17-portrait-exif.png`     | Portrait orientation, EXIF flag verification |
|18 | `18-transparent.png`       | PNG alpha, no bubble bleed-through           |

Plus one PDF for the extraction path:

| `19-azure-architecture-handbook.pdf` | Multi-figure PDF; verify PDF -> child Document rows + retrievable image captions |

Either drop in any PDF with embedded figures, or use the
[Azure architecture handbook sample](https://learn.microsoft.com/azure/cloud-adoption-framework/scenarios/cloud-scale-analytics/architectures/)
saved as PDF.

## How to test (operator)

1. Verify the vision model is available on the Ollama instance Node-RED uses:
   ```bash
   ollama pull llava:7b
   ```
   Override with `VISION_MODEL=<other-vision-model>` in the Node-RED env if you
   want to swap models.

2. Upload all 18 PNGs through the Documents board.

3. Wait for the documents board to flip each to `indexed` (typically 5-15s per
   image depending on vision model latency).

4. Run the [`test-prompts.md`](./test-prompts.md) prompts and verify the
   expected render shape (inline, carousel, lightbox).

5. Open the source drawer; confirm the images appear in their own "Images"
   group with downloadable links.

## Smoke testing without the backend

The pure-UI render path can be exercised without Node-RED at
`/dev/message-preview`. Paste any text containing `[IMG-1]` tokens and a JSON
manifest of image assets; the bubble renders live. Useful when iterating on
CSS or the tokenizer.
