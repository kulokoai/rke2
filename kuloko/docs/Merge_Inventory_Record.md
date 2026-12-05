# Merge record — `temilson/access-control` into Mike Rosen's `inventory`

**Date:** 2026-11-06 · **Branch:** `temilson/merge-inventory` (local, not pushed)
**Base:** `origin/inventory` @ `40b8db1` (Mike Rosen, 2026-11-06)
**Merged:** `temilson/access-control` @ `f4de86f` (WP-AC3b … WP-AC6, WP-AC5F, WP-OR1, workstation video prep)

## 1. Why this merge, and why `MAIN-NEW`

`origin/main` has been frozen at `ceda3f0` (2026-08-27) and Mub is unavailable to move it. Tery
decided (2026-11-06) to use `MAIN-NEW` as the temporary main: fast-forward it to this merge.

`inventory` is the only Mike Rosen branch to merge. It contains `database`, `qa`, `preprod`,
`infra`, `main`, `MAIN-NEW`, `origin/temilson/access-control` and all `temilson/video-image-handling*`
branches. The branches it does not contain are deliberately left out (Mike, 2026-11-06):

| Branch | Left-out commit(s) | Why |
|---|---|---|
| `domain` | `6a16c2a` rag.local → rag.lab1 | A successful rename trial, not active. `auto/` keeps `rag.local` |
| `face` | 3 × "opencv update" (adds `arcface/`) | The ArcFace path, dropped for licensing. Faces use OpenCV (YuNet/SFace), licence-free |
| `opencv` | `ab6bf05` new coder llm | GPU time-slicing for OpenCV is already in `inventory`'s `auto/deploy.sh` |
| `docs/offline-deepseek-vscode-guide` | 2 doc commits | Not part of this merge |

## 2. Conflicts and how each was resolved

| File | Resolution |
|---|---|
| `backend/kuloko_api/seeds.py` | Both: Mike's `structured.manage`, then `cases.create` / `cases.custodian` |
| `ui/src/lib/chrome/navConfig.ts` | Both: My cases beside Documents (AC5b), then Mike's Inventory and Data. **Faces stays removed** (`a01295f`, faces found automatically; `/faces` redirects to search) |
| `ui/src/components/chrome/OsDock.tsx` | Mike's `Plug` (Connections) and Inventory/Data icons kept; `ScanFace` dropped with the Faces item |
| `ui/src/components/chrome/SidebarChrome.tsx` | `documents, cases, inventory, prompts, data, agents, workflows` |
| `ui/src/components/layout/AppSidebar.tsx` | Inventory, Data, My cases |
| `ui/src/components/upload/IngestPanel.tsx` | WP-OR1 desktop picker kept; Mike's `<PathListIngest>` kept above the restyled AC4b/AC5F upload form (Mike's only change in that block) |

## 3. Migrations renumbered (git does not see this)

Both lines added `0030` and `0031`. Mike's may already be applied on his appliance; Tery's have never
run on a stack (AC4a–OR1 are all "NOT on a stack"). So Mike's keep their numbers and Tery's move up 2:

| Was | Now |
|---|---|
| `0030_document_labels` (revises 0029) | `0032_document_labels` (revises **0031**) |
| `0031_label_screens` | `0033_label_screens` |
| `0032_cases` | `0034_cases` |
| `0033_case_lifecycle` | `0035_case_lifecycle` |
| `0034_organisation_profile` | `0036_organisation_profile` |
| `0035_document_origins` | `0037_document_origins` |

Chain: `0029 → 0030 → 0031 (Mike) → 0032 … 0037 (Tery)`, one head `0037`. The numbers in
`seeds.py`, `AppSidebarShell.tsx`, `groups-permission-catalog.test.tsx`, checkpoints `ac4`, `ac4b`,
`ac5a`, `ac5f`, `or1` and run sheets `AC4a`, `AC4b`, `AC5a`, `AC5F`, `AC6` were shifted to match.
**Kickoffs and `*_Assumptions_Confirmed.md` are left as written** — they record the numbers at the
time; read them with this table. API level stays 10 (`inventory` was still at 5).

## 4. Integration fixes the merge needed

- **Desktop routes** for Mike's `/inventory`, `/data`, `/admin/connections`
  (`windows-client/app/src/shell/routes.tsx`): without them the nav items bounced home in the app
  (`desktop-shell.test.ts` route parity).
- **`os-chrome.test.tsx`**: a workspace-only user (`query.run`) now also sees Data.

## 5. Verification (workstation, no stack)

| Gate | Result |
|---|---|
| backend unit tests | **260 passed**. `run-logs/merge-inventory/backend.log` |
| alembic heads (script directory) | one head, `0037` |
| `npx tsc --noEmit` (ui, windows-client/app) | clean |
| `npx vitest run` (ui) | **968 passed, 1 failed**: the known `query-workspace.test.tsx`. `vitest-ui-3.log` |
| `bash -n` every checkpoint and `tests/*.sh` | clean |
| smoke, acceptance, eval gate, checkpoints, rendered check | **not run: no stack here.** Deploy to an appliance and click-test the sidebar (Inventory, Data, My cases; no Faces) |
