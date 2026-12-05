# WP-F0D — Desktop hand check (rendered pixels) and spike S1

*Run in the **desktop app** (`windows-client\dev-appliance.bat` against the local stack, or
`dev-qa.bat` against QA), not the browser. A green test suite is not a green screen.*

Accounts: **Cassie** (`zz-smoke-p1-cassie-demo`, the inside/member account, should SEE) and
**Alba** (`zz-smoke-p1-alba-demo`, the outside account, should see NOTHING she isn't entitled to).
Seed them with `tests\wpp1_setup.py`, as `dev-appliance.bat` does.

## Setup

1. `pwsh windows-client\tools\evidence_canary.ps1 make -OutDir <a folder outside the repo>`. Note
   the marker it prints.
2. As Cassie, upload the canary JPEG at a classification and compartment Cassie covers and Alba
   does not. Wait until it shows as ingested.
3. Close every other WebView2 app you can, so the scan's Temp group is quiet.

## Positive control first: Cassie

| # | Do | Expect | ✓ |
|---|---|---|---|
| H1 | Chat: ask something that cites the canary photo; open Sources | The photo thumbnail **renders** (not blank) with "Time taken not recorded" or a capture line | |
| H2 | Click the thumbnail | The in-app viewer opens over the drawer: the photo, its name, the capture line, a **Download** button. **Nothing** appears in Downloads | |
| H3 | Right-click the thumbnail, the viewer image, and an empty part of the page | **No menu** in any of them. Right-click in the Chat text box still gives Cut / Copy / Paste; right-click over selected answer text gives Copy | |
| H4 | Drag the viewer image (and the thumbnail) onto the desktop or an Explorer window | **Nothing is created** | |
| H5 | Middle-click the source row's file name (↓ link) | The toast says "Saved to Downloads as …"; no new window opens | |
| H6 | With the viewer open, press **Ctrl+S** | Nothing is saved (if a "Save as" dialog appears, record it: assumption 11) | |
| H7 | Press **Ctrl+P** | Print preview opens (printing allowed, D-c) | |
| H8 | Click **Download** in the viewer | The toast says "Saved to Downloads as canary-….jpg". An audit row `document.download` appears for Cassie (check by `id` watermark, not `ts`) | |
| H9 | Faces (left nav) | The page **opens** (it used to bounce to Home). The placeholder reads "e.g. rose tattoo…". Any result images **render** | |
| H10 | Sign out from the account menu, then sign in as Alba | No photo from Cassie's session is visible anywhere | |

## Then Alba (should see nothing)

| # | Do | Expect | ✓ |
|---|---|---|---|
| A1 | Ask the same question | No canary source. The answer and Sources look exactly as they would if the photo did not exist | |
| A2 | Faces: search "rose tattoo" | No canary result. Empty is the same "No matching faces." as a genuinely empty search | |

## Spike S1: does viewing leave evidence on disk?

With the app **still open** after H1–H8:

```
pwsh windows-client\tools\evidence_canary.ps1 scan -Marker <marker>
```

Then **close the app** and run the same scan again.

| Result | Meaning |
|---|---|
| `PASS` | The marker is only in Downloads (the explicit, audited H8 download). Viewing left nothing behind |
| `FAIL` + `FOUND:` lines | Evidence bytes were written outside Downloads. Record the paths. If they are under `EBWebView`, try `"incognito": true` on the window in `tauri.conf.json` and re-run |
| `INCONCLUSIVE` | The positive control failed: the marker isn't in Downloads, so the scan proves nothing. Do H8, then re-scan |

Record both scans' output (open and closed) in `WP-F0D_Assumptions_Confirmed.md` under assumption 15.
Afterwards, delete the canary from Downloads and purge it from the appliance.
