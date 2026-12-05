# WP-UPD1 — the desktop app tells its user about updates while it runs

Status: built 2026-11-08 on MAIN-NEW, asked for by Tery: "the Tauri client
ALWAYS checks to see if there is an upgrade available. Not just when the
client starts, but even if the client is already running and a new
installer/runtimes is uploaded."

## 1. Before

- **Runtime:** checked once, at app start (`lib.rs` setup →
  `start_runtime_update`). A workstation left open for days kept its old
  tools after the administrator published new ones.
- **Installer:** never checked. The handshake's `min_build` is `0.1.0` and
  every build is `0.1.0`, so it could not tell two builds apart.

## 2. Now

Every 10 minutes, and when the window comes to the front (at most every two
minutes), `windows-client/app/src/shell/updates.ts`:

1. **Runtime:** calls `check_runtime_update` → `runtime::update(.., Check::Recheck)`.
   - A new runtime downloads in the background, as at start.
   - The previous pieces are **not** removed: the running session's sidecars
     use them. The next start removes them (`Check::Start` now sweeps even
     when the runtime is already current).
   - Only news is reported (a download, its outcome). "Still current" and
     "couldn't reach the appliance" go to the log only, so the Documents
     screen does not flicker "checking" every 10 minutes.
   - One check at a time (`RUNTIME_CHECK_RUNNING`): two would write the same
     `.part` file.
   - When the new runtime is in place and a session is already preparing
     with the old one, `prep/bridge.ts` calls `runtimeArrived()`. The notice
     asks the user to **Restart now** (`restart_app`).
2. **Installer:** calls `appliance_installer` (Rust, `GET /api/installer`; the
   frontend makes no network calls, `check-no-egress`). The appliance
   records the installer's **build**, the commit in its file name
   (`..._b<commit>[-dirty].exe`, `routers/installer.py` `build_of`).
   `build-qa-installer.ps1` writes that name and stamps the same id into the
   app (`RAG_UI_BUILD_ID` → `ui/build-stamp.cjs`). A different build,
   uploaded after this app was built (`updateDecision.ts`), gets
   **Install now** (`install_update`).
   - That downloads the installer over the same pinned TLS, starts it (UAC
     prompt; per-machine install) and closes the app.
   - No build in the name (an older upload, or a renamed file) means no
     prompt. The admin card says so.

The notice (`UpdateBanner.tsx`) sits bottom-right until acted on, or until
"Later" (one hour; the bell keeps the entry). Restart and Install wait while
a batch is running, and say so. A new installer wins over a restart: the new
app fetches its runtime when it starts.

## 3. Not changed

- No `tauri-plugin-updater` (forbidden by constraint 4 in
  `scripts/check-no-egress.mjs`). The appliance is still the only peer.
- The handshake (`min_build`, profile hash) is unchanged. It still decides
  `unsupported` at sign-in.

## 4. Tests

- `backend/tests/test_installer_build.py`: the build is read from the names
  the script writes. A name without one gives None.
- `ui/src/__tests__/desktop-updates.test.ts`: when an installer counts as
  newer. Same build, a dirty build, older uploads and unstamped builds.
- `runtime.rs`
  `a_recheck_while_the_app_runs_installs_the_new_runtime_and_keeps_the_old_pieces`:
  real zips from a loopback appliance, run four times:
  1. start;
  2. a new Python piece published, then a recheck;
  3. a recheck with nothing new, which reports nothing;
  4. the next start, which sweeps;
  plus an unreachable appliance (a quiet recheck, a loud start).
- The banner cannot render under ui's vitest (the app resolves React 19,
  ui's renderer is React 18). Checked by eye in the app.

## 5. To roll out

1. Deploy (the appliance records the build at upload).
2. Build the installer with `build-qa-installer.ps1` and upload it under the
   name the script gives it.
3. Installed apps from before this change do not watch. Their users install
   this one by hand, once. From then on they are told.
