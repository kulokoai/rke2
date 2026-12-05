# Kuloko — Multimodal Search in the Desktop App: Build Plan — PROPOSED

*Drafted 2026-10-26 by Tery Emilson with Claude Code. Implements the Tery column of
`docs/Kuloko_Multimodal_Search_UX_Plan_PROPOSED.md` §9 (F0–F3) in the Tauri app
(`windows-client/app`). Branch `temilson/video-image-handling` at `12cbeb1`. Not locked.*

---

## 1. What "in the Tauri app" means here

The desktop app does not have its own copy of the UI. `windows-client/app/vite.config.ts:52-65`
aliases `@/` to `ui/src` and stands in for `next/*`, so the app runs the web UI's screens directly.

So the plan is:
- **Build once, in `ui/src`.** Every new component works in the browser and in the app.
- **Desktop-only plumbing goes in `windows-client/app`:** the route table, `downloads.ts`, the Rust
  proxy, the CSP, WebView2 settings and (for video) a media scheme.
- **Where the two must differ, use the existing alias seam** (`vite.config.ts:55-58`, the
  `workstationPrep` pattern) rather than `if (isDesktop)` checks scattered through `ui/src`.

## 2. What is broken in the app today

| # | Problem | Where | Effect |
|---|---|---|---|
| 1 | `<img src="/api/…">` never reaches the appliance (only `fetch` goes through the Rust proxy) | `FaceSearch.tsx:160-164`; `MessageContent.tsx:113, 173, 257` | Face results and answer images are blank in the app |
| 2 | No `/faces` in the desktop route table | `shell/routes.tsx:33-48` | The Faces nav item silently bounces to `/` (`main.tsx:86-87`) |
| 3 | The photo thumbnail is wrapped in `<a href="/api/…">` | `KulokoChatShell.tsx:555` | One click saves the full photo to Downloads, with no dialog (`downloads.ts`, `api_proxy.rs:231-273`) |
| 4 | WebView2 defaults are on: right-click "Save image as", Ctrl+S / Ctrl+P, and dragging an image out to Explorer | `tauri.conf.json` (not configured) | Evidence can reach the workstation disk outside any audit |
| 5 | Middle-click on an `/api/` link isn't intercepted | `downloads.ts:32` (left click only) | Opens a broken window rather than being handled |
| 6 | The CSP has no `media-src` | `tauri.conf.json:27` | Any `<video>` is blocked |
| 7 | The proxy drops `Range` and `Content-Range`, and aborting doesn't cancel the Rust transfer | `api_proxy.rs:107-112`, `apiFetch.ts:69-85` | No video seeking; a cancelled search keeps downloading |
| 8 | HTML `onDrop` gets no files while Tauri's `dragDropEnabled` is on (Prep relies on Tauri's drop) | `PrepPanel.tsx:83-95` | Drag-an-image-into-the-composer needs a different path in the app |
| 9 | The thumbnail blob pattern is inline, has no `AbortController`, no size cap and no sign-out revocation | `KulokoChatShell.tsx:518-568` | Every new image surface would copy these gaps |

## 3. Constraints every package follows

- **The wireframe is the spec.** The composer, lenses, probe stage, Faces/Photos blocks and new
  slugs aren't in `Kuloko_UI_Prototype_v2_1.html`. UI for them doesn't merge until the wireframe
  shows it (WP-F1W).
- **Faces stay invisible by default.** The Faces lens is gated on `hasPerm("face.search")`. That
  slug doesn't exist yet, so nobody sees the lens until Mike seeds it, which is the safe default.
- **The UI is model-agnostic.** The face model may change for licensing (SFace is 128-d, ArcFace
  512-d). The UI never assumes an embedding size or score scale. It shows the server's **band**, and
  shows the raw score only in the Inspector, labelled "not a probability".
- **D4 (no-oracle):** a refused image and a missing image look identical (no image, never a broken
  one); counts show only what's on screen.
- **No evidence on the workstation disk** (ADR-001 extends to viewing): no `/api/` anchors on
  evidence, no drag-out, no browser save, and a canary check proves it (§5).
- **No egress:** app code calls `applianceRequest()`, not `fetch`. Any new Rust HTTP goes through
  `ApiProxy`'s shared client. `pnpm check:no-egress` stays green, and is extended when the CSP
  changes.
- **Locked wordings:** the new banner, the decision vocabulary and the "Matched on AI-written…" and
  "Reference label…" lines go through Mub (UX plan §10.7), then into a pinned test like
  `deliberate-by-design.test.ts`. The existing §3-δ items stay byte-identical, especially the
  IngestPanel ones.

## 4. Work packages, in order

| WP | What | Depends on | Size |
|---|---|---|---|
| **F0D** | Desktop evidence safety + shared image loading | Nothing. **Start now** | M |
| **F1C** | Faces API contract + mock appliance endpoints | Mike agreeing the shape (not his code) | M |
| **F1W** | Wireframe additions | Mub sign-off | M |
| **F1P** | Composer with lenses + Photos lens | F1W; a retrieval-only query mode (§6) | L |
| **F1F** | Faces lens: probe stage, candidates, Inspector | F1W, F1C; UX §10.1 (faces in scope at all) | L |
| **F2V** | Compare, decisions, lightbox, lead board | Mike F2; UX §10.4, 10.6, 10.7 | L |
| **F3M** | Video: Rust range streaming + moment scrubber | Mike V5; spike S4 | L |

F0D, F1C and F1W can run in parallel this week. F1P and F1F can be built against the mock while
Mike works, then switched to the real API once his endpoints pass the same contract tests.

### WP-F0D — Desktop evidence safety (start now)

Matches UX plan F0, Tery column. **Built 2026-10-26**: see `docs/WP-F0D_Assumptions_Confirmed.md`.
The desktop hand check and the S1 scan (`docs/WP-F0D_HandCheck_Desktop.md`) are pending.

1. **`useApplianceImage(url, {maxBytes})`** in `ui/src/lib/media/`. It does fetch → `image/*`
   check → size cap → `blob:` URL, with an `AbortController`. A module-level registry lets
   `revokeAllApplianceMedia()` clear every live URL. It uses plain `fetch`, not `cp()`: a refused
   thumbnail shows nothing; it doesn't redirect to sign-in.
2. **`<EvidenceImage>`**, the only way evidence pixels are rendered. It sets `draggable={false}` and
   blocks `dragstart` and `contextmenu`. Swap it in at `PhotoSourcePreview`, `FaceSearch.tsx:160`
   and the three `MessageContent.tsx` sites.
3. **No `/api/` anchors on evidence.** The thumbnail click (`KulokoChatShell.tsx:555`) opens an
   in-app viewer instead (a minimal one now; F2V's lightbox later). The explicit "Download" row
   action stays as it is, pending decision D-a (§7).
4. **Sign-out clears media.** Call `revokeAllApplianceMedia()` when `AuthSessionProvider` status
   becomes `unauthenticated`, in `redirectToLogin()`, and on the desktop `/login` hook
   (`main.tsx:96-103`).
5. **Desktop shell:**
   - Add `/faces` to `routes.tsx`. This is interim: F1F retires `/faces` into the lens.
   - Handle `auxclick` in `downloads.ts`.
   - Add a shell-wide `contextmenu` policy: native menu allowed on editable fields and selected
     text only.
   - Spike S3 decides whether WebView2's accelerator keys are also switched off in Rust.
6. **Route-parity test** (ui vitest, in the style of `stylesheet-parity.test.ts`): every
   `navConfig` route is either in the desktop `STATIC` table or on an explicit web-only list. This
   catches the `/faces` class of bug for good.
7. **Honest copy:**
   - Replace the "white male…" placeholder (`FaceSearch.tsx:114`).
   - Show a filename-derived name as "Reference label · unverified", never as a name.
8. **Spikes S1–S3** (§5) run inside this WP.

**Done when:**
- Cassie sees face and photo thumbnails in the **desktop app** (positive control first).
- For Alba, a refused image and a nonexistent image render identically.
- Right-click, drag-out, click and middle-click on evidence each leave nothing on disk, proven by
  the S1 canary scan.
- All gates in §8 are green.

### WP-F1C — Faces API contract + mock

**Built 2026-10-26**: see `docs/WP-F1C_Assumptions_Confirmed.md`. **Correction found while building:**
the mock serves only the Prep and faces contracts, so the full web UI can't run against it.
Components are built in vitest against responses captured from the mock; rendered pixels need a real
appliance. Whether to grow the mock (add `/api/auth/me` plus stubs) is a WP-F1F decision.

- Write `docs/Kuloko_Faces_API_Contract_PROPOSED.md` with exact JSON for UX plan §8 items 2–5, plus
  the retrieval-only query mode (§6). It covers:
  - probes
  - searches with cursors, bands and a nullable `calibration_id` ("uncalibrated")
  - crops with optional 5-point landmarks
  - pivot by `face_id`
  - boxes in source-image pixels after EXIF orientation
  - the D4 rule that a face id you can't see returns the same empty result as a real empty search

  Mike reviews the shape. The UI depends only on this document.
- Implement those endpoints in `windows-client/mock-appliance/main.py` with **synthetic, generated
  fixture images**: no real faces, so there's no consent question and no model licence. Building
  and testing the UI's components then needs no GPU and no face model.
- Add cases to `mock-appliance/test_contract.py`. The suite already runs against the real
  `kuloko-api` (`KPREP_BASE=https://query.rag.local`), so once Mike's endpoints land, **the same
  tests prove the mock and the appliance agree.**
- Add a typed client at `ui/src/lib/api/facesClient.ts`.

### WP-F1W — Wireframe additions (for Mub)

**Drafted 2026-10-26** as `docs/Kuloko_UI_Prototype_v2_1_Addendum_Multimodal_PROPOSED.html`:
eight screens in v2_1's own stylesheet, with spec notes, a decision checklist and the proposed
locked wordings. It's a separate PROPOSED file so the approved prototype doesn't claim anything
unsigned; on sign-off its screens fold into v2_1. Deep links: `…_PROPOSED.html#photos`,
`#candidates`, …

Add these to the wireframe:
- the composer lens token and chips
- the probe stage
- the Photos block and time strip
- the Faces block, Inspector and Compare
- the Documents face options and label preview
- `face.search` and `face.enroll` in the Groups permission panel

Also bundle the proposed new locked wordings. This covers UX plan §10.7 and §10.8 in one review.

### WP-F1P — Composer with lenses + Photos lens

**Built 2026-10-26, ahead of WP-F1W on Tery's call**: see `docs/WP-F1P_Assumptions_Confirmed.md`.
It doesn't merge to `main` until Mub signs off the wireframe. It works on today's appliance (first
SSE frame, no `generate: false` yet). The step-0 refactor wasn't needed; image input (probe stage)
moves to WP-F1F, where its first action, Find similar faces, lives.

0. **Refactor first, with no change in behaviour.** Extract `Composer` and the message renderer from
   `KulokoChatShell.tsx` (1,581 lines). `chat-composer.test.tsx` and `photo-search.test.tsx` stay
   green.
1. `ChatMessage` (`:81`) gains a result block: `{kind: answer | photos | faces, lens, chips,
   lineage}`. `sendText` (`:1081`) branches by lens.
2. **Deterministic lens rules and time-phrase parsing** in `ui/src/lib/search/`. These are pure
   functions with table tests. The time chip maps onto the existing `captured_from` / `captured_to`
   filters (V3a). No LLM is involved in choosing a lens.
3. **Image input:**
   - paste (reusing `imageFileFromClipboard`) and a file picker everywhere
   - drag and drop as spike S2 decides
   - the probe stage, with each action shown only when its API exists
4. **Photos lens:**
   - `PhotoResultGrid` / `PhotoTile`, built on `useApplianceImage`
   - the time strip and a table toggle
   - "Matched on AI-written photo descriptions"
   - **no generated prose**, which needs §6 item 1
5. **`SecurityStrip`:** classification plus `CompartmentChip` (still the only renderer of
   compartment labels), always outside the image.
6. **Inspector,** in the Sources drawer slot.
7. Add the missing 480 ms motion token. Everything respects `prefers-reduced-motion`.

The Home composer (`OsHomeLanding.tsx`) stays Ask-only in this WP.

### WP-F1F — Faces lens

- **Visible only with `face.search`.** The mock grants it; the real appliance doesn't until Mike
  seeds the slug.
- **Probe stage:**
  - `FaceBoxOverlay` (SVG), with keys 1–9 to pick a face
  - a dashed "Low detail" box for weak faces
  - a manual box
  - case number and purpose before the first search
  - the fixed line "recorded under your name"
- **Candidates:**
  - `SimilarityBand` (words plus a three-tick meter), a "Bands not calibrated" state, and Weak
    results collapsed
  - the `VerifyBanner`
  - face-similarity results and description matches never in one list
- **Inspector:**
  - the source photo with the matched face boxed, from the crop endpoint
  - the provenance block
  - "Find similar faces" by `face_id`
- **Cancellable search:** add an `api_fetch_cancel` command so an aborted request stops in Rust as
  well (§2 #7).
- **Retire `/faces`** (page, nav item and desktop route) once the lens ships.
- **Switch from the mock to the real API** when Mike's F1 endpoints pass the F1C contract tests.

**Done when:** UX plan F1's criteria pass in the desktop app, with the Cassie/Alba hand check. In
particular, reclassifying a source removes its face from an existing search on the next read for a
lower-cleared user.

### WP-F2V — Verify and keep

- `ComparePanel`:
  - eye-aligned using the landmarks
  - swipe
  - blink at 2 Hz (manual under reduced motion)
- `DecisionDialog`, with the locked vocabulary and a required reason
- the case lead board
- My face searches
- `ProximityMap` (SVG, no library)
- `MediaLightbox`, showing real pixels past 400%

Printing and verification sheets follow UX §10.6.

### WP-F3M — Video

- **Media scheme:** register an async custom URI scheme in Rust; on Windows it's served as
  `http://kmedia.localhost/…`. The handler:
  - forwards GET and `Range` to the appliance **through `ApiProxy`'s shared client**, so no new
    `reqwest` client is created and the no-egress rule holds
  - returns `206` with `Content-Range` / `Accept-Ranges` and `Cache-Control: no-store`
  - streams the body and never buffers it whole
  - accepts only `/api/` media paths
- **CSP and guard:** the CSP gains `media-src http://kmedia.localhost`, and
  `check-no-egress.mjs` gains a rule that `media-src` allows only that origin.
- **Fetch path:** add `Range` to `FORWARDED_HEADERS` and add `Content-Range` / `Accept-Ranges` to
  `RETURNED_HEADERS`.
- **`MomentTimeline`:**
  - playback starts 3 s before the moment
  - `[` and `]` jump between moments
  - the camera-clock caption
- **Done when (UX F3):** a 1 GB video seeks with no file writes under the user profile, proven
  with the S1 canary scan run against video.

## 5. Spikes (time-boxed; each writes its result into the WP's Assumptions doc)

| # | Question | How | Feeds |
|---|---|---|---|
| S1 | Does viewing evidence in the app leave content on disk (WebView2 cache, blob spill to disk, Downloads)? | Put `KULOKOCANARY` in a JPEG comment segment (the inline route serves original bytes), view it every way the app allows, then scan `%LOCALAPPDATA%\ai.kuloko.prep\EBWebView` and Downloads. If anything is found, try `"incognito": true` on the window. `ui/src` keeps no auth state in localStorage, so this should be safe | F0D, F3M |
| S2 | Image drag-and-drop into the composer, given that Tauri's drop handling is on | Tauri's `onDragDropEvent` with a hit-test over the composer, then a Rust command that reads the dropped image (type-checked, size-capped, memory-only). Prep's drop must keep working | F1P |
| S3 | ~~Turning off WebView2's context menu and accelerator keys from Rust~~ **Dropped (D-c: printing allowed).** The context menu is handled in JS (`shell/contextMenu.ts`). It comes back only if hand check H6 shows Ctrl+S saving the page | `with_webview` + `webview2-com` | — |
| S4 | Range streaming through a custom scheme on WebView2 | A minimal handler that seeks a local test video served by the mock with Range | F3M (do it early: it's the biggest technical unknown) |

## 6. What the appliance needs that UX plan §8 doesn't list

1. **A retrieval-only query.** `QueryBody` (`routers/gateway.py:104-115`) always generates an
   answer. The Photos lens must show no AI prose. Hiding it on the client would still spend GPU
   time on every photo search. This needs something like `generate: false`, returning the same
   `classification` frame and sources.
2. **Range on media endpoints.** FastAPI 0.139's `FileResponse` should honour `Range`; confirm it
   on the actual video route before F3M.
3. **A decision on the explicit Download of photos** (D-a below). It decides whether
   `GET /api/documents/{f}` for images stays downloadable from the desktop app.

## 7. Decisions (new, beyond UX plan §10). Answered by Tery 2026-10-26 "for now"; Mub to confirm

- **D-a: Download evidence from the app? YES.** Only through the explicit, audited Download action.
  The browser's own exits (Save image as, Copy image, drag-out, one-click `/api/` links) are closed,
  so the audited route is the only way out.
- **D-b: Screen-capture protection? NO.** `contentProtected` is not set, so Teams and Zoom sharing
  keep working.
- **D-c: Printing? YES.** WebView2's accelerator keys stay on, so spike S3 is dropped. It only comes
  back if Ctrl+S turns out to save the page with its images (F0D hand check H6).

## 8. Gates for every WP

Compare against the latest record. Note that handoff §9a stops at WP-P1. The V3a and V4a numbers
live in their Assumptions docs, so the first WP here should backfill §9a.

- ui `npx tsc --noEmit` clean; ui `npx vitest run` with only the known `query-workspace` failure
  (V3a: 645 pass)
- windows-client `pnpm typecheck` clean; `cargo test --lib` (V4a: 45/45); `pnpm check:no-egress`;
  `test.bat quick`
- `cargo test --test zz_real_proxy` against MUBAI. Extend it with binary, multipart and (F3M)
  Range cases
- the WP's checkpoint script and a **rendered-pixels Cassie/Alba hand check in the desktop app**
  (a green checkpoint is not a green screen)

## 9. First steps

1. **WP-F0D**, with spikes S1 and S3: it has no blockers and fixes the evidence-to-disk paths that
   exist today.
2. **Draft the F1C contract** and send it to Mike alongside his licence work. The contract is
   model-agnostic, so a model swap doesn't change it.
3. **Draft the F1W wireframe additions** for Mub, bundled with UX §10 and D-a to D-c.
4. **Spike S4** when there's a gap, before F3M is scheduled.
