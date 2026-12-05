# Docling API Contract

## Base URLs in Flow

- Convert async:
  - `POST http://docling.rag.svc.cluster.local:5001/v1/convert/file/async`
- Poll status:
  - `GET http://docling.rag.svc.cluster.local:5001/v1/status/poll/{{task_id}}`
- Fetch result:
  - `GET http://docling.rag.svc.cluster.local:5001/v1/result/{{task_id}}`

## Convert Request

Content type:

- `multipart/form-data`

Fields:

- `files`:
  - binary file body
  - filename from pending source
- `options` (patched by `scripts/patch-flows-docling-hybrid.cjs` at deploy):
  - **Fast pass** (`DOCLING_TWO_PASS_OCR=1`, default): `{"to_formats":["md"],"do_ocr":false,"force_ocr":false,...}`
  - **OCR retry** (empty/thin fast extract): `do_ocr:true`, `force_ocr:false`, plus `ocr_engine`, `pdf_backend`, `table_mode`
  - **Single-pass mode** (`DOCLING_TWO_PASS_OCR=0`): always hybrid `do_ocr:true`, `force_ocr:false`
  - Retry threshold: `DOCLING_OCR_RETRY_MIN_CHARS` (default `80`)

## Convert Response Expectations

Flow expects:

- JSON object containing `task_id`.

If missing:

- flow treats as failure and moves file to `failed/`.

## Poll Response Expectations

Flow expects:

- JSON object with `task_status` in:
  - `pending`
  - `success`
  - `failure`

Behavior:

- `pending` -> poll again after delay
- `success` -> fetch result
- `failure` -> failure path

## Result Response Expectations

Flow accepts multiple shapes:

- `payload.document`
- `payload.doc`
- direct payload object

Text extraction fallback:

- `md_content`
- `text`
- `content`

If no non-empty text:

- failure path.

## Hardening Recommendations

- Validate `statusCode` and content-type before parsing.
- Add explicit timeout and retry policy per Docling endpoint.
- Record docling latency metrics per file.
