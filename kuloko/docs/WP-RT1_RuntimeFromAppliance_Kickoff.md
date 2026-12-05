# WP-RT1 — Kuloko Prep runtime served by the appliance, kept current by the app

**Status:** **PROPOSED (draft 1, 2026-11-02)**, directed by Tery. **It changes the appliance (a new
route and a volume), so Mike must ratify it before anything is built.** Mub approves the appliance
addition under CLAUDE.md §1. Commit locally only. Never push.
**Branch:** `temilson/video-image-handling2`
**Client:** `windows-client/` (Kuloko Prep). **Appliance:** `backend/kuloko_api/routers/prep.py`, a
manifest under `auto/`.

---

## As built (2026-11-02): how the build differs from the draft below

- **No new volume, and no change under `auto/`.** The runtime lives at
  `<installer_dir>/runtime/` (`/mnt/data/shared/rag-files/installer/runtime`)
  on the shared volume kuloko-api already mounts, beside the desktop
  installer.
- **Publishing:** an admin uploads the pieces and then the manifest on
  Admin → Models, with `models.manage` (the desktop installer's permission),
  through `PUT /api/prep/runtime/files/{name}` and `PUT …/manifest`. Copying
  the files onto the volume also works. See `auto/DEPLOY.md`, "Workstation
  runtime".
- **Three pieces, not four:** `python` (Python with its packages, plus the
  sidecar), `docling`, and `media` (Whisper, with the face models in its
  `opencv/` folder, which is where the sidecar reads them). Each piece is
  named `<role>-<sha16>.zip`.
- **Compatibility is matched on `docling_version` only.** The profile is sent
  by the appliance with every request, so it is not in the manifest.
- **Unpacking uses Windows' own `tar.exe`.** The `zip` crate stays banned.
- **Status** is shown in the app's notification bell.
- **Verified:** `windows-client/test-runtime.bat`. The real router served a
  local folder, and the real updater downloaded 2,783 MB, checked and
  installed it. A second run downloaded nothing. The downloaded runtime passed
  the scanned-page conversion self-test.

---

## 0. The problem, in one paragraph

The QA installer embeds the whole Prep runtime (Python, Docling, models) in one NSIS file. NSIS cannot
hold 2 GB. On 2026-11-02 the Docling 2.127 runtime came to **2,053 MB zipped**, even with every
server-only package stripped (the self-test passes, see `tools/build-prep-runtime.ps1`). That figure is
**without** the Whisper model (1.5 GB) and the face models, which video needs. The complete runtime is
about 3.5 GB. There is a second problem: an installer fixes the runtime version on the day it is built.
When the appliance moves to another Docling version, every installed PC falls back to server-side
conversion until someone reinstalls it.

## 1. The proposal

**The appliance serves the runtime, and the app keeps itself matched to it.**

1. The installer shrinks to the app, the QA CA and the appliance address, about 15 MB. It downloads
   nothing.
2. The appliance hosts the runtime as a few **pieces** plus a **manifest**:
   ```
   python.zip     relocatable CPython + site-packages + sidecar   ~1.2 GB
   docling.zip    Docling weights for the appliance's version     ~0.8 GB
   whisper.zip    large-v3-turbo                                   ~1.5 GB
   faces.zip      YuNet + SFace (licences included)                ~40 MB
   ```
3. **Every time the app starts**, it fetches the manifest (a few KB) and compares it with what is
   installed. It downloads only the pieces that changed, one at a time, with resume. It checks each
   piece's sha256, unpacks it, and swaps it in atomically. A routine sidecar fix re-downloads one piece.
   A Docling upgrade re-downloads `python` and `docling`.
4. **While it downloads,** Prep works exactly as it does today without a runtime: the UI offers
   "Send directly" and the appliance converts. No document waits on a download, and no document is ever
   lost (the WP-P1 fallback rule).

The result: **the desktop runtime always matches the server it talks to.** The installer is rebuilt
only when the app itself changes.

## 2. Appliance side (Mike)

### 2.1 Routes: public, read-only, in kuloko-api behind the existing gateway

| Route | Returns |
|---|---|
| `GET /api/prep/runtime/manifest` | JSON manifest (§2.2) |
| `GET /api/prep/runtime/files/{name}` | one piece; supports `Range` (resume) and `ETag` = its sha256 |

- **Public, no sign-in** (Tery, 2026-11-02). These are software and model files, not case data. The
  install happens before an account exists on that PC.
- **Served by kuloko-api under `/api/*`.** No new host port and no new LAN route; the gateway already
  publishes `/api/*` (CLAUDE.md §7.6, §10).
- `{name}` must be one of the manifest's names, never a path, so traversal is impossible by
  construction. There is no directory listing.
- Read-only volume mount. Audit is not needed for a public software download. A rate limit is optional
  (1–10 users).

### 2.2 Manifest

```json
{
  "schema": 1,
  "docling_version": "2.127.0",
  "profile_hash": "5bc1d657…",
  "runtime_id": "2127-20261102-1",
  "pieces": [
    {"name": "python.zip",  "bytes": 1234567890, "sha256": "…", "unpack_to": "python"},
    {"name": "docling.zip", "bytes":  834567890, "sha256": "…", "unpack_to": "models/docling"},
    {"name": "whisper.zip", "bytes": 1543000000, "sha256": "…", "unpack_to": "models/whisper"},
    {"name": "faces.zip",   "bytes":   38000000, "sha256": "…", "unpack_to": "models/opencv"}
  ]
}
```

`docling_version` and `profile_hash` **must equal** what `GET /api/prep/bootstrap` already reports in
`extraction_profile`. The route refuses to serve a manifest that disagrees, so an appliance can never
hand out a runtime that does not match itself.

### 2.3 Where the files come from

The runtime must be **built on Windows** (it is a Windows Python). The flow:

1. A Windows build machine runs `tools/build-prep-runtime.ps1` (extended to emit the pieces and the
   manifest). The build's self-test (a real scanned-page conversion) gates it.
2. The pieces are copied to the server and installed into a **named volume** (`prep-runtime`) by
   `auto/deploy.sh`, or by a small script `auto/deploy.sh` provides. The volume gets its own manifest
   under `auto/` in the existing style.
3. kuloko-api mounts that volume read-only.

**Open question for Mike:** does the server's existing build or release step pick up the pieces from a
release folder, or is a one-off copy acceptable for QA?

## 3. Desktop side (Tery)

- **Location:** `%LOCALAPPDATA%\Kuloko\Prep\runtime\<runtime_id>\`, writable by the user with no admin
  prompt. Program Files is not writable by normal users. One user per workstation is the expected case.
- **The swap:** download into `<runtime_id>.partial\`, verify every hash, rename to `<runtime_id>\`,
  write `current.txt` last. A crash mid-update leaves the old runtime working. Old versions are deleted
  after a successful switch.
- **`sidecar_layout`** (`src-tauri/src/commands/mod.rs`) gains one step: environment variables (dev
  launchers, unchanged), then **the downloaded runtime named by `current.txt`**, then the
  install-dir `prep-runtime` (legacy installers), then the defaults that fail loudly.
- **UI:** a status line, for example "Updating document tools: 2 of 4 (1.1 GB / 3.5 GB)". Prep's "Send
  directly" stays available throughout.
- **Integrity:** the manifest arrives over HTTPS verified against the QA CA the installer placed (the
  existing `appliance-ca.pem` trust, no new trust root). Each piece is verified by sha256 before
  unpacking. A mismatch discards the piece and retries. It is never unpacked.
- **No egress:** the only host is the configured appliance. `check-no-egress.mjs` keeps passing.

## 4. Out of scope

- **Self-updating the app itself** (Tauri updater). It is possible later, but it is a separate
  decision. A new app version still needs a new installer.
- Signing the pieces with a key separate from TLS. TLS to the pinned CA plus the manifest hashes is
  enough for a LAN appliance. Revisit for production.
- Peer-to-peer or LAN caching between PCs.

## 5. Assumptions to confirm before building

1. kuloko-api can mount a ~4 GB read-only volume, and streaming files through it has acceptable
   throughput (FastAPI `FileResponse` with `Range`).
2. The gateway (Traefik) passes large responses and `Range` requests without buffering them or timing
   out.
3. `bootstrap`'s `extraction_profile` is the authority the manifest is checked against (it is today:
   `DOCLING_VERSION`, `profile_hash()`).
4. A runtime unpacked under `%LOCALAPPDATA%` behaves identically to one under Program Files (the
   self-test is run from there).
5. The face models' licences (YuNet, SFace: see Mike's opencv branch) permit redistribution from the
   appliance.

## 6. Interim, until this ships

- QA testers on **Docling 2.99**: the current single installer still fits.
- For **2.127** before RT1: the installer can read `prep-runtime.zip` from **beside** the setup .exe
  instead of embedding it. That is a small change to `hooks.template.nsh` and handing out two files.

## 7. Commit message (when built)

```
WP-RT1: Prep runtime served by the appliance, kept current by the app
```
