# Releasing Kuloko

**Status: PROPOSED** — for Mub to review and adopt. Nothing here is in force until he says so.

**Why this exists.** Without releases, nobody can answer *"which build is on the QA box?"*, *"is that
fix in the version customer X is running?"* or *"what do we tell customers changed?"*. Mub's PPM
product learned this the hard way: loose tracking made QA testing and customer notifications much
harder. A release is a named, tested, documented build, and every box and workstation (QA or
customer) runs exactly one of them.

---

## 1. Two products, one contract

Kuloko ships as **two separately versioned products** that agree on a **contract**:

| | What it is | Version | Git tag |
|---|---|---|---|
| **Kuloko Appliance** | the server: UI, kuloko-api, Node-RED flows, compose stack | `0.2.0`, `0.3.0`… | `appliance-v0.2.0` |
| **Kuloko Desktop** | the Windows app (Tauri; workstation document preparation + the built-in UI) | `0.2.0`, `0.2.1`… | `desktop-v0.2.1` |
| **The contract** | what each needs from the other | small integers + Docling version | — |

They release **on their own schedules**. A desktop-only fix does not touch the appliance version, and
an appliance release does not force a desktop release, unless the contract says it must.

Versions therefore diverge, and that is intended. What must never be unclear is **whether a given
desktop works with a given appliance**. That is the contract's job (§2), and every release note states
it (§7).

## 2. The compatibility contract

Both sides check each other. A mismatch produces a clear message, never a half-working app.

### What the appliance checks about the desktop: exists today

`POST /api/prep/handshake`, with `CLIENT_POLICY` in `backend/kuloko_api/routers/prep.py`:

| Check | If it fails |
|---|---|
| Desktop's **Docling version** is in `accepted_docling_versions` | *unsupported*: workstation preparation is off; the appliance parses documents itself |
| Desktop's **extraction profile hash** matches the appliance's | *unsupported* (same effect) |
| Desktop's **build** ≥ `min_build` | *update available*: "A newer version of Kuloko Prep is available from the appliance." |

**Raising `min_build`** is how an appliance release says "older desktops must update". Do it only when
an older desktop would actually misbehave against this appliance, and say so in the release notes.

### What the desktop checks about the appliance: exists today

The desktop app also contains the **whole web UI** (it compiles `ui/src` in) and calls every `/api/*`
endpoint. A new desktop built with new screens could call endpoints an older appliance doesn't have,
and those screens would simply fail. So:

1. The appliance publishes **`GET /api/version`** → `{ "version": "0.1.0", "api_level": 3 }`
   (`backend/kuloko_api/main.py`), readable without signing in and carrying nothing else. Operators
   and QA use it too: *"what is this box running?"* The Prep handshake's answer carries the same two
   fields (`appliance_version`, `api_level`).
2. The built-in UI declares the **minimum API level** it needs: `REQUIRED_API_LEVEL` in
   `ui/src/lib/apiCompat.ts`. Before anything renders, the desktop reads `/api/version` and, if the
   appliance is too old (a lower level, or no `/api/version` at all), shows only: *"This appliance
   needs an update to work with this version of Kuloko Desktop. Contact your administrator."*, with
   the appliance's address and both versions, never broken screens. An appliance that can't be reached
   is not treated as too old. The browser build doesn't check: the appliance serves that UI itself.
3. **`api_level` is bumped** (`API_LEVEL` in `backend/kuloko_api/build_info.py`) only when the API
   changes in a way a client depends on: a new endpoint the UI calls, a removed one, a changed request
   or response shape. Not on every release. Raise `REQUIRED_API_LEVEL` in the same PR when the UI
   starts depending on it, and keep `MOCK_API_LEVEL` in `windows-client/mock-appliance/main.py` equal
   to `API_LEVEL`; `ui/src/__tests__/api-compat.test.ts` fails if either drifts.

### The contract in one line per release

- Appliance release, e.g.: **"API level 1 · accepts Kuloko Desktop ≥ 0.2.0 · Docling 2.99.0"**
- Desktop release, e.g.: **"Needs appliance API level ≥ 1 · Docling 2.99.0"**

## 3. Version numbers

**Semantic versioning, `MAJOR.MINOR.PATCH`, per product:**

| Bump | Appliance, when | Desktop, when |
|---|---|---|
| **MAJOR** | the upgrade needs operator action beyond the normal steps, or it raises `min_build` so existing desktops stop working | it needs a newer appliance API level than any released appliance offers |
| **MINOR** | new capability; any migration or flow patch; an `api_level` bump | new capability |
| **PATCH** | fixes only; drop-in upgrade | fixes only |

While pre-1.0, MINOR may also carry breaking changes, but the notes must say so loudly.

**Pre-releases** carry a suffix: `appliance-v0.2.0-rc.1`, `desktop-v0.2.1-rc.1` (release candidates for QA).

### Where each version lives

| Product | File | Today |
|---|---|---|
| Appliance | `ui/version.json` (shown in the About box) | `0.1` build `16`, `pre-release` |
| Appliance | build stamp (About box): UI from `ui/build-stamp.cjs`, API from `backend/Dockerfile` → `build-stamp.json` | set automatically on every build: commit (or a source hash) + UTC build time |
| Appliance | `ui/package.json` | `0.1.0` |
| Appliance | `backend/kuloko_api/__init__.py` (`/api/version`, the About box, the handshake) | `0.1.0` |
| Desktop | `windows-client/app/src-tauri/tauri.conf.json` (installer, Windows "Apps" list) | `0.1.0` |
| Desktop | `windows-client/app/src-tauri/Cargo.toml` + `Cargo.lock` (the handshake's `build_id`, the log) | `0.1.0` |
| Desktop | `windows-client/app/package.json` (the About box's "Desktop app" line) | `0.1.0` |

**`scripts/set-version.mjs appliance <version>`** and **`scripts/set-version.mjs desktop <version>`**
write every file in a product's rows together, so they can't disagree. `show` lists them all; `check`
exits non-zero when a product's files disagree. In `ui/version.json`, `build` takes PATCH and `label`
the prerelease suffix. (The older `scripts/bump-version.cjs` edits only `ui/version.json`.)

**What the desktop shows:** the About box lists the built-in UI's version (`ui/version.json`, an
*appliance* version), the desktop's own version, the appliance API's version and level, and the
**appliance address**. The sign-in screen shows the address and the desktop version too, before
anyone signs in. Support and QA can read off the exact pairing.

## 4. Branches

- Work happens on **your own branch**, never directly on `main` or `MAIN-NEW` (as agreed in the team
  thread). Merge to `main` often, through PRs, to keep merge conflicts small.
- `main` is **always releasable** for both products: everything on it has passed the gates in §6.
- Every PR adds its line(s) to `CHANGELOG.md` under **Unreleased**, in the right product's section
  (§7). A PR with user-visible, security, upgrade or contract changes and no changelog line is not done.
- A PR that **changes the contract** (an endpoint the UI depends on, the handshake, `min_build`,
  the Docling version) says so in its description and bumps `api_level` or `min_build` in the same PR.

## 5. Cutting a release

The same steps for either product; `<p>` is `appliance` or `desktop`.

1. **Freeze.** Pick the commit on `main`. Nothing else merges until the release is out (or branch
   `release/<p>-0.2` from that commit and cherry-pick fixes onto it).
2. **Set the version:** `node scripts/set-version.mjs <p> 0.2.0-rc.1`, then commit
   `release: <p> v0.2.0-rc.1`.
3. **Finish the notes.** In `CHANGELOG.md`, move that product's Unreleased entries under
   `## Kuloko <Appliance|Desktop> 0.2.0-rc.1 — <date>`, fill in every section in §7 (*"none"* is a
   valid answer; a missing section isn't), and leave that product's Unreleased section empty.
4. **Check the contract.** Fill in the compatibility line (§2). For a desktop release, confirm the API
   level it needs is offered by a **released** appliance; if not, the appliance ships first.
5. **Run the gates** (§6) at that commit and record them in the handoff's §9a, as every WP already does.
6. **Mub tags and publishes:** `git tag -a <p>-v0.2.0-rc.1 -m "Kuloko <Product> 0.2.0-rc.1"`, push the
   tag, create the GitHub Release (marked pre-release) with the notes and checksums (§8).
7. **QA** installs exactly that artifact and runs the hand-check sheet. For a desktop release, QA tests
   it against **every appliance version still in use** at customers (the compatibility line names them),
   not just the latest. Problems → fix on `main` → `rc.2` → repeat.
8. **Final:** the commit that passed QA gets the final version (`0.2.0`), the changelog heading drops
   `-rc.N`, Mub tags `<p>-v0.2.0` and publishes a normal Release. Customer notices are written from it.

## 6. Gates

The same gates as CLAUDE.md §4, against the latest §9a record. The release notes quote the results.

**Appliance release:**
- `tests/acceptance_phase1.sh`: Part 1 and parts 2–19, both numbers.
- `python3 tests/retrieval-eval/run_eval.py --gate`: `GATE: GREEN`, 0 fail, 0 skipped.
- `ui/`: `npx tsc --noEmit` clean; `npx vitest run`, only the known `query-workspace` failure.
- The rendered-pixels hand check (Cassie / Alba) for any security-relevant screen changed.

**Desktop release:**
- `windows-client/`: `test.bat` (full).
- The appliance-contract suite (`set KPREP_BASE=https://<appliance>`) against **each appliance version
  the release claims to support**.
- `ui/`: `npx tsc --noEmit` and `npx vitest run` (the desktop ships that UI).
- The no-egress check (`pnpm check:no-egress`).

**Either release, when the workstation runtime changed (§8):** `build-prep-runtime.ps1 -Pieces` passes
its self-test, and after publishing, `auto/deploy.sh` reports the runtime current.

A release candidate that fails a gate is not tagged.

## 7. Release notes: what every release says

`CHANGELOG.md` holds both products. Each release gets its own heading (`## Kuloko Appliance 0.2.0` or
`## Kuloko Desktop 0.2.1`) and these sections. Written for **two audiences**: the operator installing
it, and the customer deciding whether to.

1. **Summary**: two or three sentences a customer can read.
2. **Compatibility**: the contract line from §2. *Put it near the top; it answers "do I need to
   upgrade the other thing too?"*
3. **What's new / changed**: user-visible, in plain language.
4. **Fixed**: what was wrong, in user terms.
5. **Security**: anything touching clearance, compartments, the no-oracle rule, auth, audit, TLS, or
   what the desktop app may do on a workstation. Police customers will ask.
6. **Upgrade steps**, in order, each marked required or not:
   - *Appliance:* database migrations (`alembic upgrade head`, listing the revision files), flow patches
     (`node scripts/patch-flows-*.cjs` then a Node-RED restart), new `compose/.env` keys, compose or
     Caddy changes, and whether `min_build` rose (so desktops must update).
   - *Desktop:* installer steps, and the minimum appliance it needs.
7. **Known issues**: honestly, including workarounds.
8. **Verification**: the §6 gate numbers, with the §9a log filenames.

## 8. Release artifacts (air-gapped)

Customers can't `docker pull` or download from the internet, so each release ships as files with
checksums a customer can verify **offline**, against values they received separately:

- **Appliance:** an offline bundle: container images (`docker save`, per `offline/images.list`), Ollama
  models (`offline/ollama-models.list`), the deploy scripts in `offline/`, and `SHA256SUMS`.
- **Desktop:** the signed installer and its checksum. Customers get the desktop **from their
  appliance** (the handshake's "available from the appliance"), so a desktop-only release means
  placing the new installer on the appliance's distribution point **without upgrading the appliance**.
  How that distribution point works is for `docs/Kuloko_Desktop_App_Distribution_Brief.md` to settle.
- An appliance bundle may *include* the current desktop installer as a convenience; that doesn't tie
  their versions together.
- **The workstation runtime** (WP-RT1): the three pieces + `manifest.json` that desktops download from
  the appliance for local document preparation. It is built on Windows and published by hand, apart
  from `auto/deploy.sh`, so it is a release artifact in its own right:
  - **Rebuild it whenever `windows-client/sidecar/` or `windows-client/tools/build-prep-runtime.ps1`
    changed since the published one,** or the Docling version moved. Build from the release commit:
    `build-prep-runtime.ps1 -Pieces -FFmpeg <folder>`. It refuses uncommitted sidecar changes and
    records the sidecar's git tree in `manifest.json` (`sidecar_tree`).
  - **Its self-test must pass,** including the video step: a clean PATH, a short video made by the
    runtime's own ffmpeg, and the appliance's structural check on the result.
  - **Publish it with the release** (`auto/DEPLOY.md`, "Workstation runtime"; from a browser, not
    from inside the desktop app, until a desktop with streamed uploads is installed). `auto/deploy.sh`
    then prints `OK: the runtime carries this commit's sidecar code`, or a warning if it doesn't.
  - *Why:* on 2026-11-06 the published runtime predated the sidecar fix that puts its bundled ffmpeg
    on PATH. Every clean workstation failed to prepare video and silently sent it to the appliance,
    about 7× the appliance time for the same result, and nothing flagged the runtime as stale.

## 9. Hotfixes

A fix for a released version: branch `release/<p>-0.2` from the tag, fix there and on `main`, bump PATCH
(`<p>-v0.2.1`), same gates, same notes. Never a silent rebuild under an existing version number.

## 10. Compatibility table

Kept here, updated with every release, so QA, support and customers can look up any pairing.
✅ supported · ⚠️ works, with the limits noted · ❌ not supported.

| | Appliance 0.2.x (API 1) |
|---|---|
| **Desktop 0.2.x** (needs API ≥ 1) | ✅ |

*(Placeholder rows: the first real entries come with the first releases.)*

## 11. One-time setup (before the first release)

1. Mub approves this document and answers §12.
2. Merge the current lines of work (`MAIN-NEW`, `infra`, the UI refresh branch) into `main` through PRs.
3. ~~`scripts/set-version.mjs` for both products.~~ Done.
4. ~~kuloko-api: `GET /api/version` with `version` and `api_level`, plus the version in the Prep
   handshake response.~~ Done (API level 3).
5. ~~Desktop: the minimum-API-level check on connect, with the clear "appliance needs an update"
   message; About box shows both versions.~~ Done, plus the appliance address.
   Still to do: run `set-version.mjs` for the first versions (§12), since today `ui/version.json`
   (`0.1.16-pre-release`) disagrees with `ui/package.json` and kuloko-api (`0.1.0`).
6. GitHub: branch protection on `main` (PRs only, one review), and a PR template with a changelog
   checkbox and a "changes the contract?" checkbox.
7. `offline/build-bundle.sh` for the appliance bundle; the signed-installer build for the desktop.

## 12. Open questions for Mub

- Adopt **independent versions + a contract**, as above?
- First versions: proposed **Appliance `0.2.0`** (the About box says 0.1 build 15 today) and
  **Desktop `0.2.0`**, at API level `3` (the level kuloko-api already reports: 2 for the conversation
  archive, 3 for `/api/version`). Same starting number, then free to diverge.
- How long does the appliance support older desktops (how far back does `min_build` lag)?
- `release/...` branches for every release, or only when a hotfix is needed?
- Who signs the desktop installer, and with which certificate?
