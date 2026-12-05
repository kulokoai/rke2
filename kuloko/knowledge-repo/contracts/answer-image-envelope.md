# Answer image envelope (contract)

Status: implemented (Phases 1-2 of the **Image Responses in Chat** plan).

Describes how the Node-RED query pipeline and the BFF emit image citations
alongside chat answers, and how the UI consumes them.

## Token grammar in the answer text

The 14B model is instructed (via `fff006buildprompt`) to inline-cite images
using this grammar:

- `[IMG-3]` - a single image placed at this position in the text.
- `[IMG-2,3,4]` or `[IMG-2,IMG-3,IMG-4]` - a comma-separated group rendered
  as a carousel by the UI.
- Whitespace inside the bracket is tolerated: `[IMG-1, 2 , 3]`.
- The token is case-insensitive: `[img-1]` is accepted.
- Indices that aren't in the manifest are silently dropped by the UI - the
  literal token may surface as plain text if no number in the group resolves.

The integer is the `token` field in the `images[]` array described below.

## `images[]` field on the answer payload

Both `POST /api/query` and the SSE `answer` frame from
`POST /api/query/stream` carry an optional `images` array when at least one
`[IMG-n]` token in the answer resolves to a manifest entry.

### TypeScript shape

```ts
interface AnswerImage {
  token: number;              // matches [IMG-<token>] in the answer text
  assetId: string;            // Document.id served by /api/documents/<id>/download
  source: string;             // filename for display in caption / drawer
  caption?: string;           // vision-model caption
  mimeType?: string;          // e.g. image/png
  width?: number;
  height?: number;
  parentDocumentId?: string | null;  // set for PDF-extracted images
  pageNumber?: number | null;         // 1-based page in the parent doc
}

interface QueryResponse {
  answer: string;
  model: string;
  sources?: QuerySource[];
  images?: AnswerImage[];     // new
}
```

### Wire example

```json
{
  "answer": "The Azure landing zone uses a hub-and-spoke topology [IMG-1]. Our product line is summarized below [IMG-2,3,4].",
  "model": "qwen2.5:14b",
  "sources": [
    { "source": "azure-landing.png", "documentId": "doc_a", "mediaKind": "image", "downloadable": true },
    { "source": "product-a.png",     "documentId": "doc_b", "mediaKind": "image", "downloadable": true },
    { "source": "product-b.png",     "documentId": "doc_c", "mediaKind": "image", "downloadable": true },
    { "source": "product-c.png",     "documentId": "doc_d", "mediaKind": "image", "downloadable": true }
  ],
  "images": [
    { "token": 1, "assetId": "doc_a", "source": "azure-landing.png",
      "caption": "Hub-and-spoke topology diagram", "mimeType": "image/png",
      "width": 1280, "height": 720,
      "parentDocumentId": null, "pageNumber": null },
    { "token": 2, "assetId": "doc_b", "source": "product-a.png",
      "caption": "Product A studio shot", "mimeType": "image/png" },
    { "token": 3, "assetId": "doc_c", "source": "product-b.png",
      "caption": "Product B studio shot", "mimeType": "image/png" },
    { "token": 4, "assetId": "doc_d", "source": "product-c.png",
      "caption": "Product C studio shot", "mimeType": "image/png" }
  ]
}
```

## Where each field comes from

| Field           | Source                                                                    |
|-----------------|---------------------------------------------------------------------------|
| `token`         | Index assigned by `fff006buildprompt` while building the AVAILABLE IMAGES block (starts at 1). |
| `assetId`       | `Document.id` (standalone uploads) or the child Document id created by `/api/documents/internal/child` (PDF-extracted images). |
| `source`        | Qdrant payload `source` (filename / `<parent>/images/<sha>.<ext>`).       |
| `caption`       | Vision model output, persisted on the Qdrant point payload.               |
| `mimeType`      | Sniffed at ingest.                                                        |
| `width`/`height`| Populated when the ingest pipeline knows them.                            |
| `parentDocumentId` | Set by the BFF response stitching during stream transform (currently null - reserved for future child-doc enrichment that joins on `parent_source`). |
| `pageNumber`    | From Docling, persisted on the Qdrant point payload.                      |

## Rendering rules (UI contract)

The `MessageContent` component (`ui/src/components/chat/MessageContent.tsx`)
walks the answer text once with this regex:

```
/\[IMG-([0-9,\s]+(?:IMG-[0-9,\s]+)*)\]/gi
```

For each match it:

1. Parses comma-separated numbers (stripping any inline `IMG-` prefix).
2. Looks up each number in `images.find(i => i.token === n)`.
3. If a single number resolves -> renders `<ImageBlock>` (480px max width,
   caption underneath, click opens lightbox).
4. If multiple numbers resolve -> renders `<ImageCarousel>` (horizontal
   strip with prev/next buttons, dot indicator, lightbox on click).
5. If no number in the group resolves -> the literal text is preserved so
   the user sees what the model attempted to cite.

## Stability guarantees

- `documentInlineUrl(assetId)` returns a stable URL
  (`/api/documents/<id>/download?inline=1`). Refreshing the chat tab or
  scrolling away and back re-renders the same image without re-fetching
  thanks to `Cache-Control: private, max-age=3600`.
- The Document row is the only authority on whether an image is
  downloadable; archived/rejected docs surface a non-downloadable badge.
- Token integers are assigned per-query (the same image asset gets a
  different `token` in different answers). They are not stable identifiers.
