# Kuloko — Multimodal Search UX Plan (text, photos, faces, video) — PROPOSED

*Drafted 2026-10-26 by Tery Emilson with Claude Code, from three parallel design reviews
(interaction/IA, visual/motion, trust/forensics/feasibility) of Mike Rosen's face recognition on
`origin/infra` (merged into `temilson/video-image-handling`). Not locked: §10 goes to Mub. Builds
on `docs/Kuloko_Visual_Media_Search_Plan_PROPOSED.md`.*

---

## 1. What we are building

**One investigation surface** in the desktop app where an investigator can:
- ask questions in words
- drop in a photo
- pick a face out of a crowd
- describe a suspect
- pivot from any result ("more of this person", "this van, 30 minutes earlier")

Every answer arrives as evidence the user can see, check and cite. The wow comes from **precision
you can trust**, not from sci-fi effects. A police service has to defend every lead in court.

## 2. Fix before any customer: what the reviews found on `infra`

Mike's face recognition works and is fast. These problems are real, and most are small to fix.

| # | Problem | Where | Why it matters | Owner |
|---|---|---|---|---|
| 1 | **Queue endpoint shows other users' uploads**: the file being processed, the last 5 failures with filenames, and global counts, to anyone with `source.upload` | `face_queue.queue_status`, `GET /api/faces/queue`; rendered in `IngestPanel` | **D4 leak.** A Protected-A user sees a Protected-C upload's filename | Mike |
| 2 | **Face purge deletes audit rows** (`DELETE FROM audit_log WHERE action IN ('face.ingest','face.search')`) | `auto/purgefaces.sh:183-187` | Breaks the append-only audit rule (CLAUDE.md §9). It erases who searched for whom, the first thing a privacy commissioner asks for | Mike |
| 3 | **Faces are outside the document system**: a separate photo store with its own access filter built on payload copies | `faces.py:99-116`, `:331-336` | A second enforcement path, which D2/C1-α forbid. Purge, legal hold, reclassify and governance don't reach faces | Mike |
| 4 | **Everyone who can query gets face search** (`query.run`) | `routers/faces.py` | The plan says face matching is off by default, per agency. It needs `face.search` / `face.enroll` slugs (wireframe first) | Mike + Mub |
| 5 | **Licences:** the face model is OpenCV YuNet + SFace (MIT and Apache-2.0); the description model is `qwen2.5vl:3b` (Qwen Research licence) | `face-recognition/Dockerfile`, `config.py` | SFace weights are Apache-2.0. The Qwen vision model still needs a licence check before an SPS shipment | Mike + Mub |
| 6 | **Sensitive attributes:** the model returns *predicted gender*; the description prompt asks for *complexion and sex*; the fallback indexes "male, approx. 37–43"; the UI placeholder invites "white male…" | `face-recognition/server.py`, `faces.py`, `FaceSearch.tsx` | Invites demographic search. Store and show **marks, tattoos, eyewear, hair, facial hair**, not race or sex. **DECIDED 2026-10-26 (Tery), pending Mub's sign-off: keep complexion and sex.** "A detective should be able to say 'black man with glasses and a beard'." The main search sends a description of a person to the face-description search (WP-S4); every result says it matched on AI-written descriptions and is a candidate, not an identification. Risk accepted knowingly: demographic narrowing of candidates; recommend a privacy impact assessment before a real agency's data | Mike + Tery |
| 7 | **Names from filenames** (`Smith_John_0001.jpg` becomes "Smith John"), and text search **merges photos by that name into one "person"** | `faces.py:66-75, 458-493` | Turns a file name into an identity. Replace with an optional operator-entered **reference label** with provenance; never group by it | Mike |
| 8 | **Image views not audited**; originals served with EXIF/GPS | `GET /api/faces/images/{id}` | Every face viewed should leave an audit row; crops should be re-encoded without metadata | Mike |
| 9 | **Desktop app breakages:** `<img src>` doesn't load in Tauri; `/faces` isn't in the desktop route table; clicking an `/api/` link saves the full photo to Downloads; WebView2's "Save image as…" menu | `FaceSearch.tsx:160`, `shell/routes.tsx`, `downloads.ts`, Tauri config | Faces don't render in the app today; evidence can leak to the workstation disk | Tery |

## 3. The concept: one composer, three lenses

A single **composer** at the bottom of Chat takes text, images and filter chips. A visible **lens**
says what kind of search you're running, and you can always change it:

| Lens | What it does | Results look like | AI-written prose? |
|---|---|---|---|
| **Ask** (default) | Today's question answering over documents | Answer + citations + Sources (unchanged) | Yes |
| **Photos & video** | What's in the pictures (descriptions now; visual fingerprints and video next) | **Contact sheet** with a time strip; table toggle | **No** |
| **Faces** | Similar faces, or a written description of a face | **Ranked candidate list** of face crops beside the query face | **Never** |

**How the lens is chosen:** deterministic rules, shown before you press Send:
- Words like *photo, picture, video, footage, CCTV*, or a date/time phrase, switch to **Photos & video** and create an editable time chip ("Taken 18 Oct 2026 · 17:00–21:00 · camera clock").
- **Dropping an image never starts a face search by itself.** It opens the **probe stage**, where you choose *Find similar faces*, *Find similar scenes*, or *Ask about this image*.
- **Faces is only ever chosen on purpose** (menu, Alt+3, or clicking a face). Words are never turned into a biometric search, and users without `face.search` never see the lens.

**The thread becomes the investigation trail.** Each search adds a full-width result block whose
header shows its lens, query, chips and **lineage** ("from Face 2 of `cctv_0412.png`"). Clicking any
tile opens the **Inspector** on the right: the full photo, the matched face boxed, provenance, and
pivots.

**Navigation:** no new menu item. `/faces` is retired into Chat's Faces lens, which also fixes the
desktop app having no `/faces` route. Face import moves into **Documents** (one upload path; faces
become a derived index of a registered document).

## 4. Look and feel: "Forensic Light Table"

The recommended art direction, chosen over "Command Centre Dark" and "Case File Paper":
- **Calm and precise.** Photos lie on a neutral cool-grey well, like prints on a lit table. Thin navy hairlines, DM Sans body, Rajdhani section labels, mono for every timecode, filename and score.
- **One blue thing per screen:** the face being searched.
- **Imagery is never tinted, blurred or filtered.** Overlays sit on top and switch off with `B`.
- **Security signals stay sacred.** Classification and compartment chips live in a **SecurityStrip** outside the image, never over pixels (a photo could contain a fake "Unclassified" label), never truncated, never fading. Confidence must never use colour, because the chip colours already mean classification.
- **Dark mode is a "darkroom".** The lightbox and compare view are always on a dark stage, in either theme.
- **Motion explains where things came from**, using the existing tokens (160 / 280 / 480 ms, `cubic-bezier(.22,1,.36,1)`). No animation library is needed. Everything respects `prefers-reduced-motion`.

**Banned, because it looks like surveillance theatre:**
- scan lines, radar sweeps, crosshairs, glow, glitch, typewriter text
- "ANALYZING…", percentages, red/green states
- "MATCH" / "IDENTIFIED" stamps
- landmark meshes or heat-maps drawn on faces

## 5. Signature "wow" moments

1. **Drop → faces found.** The photo settles in (220 ms). "Finding faces…" shows true status, with no fake progress. Numbered boxes **draw themselves** onto each face, left to right, all within ~0.7 s even for 20 faces. Faces that are too small or blurred get a dashed box and the words *"Low detail"*.
2. **Pick a face.** Hovering dims everything outside that face. Clicking flies the **face crop out of the photo into the search slot** (360 ms). The photo stays put so you can see who you're searching for. Keys 1–9 pick too.
3. **Results arrive in rank order.** Rows settle in, each with a three-tick similarity meter. No counting numbers, no shuffles.
4. **Compare (the hero moment).** Query face and candidate side by side, **scaled so the eyes line up** (eye-line guide on `G`). Swipe mode drags a divider across; blink mode alternates at 2 Hz (manual under reduced motion). Ends in a recorded decision (§6).
5. **Proximity map.** The query face sits at the centre, and candidates sit at a distance that *is* the similarity score, with band rings. Same-photo candidates are joined by dotted arcs. A stunning view that's honest about what it shows.
6. **Time strip.** Photo results plotted across the requested time window. Drag to narrow it.
7. **Video moments** (with V5). A scrubber with match ticks. Clicking plays from 3 s before the moment; `[` and `]` jump between moments. Shows "00:14:32 · 18 Oct 2026, 7:42 PM by the camera's clock".
8. **Lightbox.** Zooms in from the thumbnail. Zoom past 400% shows **real pixels** (`image-rendering: pixelated`), so smoothing never invents detail that isn't in the evidence.
9. **Pivots on every result:** *Find similar faces · Find this vehicle (drag a box) · Same time ±30 min · Same camera/source · Search this plate*. Each adds a block to the trail.
10. **"Kuloko read this as…".** Before visual fingerprints exist, a dropped image's region is described by the vision model as an **editable** query ("yellow cargo van with roof rack"). That's honest about what's being searched.

## 6. Trust by design: leads, never identifications

- **Bands, not numbers.** Strong / Possible / Weak similarity, as words plus a monochrome three-tick meter. The raw score lives only in the Inspector: "Cosine similarity 0.47 · not a probability". Bands are computed and **calibrated on the appliance**; until calibrated, show "Bands not calibrated for this appliance". Weak results stay collapsed by default.
- **Face similarity and description matches are never mixed in one ranked list.** Each block says how it matched: *"Compared faces"* vs *"Matched on AI-written descriptions of faces, not on the faces themselves."*
- **A fixed banner on every face result** (proposed for the locked-wording register): *"Candidates, not identifications. A candidate is an investigative lead only — never grounds for arrest, search or charge on its own."*
- **Verify step.** A candidate becomes a lead only through **Compare → Decision**, and the decision requires a written reason. The vocabulary is locked to: *Possible lead — needs investigation · Not the same person · Can't tell — image quality*. There is no "Identified" or "Confirmed". Optionally, a **blind second verifier**, who sees no score, rank or first decision.
- **Purpose first.** Face search asks for a **case number and purpose**, shown as a chip ("Case 26-4471 · recorded"). A fixed line: *"Your searches, the photos you open and your decisions are recorded under your name."* Plus a **My face searches** history.
- **Provenance panel** per candidate:
  - source document and classification
  - capture time **and where it came from** (WP-V4a)
  - who uploaded it and when
  - the matched face boxed in its photo
  - model and calibration IDs
  - descriptions labelled "AI-written"
  - reference labels shown as *"Reference label (from filename/booking record) · unverified"*, never as "Name:"
- **Quality warnings:** *"Face is 38 px wide — results will be unreliable."* Plus an *About these results* note that accuracy varies with image quality and across demographic groups (NIST FRVT).
- **D4 everywhere:**
  - counts only of what's shown, and no "N hidden"
  - identical empty and refused states
  - pins, notes and groups re-filtered for each viewer
  - notes inherit the highest classification they discuss
  - blob URLs cleared on sign-out
- **Never in scope:** watchlists and alerts on ingest, "cluster everyone", demographic filters, bulk ICBC copies (BC OIPC F12-01: police use requires a warrant or court order).

## 7. Key flows

| Flow | Steps |
|---|---|
| **CCTV still, 4 people** | Drop or paste → probe stage draws 4 boxes → press **2** → crop flies to the composer, lens = Faces → Enter ("Comparing face… 4 s", cancellable) → ranked crops with bands → Inspector shows the full photo with the match boxed and the other faces faint (pivots) → **C** compare → decision is audited |
| **"Yellow van, Oct 18 evening"** | Type it → lens switches to Photos & video and the time chip appears (editable) → contact sheet + time strip → *"Matched on AI-written photo descriptions"* (until fingerprints land) |
| **Describe a suspect** | Faces lens → *"rose tattoo left side of neck, round glasses"* (attribute chips only insert text) → description matches with your terms highlighted → **Find similar faces** turns a description hit into a face search |
| **Pivot** | From any tile: similar faces (sends the face id, not bytes) · drag a box round the van · ±30 min · same camera · this plate. Each pivot adds a block with lineage |
| **Import mugshots / photos** | Documents → drop a folder → (with `face.enroll`) *Faces in these photos: Don't index · Index for matching · Reference set* → **label preview table** before committing → normal classification/compartment pickers → register gains a **Faces** column |

## 8. What Mike's API needs to add (for this UI)

1. **Index faces from documents** into per-classification `faces-<class>` collections keyed by `(document, face_index)`. Compartments go through the **existing** predicate; to keep the top-k from shrinking, pass the caller's uncovered sources as a Qdrant `must_not`, with no payload copies.
2. **`POST /api/faces/probes`** (detect only): returns `probe_id`, image size and `faces[{index, box, quality}]`. Embeddings stay server-side with a TTL. Normalise EXIF orientation first.
3. **`POST /api/faces/searches`** `{probe_id, face_index | manual_box, scope, case_number, purpose}` returns `search_id`, a page and a cursor. Each candidate carries `band`, `calibration_id`, the **matched `box` in the source photo**, `faces_in_photo`, document ref, `capture{local, source}`, classification, and a server-gated compartment. `GET …/searches/{id}?cursor=` re-checks access on every read.
4. **`GET /api/faces/points/{id}/crop?size=256&aligned=1`**: re-encoded JPEG with no EXIF, gated and audited. The model service returns **5-point landmarks** for eye alignment.
5. **Pivot by face id**: `{face_id}` instead of re-uploading bytes. A face id the caller can't see returns the same empty result as a real empty search.
6. **Calibration profile**: versioned band thresholds from a face eval set (consented or synthetic pairs; LFW only in dev).
7. **Phase 2:** decisions, append-only notes, case lead lists, a server-generated verification sheet, a supervisor oversight report.

## 9. Delivery phases

| Phase | Mike (appliance) | Tery (Tauri app / UI) | Done when |
|---|---|---|---|
| **F0: safe to keep** | §2 items 1–8: queue scoped to own jobs; purge keeps audit rows and writes `face.purge`; image views and candidate lists audited; attributes and filename names removed; `box` + `query_faces` returned; `face.search`/`face.enroll` slugs + flag; licence decision | Shared `useApplianceImage` hook (fetch → blob, cleared on sign-out); `/faces` reachable behind the flag; no `/api/` anchors on evidence; WebView2 context menu off; honest placeholder | Cassie/Alba checkpoint (positive control first): Alba's results and queue are shaped exactly like "nothing there"; purge leaves audit rows; licence recorded |
| **F1: faces from documents + the new composer** | Faces indexed from documents; probes, searches with cursors, crops with landmarks, calibration (or "uncalibrated") | Composer with lenses and chips; probe stage with drawn boxes and pick-a-face; candidate list with bands; Inspector with provenance; Photos contact sheet + time strip | A 3-face still requires a pick; the matched box shows in the source photo; reclassifying a source removes its face from an existing search for a lower-cleared user; eval GATE GREEN |
| **F2: verify and keep** | Decisions, notes, case lead lists, verification sheet, oversight report, blind second verifier | Compare view (aligned, swipe, blink); decision dialog; case lead board; My face searches; proximity map; lightbox | Hand check with 2–3 investigators in which **nobody calls a candidate "a match"**; the sheet reproduces probe hash, model, calibration, ranks and decisions |
| **F3: video + unified search** | Faces and descriptions per video frame (V5); visual fingerprints (V2) fused with time | Video moment scrubber; Rust range-streaming scheme through the one proxy (no disk writes); pivots across photos, faces and video | The target query with a face returns timestamped moments; a 1 GB video seeks with no file writes under the user profile |

## 10. Decisions for Mub

1. **Face matching in scope at all**, as a per-agency module behind a privacy impact assessment and its own permission?
2. **Licence route:** the shipped face model is OpenCV SFace (Apache-2.0). Confirm the Qwen vision-model licence before an SPS shipment.
3. **One upload path:** faces as a derived index of Documents (recommended), retiring the separate face store?
4. **Second verifier:** required by default?
5. **Probe retention:** how long query images are kept on the appliance.
6. **Verification sheets:** may they ever be saved to a workstation, or print only?
7. **New locked wordings** (banner, decision vocabulary, "Matched on AI-written…", "Reference label…").
8. **Wireframe updates** (the wireframe is the spec): composer with lenses and chips; probe stage; Photos block + time strip; Faces block, Inspector and Compare; Documents face options + label preview + Faces column; Groups & Access slugs; video block.

## Appendix: component inventory (for engineering)

MediaQueryWell · FaceBoxOverlay (SVG) · FaceCrop · SimilarityBand · ScoreDetail · BandGroup ·
FaceMatchRow / Tile · ComparePanel · ProximityMap · PhotoResultGrid / PhotoTile · SecurityStrip ·
CaptureLine · MomentTimeline · MomentCard · EvidenceInspector · MediaLightbox · ProvenanceBlock ·
ResultsLedger · VerifyBanner · LensToken · TimeChip · PivotBar · DecisionDialog.
States and specs for each are in the visual review notes (see the session's design-review output).
