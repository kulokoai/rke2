# Image-response chat test prompts

Run these against the 14B model after uploading the assets from
[`README.md`](./README.md). Each prompt is paired with the expected render
shape so a reviewer can score pass/fail at a glance.

| # | Prompt                                                                                  | Expected render                                                                                                  |
|---|-----------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------|
| 1 | Show me the storefront photo.                                                           | One inline `<img>` (`01-storefront.png`) with caption below.                                                     |
| 2 | What does the Azure landing zone diagram look like?                                     | One inline image (`05-azure-landing-zone.png`).                                                                  |
| 3 | Show me all the product images we have.                                                 | Single carousel containing the five `12..16-product-*.png` images; prev/next + 5 dot indicators.                 |
| 4 | What charts do we have on Q3 revenue and uptime?                                        | Two inline images (`07`, `08`) or a 2-image carousel depending on grouping; both captions reference Q3/uptime.   |
| 5 | Find the Azure architecture diagram from the handbook.                                  | Inline image **extracted from the PDF**; caption shows page number and parent doc; downloadable from drawer.     |
| 6 | I need the logo.                                                                        | Single inline image; verify small image isn't stretched and bubble background doesn't bleed through.             |
| 7 | (Upload `18-transparent.png` immediately before asking) What's in this image?           | The newly-uploaded image renders inline as soon as the document state flips to `indexed`.                        |

## Negative / edge cases

| # | Prompt                                                                       | Expected                                                                                              |
|---|------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------|
| N1| Show me the satellite map of the data center.                                | No matching image; answer in text only; no `[IMG-n]` token, no image block.                           |
| N2| Show me both the storefront photo and a logo.                                | Two inline image blocks (or a 2-image carousel); each cited separately.                               |
| N3| Show me everything: storefront, server rack, logos, charts.                  | Multiple inline images and/or a carousel; ensure at most `MAX_IMAGE_HITS` (default 6) appear total.   |

## Operator pass/fail checklist

For each test:
- [ ] Image renders inline (not as raw `[IMG-1]` text).
- [ ] Caption appears below the image.
- [ ] Clicking the image opens the lightbox; Esc closes it; arrow keys
      navigate within a carousel/lightbox set.
- [ ] Source drawer has an "Images" group; clicking the filename opens the
      download.
- [ ] Refreshing the chat tab preserves the rendered image (the inline URL
      is stable because it points at `/api/documents/<id>/download?inline=1`,
      not a blob).
