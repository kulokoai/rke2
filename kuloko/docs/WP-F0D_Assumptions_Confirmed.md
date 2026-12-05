# WP-F0D — Desktop evidence safety — Assumptions Confirmed

*2026-10-26 · Tery (with Claude Code) · branch `temilson/video-image-handling` on `12cbeb1`*
*Plan: `docs/Kuloko_Multimodal_Desktop_Build_Plan_PROPOSED.md` §4 (WP-F0D), implementing the Tery
column of `docs/Kuloko_Multimodal_Search_UX_Plan_PROPOSED.md` §9 F0.*

## Decisions this WP builds on (Tery, 2026-10-26, "for now")

| # | Question | Decision | Effect here |
|---|---|---|---|
| D-a | May evidence be downloaded to the workstation from the app? | **Yes** | The explicit Download stays, through the audited route. It is the **only** way out: the browser's own exits (Save image as, Copy image, drag-out, one-click `/api/` links) are closed |
| D-b | Block screenshots of evidence views (`contentProtected`)? | **No** | Not set; Teams screen sharing keeps working |
| D-c | Allow printing evidence views? | **Yes** | WebView2's accelerator keys are left on. Spike S3 (switching them off from Rust) is dropped |

## Scope (as built)

| Piece | Where |
|---|---|
| Shared evidence loader: fetch → `image/*` check → 32 MiB cap → `blob:`. One request per URL shared by every view, aborted and revoked with its last user, all swept by `revokeAllApplianceMedia()` | `ui/src/lib/media/applianceImage.ts` |
| `EvidenceImage` (no drag-out, no context menu) and `evidenceImageGuards` | `ui/src/components/media/EvidenceImage.tsx` |
| `EvidenceLightbox`: a portal to `body`, keyboard (Esc and arrows), focus in and back, optional Download | `ui/src/components/media/EvidenceLightbox.tsx` |
| Photo thumbnail: a button that opens the viewer, replacing `<a href="/api/…">` (which, in the app, saved the photo to Downloads on one click) | `KulokoChatShell.tsx` `PhotoSourcePreview` |
| Answer images and their lightbox go through the shared components, replacing three `<img src="/api/…">` | `MessageContent.tsx` |
| Face results fetched (they were blank in the app). Placeholder no longer invites "white male…". A filename-derived name shows as "Reference label (from file name) · unverified: …" | `FaceSearch.tsx` |
| Sign-out sweep: when the session goes unauthenticated, in the global 401 redirect, and on the desktop `/login` hook | `AuthSessionProvider.tsx`, `controlPlane.ts`, `shell/main.tsx` |
| `/faces` desktop route (interim until the Faces lens) | `shell/routes.tsx` |
| Middle click (`auxclick`) on an `/api/` link is the same audited download | `shell/downloads.ts`, new `shell/downloadTarget.ts` |
| WebView2 context menu only in text fields and over selected text; never over media | new `shell/contextMenu.ts`, installed in `shell/main.tsx` |
| Spike S1 tool: a canary JPEG plus a disk scan of the app's WebView2 profile, logs, Temp and Downloads | new `windows-client/tools/evidence_canary.ps1` |

## Assumptions

| # | Assumption | Status | Evidence |
|---|---|---|---|
| 1 | Fixing `ui/src` fixes the desktop app | **Confirmed** | `windows-client/app/vite.config.ts:52-65` aliases `@/` to `ui/src`. The desktop `pnpm build` bundles the new components |
| 2 | In the app only `fetch` reaches the appliance; `<img src="/api/…">` does not | **Confirmed** | `shell/apiFetch.ts` replaces `window.fetch`; an image load goes to the app's own origin. This was already established by `4d769da` |
| 3 | The proxy hands back `Content-Type` and `Content-Length`, so the `image/*` check and the size pre-check work in the app | **Confirmed** | `RETURNED_HEADERS`, `api_proxy.rs:108-112`. If `Content-Length` is missing, the cap is applied to `blob.size` instead |
| 4 | Aborting a load stops the transfer | **Partly.** JS stops waiting, but the Rust side streams to the end (`apiFetch.ts:69-85`; no cancel command) | Accepted for thumbnails. A cancel command is planned for WP-F1F (cancellable face search) |
| 5 | The viewer's Download is the same audited exit as the row's ↓ link | **Confirmed** | Both are `/api/documents/{filename}` (not inline). In the app `downloads.ts` sends it to `api_download`; on the appliance it is audited as `document.download` |
| 6 | A full page load already discards `blob:` URLs; only the app's no-reload sign-in redirect could keep them | **Confirmed by reading; swept anyway** | `main.tsx` Gate redirects with `navigate()` (no reload) when `status` becomes `unauthenticated`. The provider sweep covers that path. The sweeps in `redirectToLogin` and the `/login` hook don't rely on a page load |
| 7 | One shared request per photo is safe for D4 | **Confirmed** | The cache key is the URL, within one page and one session. It's swept on sign-out, and nothing is kept across users or reloads. A refused load gives `null`, which renders the same as missing (tested) |
| 8 | React StrictMode can cause a second fetch and audit row | **Dev builds only** | StrictMode mounts, releases (aborts) and remounts, so the next mount refetches. Production React doesn't double-invoke effects |
| 9 | WebView2 shows its default context menu in this Tauri version | **Confirmed by reading; confirm by hand** | Tauri 2.11 has no config for it. The JS policy is the control. Hand check H3 |
| 10 | `draggable={false}` and a cancelled `dragstart` stop dragging a photo out of WebView2 into Explorer | **To confirm by hand** (H4) | jsdom can't show a drop into Explorer |
| 11 | Ctrl+S in WebView2 doesn't save the page with its images | **Unknown, to confirm by hand** (H6) | If it does, that is an unaudited exit and S3 comes back, for Ctrl+S only (printing stays) |
| 12 | `/faces` imports as-is | **Confirmed** | `ui/src/app/faces/page.tsx` is a synchronous client page; desktop typecheck and build are green |
| 13 | No new screen or slug, so no wireframe gate | **Confirmed, with one change for Mub to note** | In the **web UI too**, clicking a photo thumbnail now opens the in-app viewer rather than a new browser tab. The viewer already existed for answer images |
| 14 | The reference-label wording may ship before Mub's §10.7 decision | **Interim, not locked** | Not added to the locked register; the Faces page is interim until the lens. The final wording is Mub's |
| 15 | The canary survives the round trip | **To confirm by hand** (S1's positive control) | The marker sits in a JPEG comment segment, and the inline route serves the stored original. The file decodes as a normal 640×480 JPEG and passes the `FF D8 FF` magic check. The scan's Downloads group is the positive control |

## Verification on this machine (Windows dev box; no Docker engine running)

| Gate | Result | Log (`docs/run-logs/`) |
|---|---|---|
| ui `npx tsc --noEmit` | clean | `f0d-final-ui-tsc.log` |
| ui `npx vitest run` | **676 passed, 1 failed**: the known `query-workspace.test.tsx` only (baseline 649 + 1; 27 new) | `f0d-final-ui-vitest.log`, `f0d-baseline-ui-vitest.log` |
| New tests | `evidence-media` 14 · `desktop-shell` 9 · `face-search` 3 · `photo-search` +1 (8 total) · `message-content` (rewritten for blob loading) | `f0d-targeted.log` |
| **Stash proof** | Fixes stashed: **5 new tests fail** (route parity, the three FaceSearch tests, the thumbnail viewer test). Restored: green | `f0d-stash-proof.log` |
| windows-client `pnpm typecheck` | clean | `f0d-final-wc-tsc.log` |
| windows-client `pnpm build` | built | `f0d-final-wc-build.log` |
| windows-client `pnpm check:no-egress` | passed | `f0d-final-wc-egress.log` |
| windows-client `cargo test --lib` | **45/45** (no Rust changed) | `f0d-final-wc-cargo.log` |
| `evidence_canary.ps1` self-test | found in a folder holding the canary; not found in an empty one | (this session) |
| Smoke / acceptance / eval | **Not run: no stack here.** F0D changes no backend, flow or schema | — |
| Desktop hand check + S1 canary scan | **Pending**: `docs/WP-F0D_HandCheck_Desktop.md` | — |

## For Mub

1. Decisions D-a to D-c above were made by Tery "for now". They shape what the app allows; confirm or
   overrule.
2. Assumption 13: the web UI's thumbnail click changed from a new tab to the in-app viewer.
3. The interim wording "Reference label (from file name) · unverified" is waiting on UX plan §10.7.
