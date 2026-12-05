# WP-UX8 — Back to the wireframe: sidebar shell + three-pane admin screens (PLAN, not locked)

**Status:** proposed plan for Mub. Not a locked brief. §5 lists the decisions Mub has to make before
UX8-β can be locked.
**Trigger:** Mub's call (2026-10-05) that the Tauri app should look like the Groups & Permissions
screenshot. That screenshot is **`docs/Kuloko_UI_Prototype_v2_1.html`, the Groups screen (≈ line 1868)**,
and CLAUDE.md §9 already makes that wireframe the spec. So this is a return to the spec, not a new design.

## Progress (2026-10-06)

Mub's direction: **build the UI now and defer the §5 decisions.** α and β are done, as
presentation only, with no backend change:

- **α:** `SidebarChrome` (navy top bar + left sidebar, `kuloko-sidebar-chrome.css`) now mounts in
  `AppSidebarShell` in place of `OsAppChrome`. Nav comes from `navConfig.ts` (new `sidebarLabel`,
  `SIDEBAR_HEADINGS`, `visibleSidebarSections`, `itemIsActive`), so the dock and the sidebar share one
  table and one visibility predicate. The guard, admin-floor banner, notifications and New chat are
  unchanged and still mounted in the same single place. **The OS chrome components and their tests are
  still in the tree**, because δ waits on §5-Q3.
- **β:** `GroupsScreen` is re-laid as three panes (`kuloko-admin-panes.css`), with the name, Delete and
  Save in a detail header. Select all / Clear all skip admin-only slugs and are absent on system groups.
  The group and member searches only filter what's displayed. Clearance + compartments (read-only, as
  before) fill the slot the screenshot gives to Source Assignment. **Not built (still §5):** sources,
  departments, created-by, History, Entra.
- **Tests:** vitest **339/340**. The one failure is the known `query-workspace` one (baseline 325/326;
  +14 new in `sidebar-chrome.test.tsx` and `groups-three-pane.test.tsx`). tsc clean. Tauri
  `check:no-egress` passes, and the Tauri frontend builds (`vite build`). Group selection in five existing
  tests is now scoped to `data-testid="group-list"`, since the selected name also appears in the header.
  No assertion changed. Logs: `docs/run-logs/ux8-baseline-vitest.log`, `ux8-vitest-final.log`.
- **γ (done 2026-10-06):**
  - **Shared frame:** Users, Audit and Models use a shared `AdminPageHeader` (title + count on the left,
    search / primary action on the right, as the wireframe's `.page-header`) with their existing tables in a
    card. Tables stay tables, per `os-admin-apps.test.ts`.
  - **Create/add forms:** the Users create form and the Models add form now sit behind "+ New user" /
    "+ Add model".
  - **Audit:** pagination moved into the card foot, failed events get a left rule as well as the ✗ chip, and
    the row-pair `<>` that drew React's missing-key warning is now a keyed `Fragment`.
  - **Compartments:** re-laid in the Groups list/detail panes. The list is grouped Active / Dormant / Retired
    and searchable, the lifecycle actions are in the detail header, relabel and contents/retag/retire are in
    the main pane, and member groups and grant are in the rail.
  - **What didn't change:** copy, confirmations and API calls, and the deliberate-by-design pins still pass.
  - **Tests:** vitest **353/354** (known `query-workspace` failure only; +4 in `admin-screens-frame.test.tsx`).
    Log: `docs/run-logs/ux8-gamma-vitest.log`.
- **Still owed:** the rendered-pixels hand check with Cassie/Alba against a real appliance, and δ (waits on
  §5-Q3).

---

## 1. Where we are vs. the screenshot

| Area | Today (`MAIN-NEW`) | Screenshot / wireframe |
|---|---|---|
| App chrome | OS shell (`3a3696e`): top segment nav (Chat / Agents / Admin), bottom **dock**, sky landing. `OsAppChrome`, `OsDock`, `OsSegmentNav`, `navConfig.ts` | Navy **top bar** (logo left, avatar + name + role right) and a fixed **220px navy left sidebar** with headings (Query · ADMIN → Dashboard, Users, Groups & Permissions, Audit Log) and Sign out in the footer |
| Groups screen | One `k-card`. Group list and editor are stacked or two columns inside it, and Save sits at the bottom | **Three panes:** group list (search, SYSTEM section with locks, then one section per department, each card showing "N permissions · N sources · N members") · slug editor (header: name, metadata line, History / Delete / Save; "N of 28 granted", Select all / Clear all, grouped checkboxes, greyed `admin only` rows) · right rail (Source Assignment, Members with avatars and "+21 more", Entra ID card) |
| Other admin screens | Single-card pages | The same sidebar plus list/detail layout |

**The functionality is mostly already there.** `GroupsScreen.tsx` has the API-served permission catalog
with categories and admin-only flags (UX4), members, agent members (C5.1/A1), read-only compartments
(UX4-ε), the clearance rung, the system-group lock (UX2.1a-0), and the dirty-state guard (UX2.1a-1).
**Most of this WP is re-layout.** The exceptions are in §3.

**Tauri is not a separate front-end.** `windows-client/app/src/shell/routes.tsx` imports the `ui/` pages
directly, so changing `ui/` changes the Tauri app on its next build (and the browser UI too, which is
why this has to be a deliberate decision and not a Tauri-only skin).

## 2. What is in scope (pure UI, no backend change)

### UX8-α — Shell: sidebar replaces OS chrome
- Rebuild `AppSidebarShell` on a new `SidebarChrome` (top bar + left nav) and remove `OsAppChrome` from it.
  **The existing `AppSidebar.tsx` NAV_TIERS (UX6-η) is the starting point.** It already does
  tier-renders-only-if-a-slug-is-held, which matches the wireframe's headings.
- Keep everything the shell owns today, mounted in exactly the same single place: `NavigationGuardProvider`
  (UX2.1a-1 β′), `AdminFloorBanner` (UX5-γ), `OsNotifications` (move it into the top bar), the account
  menu, and New chat as a **button that asks the guard** first.
- One nav source. Fold `navConfig.ts` and `NAV_TIERS` into a single table so the dock and the sidebar
  can't drift. The visibility predicate stays `itemIsVisible`, unchanged.
- "No item without a route" stays: `policies.manage` gets no nav entry, the wireframe's Dashboard maps
  to `/` (Appliance), and no dead links get added.
- Use tokens from `kuloko-tokens.css` (`--navy` etc.) and **no new CSS framework**. Retire
  `kuloko-os-chrome.css` imports only after nothing references them. Additive: leave the OS components
  in the tree until UX8-δ.

### UX8-β — Groups & Permissions in three panes
- **Left pane:** search, a SYSTEM section (All Users, Administrators, both with locks and no edit
  affordances, as UX2.1a-0 requires), then the remaining groups. Cards show counts the API already
  returns (permissions · members, plus agents/compartments). **Do not show "sources" until §5-Q1 is decided.**
- **Centre pane:** a header row (name, metadata line, History / Delete / Save), "N of M granted"
  (M = catalog size from the API and never a constant, per UX4 F5), Select all / Clear all, the existing
  categories, and admin-only rows greyed with the chip. **Select all must skip admin-only and
  system-locked slugs**, which needs its own test.
- **Right rail:** Members (avatars, inline remove, "+N more", *View all*, *+ Add Members* picker), agent
  members underneath (keeping the A1 whole-set rule: the PUT is built from `agentMemberIds`), and the
  clearance rung and read-only compartment chips in the slot the wireframe gives to Source Assignment
  (see §5-Q1).
- **History (N changes):** opens the audit log filtered to this group. This is UI-only if `audit_log`
  can already be filtered by target. If it can't, it moves to UX8-γ.
- Delete stays a soft-deactivate. Save follows the existing dirty-state path.

### UX8-γ — Other admin screens on the same frame
Users, Compartments, Models and Audit get the same list/detail frame. Each one is its own small commit so
any regression can be bisected.

### UX8-δ — Clean-up
Delete the OS chrome (dock, segment nav, sky landing) **only if Mub confirms it is gone for good** (§5-Q3),
along with its tests (`os-chrome`, `os-dock-magnify`, `os-landing`, `os-*-apps`), replacing them with
sidebar equivalents in the same commit.

## 3. Things in the screenshot that are NOT just UI (stop-and-decide)

| Screenshot element | Reality | Why it matters |
|---|---|---|
| **Source Assignment** (per-group checkboxes on sources) | There is **no group↔source link**. `data_sources` exists, but access is decided by **clearance (classifications) + compartments**. | A third access axis is a **security-model change**: one more enforcement predicate, D4 no-oracle implications, and retrieval-filter work. It is not a UI task. |
| **Department** sections ("MAJOR CRIME", "TRAFFIC DIVISION") | `groups` has no department column (only `documents.governance.department`) | Needs an additive migration and an API field, or the sections have to be derived some other way |
| **"Created Apr 2, 2026 by Mike Rogers"** | `groups` has no `created_at` / `created_by` | Additive migration. Existing rows backfill to NULL and show "—" |
| **Source status badges** (Live / Indexing / Error, doc counts) | Only exists if Source Assignment does | Same as above |
| **Entra ID Mapping (Phase 2)** | Entra ID is Microsoft's cloud directory | **Conflicts with air-gap / no external calls** (CLAUDE.md §1). On-prem AD/LDAP would be a separate decision. Recommendation: leave it out, and don't show a disabled "Phase 2" card either |

## 4. Guardrails this WP must not break

- **§3-δ deliberate-by-design register** (`WP-UX2_DesignAudit_Kickoff.md`). The compartment picker's
  unexplained omissions, identical refusal bodies, "No compartment change", and the absent upload cue all
  stay verbatim. `deliberate-by-design.test.ts` and `honest-copy.test.ts` must stay green without edits.
- **System-group lock**: no editable control on All Users / Administrators in any pane
  (`system-group-locked.test.tsx`).
- **Navigation guard**: sidebar links and New chat must still go through it (`navigation-guard.test.tsx`,
  `dirty-state.test.tsx`).
- **Tauri constraints**: no network code in `src/`, CSP `connect-src 'self'`, and `pnpm check:no-egress`
  green. Fonts stay self-hosted (DM Sans is already bundled, and it's what the wireframe uses).
- **Rendered-pixels hand check** with Cassie (member, should SEE) and Alba (non-member, should see NOTHING
  extra) on the new Groups screen and the sidebar's tier gating, in both the browser and the Tauri build.

## 5. Decisions Mub needs to make

1. **Source Assignment:** (a) *recommended for UX8:* use that slot for clearance + compartments, the
   access axes that actually exist, and drop the "sources" count. (b) Build group→source scoping as its
   own security WP with a full brief.
2. **Departments / created-by:** (a) *recommended:* an additive migration (`groups.department`,
   `created_at`, `created_by`, nullable) in a small backend WP ahead of UX8-β's polish. (b) Skip it and
   show an ungrouped list under SYSTEM.
3. **OS shell:** remove it for good (UX8-δ), or keep it behind a preference? Recommendation: remove it.
   Two chromes means two sets of guard and banner mount points, which is the drift UX2.1a-1 fixed.
4. **Browser UI too?** Because the pages are shared, the browser UI changes as well. Recommendation: yes,
   one UI. A Tauri-only fork of the chrome would mean a second `AppSidebarShell`.
5. **Entra card:** confirm it is dropped (air-gap).

## 6. Sequencing and gates

| Step | Commit | Gates (compare with handoff §9a) |
|---|---|---|
| 0 | `WP-UX8_Assumptions_Confirmed.md` covering the §3 facts and the §5 answers | — |
| α | Sidebar shell | tsc clean · vitest (only the known `query-workspace` failure) · no-egress · Tauri `test.bat quick` · hand check on nav gating |
| β | Groups three-pane | as above, plus new tests: three-pane render, Select-all skips admin-only/system, counts from the API, History link |
| γ | Users / Compartments / Models / Audit, one commit each | as above |
| δ | OS chrome removal plus test replacement | as above, plus the full §4 regression (smoke, acceptance, eval `GATE: GREEN`) |

Commit locally after each step and **never push**. Report to Mub after α and stop. The shell change is
the step most worth a look before the screens are built on top of it.
