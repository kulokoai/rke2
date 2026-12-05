# Changelog

Notable changes to **Kuloko Appliance** and **Kuloko Desktop**, which are versioned and released
separately and agree on a compatibility contract ([RELEASING.md](RELEASING.md) §1–2). Sections are
defined in RELEASING.md §7. Every PR adds its lines under **Unreleased**, in the right product; at
release time that product's lines move under a heading such as `## Kuloko Appliance 0.2.0 — <date>`.

**The web UI ships in both.** The appliance serves it to browsers, and the desktop app compiles the
same `ui/src` in. A UI change is listed under the Appliance; the desktop picks it up in its next
release (noted under Desktop when it matters).

**Starting point.** There were no tagged releases before this file. The Unreleased sections cover
branch `temilson/ui-refresh-as-per-mikeR` since it branched from `MAIN-NEW` (`7dde6fe`). Earlier
history lives in git and in `docs/` (the WP briefs, findings and the handoff's §9a records).

---

## [Unreleased] — Kuloko Appliance

### Summary
A redesign of the interface to match the approved wireframe (navy sidebar, list/detail admin screens,
a faster chat, a rebuilt Documents page), plus a fix for an ingestion hang on damaged PDFs. Includes
four database migrations and one flow patch; see Upgrade steps.

### Compatibility
**API level 3** · accepts Kuloko Desktop ≥ … _(fill in at release)_ · Docling `2.99.0` (unchanged).
Kuloko Desktop builds from this release refuse an appliance below API level 3, which includes any
appliance without `/api/version`: **update the appliance before handing out the new desktop.**

### What's new / changed
- **New look throughout**: a top bar and left sidebar replace the dock; sections appear only when you
  hold a permission in them. Admin screens (Groups & Permissions, Users, Compartments, Models, Audit
  Log) share one layout; Groups and Compartments are list/detail.
- **Chat**: a question asked on Home is sent straight away in a new conversation; **Enter sends**,
  Ctrl/Shift+Enter adds a line; the question box is always on screen with settings in one slim row;
  answers show bold, lists, code and tables.
- **Documents**: full-width register that fits on screen, one **Manage ▾** menu per document
  (Govern, Compartment, Hold, Purge), and pipeline activity shown as one line per document.
- **UI gap audit** (see `docs/UI_Gap_Audit_Test_Checklist_2026-10-06.md`): many smaller improvements
  across Users, Groups, Compartments, Audit (filters, CSV export, readable events), Models,
  Prompts (archive, import), Workflows (soft delete, kept versions, generated dashboards) and the app
  shell; plus usable layouts in narrow windows.
- **QA round UI-01…UI-08 (2026-10-26):**
  - **Documents:** choosing or dropping files no longer starts ingestion. The files wait in a
    **review** (name, size, classification, compartment, governance) until **Upload** is pressed
    (UI-04). An upload whose name is already in your register asks **"X already exists. Replace
    it?"** first, and the row then says **"replaced the earlier version"** (UI-03). **Rows per page**
    (50 / 100 / 300, default 50) and a **Pipeline activity ↓** button at the top reach the events
    without scrolling the whole register (UI-01).
  - **Chat:** the Sources panel and the account menu close on **Escape** and a click outside. The
    Sources panel's close button is visible again: the panel started under the top bar (UI-02). The
    panel marks the sources the answer **names**, lists them first, and says when a source has no
    recorded passage (UI-07). **Chat history** is in the sidebar and on Home, wider, and
    **resizable** (UI-05). Chats can be **archived** (with Undo and an Archived list) or
    **deleted** after confirmation (UI-06).
  - **About** shows which **build** is running (commit or source hash, and build date) for the UI
    and the appliance API, plus the API level. When the appliance can't report, it now says why
    (an appliance older than the app answers 404) instead of "Couldn't check" (UI-08).
- **Versions (RELEASING.md §11 steps 3–5):** `GET /api/version` answers `{version, api_level}`
  without signing in ("what is this box running?"); API level is now **3**. The Prep handshake's
  answer names the same two. The About box shows the **appliance address**.
  `node scripts/set-version.mjs <appliance|desktop> <version>` sets every file of a product at once;
  `show` / `check` report when they disagree.

### Fixed
- **A damaged PDF no longer hangs at "processing" forever.** The pipeline now hands an unreadable PDF
  to the extractor whole, which reports it as failed.
- Chat questions from Home were parked, unsent, in the most recent unrelated conversation.
- Deleting a chat ran an unaudited hard `DELETE`. It is now an audited soft delete
  (`conversation.delete`; `conversation.archive` / `conversation.restore` for archive). The chat and
  its messages stay in the database, so records retention is unaffected.

### Security
- The deliberate-by-design register (refusals indistinguishable from absence, unexplained compartment
  picker omissions, "No compartment change") is unchanged; its tests pass.
- UI-03's "already exists" check asks only the register (`GET /api/documents`, clearance- and
  compartment-filtered server-side). A document the uploader can't see is "not found", the same
  answer as a name that doesn't exist. Without `source.view` nothing is asked (D4).
- Dev-only: the local stack can be given a second hostname (`scripts/windows-local-host.cmd`); the
  shipped Caddy configuration behaves identically when that's unused.

### Upgrade steps
1. **Database migrations (required):** `alembic upgrade head`, adding
   `0020_honest_group_descriptions`, `0021_prompt_archive`, `0022_workflow_soft_delete_versions`,
   `0023_model_catalog_retire`, `0024_media_assets`, `0025_conversation_archive`.
2. **Flow patch (required):** `node scripts/patch-flows-unreadable-pdf-whole.cjs`, then restart Node-RED.
3. **Caddy:** `compose/Caddyfile` gained an optional `import` of extra dev hostnames; no action on a
   customer box. Reload Caddy to pick up the new file.
4. **Desktop:** `min_build` unchanged, so existing desktops keep working. The new UI reaches desktop
   users only when Kuloko Desktop is updated.

### Known issues
- Workflows can be designed and saved but not run: Deploy stays disabled until the execution
  engine (and its security design) exists.
- Chat uses the strict "grounding" prompt for every catalog model, so answers are terse and can show a
  literal `<direct answer>`. A flow fix is proposed and not yet made.
- The old dock UI components remain in the code base pending removal (WP-UX8 δ).

### Verification
_To fill in at release (RELEASING.md §6), against the release commit._ Partial results recorded
during development, **not** at the branch tip: `ui` vitest 357/358 at `076f68b` (known
`query-workspace` failure only), before the UI gap audit commits landed. `ui` tsc is clean at the tip
(2026-10-09). The acceptance suite and retrieval eval have **not** been run on this branch yet; they
run on MUBAI.

---

## [Unreleased] — Kuloko Desktop

### Summary
Downloads can no longer overwrite an existing file, scanned PDFs are prepared on the workstation
reliably again, and a QA installer is available. Carries the appliance's new interface (built-in UI).

### Compatibility
**Needs appliance API level ≥ 3** · Docling `2.99.0` (unchanged). Checked on start: against an older
appliance the app shows "This appliance needs an update…" instead of the sign-in screen.

### What's new / changed
- **QA installer** (stopgap) with an embedded WebView2 bootstrapper; distribution design brief in
  `docs/Kuloko_Desktop_App_Distribution_Brief.md`.
- **Built-in UI** updated to the appliance's new interface (see Kuloko Appliance above).
- **Which appliance, which app:** the sign-in screen shows the configured appliance address and the
  desktop version, and the About box adds an **Appliance address** line (in the browser it shows the
  page's own address). For QA and support calls.

### Fixed
- **Scanned / image PDFs no longer fall back to the appliance** because of memory pressure: the app
  now runs at most 3 parse workers, fewer when memory is short (was: one per CPU core minus one).

### Security
- **Downloads can never overwrite an existing file.** Documents always save to the user's Downloads
  folder as new files (`name (1).pdf` on a clash); the app no longer has a save dialog or the
  permission to open one, and the filename can't point outside Downloads.

### Upgrade steps
- Install the new build. No appliance change is required for these fixes.

### Known issues
- The app waits indefinitely for an appliance verdict on a sent document; there is no "stopped
  waiting" state.
- The built-in UI can call endpoints an older appliance doesn't have; there is no version check yet
  (RELEASING.md §2, the gap).

### Verification
_To fill in at release (RELEASING.md §6)._ Recorded during development: `cargo test --lib` 39/39 and
the no-egress check green at `b436378`; command surface 14/14 at `cae82d8`.
