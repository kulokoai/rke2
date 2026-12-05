# Kuloko Faces API — Contract (`faces-contract/1`) — PROPOSED

*Drafted 2026-10-26 by Tery Emilson with Claude Code, for Mike Rosen to review and implement in
`kuloko-api`. Implements UX plan §8 items 2–5 (`docs/Kuloko_Multimodal_Search_UX_Plan_PROPOSED.md`)
and the retrieval-only query (desktop build plan §6.1). Not locked.*

**This document is the intent.** The executable version is
`windows-client/mock-appliance/faces_mock.py`. Its conformance suite,
`windows-client/mock-appliance/test_faces_contract.py`, runs against the mock today and against
`kuloko-api` once these endpoints exist. Where the two disagree, this document wins and the mock has
a bug.

---

## 1. Rules that hold for every endpoint

1. **The appliance decides; the UI displays.** Visibility, bands, ranks and quality all come from the
   server. The UI computes none of them.
2. **No-oracle (D4).** A face, photo or search the caller can't see behaves exactly like one that
   doesn't exist: same status, same body, same shape. In particular:
   - Lists contain only what the caller may see. There are no "N hidden" counts and no gaps in
     `rank`.
   - A cursor never encodes a count or position of anything the caller can't see.
   - Visibility is checked on **every read**, not only when a search is created. A photo reclassified
     above the caller after the search ran disappears from the next read.
3. **One enforcement predicate.** Face visibility is the *document's* visibility: the clearance and
   compartment predicate retrieval already uses (C1-α). It is not a second access filter built on
   payload copies.
4. **Model-agnostic.** No embedding sizes, distance metrics or score scales are part of the
   contract. The UI shows `band`. `score` is shown raw only in the Inspector, labelled "not a
   probability". A model swap (for example SFace for ArcFace) needs a new `model.id` and a new
   calibration, and no contract change.
5. **No evidence metadata leaves in a crop.** Crops are re-encoded and carry no EXIF, GPS or
   comments.
6. **Everything is audited** (§6). A face search records its case number and purpose.
7. **Coordinates** are integer pixels in the image *as displayed*: after EXIF orientation is
   applied, origin top-left. They are the same space the browser renders the inline photo in.

## 2. Permissions

| Slug | Grants | Without it |
|---|---|---|
| `face.search` | probes, searches, crops | `403 {"detail": "forbidden"}`, the standard `require()` refusal. This reveals nothing about data. The UI hides the Faces lens using `/api/auth/me` permissions |
| `face.enroll` | indexing faces from documents (UX plan §8.1, a separate contract) | n/a here |

Both slugs must first appear in the wireframe's Groups panel (UX plan §10.8). They are seeded in the
same migration as the feature. Until then nobody holds `face.search`, so the lens is invisible.

## 3. Shared shapes

```jsonc
// Box: pixels in the displayed image (rule 7)
{ "x": 812, "y": 240, "w": 96, "h": 118 }

// ImageSize
{ "width": 1920, "height": 1080 }

// Classification, Compartment and Capture: exactly the shapes query sources already use
// (ui/src/lib/types/query.ts), with the same rules. `compartment` is present ONLY when the caller
// covers it; absent means untagged OR not covered, indistinguishably.
{ "code": "PB", "rank": 50, "display_label": "Protected B" }
{ "key": "op-northfield", "label": "Operation Northfield" }
{ "local": "2026-10-18T19:42:10", "source": "exif" | "operator", "camera": "Elm St" }

// Band: calibrated on this appliance, or null when uncalibrated
"strong" | "possible" | "weak" | null

// Model: what produced the comparison
{ "id": "arcface-r100-glint360k", "calibration_id": "cal-2026-11-02" | null }
```

## 4. Endpoints

### 4.1 `POST /api/faces/probes`: find the faces in a picture (detect only)

Request: `multipart/form-data` with field `file` (JPEG, PNG, WebP, GIF or BMP, at most
`face_max_bytes`).

Response `201`:

```jsonc
{
  "probe_id": "prb_6f1c…",             // opaque, unguessable
  "expires_at": "2026-10-26T16:00:00Z", // retention is Mub's call (UX §10.5); proposal: 30 min
  "image": { "width": 1920, "height": 1080 },
  "faces": [                            // sorted left to right by box.x; index = position here
    { "index": 0, "box": { … }, "quality": "ok" },
    { "index": 1, "box": { … }, "quality": "low" } // too small, blurred or angled: UI draws "Low detail"
  ]
}
```

- **A probe belongs to the user who made it.** It is usable only by them, and only until
  `expires_at`. Embeddings stay server-side; nothing about the embedding is returned.
- **Zero faces is `201` with `"faces": []`**, not an error.
- **Errors:**
  - not an image (sniffed by magic bytes, not by name): `422 {"detail": "not an image"}`
  - too large: `413`
  - face service down: `503 {"detail": "face recognition unavailable"}`
- **Audit:** `face.probe` with `{probe_id, image_sha256, faces: n}`. The image itself is not
  audited or kept beyond `expires_at`.

### 4.2 `POST /api/faces/searches`: run a search

Request (JSON). Exactly one `query` form:

```jsonc
{
  "query":
      { "probe_id": "prb_…", "face_index": 1 }               // a detected face
    | { "probe_id": "prb_…", "box": { "x":…, "y":…, "w":…, "h":… } } // a face the detector missed
    | { "face_id": "fc_…" }                                  // pivot: "more of this person"
    | { "description": "rose tattoo left side of neck, round glasses" },
  "case_number": "26-4471",   // required, 1–64 chars
  "purpose": "Robbery, Elm St, 18 Oct", // required, 1–500 chars
  "page_size": 20             // optional, 1–50, default 20
}
```

Response `201`:

```jsonc
{
  "search_id": "srh_…",
  "matched_on": "face" | "description",  // never both in one search
  "model": { "id": "…", "calibration_id": "…" | null },
  "candidates": [ Candidate, … ],       // best first
  "next_cursor": "opaque" | null
}
```

**`Candidate`:**

```jsonc
{
  "face_id": "fc_…",
  "rank": 1,                 // 1-based position among what THIS caller can see, at THIS read. No gaps
  "band": "possible" | null, // null when uncalibrated, and ALWAYS null for matched_on=description
  "score": 0.47,             // matched_on=face only; raw, "not a probability". Omitted for description
  "box": { … },              // the matched face in its photo
  "landmarks": [[x, y] × 5] | null, // eyes, nose, mouth corners in photo pixels; for eye alignment
  "quality": "ok" | "low",
  "faces_in_photo": 3,
  "document": {
    "filename": "cctv_0412.png", // also the key for GET /api/documents/{filename}?inline=1
    "image": { "width": 1920, "height": 1080 },
    "classification": { … },
    "compartment": { … },        // present only when covered (§3)
    "capture": { … } | null
  },
  "description": { "text": "…", "ai_written": true } | null, // the AI-written face description
  "reference_label": { "text": "…", "provenance": "filename" | "operator", "verified": false } | null,
  "crop_url": "/api/faces/points/fc_…/crop"
}
```

- **`face_index` out of range, or a `probe_id` that is unknown, expired or someone else's:**
  `404 {"detail": "not found"}` in every case, identical.
- **A `box` with no face the model can embed:** `422 {"detail": "no face in box"}`. It is the
  caller's own picture, so this reveals nothing.
- **`face_id` the caller can't see, or that doesn't exist:** `201` with `"candidates": []` and
  `"next_cursor": null`, the same shape as a real empty search (UX §8.5). The query face itself is
  never among its own candidates.
- **`description`:** matched against AI-written face descriptions. The UI must say *"Matched on
  AI-written descriptions of faces, not on the faces themselves."* **Decision 2026-10-26 (Tery,
  UX §2 #6, pending Mub's sign-off): descriptions keep complexion and sex, as today's appliance
  writes them**, so a detective's description ("black man with glasses and a beard") is searchable.
  The main search sends such a description here too (WP-S4).
- **Missing or empty `case_number` / `purpose`, two query forms, or `page_size` out of range:**
  `422`.
- **Audit:** `face.search` with `{search_id, query_kind, probe_id | face_id, case_number, purpose,
  returned: n}`.

### 4.3 `GET /api/faces/searches/{search_id}?cursor=…`: read a page, re-checked

Returns the same body shape as §4.2: the page after `cursor`, or the first page without one.

- **Visibility is re-evaluated now.** Candidates the caller can no longer see are omitted, and
  `rank` is renumbered over what remains.
- **Cursors** are opaque, and are stable across visibility changes. They never encode the count or
  position of anything hidden. The mock uses the last returned `face_id`, which the caller has
  already seen.
- **Another user's search, an unknown id, or an expired one:** `404 {"detail": "not found"}`.
- **Audit:** `face.search.read` with `{search_id, returned: n}`.

### 4.4 `GET /api/faces/points/{face_id}/crop?size=256&aligned=1`: one face, re-encoded

- `size` is one of 64, 128, 256, 512 (default 256); anything else gets `422`. With `aligned=1` the
  crop is rotated so the eyes are level (default `0`).
- **`200`:**
  - `Content-Type: image/jpeg` or `image/png`
  - `Cache-Control: no-store`
  - `X-Content-Type-Options: nosniff`
  - re-encoded, with no metadata of any kind (rule 5)
- **A face the caller can't see, or that doesn't exist:** `404 {"detail": "not found"}`, identical.
- **Audit:** `face.view` with `{face_id, document}`. Every face shown is a row (UX §2 #8).

The full photo with the match boxed is the **existing**
`GET /api/documents/{filename}?inline=1`: same gate, same audit, unchanged.

### 4.5 `POST /api/query` with `"generate": false`: retrieval only (Photos lens)

`QueryBody` gains `generate: bool = true`. With `false`:
- No model is called and no answer is written.
- The response is JSON (never SSE) with exactly the retrieval the caller would have got:

```jsonc
{ "answer": null, "sources": [ QuerySource, … ], "freshness": { … }, "compartments": { … }, "captures": { … } }
```

- It uses the same allow-list, filters (`captured_from` / `captured_to` included) and enrichment as
  the classification frame. Audited as a query with `generate: false`.

## 5. Errors at a glance

| Status | Body | When |
|---|---|---|
| 401 | `{"detail": "not signed in"}` / session wording | no session (the UI's global sign-in path) |
| 403 | `{"detail": "forbidden"}` | caller lacks `face.search` |
| 404 | `{"detail": "not found"}` | probe, search or face unknown, expired, someone else's, or not visible. **One body for all** |
| 413 | — | image over `face_max_bytes` |
| 422 | `{"detail": …}` | not an image, bad request shape, `no face in box` |
| 503 | `{"detail": "face recognition unavailable"}` | model service down |

## 6. Audit actions

`face.probe`, `face.search`, `face.search.read`, `face.view`. Each is append-only (CLAUDE.md §9) and
never purged with faces. That fixes UX §2 #2, where purge deleted audit rows.

## 7. What changes from today's `/api/faces/*` (on `infra`)

| Today | Under this contract |
|---|---|
| `POST /api/faces/search` (image or text, gated by `query.run`) | `probes` + `searches`, gated by `face.search`. Retire the old route when the Faces lens ships |
| `GET /api/faces/images/{id}`: the original file, EXIF intact, not audited | `points/{face_id}/crop` (re-encoded, audited); the full photo via the documents inline route |
| Separate face store with its own filter | faces of registered documents, under the document predicate (UX §8.1, separate contract) |
| `name` from the filename, merged into one "person" | `reference_label` with provenance, `verified: false`, never grouped by |
| Predicted gender / age in the model response | not in any response; not stored |

## 8. Conformance

```
cd windows-client/mock-appliance
.venv\Scripts\python -m uvicorn main:app --port 8787                # the mock
.venv\Scripts\python -m pytest test_faces_contract.py -v            # against the mock
set KPREP_BASE=https://query.rag.local & .venv\Scripts\python -m pytest test_faces_contract.py
```

**Against a real appliance**, set:
- `KPREP_FACE_INSIDE`: a `user:password` with `face.search` and full clearance
- `KPREP_FACE_OUTSIDE`: with `face.search`, lower clearance, no compartments
- `KPREP_FACE_NONE`: no `face.search`

**Coverage depends on fixtures:**
- **No fixtures needed:** the shape, auth, 403/404/422 and D4-empty tests run against any appliance.
- **Mock only for now:** tests that need known faces in known photos are skipped against a real
  appliance. The mock's fixtures are synthetic drawings, which no real detector will find. Mike's
  side needs a consented or synthetic photoreal fixture set, plus a seeding script, before those
  tests can run against `kuloko-api`.

## 9. Open questions

1. **Probe retention** (Mub, UX §10.5). The mock uses 30 minutes.
2. **Search retention:** how long a `search_id` stays readable. "My face searches" (F2) needs it to
   outlive the session. The mock keeps searches until reset.
3. **Calibration ownership:** who builds the eval set the bands come from (UX §8.6). Until then
   `calibration_id` is `null` and every `band` is `null` ("Bands not calibrated for this appliance").
4. **`landmarks`:** available from ArcFace's detector today. A replacement model must provide them,
   or `aligned=1` is ignored and the field is `null`.
