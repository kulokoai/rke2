# WP-F1P — Composer search type + Photos lens — Assumptions Confirmed

*2026-10-26 · Tery (with Claude Code) · branch `temilson/video-image-handling` on `b78674c`*
*Plan: `docs/Kuloko_Multimodal_Desktop_Build_Plan_PROPOSED.md` §4 (WP-F1P); concept in
`docs/Kuloko_Multimodal_Search_UX_Plan_PROPOSED.md` §3–§5.*

> **Built ahead of the wireframe, on Tery's call (2026-10-26).** The plan gates this UI on WP-F1W
> (the wireframe is the spec). It is built on this branch so it can be seen and tried against the
> appliance as it is today. **It does not merge to `main` until Mub signs off the wireframe
> additions.**

## What the user sees

- **A search-type token** at the left of the chat box, reading "Ask" or "Photos & video".
  - Photo words (*photo, picture, image, video, footage, CCTV, bodycam…*) switch it **before Send**.
  - The menu or **Alt+1 / Alt+2** overrule the words, and that choice sticks.
  - In Photos the model and output-format pickers are hidden, because no answer is written.
- **A time chip** in Photos when the words name a day: "Taken 18 Oct 2026 · 17:00–20:59 · camera
  clock". Click it to edit the window in Advanced; ✕ to search any time.
- **A Photos result** in the conversation:
  - the photos in a grid on a neutral well, best match first
  - "Matched on AI-written photo descriptions"
  - a timeline of when each was taken
  - a grid / table toggle; the table shows each photo's AI-written description
  - classification and compartment chips **below** each picture
  - click a photo for the in-app viewer: arrows step through all of them, Download is the audited
    way out, and the AI-written description is shown and labelled
  - "Details" opens the source drawer
  - **No AI-written answer.**
- Results are **saved with the conversation**, so they come back after a reload.

## Scope (as built)

| Piece | Where |
|---|---|
| Lens rule (media words only) | `ui/src/lib/search/lens.ts` |
| Time-phrase parser: dates (ISO, Oct 18, 18 Oct, today, yesterday, last night) × times (ranges, after, before, around, morning / afternoon / evening / night) | `ui/src/lib/search/timePhrase.ts` |
| Photo search: `POST /api/query` with `generate: false`; keeps the first (retrieval) frame and stops listening; also accepts the future JSON reply | `ui/src/lib/search/photoSearch.ts` |
| `LensToken`, `TimeChip`, `PhotoResultBlock` (grid, timeline, table, viewer) | `ui/src/components/search/` |
| Composer, send path, message rendering, save and reload | `ui/src/components/chat/KulokoChatShell.tsx` |
| `ClassificationBadge` and the capture-time formatters moved out of the shell (shared, no behaviour change) | `ui/src/components/chat/ClassificationBadge.tsx`, `ui/src/lib/media/captureTime.ts` |
| Styles | `ui/src/styles/gap-chat.css` (already imported by web and desktop) |

## Assumptions

| # | Assumption | Status | Evidence |
|---|---|---|---|
| 1 | The first SSE frame is the whole retrieval, in rank order, already gated | **Confirmed by reading** | `routers/gateway.py`: `cls_by_source` is built from the gated points, highest-ranked first (`_source_classifications`), and sent before any flow frame. It carries captures, covered-only compartments, and the matched passage |
| 2 | The appliance ignores an unknown `generate` field today | **By reading** | `QueryBody` is a plain pydantic model (unknown fields are ignored). Mike's appliance has not been called with it from here: no credentials. **Hand check H1** |
| 3 | Stopping after the first frame stops the user's wait, but not the GPU | **Accepted** | The answer is generated anyway until `generate: false` exists (contract §4.5). The audit row is written when the stream closes (`relay()`'s `finally`). In the desktop app the Rust side keeps reading to the end (F0D assumption 4) |
| 4 | A photo's matched passage is its AI-written description | **By construction (V3a)** | Photos are indexed by the text the vision model wrote at ingest. Labelled "AI-written" wherever it is shown |
| 5 | A date alone should not switch to Photos | **Decision (differs from UX plan §3)** | "What did the Oct 18 report say?" is an ordinary question. The rule needs a media word; the time chip only appears in Photos |
| 6 | A time with no day must not be guessed onto one | **Decision** | "after 6pm" gives no chip, rather than silently searching today |
| 7 | Home's composer stays Ask | **Decision (as planned)** | Home shows no search type, so its question is never sent as Photos: a lens is only ever used when it was shown before Send |
| 8 | Only PNG/JPEG get thumbnails | **Confirmed** | The inline route serves only verified PNG/JPEG (`isInlinePhoto`). Other picture files show "No preview" and open Details. They're never a broken image |
| 9 | Counts are only of what is shown (D4) | **By construction** | "N photos" and "N other documents" count the caller's own gated retrieval. Nothing is said about anything filtered out |
| 10 | The full refactor of `KulokoChatShell` (plan step 0) wasn't needed | **Decision** | The new UI lives in new files; the shell gained small hooks (state, one send branch, one render branch, composer slots). Existing chat tests are untouched and green |
| 11 | The desktop fetch shim tolerates the mid-stream stop | **Confirmed by reading** | `shell/apiFetch.ts` `onAbort` errors the stream once and ignores later chunks |

## Verification on this machine (Windows dev box)

| Gate | Result | Log (`docs/run-logs/`) |
|---|---|---|
| New tests | `lens-and-time` 25 · `photos-lens` 13 · `photos-lens-composer` 5 | `f1p-lens-time.log`, `f1p-photos-lens.log`, `f1p-composer.log` |
| ui `npx tsc --noEmit` | clean | `f1p-final-ui-tsc.log` |
| ui `npx vitest run` | **726 passed, 1 failed**: the known `query-workspace.test.tsx` only (WP-F1C 683 + 43 new); existing chat tests unchanged and green | `f1p-final-ui-vitest.log` |
| windows-client `pnpm typecheck` / `pnpm build` / `pnpm check:no-egress` | clean / built / passed | `f1p-final-wc-*.log` |
| Against Mike's appliance (`https://query.rag.local:9443`) | **Pending: hand check below** | — |

## Hand check (desktop app via `windows-client\dev-qa.bat`, against Mike's appliance)

| # | Do | Expect |
|---|---|---|
| H1 | Type "show me pictures of skiing" | Token reads **Photos & video** before you press Enter. Send gives a grid of photos and no paragraphs |
| H2 | Type "show me pictures of skiing on Oct 18 evening" | Time chip "Taken 18 Oct 2026 · 17:00–20:59 · camera clock" before Send; only photos taken then |
| H3 | Click a photo | Viewer, arrows step through the rest, Download saves it (toast); nothing saved without Download |
| H4 | Alt+1, then ask the same question | A written answer as before (Ask) |
| H5 | Reload the conversation from History | The Photos result comes back as photos |
| H6 | As a lower-cleared user | Only photos that user may see; the count and timeline only reflect those |

## For Mub

The wireframe additions (WP-F1W) cover what is built here: the search-type token, the time chip and
the Photos result. Also note decisions 5–7 above, and that the new wordings ("Matched on AI-written
photo descriptions", "AI-written description:") are candidates for the locked register (UX §10.7).
