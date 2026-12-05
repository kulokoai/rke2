# Kuloko UI — Gap Audit: Remaining Work

**Originally:** 2026-10-04, 197 items + BUG-01 (evaluate-only list; full original text in git at `c372322`).
**Rewritten:** 2026-10-06, after the work on branch `temilson/ui-refresh-as-per-mikeR` (merge tip `8892bdf`).

## Where things stand

| | Items |
|---|---|
| Finished | 152 of 197, plus BUG-01 |
| 🔒 Mub decides — not started | 25 |
| Work package (L) | 1 (DOC-01) |
| Partly done or blocked | 18 (+ AUD-08, done; listed for the record) |

**None of the backend changes has run against a live API yet.** They compile (`py -3 -m compileall`), and the UI is green (`tsc` clean; vitest 84/85 files — the one failure is the known `query-workspace.test.tsx`). Rebuilding `kuloko-api`, running `alembic upgrade head` (new revisions 0020–0023) and the full regression in CLAUDE.md §4 is the first remaining job, before anything below.

## 1. Verify what was built (do first)

1. **Migrations — one chain, 0019 → 0020 → 0021 → 0022 → 0023:**
   - `0020_honest_group_descriptions`: data only.
   - `0021_prompt_archive`: `prompts.archived_at` / `archived_by`.
   - `0022_workflow_soft_delete_versions`: `workflows.deleted_at` / `description`, plus a new append-only `workflow_versions` table.
   - `0023_model_catalog_retire`: `model_catalog.retired_at` / `updated_by`.

   `routers/workflows.py` fails until 0022 is applied.
2. **Acceptance suite:** Part 12 gains one check (prompt delete now archives), and Parts 12–14 purge archived fixtures through psql. Part 6's model "delete" now retires, so `zz-smoke-model-*` rows stay behind as retired rows. Record the new counts in the handoff §9a.
3. **Checkpoints:** `docs/checkpoint_wp_w1.sh` gained soft-delete, restore and version checks. `docs/checkpoint_wp_c3.sh` §7 could add the new `/reach` route to its 403 list.
4. **New refusals that scripted callers will now hit (409/422):**
   - deleting the reranker, or making it the default;
   - disabling or retiring the default model;
   - disabling, retiring or narrowing a model an agent uses, unless `confirm_agents` is sent;
   - a future document `review_date`;
   - a new password equal to the current one;
   - renaming a group to an existing name;
   - renaming an agent to an existing name.
5. **asyncpg list binds introduced (confirm on the live stack):**
   - `ANY(CAST(:ids AS uuid[]))` in compartment reach and the document hold lookup;
   - `CAST(... AS text) = ANY(:ids)` in conversations `include_messages`.
6. **Rendered-pixels hand checks (Cassie inside, Alba outside):**
   - Documents details panel and facets: Alba must not see above-clearance or other-compartment names.
   - Compartment reach preview.
   - The dashboard print marking.

## 2. Decisions for Mub that came out of the work

- **Behaviour changes made on purpose — confirm them:**
  - Prompt import no longer replaces same-named prompts unless the box is ticked (API default `overwrite=false`).
  - Prompt "Delete" is now Archive, with Restore. The `prompt.delete` audit action name is kept.
  - Model "Remove" now retires, with Restore. A retired name blocks re-adding the same name.
  - Workflow delete is now soft, with Restore and kept versions.
  - Document "Retry ingestion" goes through the real upload path. So `classification.downgrade` / `documents.compartment` rules apply, each retry writes an `ingest.upload` row, and retry isn't blocked by a legal hold.
- **CMP-03 widens what a `compartments.manage` holder sees.** They now see the names (only) of members of groups they grant or have granted, including Administrators. `group-candidates` deliberately withheld memberships before. The change is confined to `_group_reach` and the reach route.
- **AUD-03 export:**
  - The 50,000-row cap is an arbitrary choice.
  - Cells starting `= + - @` get a leading apostrophe (formula-injection guard), which alters the exported value.
- **GRP-24:** relabelling classification levels is gated on `groups.manage`. `policies.manage` is the alternative.
- **PRM-02:** any `agent.create` holder may cancel anyone's agent run (API only; there is no UI for it).
- **Permissions that grant nothing today:**
  - `query.history.export`, `query.feedback`, `query.history.admin` (all three are 🔒 CHT-07);
  - `source.upload.delete` (labelled "not yet available" by DOC-07);
  - `agent.checkpoint.resolve`, `agent.deploy`.

  `source.upload.reindex` IS now enforced (it gates Retry ingestion).
- **WFL-01 interaction:** generated dashboards now also keep their source list (document names and labels) in `sessionStorage` under `kuloko.dashboard.*`. Until WFL-01 lands, the sign-out exposure includes those names.
- **CHT-15 Stop:** stopping cancels the browser's request, but the gateway doesn't tell Node-RED to cancel, so generation may keep running on the GPU.
- **Pinned tests blocking finished-looking work:** GRP-12, CHT-12, CHT-20, WFL-22, SYS-13, SYS-16 and SYS-18 each need a deliberate update to an earlier WP's test before the last step can land (see §5).
- **About page:** it shows a support line only if `KULOKO_SUPPORT_CONTACT` is set in `compose/.env`, which is not set.

## 3. 🔒 Mub decides — not started (25)

Each touches a refusal path, a compartment control, 401/session handling, or the deliberate-by-design register (`docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ). The original analysis is kept verbatim below.

| ID | Item | Priority |
|---|---|---|
| [USR-02](#usr-02) | Make "must change password" actually lead the user to the change form 🔒 | High |
| [GRP-07](#grp-07) | Provide a per-user "effective access" view (what can this person do and read?) 🔒 | High |
| [GRP-13](#grp-13) | Make Delete group safer and recoverable 🔒 | Medium |
| [AUD-05](#aud-05) | Show readable targets and allow filtering by target 🔒 | Medium |
| [DOC-02](#doc-02) | Warn before an upload silently replaces an existing document with the same name 🔒 | High |
| [DOC-04](#doc-04) | Surface the provenance record, including for purged documents 🔒 | High |
| [DOC-05](#doc-05) | Add bulk actions (select rows → mark reviewed / set governance / hold / compartment) 🔒 | High |
| [DOC-06](#doc-06) | Already tracked, listed here for completeness: the pipeline events feed is not clearance-filtered 🔒 | High |
| [DOC-10](#doc-10) | Expose compartment-wide legal hold 🔒 | Medium |
| [DOC-20](#doc-20) | Say what Purge destroys, and grey it out on held documents 🔒 | Medium |
| [DOC-27](#doc-27) | Put action feedback next to the row it is about 🔒 | Low |
| [DOC-28](#doc-28) | Report non-security upload rejections as they are 🔒 | Low |
| [CHT-06](#cht-06) | Let users delete (or archive) a conversation, and stop empty "New chat" rows piling up 🔒 | High |
| [CHT-07](#cht-07) | Build or hide the three history/feedback permissions that do nothing 🔒 | High |
| [CHT-08](#cht-08) | Mark each answer with the highest classification of the sources it used 🔒 | Medium |
| [CHT-18](#cht-18) | Replace raw error strings in chat with plain sentences, and keep failures in history 🔒 | Medium |
| [CHT-19](#cht-19) | Tell users what the chat is for and what it searches 🔒 | Low |
| [CHT-23](#cht-23) | Remove the dead query workspace and the old sidebar 🔒 | Low |
| [PRM-13](#prm-13) | Show how an agent relates to groups (where its compartment coverage comes from) 🔒 | Medium |
| [WFL-01](#wfl-01) | Stop generated dashboards outliving sign-out in the browser tab 🔒 | High |
| [WFL-05](#wfl-05) | Stop a step's compartment showing as "None" when that compartment is no longer offered 🔒 | Medium |
| [WFL-08](#wfl-08) | Let people-related steps pick real users or groups, not free text 🔒 | Medium |
| [WFL-15](#wfl-15) | Show a step's compartment on its canvas card as soon as it's chosen 🔒 | Low |
| [SYS-14](#sys-14) | Surface failed ingestions on the dashboard 🔒 | Medium |
| [SYS-21](#sys-21) | Before shipping the notification bell: mount it, connect real producers, and stop progress items getting stuck 🔒 | Medium |

<a id="usr-02"></a>
### USR-02 — Make "must change password" actually lead the user to the change form 🔒
*High · Misleading/bug · Effort S–M*

- **Screen:** Login → forced change, then every app page (ui/src/components/auth/LoginForm.tsx:51-59, 179-217; ui/src/middleware.ts)
- **Type:** Misleading/bug
- **Priority:** High
- **Today:** The forced-change step exists only as local React state on /login. At that point the session cookie is already set (auth.py:98-107). If the new user refreshes, closes the tab or navigates to `/`, the middleware lets them in because they have a cookie. Every strict API call then returns `403 password_change_required` (deps.py:91-95), and each screen shows its generic error, e.g. "You do not have permission to manage users." or "Failed to load users." Nothing in the UI reads `must_change_password` from `/me` (it is only typed, at controlPlane.ts:134), so nothing sends them to the change form.
- **Why it's needed:** A new constable gets a temp password, signs in, and is interrupted at the "change your password" screen. Later they open Kuloko from a bookmark and every page looks broken or says they lack permission. They call the admin about a "permissions problem", and the admin starts editing groups that were never the issue.
- **Evidence:** backend deps.py:93 (enforced), auth.py:223 (`/me` returns `must_change_password`); there are no UI consumers (grep `password_change_required` in ui/src returns nothing).
- **Suggested fix:** In the app shell / AuthSessionProvider, if `me.must_change_password` is true, render a single "You must set a new password before continuing" form. It can reuse the ProfileSecurityPanel change form, which posts to the lenient `/api/auth/password`. Alternatively redirect to /profile and show a banner there.
- **Effort:** S–M
- **Security note:** Use `/me`, not a new branch in controlPlane.ts's 401/403 handling. Changes to that file are SECURITY-SENSITIVE (Mub decides).

<a id="grp-07"></a>
### GRP-07 — Provide a per-user "effective access" view (what can this person do and read?) 🔒
*High · Capability gap · Effort M*

- **Screen:** Groups & Permissions / Users (GroupsScreen.tsx whole; UsersScreen.tsx:193-205)
- **Type:** Capability gap
- **Priority:** High
- **Today:** Permissions are visible only one group at a time. Nothing shows the union for one person. The Users page shows group names and a clearance chip. The chip links to `/admin/groups`, but it lands on the first group, not on anything about that user. There is also no "who holds `documents.purge`?" view.
- **Why it's needed:** A complaint arrives: "how did constable X delete that file?" The admin must open every group, scan 29 rows in each, and cross-reference members by hand. Before a staff member transfers out, the admin needs to confirm what they can still do. An auditor asks "list everyone who can purge documents or place legal holds". None of this can be answered on screen today.
- **Evidence:** No backend endpoint returns another user's effective permissions (rbac `effective_permissions` is used only for the caller). However, `/api/groups` (permissions per group) plus `/api/users` (groups per user) are both already loaded here, so the union can be computed client-side without API work.
- **Suggested fix:** On a user row, add "View access", listing groups, clearance and the union of permission descriptions with the group each came from. In the Groups permission list, add a "held by N people" hover per slug.
- **Effort:** M
- **Security note:** SECURITY-SENSITIVE (Mub decides) only if compartments are included. Per-user compartment coverage must stay within what UX4-ε already exposes to groups.manage holders. Permissions and clearance are safe.

<a id="grp-13"></a>
### GRP-13 — Make Delete group safer and recoverable 🔒
*Medium · Capability gap · Effort S (confirmation + audit detail) / L (archive)*

- **Screen:** Groups & Permissions (GroupsScreen.tsx:378-390)
- **Type:** Capability gap
- **Priority:** Medium
- **Today:** A `window.confirm` reads "Delete group "X"? Members lose its permissions immediately." The delete is a hard delete that cascades members, permissions, clearance grant, compartment grants and agent memberships (groups.py:204-224). The audit row stores only `{name}`, so the lost membership and grants can't be rebuilt from the record.
- **Why it's needed:** The project rule is "never hard-delete; soft-deactivate". An admin deletes "Old Traffic" thinking it is empty, but it held the Protected B grant for 6 people and the ANPR-agent's compartment coverage. Those people lose access immediately, and nothing records what they had.
- **Evidence:** groups.py:216 (`DELETE FROM groups`). The audit detail carries only the name.
- **Suggested fix:** Short term: before deleting, the confirmation should name the member count, agent count, clearance and the number of compartment grants. The audit `detail` should record the member IDs, slugs and ceiling being removed (server change, S). Longer term: archive (soft-deactivate) instead of delete, which needs API and migration work.
- **Effort:** S (confirmation + audit detail) / L (archive)
- **Security note:** Overlaps UX2 F24 (window.confirm vs modal), and that code is unchanged. Mentioning the compartment *count* to a groups.manage holder matches what UX4-ε already shows them. Mub decides if any compartment wording is added.

<a id="aud-05"></a>
### AUD-05 — Show readable targets and allow filtering by target 🔒
*Medium · Capability gap · Effort M*

- **Screen:** Audit Log, Target column (AuditScreen.tsx:118)
- **Type:** Capability gap
- **Priority:** Medium
- **Today:** The Target column shows `compartment:3f2a…uuid` or `user:9b1…uuid`, which no admin can read. You can't ask for "everything that happened to this user/compartment/document". The backend has no `target_type`/`target_id` filter, and there's no payload search (the wireframe has "Search payload…", prototype:1474).
- **Why it's needed:** An auditor asks for the full history of a sensitive document: uploaded, re-classified, moved between compartments, downloaded. Today there's no way to get that from the screen.
- **Evidence:** No backend support. Needs `target_type`/`target_id` query params in audit_log.py, plus a name lookup for user, group and compartment ids (LEFT JOINs as for the actor). UI :118.
- **Suggested fix:** Add the target params to the route. Join to resolve user, group and compartment labels and render them as `formatIdentity` or the label. Make target cells clickable to filter. This also gives the Compartments and Users screens a "History" link.
- **Effort:** M
- **Security note (SECURITY-SENSITIVE, Mub decides):** `audit.view` is not clearance-scoped. Document events put the filename in `target_id` (for example documents.py:110, :131, :151) and compartment keys in `detail`. An `audit.view` holder below a document's classification, or outside a compartment, can already read those names here. Resolving more names, or adding search, would widen that. Decide whether the audit view should redact above-clearance document names before building target display or search.

<a id="doc-02"></a>
### DOC-02 — Warn before an upload silently replaces an existing document with the same name 🔒
*High · Misleading/bug · Effort S (warning from data already loaded) / M (keep-both)*

- **Screen:** Documents, upload dropzone (IngestPanel.tsx:525-596)
- **Type:** Misleading/bug
- **Priority:** High
- **Today:** Dropping `Incident_Report.pdf` when a document with that name is already in the register replaces its content without warning. It also reclassifies it to whatever level is selected and keeps its governance and compartment. The row only says "received; processing…".
- **Why it's needed:** Two constables each export "Statement.pdf" from the RMS on the same day. The second upload overwrites the first, and the first statement is no longer searchable. Nobody is told, and the only trace is an `ingest.upload` audit row. The wireframe already designs for this with "UOF_Policy_2023.pdf already exists in this source. Replace / Keep Both" (docs/Kuloko_UI_Prototype_v2_1.html, Add Documents panel).
- **Evidence:** gateway.py:686-720 upserts `document_classifications ON CONFLICT (document_name)`, keyed by basename. The UI makes no pre-check, even though the register rows it already holds (IngestPanel.tsx:123) contain every name the user can see.
- **Suggested fix:** Before posting, compare the file name against the names the user can already see in the register. If it matches, show "A document named X already exists (Protected A, owner Y). Replace it, or cancel?" A "Keep both" option (auto-rename) can come later.
- **Effort:** S (warning from data already loaded) / M (keep-both)
- **Security note:** SECURITY-SENSITIVE (Mub decides). The warning may only use names already visible in the caller's register. It must never call a server existence check, which would be a filename-probe oracle. The 404 refusal for a hidden tagged name (gateway.py:735-747) must keep rendering exactly like any other upload failure.

<a id="doc-04"></a>
### DOC-04 — Surface the provenance record, including for purged documents 🔒
*High · Capability gap · Effort S-M*

- **Screen:** Documents, register (no consumer)
- **Type:** Capability gap
- **Priority:** High
- **Today:** `getDocumentProvenance` exists in the client (ui/src/lib/api/controlPlane.ts:294-299) but nothing calls it. Once a document is purged it disappears from the register, and no screen can show that it ever existed.
- **Why it's needed:** Defence counsel asks, two years after a case closed, for proof that the disclosed copy of a statement matches what the force held. The records officer needs the SHA-256, the upload date, the classification at upload, and the purge date and retention location. The backend was built for exactly this (§3a.2, "continuity of possession"). Today getting it means hand-querying the audit log.
- **Evidence:** routers/legal_holds.py:133-255 (`GET /api/documents/{name}/provenance`, `documents.govern`, with a purged branch).
- **Suggested fix:** Add a "Provenance" panel to each register row (live documents). Add a "Look up provenance by file name" box for purged documents, shown only to `documents.govern` holders.
- **Effort:** S-M
- **Security note:** SECURITY-SENSITIVE (Mub decides). The refusal must stay the byte-identical "document not found" for refused and never-existed documents (deliberate item 4). The purged branch is a ratified residual disclosure. The lookup UI must render all refusals identically and add no explanatory text.

<a id="doc-05"></a>
### DOC-05 — Add bulk actions (select rows → mark reviewed / set governance / hold / compartment) 🔒
*High · Capability gap · Effort M*

- **Screen:** Documents, register (IngestPanel.tsx:887-1148)
- **Type:** Capability gap
- **Priority:** High
- **Today:** Every action works on one row. The register has no checkboxes and no "select all matching".
- **Why it's needed:** At rollout an agency loads 400 policy documents. Every one is Amber ("unreviewed"), so the review queue is the whole corpus. Giving them an owner, department and 365-day review interval takes 400 rounds of Govern, edit, Save. The same applies when a records officer must put the 60 documents of one investigation under legal hold the day a preservation order arrives.
- **Evidence:** No bulk endpoints for governance or document holds (needs API work, or a client loop over the existing PATCH and POST routes, each audited individually). A compartment-wide hold exists (legal_holds.py:397-478) but has no UI (see below).
- **Suggested fix:** Add row checkboxes plus a "Selected (N)" action bar for Mark reviewed, Set owner / department / interval, and Apply hold (one reason for all). Start with a client-side loop over the existing per-document endpoints so each document is still audited individually.
- **Effort:** M
- **Security note:** Compartment assignment in bulk must reuse the existing picker unchanged. Treat it as SECURITY-SENSITIVE.

<a id="doc-06"></a>
### DOC-06 — Already tracked, listed here for completeness: the pipeline events feed is not clearance-filtered 🔒
*High · Misleading/bug · Effort S*

- **Screen:** Documents, Recent pipeline events (IngestPanel.tsx:429-443, 1167-1174)
- **Type:** Misleading/bug
- **Priority:** High
- **Today:** Any `source.view` user sees the file names, stages and chunk counts of documents above their clearance in this table. The register right above it hides those same documents.
- **Why it's needed:** A Protected A user sees "IA_Kestrel_Interview.pdf — indexed — 212" in the events list. That tells them the file exists, the opposite of what the register promises.
- **Evidence:** routers/ingestion.py:66-98 filters compartments only. Already raised as K-6 in docs/Kuloko_Security_Audit_2026-10-02.md:100-101.
- **Suggested fix:** Per K-6, apply the register's clearance guard (documents.py:640-656) to the feed. Do not change the UI.
- **Effort:** S
- **Security note:** SECURITY-SENSITIVE (Mub decides). This is a backend no-oracle fix and is already tracked; it is not a UI item.

<a id="doc-10"></a>
### DOC-10 — Expose compartment-wide legal hold 🔒
*Medium · Capability gap · Effort S-M*

- **Screen:** none (the Compartments screen or Documents would be the natural place)
- **Type:** Capability gap
- **Priority:** Medium
- **Today:** No UI applies or releases a hold across a whole compartment.
- **Why it's needed:** When an internal-affairs investigation is litigated, the order covers the whole case compartment, not individual files. Today an officer would have to hold each document by hand.
- **Evidence:** `POST /api/compartments/{id}/hold` and `/hold/release` (legal_holds.py:397-478). No UI reference (grep of ui/src for `compartments/.*hold` is empty). Agent-brief holds (legal_holds.py:269-304) are also unwired; that belongs to the Agents area.
- **Suggested fix:** Add "Place compartment under hold" on the compartment admin page, with a reason dialog and a result count.
- **Effort:** S-M
- **Security note:** SECURITY-SENSITIVE (Mub decides). The security audit's K-6 (docs/Kuloko_Security_Audit_2026-10-02.md:103-104) says this endpoint returns every held document name unfiltered by the caller's clearance or membership. That must be fixed (return counts only) before any UI shows the response.

<a id="doc-20"></a>
### DOC-20 — Say what Purge destroys, and grey it out on held documents 🔒
*Medium · Unexplained screen · Effort S (text and disable) / M (restore)*

- **Screen:** Documents, Purge (IngestPanel.tsx:223-248, 1024-1036)
- **Type:** Unexplained screen
- **Priority:** Medium
- **Today:** The confirm text mentions vectors and the operator purge area. It does not say that the document leaves the register, or that the owner, review dates and other governance metadata are permanently deleted. There is no restore path from the UI. The Purge button is enabled on held documents and only fails afterwards.
- **Why it's needed:** A records officer purges a superseded policy, then realises it was the wrong version. The bytes sit in `purged/` but restoring them needs SSH. The governance history is gone. Clicking Purge on a held exhibit and being refused trains people to ignore the hold badge.
- **Evidence:** purge.py:278-286 (governance rows deleted), :288 (files moved to `purged/<name>-<stamp>`), :240-254 (hold → 409). No restore endpoint, so that needs API work.
- **Suggested fix:** Expand the confirm text (governance deleted, document leaves the register, recovery requires the operator). Disable Purge with the tooltip "Under legal hold — release first" when `doc.legal_hold` is set. Restore can be a later operator CLI or API.
- **Effort:** S (text and disable) / M (restore)
- **Security note:** SECURITY-SENSITIVE for the refusal wording (deliberate item 4). Keep server refusals verbatim. Mub should also decide whether the confirm mentions that a compartment tag survives purge (purge.py leaves `document_compartments` intact).

<a id="doc-27"></a>
### DOC-27 — Put action feedback next to the row it is about 🔒
*Low · Unexplained screen · Effort S*

- **Screen:** Documents, register notices (IngestPanel.tsx:794-797)
- **Type:** Unexplained screen
- **Priority:** Low
- **Today:** The purge, governance, compartment and hold notices stack as grey text above the filters. They are never cleared and can sit far above the row that was acted on.
- **Why it's needed:** After saving governance on row 180, the "Saved" confirmation is off-screen, so the admin clicks Save again or is unsure it worked.
- **Evidence:** Four independent `*Notice` states, never reset except when the next action of the same kind runs.
- **Suggested fix:** Use one transient notice, or show it in the row and drawer. Keep refusal text verbatim.
- **Effort:** S
- **Security note:** SECURITY-SENSITIVE for the compartment refusal and purge notices: the text must not change.

<a id="doc-28"></a>
### DOC-28 — Report non-security upload rejections as they are 🔒
*Low · Misleading/bug · Effort S*

- **Screen:** Documents, upload rows (IngestPanel.tsx:579-590)
- **Type:** Misleading/bug
- **Priority:** Low
- **Today:** A 415 (the content doesn't match the extension, such as a renamed file) shows "upload failed". The server's clear text "Upload rejected: … Supported formats: …" is discarded.
- **Why it's needed:** A user uploads a `.docx` that is really an old `.doc` and gets "upload failed" with no hint to convert it.
- **Evidence:** gateway.py:668-672 (415 with a helpful detail).
- **Suggested fix:** Show the 415 detail verbatim. Leave every other status's mapping alone.
- **Effort:** S
- **Security note:** SECURITY-SENSITIVE (Mub decides). The 404 on a hidden tagged name and the 403 mapping must stay exactly as they are. Only the 415 branch should change.

<a id="cht-06"></a>
### CHT-06 — Let users delete (or archive) a conversation, and stop empty "New chat" rows piling up 🔒
*High · Capability gap · Effort S (UI) / M if an archive flag is chosen*

- **Screen:** Chat → History sheet (`ui/src/components/chat/ChatHistorySheet.tsx:113-157`)
- **Type:** Capability gap
- **Priority:** High
- **Today:** Each history row offers Rename only. Every click on the dock's New chat inserts a DB row titled "New chat", even if nothing is ever asked (`AppSidebarShell.tsx:51`). These empty rows can't be removed, so history fills with "New chat" entries.
- **Why it's needed:** A constable asks a question in the wrong chat, or asks something sensitive by mistake. They cannot remove it, and it reappears as a card on Home every day. Over months, history becomes a list of identical "New chat" titles.
- **Evidence:** `conversations.py:162-171` `DELETE /api/conversations/{id}` exists; not referenced anywhere in `ui/src/lib/api/conversationClient.ts`.
- **Suggested fix:** Add Delete with a confirmation on each row. Create the DB row on the first Send instead of on the New chat click; `onSend` already handles `!activeConversation`.
- **Effort:** S (UI) / M if an archive flag is chosen
- **Security note:** Mub decides. The endpoint is a hard `DELETE` and is not audited. CLAUDE.md §6 prefers soft-deactivation, and the query audit stores only `question_hash`, so deleting a conversation destroys the only plaintext record of what was asked. A retention decision (archive vs delete, audit row) comes before the button.

<a id="cht-07"></a>
### CHT-07 — Build or hide the three history/feedback permissions that do nothing 🔒
*High · Capability gap · Effort S (labelling) / M (feedback) / M (export) / L (admin view)*

- **Screen:** Groups permission list (`ui/src/components/admin/GroupsScreen.tsx:95-98`) vs Chat
- **Type:** Capability gap
- **Priority:** High
- **Today:** Admins can grant `query.history.export` ("Export conversation as PDF or text"), `query.feedback` ("Submit thumbs up/down feedback") and `query.history.admin` ("View any user's conversation history"). None of them has a backend route or any UI. Granting them changes nothing.
- **Why it's needed:** A supervisor grants "View any user's conversation history" to the Professional Standards group for an investigation, then finds there is nowhere to view it. Or the admin trusts that feedback is being collected to improve answers, when nothing is recorded. A permission that does nothing makes admins believe a control exists.
- **Evidence:** No backend support. Only `seeds.py:25-27` and `GroupsScreen.tsx:96-98` mention these slugs (grep). The wireframe shows 👍/👎/Copy/Refine on every answer (`docs/Kuloko_UI_Prototype_v2_1.html:672-676`).
- **Suggested fix:** In the short term, mark them "(not yet available)" in the Groups list, in the same style as the Deploy convention. Then build them in this order: feedback (new table + `POST /api/conversations/{id}/messages/{mid}/feedback`, audited), then export (text download of your own conversation), then admin history.
- **Effort:** S (labelling) / M (feedback) / M (export) / L (admin view)
- **Security note:** SECURITY-SENSITIVE (Mub decides) for export and history.admin. An exported or admin-viewed conversation contains answer text derived from documents at the original asker's clearance and compartments. The viewer may not hold those, so the admin view needs a clearance and compartment gate, and exports must carry classification markings.

<a id="cht-08"></a>
### CHT-08 — Mark each answer with the highest classification of the sources it used 🔒
*Medium · Unexplained screen · Effort S*

- **Screen:** Chat answer bubble (`KulokoChatShell.tsx:1009-1037`)
- **Type:** Unexplained screen
- **Priority:** Medium
- **Today:** Classification badges appear only inside the Sources drawer. The answer text, which may quote Protected B material word for word, has no marking. There is no Copy action, so users select and copy the text themselves, and the marking is lost.
- **Why it's needed:** An officer copies a summary built from Protected B sources into an email or report. Nothing on the answer told them it was Protected B. Derived material normally carries the highest marking of its inputs.
- **Evidence:** Each `message.sources[].classification` is already present client-side (`lib/types/query.ts:76`). No backend work is needed.
- **Suggested fix:** Show a header chip on the answer with the maximum `classification.rank` among its sources, using the shared `clearanceChipClass`. Add a Copy button that prefixes the marking.
- **Effort:** S
- **Security note:** SECURITY-SENSITIVE (Mub decides). It uses only classifications of sources already returned to this viewer, so it reveals nothing new. Never compute it from anything else, and never show a compartment here.

<a id="cht-18"></a>
### CHT-18 — Replace raw error strings in chat with plain sentences, and keep failures in history 🔒
*Medium · Misleading/bug · Effort S*

- **Screen:** Chat (`KulokoChatShell.tsx:843-853`, `:1058`)
- **Type:** Misleading/bug
- **Priority:** Medium
- **Today:**
  - A failure shows twice: as a bubble "Request failed: <raw message>", and again as `errorText` at the very bottom of the page, below the composer. Examples of the raw text are "forbidden", "Request failed (503)", and a JSON body.
  - The failed bubble isn't saved, so after a reload the question sits there with no answer.
  - If the answer arrives but saving it fails, a "Request failed" bubble is added under a good answer.
- **Why it's needed:** "forbidden" or "retrieval unavailable" tells a counter clerk nothing about whether to retry, wait or call IT. A question with no answer in history looks like the system ignored it.
- **Evidence:** UI only. Overlaps UX2 F8 (errors not announced). That is still not fixed here: there is no `role="alert"` at `:1058`.
- **Suggested fix:** Map statuses to sentences: 403 → "You don't have permission to do that; ask your administrator", 503 → "Kuloko is busy or restarting; try again in a minute". Show the error once, in the bubble. Save failed turns with a "No answer was produced" marker, and separate "answer received" from "save failed" in the catch.
- **Effort:** S
- **Security note:** Leave the 401 path in `queryStreamClient.ts` exactly as it is (SECURITY-SENSITIVE). Only the non-401 rendering in the shell is in scope.

<a id="cht-19"></a>
### CHT-19 — Tell users what the chat is for and what it searches 🔒
*Low · Unexplained screen · Effort S*

- **Screen:** Chat empty state / Home (`KulokoChatShell.tsx:986-998`, `OsHomeLanding.tsx:85`)
- **Type:** Unexplained screen
- **Priority:** Low
- **Today:** "Kuloko AI — Ask anything to begin a new conversation." The answers are strictly grounded in documents, so "ask anything" sets the wrong expectation. There are no example questions and no mention of the Prompts library.
- **Why it's needed:** New users ask general questions ("what's the Criminal Code section for mischief?"), get "not in the provided context", and decide the tool is broken.
- **Evidence:** UI only.
- **Suggested fix:** Change the copy to: "Ask a question about your organisation's documents. Answers are based only on documents you're cleared to see, and each answer lists its sources." Add 2-3 example prompts and a pointer to Prompts.
- **Effort:** S
- **Security note:** Do not add document counts or collection names (the wireframe's "Active Context: 4,821 docs"). Totals can be a D4 oracle. Mub decides if any count is ever shown.

<a id="cht-23"></a>
### CHT-23 — Remove the dead query workspace and the old sidebar 🔒
*Low · Inconsistency · Effort S*

- **Screen:** none, unreachable code (`ui/src/components/query/QueryWorkspace.tsx`, `AnswerPanel.tsx`, `SourcesPanel.tsx`, `ui/src/components/layout/AppSidebar.tsx`)
- **Type:** Inconsistency
- **Priority:** Low
- **Today:** "RAGTiny Query Workspace" is imported only by `__tests__/query-workspace.test.tsx`, the known failing vitest. `AppSidebar.tsx` has been replaced by `OsAppChrome` but still has its own history and rename code.
- **Why it's needed:** The next person to fix "chat history rename" or "sources" may edit the wrong copy. The known red test exists only because of dead code.
- **Evidence:** grep shows no route imports either.
- **Suggested fix:** Delete them in a dedicated commit and update the §9a vitest baseline. Mub decides, since CLAUDE.md §4 names that failing test as the known baseline.
- **Effort:** S

Not reported again (UX2 items still open in this area): F6, Enter does not send in the composer (still no `onKeyDown`, `KulokoChatShell.tsx:991-995`, `:1048-1052`); F4, the Sources drawer has no Escape or backdrop (`:330-426`, unchanged); F5, the composer uses its placeholder as its only label.

<a id="prm-13"></a>
### PRM-13 — Show how an agent relates to groups (where its compartment coverage comes from) 🔒
*Medium · Unexplained screen · Effort S*

- **Screen:** Agent Studio, Manage agents (AgentStudioScreen.tsx:345-391)
- **Type:** Unexplained screen
- **Priority:** Medium
- **Today:** Agent Studio never mentions groups. Agents get compartment coverage only through group membership, which is edited on the Groups screen (GroupsScreen.tsx agent-members editor). Each run reads only the overlap between the agent's compartments and the invoker's. A new agent is in no group, so it reads no compartmented material, and nothing on the screen says so or links to Groups.
- **Why it's needed:** An admin creates an agent for the Drug Unit and the unit's members run it. Every brief leaves out all compartmented case material, because nobody knew the agent itself must be placed in a group. The admin cannot tell from Agent Studio what the agent can reach.
- **Evidence:** compartments.py:53-78 (`agent_compartment_set` via `agent_group_members`); agents.py:283-285 (intersection); groups.py:240-262.
- **Suggested fix:** For `agent.create` holders, add a "Groups" column, or a "Manage groups →" link to /admin/groups.
- **Effort:** S
- **Security note:** SECURITY-SENSITIVE (Mub decides). This touches compartment coverage. Any text must not say or imply that compartmented material was excluded from a run (a "N documents hidden" variant). Listing group names to an `agent.create` holder who lacks `groups.manage` also needs a decision.

<a id="wfl-01"></a>
### WFL-01 — Stop generated dashboards outliving sign-out in the browser tab 🔒
*High · Misleading/bug · Effort S*

- **Screen:** Generated dashboard (`ui/src/lib/dashboard/storage.ts:9-12`, read at `ui/src/components/dashboard/GeneratedDashboardPage.tsx:17-28`)
- **Type:** Misleading/bug
- **Priority:** High
- **Today:** Every dashboard that renders in chat is written to `sessionStorage` under `kuloko.dashboard.<id>`. Both sign-out handlers (`OsAccountMenu.tsx:24-31`, `AppSidebar.tsx:154-161`) POST logout and then call `window.location.assign("/login")`. A same-tab navigation keeps `sessionStorage`, so the payload survives. The `/dashboard/[id]` page reads it with no check on who is signed in.
- **Why it's needed:** Front-desk and records workstations are shared. Constable A builds a dashboard from Protected B incident data, signs out, and walks away. Constable B, who lacks that clearance, signs in on the same tab and opens `/dashboard/dash-xxxx` from browser history or the back button. They see A's KPIs, tables and executive summary. This gets around clearance and compartment filtering completely. The notifications store (`lib/notifications/store.ts:7-11`) was written memory-only for exactly this reason, and the dashboard store is not.
- **Evidence:** No backend involved. `storage.ts:11` calls `sessionStorage.setItem`. No `sessionStorage.clear`/`removeItem` runs on any sign-out path (searched across `ui/src`).
- **Suggested fix:** Drop `sessionStorage` and keep the payload in memory, or tag it with the session user and refuse any mismatch. At minimum, remove every `kuloko.dashboard.*` key in both sign-out handlers before redirecting, and on any 401. The cleaner route is to re-derive the dashboard from the persisted conversation (see the "Dashboard not found" item).
- **Effort:** S
- **Security note:** This is a data-exposure path. Mub should decide the mechanism. It touches 401/sign-out handling.

<a id="wfl-05"></a>
### WFL-05 — Stop a step's compartment showing as "None" when that compartment is no longer offered 🔒
*Medium · Misleading/bug · Effort S*

- **Screen:** Workflow Builder, node config Compartment (`WorkflowBuilderScreen.tsx:837-858`)
- **Type:** Misleading/bug
- **Priority:** Medium
- **Today:** If a saved step references a compartment that is no longer in the author's assignable list (membership removed or compartment deactivated), the `<select>` value matches no option. The browser then shows "None (uncompartmented)" while `config.compartment_id` still holds the old id. Save then fails with "Save refused: compartment not found", with no pointer to the step.
- **Why it's needed:** An investigator moves units and loses a compartment. She reopens her workflow to fix a typo and can no longer save. Every step on screen says "None", so she has no way to find the step that is blocking her.
- **Evidence:** `workflows.py:181-186` (404 "compartment not found"); `WorkflowBuilderScreen.tsx:843` binds the raw id.
- **Suggested fix:** Mub decides. One option is to clear the unmatched id silently on load and mark the workflow as changed, so Save works and the author re-picks. Another is a neutral per-step flag ("This step's compartment needs to be chosen again") that does not say why.
- **Effort:** S
- **Security note:** SECURITY-SENSITIVE (compartment control and refusal path). Any message must not confirm that the compartment still exists or that access changed. Do not add explanatory compartment help (δ-8).

<a id="wfl-08"></a>
### WFL-08 — Let people-related steps pick real users or groups, not free text 🔒
*Medium · Capability gap · Effort M*

- **Screen:** Workflow Builder node config: Human Checkpoint, Send Notification, Route to User (`WorkflowBuilderScreen.tsx:782-796`, `:806-807`)
- **Type:** Capability gap
- **Priority:** Medium
- **Today:** "Assignee (role or user)" (placeholder "e.g. Sgt. Williams"), "Notify target" and "Route to" are free-text boxes. Nothing checks that the value is a real account or group. Human Checkpoint has no field for who it escalates to after the "Escalation (hours)" timer.
- **Why it's needed:** An author types "Sgt Williams" and saves. Once execution exists, the definition points at nobody. If Williams retires, nothing flags the workflow. A review step that silently reaches no one defeats the purpose of a human checkpoint on a compliance workflow. The escalation timer has nowhere to escalate to.
- **Evidence:** Needs API work. The user list `GET /api/users` requires `users.manage` (`routers/users.py`), which workflow authors (`agent.create`) won't normally hold, and the groups list needs `groups.manage`.
- **Suggested fix:** Add a minimal, `agent.create`-gated lookup that returns active usernames, display names and group names. Swap the three text fields for pickers that store ids. Add an "Escalate to" picker on Human Checkpoint.
- **Effort:** M
- **Security note:** A directory endpoint exposes who exists on the box. Mub should decide its scope, for example group names only, or the members of groups the author belongs to.

<a id="wfl-15"></a>
### WFL-15 — Show a step's compartment on its canvas card as soon as it's chosen 🔒
*Low · Misleading/bug · Effort S*

- **Screen:** Workflow Builder canvas node card (`WorkflowBuilderScreen.tsx:605-614`, `set()` at `:710-718`)
- **Type:** Misleading/bug
- **Priority:** Low
- **Today:** Choosing a compartment deletes the local `config.compartment` snapshot (`:716`). The card renders its chip only from that snapshot. Save doesn't reload the definition, so the chip stays missing until the workflow is closed and reopened. After reopening, the chip shows the label captured when it was saved, so a relabelled compartment shows its old name, unlike everywhere else (CompartmentChip renders "current human label").
- **Why it's needed:** An author sets a compartment on a step, glances at the canvas to check, and sees nothing. She assumes it didn't take and sets it again, or doubts the save worked.
- **Evidence:** The server re-stamps the snapshot at `workflows.py:189-190`. The UI already holds the server's assignable list in `compartments`.
- **Suggested fix:** Mub decides. One option is to render the chip from the in-memory `compartments` entry matching `compartment_id`, since that list is exactly what the server allowed this author. Another is to re-fetch via `getWorkflow` after a successful save.
- **Effort:** S
- **Security note:** SECURITY-SENSITIVE (CompartmentChip and the compartment control). Do not show anything for an id that isn't in the server-returned list.

<a id="sys-14"></a>
### SYS-14 — Surface failed ingestions on the dashboard 🔒
*Medium · Capability gap · Effort S*

- **Screen:** Appliance (ApplianceDashboard.tsx:136-181)
- **Type:** Capability gap
- **Priority:** Medium
- **Today:** Ingestion problems are visible only inside the Documents ingest panel, polled while it is open. The wireframe's dashboard has a Data Sources table with Error/Retry.
- **Why it's needed:** A records clerk uploads 40 files and leaves. Three fail in the pipeline. Nobody learns why those three never appear in answers until a detective notices weeks later.
- **Evidence:** backend/kuloko_api/routers/ingestion.py:66-98 (`GET /api/ingestion/events`, source.view, already compartment-filtered); consumed only at IngestPanel.tsx:432, 460.
- **Suggested fix:** Add a "Recent ingestion" tile, gated on source.view, listing the last N failed or warning events from that same endpoint, with a link to Documents.
- **Effort:** S
- **Security note:** SECURITY-SENSITIVE (Mub decides). It must use the existing compartment-filtered feed only, and must never compute its own count. The "No extractable text — this document won't be searchable" wording must be shown as-is, as a warning, never as "failed".

<a id="sys-21"></a>
### SYS-21 — Before shipping the notification bell: mount it, connect real producers, and stop progress items getting stuck 🔒
*Medium · Misleading/bug · Effort M*

- **Screen:** Notifications (ui/src/components/chrome/OsNotifications.tsx; ui/src/lib/notifications/store.ts, both uncommitted)
- **Type:** Misleading/bug
- **Priority:** Medium
- **Today:** Nothing renders `<OsNotifications>` and nothing calls `notify()`. The empty text promises "Uploads, workstation prep and agent runs report here." Progress entries have no dismiss button (:146), are kept by "Clear finished" (store :138-141) and are never trimmed (store :59-66). The store is in-memory, so a page reload loses everything.
- **Why it's needed:** Ingestion finishes asynchronously in Node-RED. IngestPanel learns the result only by polling `/api/ingestion/events` while it is mounted. If an upload posts a "progress" entry and the user leaves Documents, nothing concludes it. The bell then shows a spinner forever that the user can't remove, and an F5 loses the real outcome. "Workstation prep" is also unexplained jargon.
- **Evidence:** grep shows no importer of OsNotifications or store; store.ts:48-66, 137-141; OsNotifications.tsx:113, 146.
- **Suggested fix:** Mount it next to the account button in OsAppChrome. Have uploads conclude via a module-level poller (not one tied to a component), or rehydrate from `/api/ingestion/events` on load. Allow dismissing a progress item older than N minutes ("Stopped tracking; check Documents"). Plain-word "Workstation prep".
- **Effort:** M
- **Security note:** SECURITY-SENSITIVE (Mub decides). Any server rehydration must use the existing compartment-filtered events feed and the screen's verbatim wordings. The store header's δ rules (no compartment names, no sharper refusals, "No extractable text" as a warning) must hold for every producer.

## 4. Work package

<a id="doc-01"></a>
### DOC-01 — Let admins correct a document's classification without re-uploading it
*High · Capability gap · Effort L*

- **Screen:** Documents, register (ui/src/components/upload/IngestPanel.tsx:928-932, 1087-1091)
- **Type:** Capability gap
- **Priority:** High
- **Today:** The Classification column is read-only. Both editors tell the user "classification is NOT changed here", but no screen says where it can be changed. The only way to do it is to find the original file, drop it again with a different level, and know that a same-name re-upload reclassifies.
- **Why it's needed:** A records clerk uploads a Protected B witness statement and leaves the default at Protected A. This is a spill: every Protected A user can now retrieve it in chat. The admin who spots it in the register has no button to raise the level. They need the original file, which may be on someone else's workstation. Until they find it, the spill continues. The only fast way to contain it is to Purge, which destroys the governance metadata.
- **Evidence:** Reclassification exists only as a side effect of `POST /api/ingest/upload` (backend/kuloko_api/routers/gateway.py:686-707 records `reclassified_from`, and :791-797 removes stale vectors from the old collection). No standalone reclassify endpoint exists, so this needs API work. Purge's `remove_vectors()` (routers/purge.py:97) is already shared for exactly this purpose.
- **Suggested fix:** Add `PUT /api/documents/{name}/classification`. It would reuse `_resolve_upload_classification` (ceiling and `classification.downgrade` rules), re-route the vectors or trigger re-ingest from the stored bytes in `processed/`, and audit as `document.reclassified`. Add a "Reclassify" row action that shows old and new level and says who gains or loses access.
- **Effort:** L
- **Security note:** This is an enforcement path. It must apply the same clearance and no-oracle discipline as the upload resolver.

## 5. Partly done or blocked

| ID | Item | What's left |
|---|---|---|
| [USR-04](#usr-04) | Let an admin unlock a locked-out account, and say how long the lock lasts | a per-IP lock (shared NAT address) still can't be cleared by an admin — there is no account-to-address mapping. Needs a decision on whether per-IP locks should be clearable at all. |
| [USR-10](#usr-10) | Add "View activity" from a user row | actions done TO the user — needs the audit target filter, which is 🔒 AUD-05. |
| [USR-17](#usr-17) | Let admins require two-factor (policy gap) | the require-two-factor policy (L). |
| [GRP-12](#grp-12) | Explain "admin only" and fix the "n of 29 granted" denominator | the denominator still reads "n of N granted" because `groups-permission-catalog.test.tsx` (WP-UX4) pins it. Un-pin deliberately to show "n of M grantable". |
| [GRP-18](#grp-18) | Show each group's change history | Not started — blocked: needs the audit-log target filter, which is part of 🔒 AUD-05. |
| [CMP-07](#cmp-07) | Link each compartment to its own history (created by, retired by, grants) | the "History" link (needs 🔒 AUD-05's target filter). |
| [CMP-11](#cmp-11) | Clear stale notices and show when the group list failed to load | error chip styling (UX2 F8) lives in the shared `AdminPageHeader`; change it there for every admin screen at once. |
| [AUD-08](#aud-08) | Fix "1–0 of 0", add an empty state, and fix the row keys | Done. (Empty state and row keys were already fixed; added keyboard-openable rows and "No events" in the pager.) Nothing left. |
| [DOC-17](#doc-17) | Replace the free-text upload "Owner (username)" with a picker, or report when it is ignored | reporting "owner not recognised" on the upload row needs a new optional field on the upload response, whose shape is pinned (C5.1 §3). |
| [CHT-12](#cht-12) | Rename the "Output: Default" option, say what Dashboard does, and drop the "Coming soon" options | the three "Coming soon" options stay — `dashboard-output-format.test.tsx` pins "Word Document - Coming soon". |
| [CHT-20](#cht-20) | Fix the "Sources for answer N" number, and explain "Source not tracked" | "Source not tracked" / "Pending indexing" wording is pinned by `source-drawer-freshness.test.tsx` (WPA-3); the explanation is a tooltip instead. |
| [WFL-09](#wfl-09) | Let RAG Query pick saved prompts and document sources (as in the wireframe) | per-step data-source selection — the server has no per-step source concept yet. |
| [WFL-19](#wfl-19) | Decide what happens to a deactivated author's workflows | Not started — the audit's own fix is a Mub decision (what happens to a deactivated author's workflows, together with sharing). |
| [WFL-21](#wfl-21) | Replace "agent.create capability" in the no-access message | the `agent.create` permission description is copied verbatim from the wireframe into `seeds.py`; changing it to mention Workflows drifts from the spec. |
| [WFL-22](#wfl-22) | Remove the always-disabled "Download PDF" button and its dead client code | the disabled Download PDF button and its sentence are asserted by `generated-dashboard.test.tsx`. |
| [SYS-13](#sys-13) | Give Appliance policies a findable home and plain feedback | a separate Policies nav item is pinned absent by `ux6-design-baseline.test.tsx`. |
| [SYS-15](#sys-15) | Explain "Refused attempts" and say when the number matters | the optional top-3 actors. |
| [SYS-16](#sys-16) | Put the Appliance dashboard under Admin, and give unentitled users a real empty state | moving the Appliance dashboard under Admin is pinned by `os-chrome.test.tsx` / `sidebar-chrome.test.tsx`. |
| [SYS-18](#sys-18) | Make segment and app names consistent and match the content | Not started — the Chat/Agents/Admin segment names are asserted by `ux6-design-baseline.test.tsx` and `os-chrome.test.tsx`. The live sidebar already says "Workspace". |

<a id="usr-04"></a>
### USR-04 — Let an admin unlock a locked-out account, and say how long the lock lasts
*High · Capability gap · Effort M*

> **Status:** Done: unlock endpoint + button, lock time shown, reset password clears the lock. **Left:** a per-IP lock (shared NAT address) still can't be cleared by an admin — there is no account-to-address mapping. Needs a decision on whether per-IP locks should be clearable at all.

- **Screen:** User Management (no control) / Login (LoginForm.tsx:72-73)
- **Type:** Capability gap
- **Priority:** High
- **Today:** Five failures lock the username for 15 minutes, doubling up to 1 hour. Twenty failures from one IP lock that IP (ratelimit.py:16-20). The Users screen doesn't show a locked state, and there is no Unlock. "Reset password" doesn't clear the lock either, because `reset_failures` deletes the counter and the backoff count but not the `kuloko:lock:*` key (ratelimit.py:65-68), and login checks the lock first (auth.py:118). The login message always says "This account is temporarily locked", even when the IP is the thing locked, and gives no duration.
- **Why it's needed:** An officer mistypes before a shift briefing and is locked out for up to an hour. The admin resets the password and the officer is still refused, which looks like the reset failed. Separately, on a station where everyone shares one NAT address, one noisy client can lock out all colleagues. The admin has no way to see the lock or clear it.
- **Evidence:** No backend support for viewing or clearing locks, so this needs API work (e.g. `POST /api/users/{id}/unlock`, audited, behind users.manage, deleting `kuloko:lock:user:{username}` and `kuloko:rl:*`). UI: UsersScreen.tsx has no such action.
- **Suggested fix:** Add the unlock endpoint and an "Unlock" row action. Have "Reset password" also clear the user lock. On the login page, use neutral wording: "Too many failed attempts. Sign-in is paused for a while; try again later or contact your administrator."
- **Effort:** M
- **Security note:** The lock applies to usernames that don't exist too, so a neutral login message keeps the current no-enumeration property. Don't add "account exists" signals.

<a id="usr-10"></a>
### USR-10 — Add "View activity" from a user row
*Medium · Capability gap · Effort S (actor) / M (with target)*

> **Status:** Done: "View activity" (actions BY the user). **Left:** actions done TO the user — needs the audit target filter, which is 🔒 AUD-05.

- **Screen:** User Management (UsersScreen.tsx:217-227) → Audit
- **Type:** Capability gap
- **Priority:** Medium
- **Today:** There is no way to go from a person to what they did. The Audit screen's docstring says it has an actor filter, but its UI sends only action and success (AuditScreen.tsx:43-45).
- **Why it's needed:** "What did this officer look at before they left?" and "Who reset Constable X's password?" are standard records-officer questions in police disclosure and misconduct work. Today the admin has to page through the whole audit log by eye.
- **Evidence:** backend `GET /api/audit?actor={user_id}` (audit_log.py:19, 28-30); no target filter exists (needs API for "actions done TO this user").
- **Suggested fix:** Add a "Activity" row link to `/admin/audit?actor={id}` and have AuditScreen read and show the actor filter. Optionally add a `target` query param to the backend.
- **Effort:** S (actor) / M (with target)

<a id="usr-17"></a>
### USR-17 — Let admins require two-factor (policy gap)
*Low · Capability gap · Effort L (policy) / S (count)*

> **Status:** Done: "N of M active accounts use two-factor". **Left:** the require-two-factor policy (L).

- **Screen:** User Management / no screen
- **Type:** Capability gap
- **Priority:** Low
- **Today:** TOTP is purely opt-in. The admin can see who has enrolled but can't require it for everyone or for a group.
- **Why it's needed:** Many police security policies require MFA for access to Protected B material. Today the admin can only chase people by hand using the TOTP column.
- **Evidence:** No backend support; needs API work (a policy flag checked in `_establish_session`).
- **Suggested fix:** Defer and record it as a product decision for Mub. Until then, a count in the header ("4 of 9 accounts use two-factor") helps the admin chase people.
- **Effort:** L (policy) / S (count)

<a id="grp-12"></a>
### GRP-12 — Explain "admin only" and fix the "n of 29 granted" denominator
*Medium · Unexplained screen · Effort S*

> **Status:** Done: visible "admin only" explanation and "· n admin only" beside the count. **Left:** the denominator still reads "n of N granted" because `groups-permission-catalog.test.tsx` (WP-UX4) pins it. Un-pin deliberately to show "n of M grantable".

- **Screen:** Groups & Permissions (GroupsScreen.tsx:665, 778-788, 826-829)
- **Type:** Unexplained screen
- **Priority:** Medium
- **Today:** Seven rows carry an "admin only" chip and are greyed out on every customer group. The reason exists only as a hover tooltip: "Admin-only — cannot be granted to this group". The header counts them in the denominator, so a group can at most reach "22 of 29 granted".
- **Why it's needed:** An admin trying to delegate audit review to a Professional Standards group ticks `audit.view`, finds it greyed out, and has no idea why. "Admin only" could mean "only admins can grant this". They conclude the screen is broken, or they add the PS sergeant to Administrators, which grants far more than intended.
- **Evidence:** seeds.py `admin_only=True` rows; groups.py:381-388 enforces it.
- **Suggested fix:** Use a visible section note: "Greyed permissions can only be held by the Administrators group. To give someone these, add them to Administrators." Show the count as "n of 22 grantable" (catalog minus admin-only).
- **Effort:** S
- **Security note:** Overlaps UX2 F21/F23 (opacity as the only cue, tooltip-only hints). Not re-reporting those generic parts.

<a id="grp-18"></a>
### GRP-18 — Show each group's change history
*Low · Capability gap · Effort M*

> **Status:** Not started — blocked: needs the audit-log target filter, which is part of 🔒 AUD-05.

- **Screen:** Groups & Permissions (detail pane)
- **Type:** Capability gap
- **Priority:** Low
- **Today:** Every group write is audited, but you can't get from a group to its history. The Audit screen filters only by action, actor and outcome.
- **Why it's needed:** "Who gave Traffic Analysts Protected B, and when?" is a routine audit question. Today it means scanning the whole audit log by eye, since target IDs are shown as raw UUIDs.
- **Evidence:** The wireframe shows "History (14 changes)". routers/audit_log.py filters `actor` but not `target_id`, so this needs a small API addition.
- **Suggested fix:** Add a `target_id` query parameter to the audit list, plus a "History" link in the group header that opens the Audit screen pre-filtered.
- **Effort:** M

<a id="cmp-07"></a>
### CMP-07 — Link each compartment to its own history (created by, retired by, grants)
*Medium · Capability gap · Effort M*

> **Status:** Done: created/retired date and who, each grant's date and granter. **Left:** the "History" link (needs 🔒 AUD-05's target filter).

- **Screen:** Compartments, detail pane (CompartmentsScreen.tsx:340-393)
- **Type:** Capability gap
- **Priority:** Medium
- **Today:** `/compartments/manage` returns `created_at` and `retired_at` (compartments.py:126-127), and the UI never shows either. Who created it, who retired it, and when each group was granted are not shown anywhere. The Audit screen can't filter by target (see the Audit target-filter item below).
- **Why it's needed:** During a disclosure challenge, defence asks when the Heron compartment was created and who was given access, and when. The manager can only answer by asking IT to query the database.
- **Evidence:** compartments.py:126-128 (dates are returned); `group_compartments.granted_by` is written at :333-339 but not returned; audit rows use `target_type="compartment"`, `target_id=<uuid>`. UI shows none of it.
- **Suggested fix:** Show "Created <date> · Retired <date>" under the title. Add a "History" link that opens the Audit screen filtered to `target_type=compartment&target_id=<id>` (needs the audit target filter). Optionally return `granted_by` and `granted_at` for each member group.
- **Effort:** M

<a id="cmp-11"></a>
### CMP-11 — Clear stale notices and show when the group list failed to load
*Low · Misleading/bug · Effort S*

> **Status:** Done: notices clear on switch; group-list failure shown with Refresh. **Left:** error chip styling (UX2 F8) lives in the shared `AdminPageHeader`; change it there for every admin screen at once.

- **Screen:** Compartments (CompartmentsScreen.tsx:79-82, 278-279)
- **Type:** Misleading/bug
- **Priority:** Low
- **Today:** The success notice (for example "… revoked … Audited.") stays on screen after the user selects a different compartment, so it reads as if it applied to that one. If the group-candidates request fails, it's swallowed (`.catch(() => ({ groups: [] }))`) and the Grant picker is just empty with no explanation. Errors still use the chip style (UX2 F8, not fixed at :278).
- **Why it's needed:** An admin sees "revoked — coverage removed live" above a different compartment and believes it was revoked. If the picker is empty, they assume no groups exist.
- **Evidence:** UI only.
- **Suggested fix:** Clear `notice` and `error` in the existing `selectedId` effect (:106-112). When candidates fail, show "Couldn't load groups — Refresh" next to the picker.
- **Effort:** S

<a id="aud-08"></a>
### AUD-08 — Fix "1–0 of 0", add an empty state, and fix the row keys
*Low · Misleading/bug · Effort S*

> **Status:** Done. (Empty state and row keys were already fixed; added keyboard-openable rows and "No events" in the pager.) Nothing left.

- **Screen:** Audit Log (AuditScreen.tsx:107-147)
- **Type:** Misleading/bug
- **Priority:** Low
- **Today:** When nothing matches, the pager shows "1–0 of 0" under an empty table with no message. Rows are wrapped in a key-less `<>` fragment inside `.map` (:108), so React warns and the keys on the inner `<tr>`s have no effect. The row is still a clickable `<tr>` that keyboards can't reach (UX2 F3, not fixed at :109-114).
- **Why it's needed:** An admin filtering for "auth.lockout" sees "1–0 of 0" and an empty grid, and can't tell whether nothing happened or the screen broke.
- **Evidence:** UI only.
- **Suggested fix:** Use `<Fragment key={item.id}>`. Show "No events match these filters" when `total === 0`, and hide the range text in that case.
- **Effort:** S

<a id="doc-17"></a>
### DOC-17 — Replace the free-text upload "Owner (username)" with a picker, or report when it is ignored
*Medium · Inconsistency · Effort S-M*

> **Status:** Done: owner picker at upload for `documents.govern` holders, help text for others. **Left:** reporting "owner not recognised" on the upload row needs a new optional field on the upload response, whose shape is pinned (C5.1 §3).

- **Screen:** Documents, upload governance (IngestPanel.tsx:693-697)
- **Type:** Inconsistency
- **Priority:** Medium
- **Today:** At upload the owner is a typed username. A typo is silently dropped; the help text only says invalid values are "recorded in the audit trail". The Govern editor uses a proper picker instead.
- **Why it's needed:** A clerk types "jsmith" when the account is "j.smith". The document is ownerless, never appears in J. Smith's owner filter, and nobody finds out until an audit.
- **Evidence:** gateway.py:775-781 (`gov_ignored["owner"] = "no such user"`, audit-only). The owner picker endpoint is `documents.govern`-gated (documents.py:247-268).
- **Suggested fix:** Use the owner picker when the user has `documents.govern`. Otherwise show the "owner not recognised, document left without an owner" outcome on the upload row. The upload response shape is pinned (C5.1 §3), so that would need a new optional field approved by Mub.
- **Effort:** S-M

<a id="cht-12"></a>
### CHT-12 — Rename the "Output: Default" option, say what Dashboard does, and drop the "Coming soon" options
*Medium · Unexplained screen · Effort S*

> **Status:** Done: "Default" → "Text answer", descriptions, Dashboard note. **Left:** the three "Coming soon" options stay — `dashboard-output-format.test.tsx` pins "Word Document - Coming soon".

- **Screen:** Chat composer, Output (`ui/src/components/chat/OutputFormatSelector.tsx:16-29`, `ui/src/types/dashboard.ts:13-44`)
- **Type:** Unexplained screen
- **Priority:** Medium
- **Today:**
  - The options are "Default", "Dashboard", and three disabled "... - Coming soon" entries (Word, Excel, PowerPoint).
  - The `description` strings exist but are never shown.
  - Dashboard mode quietly ignores the conversation history (`KulokoChatShell.tsx:798-801`) and is left out of later turns' history (`:89`). The setting also stays on for the next question.
- **Why it's needed:** A user turns on Dashboard, then asks "and for last quarter?". The follow-up loses all context and they don't know why. Three options that never become available make an air-gapped box look unfinished.
- **Evidence:** UI only.
- **Suggested fix:**
  - Rename "Default" to "Text answer".
  - Show the selected option's description beneath the select, adding "Dashboards answer one question at a time and don't use earlier messages."
  - Remove the three disabled options until they exist.
- **Effort:** S

<a id="cht-20"></a>
### CHT-20 — Fix the "Sources for answer N" number, and explain "Source not tracked"
*Low · Misleading/bug · Effort S*

> **Status:** Done: answer numbering counts answers only. **Left:** "Source not tracked" / "Pending indexing" wording is pinned by `source-drawer-freshness.test.tsx` (WPA-3); the explanation is a tooltip instead.

- **Screen:** Sources drawer (`KulokoChatShell.tsx:1029`, `:409-415`)
- **Type:** Misleading/bug
- **Priority:** Low
- **Today:** N is the message's position among all messages, questions included, so the first answer's drawer says "Sources for answer 2" and the second says "answer 4". Rows with no index date say "Source not tracked" or "Pending indexing" without explanation.
- **Why it's needed:** A user checking citations for "answer 2" scrolls to the second answer, which is the wrong one.
- **Evidence:** UI only.
- **Suggested fix:** Count assistant messages only, or title it "Sources for this answer". Reword the muted states as "Index date unavailable" and "Still being processed".
- **Effort:** S

<a id="wfl-09"></a>
### WFL-09 — Let RAG Query pick saved prompts and document sources (as in the wireframe)
*Medium · Capability gap · Effort M*

> **Status:** Done: RAG Query can pick a saved prompt or a written one. **Left:** per-step data-source selection — the server has no per-step source concept yet.

- **Screen:** Workflow Builder, RAG Query config (`WorkflowBuilderScreen.tsx:751-778`)
- **Type:** Capability gap
- **Priority:** Medium
- **Today:** "Prompt" is a free-text box whose placeholder "e.g. Use-of-Force Policy Review" reads like the name of a saved prompt, but it is only text. There is no "Data Sources" selection. The wireframe screen 6 shows Data Sources checkboxes (Policy Library / Use of Force Docs / Case Files), a Prompt **select** listing saved prompts, and Guardrails toggles (Output Filter, Rate Limit, Human Review Gate).
- **Why it's needed:** An author wants the compliance check to use the approved "Use-of-Force Policy Review" prompt from the Prompt Library, which is versioned and reviewed. Instead she pastes a copy that drifts from the approved version the next time the library is updated. She also can't restrict the step to policy documents, so case files could be mixed into a policy check.
- **Evidence:** The prompt library exists at `GET /api/prompts` (`routers/prompts.py:221`, client `lib/api/promptClient.ts:72`) with versions (`:520`). A per-step source selection has no backend concept yet, so it needs API work.
- **Suggested fix:** Replace the Prompt text field with a picker over `listPrompts()` that stores `prompt_id`, keeping free text as an "or write your own" option. Defer Data Sources until a source or collection concept exists, and say so in the brief.
- **Effort:** M

<a id="wfl-19"></a>
### WFL-19 — Decide what happens to a deactivated author's workflows
*Low · Capability gap · Effort M*

> **Status:** Not started — the audit's own fix is a Mub decision (what happens to a deactivated author's workflows, together with sharing).

- **Screen:** Workflow library intro, "Your definitions are visible only to you" (`WorkflowBuilderScreen.tsx:119`)
- **Type:** Capability gap
- **Priority:** Low
- **Today:** Workflows are owner-scoped, and nobody else, including admins, can see, transfer or delete them.
- **Why it's needed:** The officer who designed the unit's review workflows transfers out and is deactivated. Her designs become invisible to everyone. Her successor starts from nothing while the rows sit in the database.
- **Evidence:** `workflows.py:12-16`, `:217-229`; `created_by` is `SET NULL` (`0018_workflows.py`).
- **Suggested fix:** For Mub to decide alongside the planned sharing model. For example, add an admin "transfer ownership" action, audited and subject to the new owner's clearance and compartments.
- **Effort:** M
- **Security note:** Owner-scoping is deliberate, because definitions embed compartment labels. Any transfer must re-validate the definition against the new owner's assignable set.

<a id="wfl-21"></a>
### WFL-21 — Replace "agent.create capability" in the no-access message
*Low · Unexplained screen · Effort S*

> **Status:** Done: the no-access message says to ask the administrator. **Left:** the `agent.create` permission description is copied verbatim from the wireframe into `seeds.py`; changing it to mention Workflows drifts from the spec.

- **Screen:** Workflow Builder no-permission state (`WorkflowBuilderScreen.tsx:52-60`)
- **Type:** Unexplained screen
- **Priority:** Low
- **Today:** "You do not have workflow authoring permission. (Requires the agent.create capability — enforced server-side.)" Workflows also share the `agent.create` permission with Agent Studio (`lib/chrome/navConfig.ts:51-63`), so granting one grants the other, and nothing says so.
- **Why it's needed:** A user who follows a link sees a permission slug and "server-side", and doesn't know who to ask or for what. An admin granting "agent.create" to let someone build agents doesn't realise it also opens Workflows.
- **Evidence:** UI only. The slug description is seeded as "Build custom workflows in Workflow Builder".
- **Suggested fix:** Change the message to "Ask your Kuloko administrator for permission to build workflows." Make the Groups permission description say it covers both Agent Studio and Workflows.
- **Effort:** S

<a id="wfl-22"></a>
### WFL-22 — Remove the always-disabled "Download PDF" button and its dead client code
*Low · Inconsistency · Effort S*

> **Status:** Done: dead PDF client removed, Print renamed "Print / Save as PDF". **Left:** the disabled Download PDF button and its sentence are asserted by `generated-dashboard.test.tsx`.

- **Screen:** Generated dashboard header and chat card (`GeneratedDashboardPage.tsx:74-82`; `DashboardChatCard.tsx:57-66`; `lib/api/dashboardClient.ts:9-32`)
- **Type:** Inconsistency
- **Priority:** Low
- **Today:** A permanently disabled "Download PDF" button sits next to Print, with a sentence underneath saying PDF isn't available. `downloadDashboardPdf` POSTs to `/api/dashboard/{id}/pdf`, which exists in neither the Next app nor the backend (`routers/dashboard.py` has only `/summary`).
- **Why it's needed:** Users keep clicking the greyed button, wondering whether it's a permissions issue. The extra line is noise on every dashboard.
- **Evidence:** As cited.
- **Suggested fix:** Remove the button and the dead client. Rename Print to "Print / Save as PDF".
- **Effort:** S

<a id="sys-13"></a>
### SYS-13 — Give Appliance policies a findable home and plain feedback
*Medium · Unexplained screen · Effort S*

> **Status:** Done: confirm on flip, plain notice, "Last changed by", reachable for `policies.manage`-only holders via "Models & Policies". **Left:** a separate Policies nav item is pinned absent by `ux6-design-baseline.test.tsx`.

- **Screen:** Appliance policies card, embedded at the bottom of Models (ModelsScreen.tsx:332, 355-417)
- **Type:** Unexplained screen
- **Priority:** Medium
- **Today:** The only policy toggle, "Exclude expired documents from retrieval", sits below the model catalog. The dock shows the Models icon only to `models.manage` holders (navConfig.ts:80), so someone granted only `policies.manage` has no way to navigate there. They would have to type `/admin/models`, then see a red "no permission to manage the model catalog" error above it. The flip is unconfirmed (UX2 F24, still unfixed at :369-385). Success reads `retrieval.exclude_expired → ON. Audited.`, the raw key. `updated_at` is fetched but not shown.
- **Why it's needed:** This toggle changes what every user's answers can draw on. A records manager told "turn on expired-document exclusion" will not think to look under Models. Without a timestamp, nobody can answer "since when have answers been ignoring expired documents?"
- **Evidence:** backend/kuloko_api/routers/policies.py:39-56 (returns updated_at, updated_by). The stale comment in AppSidebar.tsx:40-42 says policies has "no screen".
- **Suggested fix:** Move the card to its own Admin item ("Policies"), gated on `policies.manage`, or at least add a dock item that anchors to it. Confirm with the policy's title and effect. Use the title, not the key, in the notice. Show "Last changed by X on <date>".
- **Effort:** S

<a id="sys-15"></a>
### SYS-15 — Explain "Refused attempts" and say when the number matters
*Medium · Unexplained screen · Effort S*

> **Status:** Done: says when the number matters, links to the filtered audit log. **Left:** the optional top-3 actors.

- **Screen:** Appliance, Refused attempts tile (ApplianceDashboard.tsx:241-255)
- **Type:** Unexplained screen
- **Priority:** Medium
- **Today:** A single number turns amber whenever it is above 0, with the hint "every denial is audited". There is no breakdown by user, action or day.
- **Why it's needed:** An admin seeing "denied 23" can't tell a member clicking a stale bookmark from someone probing for classified material. Those need opposite responses: ignore versus escalate to professional standards.
- **Evidence:** dashboard.py:84-94 (bare count of `action='authz.denied'`).
- **Suggested fix:** Link to the audit log filtered on `authz.denied` (see the tile-link item). Add a hint like "Occasional denials are normal; many from one account in a short time are worth reviewing." Optionally return the top-3 actors to `audit.view` holders, since they can already see this in Audit.
- **Effort:** S

<a id="sys-16"></a>
### SYS-16 — Put the Appliance dashboard under Admin, and give unentitled users a real empty state
*Medium · Unexplained screen · Effort S*

> **Status:** Done: real empty state for unentitled users. **Left:** moving the Appliance dashboard under Admin is pinned by `os-chrome.test.tsx` / `sidebar-chrome.test.tsx`.

- **Screen:** Dock / Appliance (ui/src/lib/chrome/navConfig.ts:50; ApplianceDashboard.tsx:132-257)
- **Type:** Unexplained screen
- **Priority:** Medium
- **Today:** "Appliance" sits in the **Chat** segment and is shown to every signed-in user (`slugs: []`). An admin who switches to the Admin segment to look for system status will not find it. A user with only `query.run` opens it and sees "Every figure below is queried live." with nothing below it.
- **Why it's needed:** The administrator is the person who needs the status page and they look under Admin. A front-line user who opens it sees an empty page and assumes the box is broken.
- **Evidence:** navConfig.ts:50; ApplianceDashboard.tsx:120, 135-256.
- **Suggested fix:** Move it to the Admin segment, or also list it there. When no tile renders, show "Nothing to report for your account." That wording says nothing about what exists beyond the viewer's access.
- **Effort:** S

<a id="sys-18"></a>
### SYS-18 — Make segment and app names consistent and match the content
*Medium · Inconsistency · Effort S*

> **Status:** Not started — the Chat/Agents/Admin segment names are asserted by `ux6-design-baseline.test.tsx` and `os-chrome.test.tsx`. The live sidebar already says "Workspace".

- **Screen:** Segment nav and dock (navConfig.ts:27-82; OsSegmentNav.tsx); banner (StandingBanner.tsx:72)
- **Type:** Inconsistency
- **Priority:** Medium
- **Today:** The segment called "Chat" holds Home, Chat, Prompts, Documents and Appliance. The dock says "Groups", the admin-floor banner links "Groups & Permissions", and the IA doc says Workspace/Operations/System. Other pairs differ the same way: "Workflows" vs "Workflow Builder", "Audit" vs "Audit Log".
- **Why it's needed:** A records officer told "go to Documents" won't look under "Chat". A banner that says "Groups & Permissions" sends the admin hunting for a dock item that doesn't exist under that name.
- **Evidence:** navConfig.ts:27-31, 33-82; AppSidebar.tsx:52-112 (old names); StandingBanner.tsx:72.
- **Suggested fix:** Rename the segment to "Workspace" (or move Documents/Appliance) and use one label per destination everywhere.
- **Effort:** S

## 6. Finished (record)

Details are in each commit's message and in the original list (`c372322`).

| ID | Item | Commit(s) |
|---|---|---|
| BUG-01 | Windows client download could overwrite the original document | cae82d8 |
| USR-01 | Stop an admin locking themselves out with "Reset password" on their own row | 8acf788 |
| USR-03 | Add an Edit action for display name and email, and show the email | 8acf788, 8395425 |
| USR-05 | Reject a "new" password that is the same as the temporary one | 5a9047d, bea696d |
| USR-06 | Add search, a deactivated filter and a user count to the Users list | 8ec1f79 |
| USR-07 | Explain what Deactivate and Reactivate do, and check before reactivating | 8ec1f79 |
| USR-08 | Show must-change-password and never-signed-in state as words, not a key emoji | 8ec1f79 |
| USR-09 | Let the admin manage a user's groups from the user's row | 8ec1f79 |
| USR-11 | Show users their own clearance, and explain the permissions count | bea696d |
| USR-12 | Use the same administrator definition in the role label as the admin floor | bea696d |
| USR-13 | Replace the slug in the last-administrator refusal with plain words | 5a9047d |
| USR-14 | Lost authenticator and forgotten password: tell the user what to do | bea696d |
| USR-15 | Explain what Reset TOTP does to the account | 8ec1f79 |
| USR-16 | TOTP enrolment: explain the steps and make the secret usable | bea696d |
| USR-18 | Hide Deactivate on the admin's own row | 8acf788 |
| USR-19 | Explain username rules before the server rejects them | 8ec1f79 |
| USR-20 | Show who is signed in, and allow sign-out without deactivating (wireframe "Session" column) | 5a9047d, 8ec1f79 |
| USR-21 | Fix the theme hint that points at a dashboard that doesn't exist | bea696d |
| GRP-01 | Show which group is selected, and label all three columns | 8acf788 |
| GRP-02 | Make it clear that a new user can do nothing until they are put in a group | 8acf788 |
| GRP-03 | Rename "Clearance ceiling" and fix "No ceiling" wording, which reads the opposite way round | 8acf788 |
| GRP-04 | Confirm before adding someone to a group that grants admin rights or higher clearance | 8acf788 |
| GRP-05 | Let admins rename a group and edit its description | 947dfdc |
| GRP-06 | Show who is actually in the group, separately from the add/remove picker | 603e10b |
| GRP-08 | Name the administrators behind "N accounts can administer this appliance" | 603e10b |
| GRP-09 | Translate the "second administrator" refusal into what to do on this screen | 603e10b |
| GRP-10 | Show deactivated members (counted but invisible), and correct the All Users wording | e8bd409, 603e10b |
| GRP-11 | Explain the permission rows in plain language and drop "Permission Slugs" | 603e10b |
| GRP-14 | Say exactly what was saved when one part of a save fails | 603e10b |
| GRP-15 | Preview who a save will affect before it happens | 603e10b |
| GRP-16 | Make the All Users count match "every account belongs here" | 603e10b |
| GRP-17 | Fix the permission descriptions that promise things the product doesn't have | e8bd409 |
| GRP-19 | Clear stale messages when switching groups | 603e10b |
| GRP-20 | Keep "Create group" from discarding unsaved edits | 603e10b |
| GRP-21 | Refresh the admin count after a save | 603e10b |
| GRP-22 | Say on screen why agent checkboxes are disabled on system groups | 603e10b |
| GRP-23 | Add Select all / Clear all to the permission list | WP-UX8 (verified, test added 603e10b) |
| GRP-24 | Allow renaming classification labels, or stop saying they can be renamed | ce05833, 603e10b |
| CMP-01 | Let the screen retire a compartment whose only tags belong to purged documents | 947dfdc |
| CMP-02 | Stop requiring a second permission to open Contents | 947dfdc |
| CMP-03 | Show who a grant actually reaches before and after granting | 0800c5b |
| CMP-04 | Remove "All Users" from the Grant picker | 0800c5b |
| CMP-05 | Label the two columns and the create form | 0800c5b |
| CMP-06 | Warn that the key is permanent and show its rules before submit | 0800c5b |
| CMP-08 | Let a manager move individual documents, not only everything at once | 0800c5b |
| CMP-09 | Keep retired compartments out of the way, and add search | 0800c5b |
| CMP-10 | Make the revoke warning accurate when users have coverage through more than one group | 0800c5b |
| AUD-01 | Add a date/time range filter | d00f679 |
| AUD-02 | Add a "who" filter (actor), and make actor names clickable | d00f679 |
| AUD-03 | Export the filtered audit trail (CSV) | a9ac93e |
| AUD-04 | Explain what each event means, and offer a category picker instead of free-text prefixes | a9ac93e |
| AUD-06 | Label times with a time zone and fix the clock skew | d00f679 (display; skew not reproduced) |
| AUD-07 | Say who tried to sign in when the account doesn't exist | a9ac93e |
| AUD-09 | Show the user agent and explain the OK column | a9ac93e |
| DOC-03 | Show why ingestion failed, and offer Retry / Re-index | 85b9fc4, ad14684 |
| DOC-07 | Make `source.upload.delete` and `source.upload.reindex` either do something or say they don't | e4b9a59 |
| DOC-08 | Give each document a detail view instead of 13 columns of single buttons | 076f68b, ad14684 |
| DOC-09 | Show who placed a legal hold, its history, and ask for a release reason | 85b9fc4, ad14684 |
| DOC-11 | Explain that "Mark reviewed now" stays Amber unless a review interval is set | ad14684 |
| DOC-12 | Show department, tags, expiry and source system in the register, and filter by them | 85b9fc4, ad14684 |
| DOC-13 | Explain what each status and freshness colour means | ad14684 |
| DOC-14 | Fix the misleading "Pages" column and rename "Vectors" | ad14684 |
| DOC-15 | Let users see past the first 300 documents, and sort columns | 85b9fc4, ad14684 |
| DOC-16 | Stop upload governance and the "I affirm" box carrying over to later uploads | ad14684 |
| DOC-18 | Fix "Save refused: [object Object]" on validation errors | ad14684 |
| DOC-19 | Distinguish "couldn't load" from "no documents" and give first-run guidance | ad14684 |
| DOC-21 | Warn that a past expiry date can remove the document from answers | ad14684 |
| DOC-22 | Allow recording a review that happened on an earlier date | 85b9fc4, ad14684 |
| DOC-23 | Make the pipeline events table readable | ad14684 |
| DOC-24 | Upload-only users get rows stuck on "processing" forever | ad14684 |
| DOC-25 | The owner filter only lists owners in the current result | ad14684 |
| DOC-26 | Show who uploaded each document and when | 85b9fc4, ad14684 |
| DOC-29 | Show the user's own clearance on the page | ad14684 |
| DOC-30 | Don't re-scan every Qdrant collection on each keystroke | ad14684 |
| DOC-31 | Show whether a document was processed by Kuloko Prep or by the appliance | 85b9fc4, ad14684 |
| CHT-01 | Start a new conversation when a question comes from the Home page, instead of adding it to the last chat | 37492ed |
| CHT-02 | Let a user with "Submit queries" ask a question even without "View conversation history" | ad7503f |
| CHT-03 | Make the Top K box match what the server accepts (values above 200 fail with raw JSON) | ad7503f |
| CHT-04 | Show which documents were used for an answer, and say so plainly when none were | 14224b0 |
| CHT-05 | Collapse the three date filters into one honest "Added to Kuloko" range | 14224b0 |
| CHT-09 | Show the passage and page each source contributed, not just the filename | 0744633, 54ef93e, 0bfb5b1 |
| CHT-10 | Remember the filters, Top K and model used with each answer, and show them | 0bfb5b1 |
| CHT-11 | Explain Top K in plain language, and stop it silently becoming the user's permanent default | 0bfb5b1 |
| CHT-13 | Add search to the conversation history, and show when it was cut off | 0744633, 54ef93e |
| CHT-14 | Stop loading every message of every conversation just to list titles | 0744633, 54ef93e, 0bfb5b1 |
| CHT-15 | Add a Stop button for an answer in progress | 0bfb5b1 |
| CHT-16 | Render the Markdown the model is told to produce | a40aee4 |
| CHT-17 | Save regenerated dashboards | 0bfb5b1 |
| CHT-21 | Show timestamps and the model on answers too | 0bfb5b1 |
| CHT-22 | Don't move a chat to the top of the list just because it was renamed | 0744633, 0bfb5b1 |
| PRM-01 | Let admins edit an agent after it is created | e29407c |
| PRM-02 | Let a user cancel an agent run that is in progress | e29407c |
| PRM-03 | Stop prompt import from silently overwriting and re-classifying existing prompts | ad7503f |
| PRM-04 | Explain scope (Personal / Organisation / System) where it is chosen, and say that it cannot be changed later | 14224b0 |
| PRM-05 | Show who will see a prompt, and warn before changing a shared prompt | 4eba888, 3758f26 |
| PRM-06 | Make prompt deletion recoverable (soft-delete), or at least say who loses it | 4eba888 |
| PRM-07 | Add a "Use" button to Library cards | 4eba888, 3758f26 |
| PRM-08 | Builder: don't show Save on prompts you cannot edit, and don't show the test panel without prompt.test | 3758f26 |
| PRM-09 | Builder: save a new version only when the template changes | 3758f26 |
| PRM-10 | Make version history readable before loading it | 3758f26 |
| PRM-11 | Show a run's details (time, failure reason, plan) from "My runs", and resume progress on return | e29407c |
| PRM-12 | Explain what an agent is, what "ceiling" means, and what clearance a run actually uses | e29407c |
| PRM-14 | Let agent authors choose (and see) the agent's model | e29407c |
| PRM-15 | Confirm and explain agent Disable | e29407c |
| PRM-16 | Replace the "6q/8r" limits notation and explain the run limits | e29407c |
| PRM-17 | Colour the brief's classification chip by the brief's own level | e29407c |
| PRM-18 | Make "Read" scroll to the brief, and always show "My runs" | e29407c |
| PRM-19 | Library: categories must include imported ones; counts on the filter buttons | 4eba888 |
| PRM-20 | Picker: say "Replace" when applying, and stop "unlock" from bypassing required fields | 3758f26 |
| PRM-21 | Picker: label scopes the same way as the Library, add a scope filter, and link to the Library | 3758f26 |
| PRM-22 | Builder: insert "System prompt" at the top, and explain the budget counter | 3758f26 |
| PRM-23 | Builder: label the unlabelled fields (overlaps UX2 F5) | 3758f26 |
| PRM-24 | Library Preview: show variables, description, version and audience, with Use/Edit | 4eba888 |
| WFL-02 | Put a classification marking on the dashboard page and on its printout | 897dcf2 |
| WFL-03 | Show where a dashboard's numbers came from, and that the AI produced them | 897dcf2 |
| WFL-04 | Stop the workflow save failing with "classification not available" when a step's classification is above the workflow's | 14224b0 |
| WFL-06 | Explain what a workflow is for and what each step type does | 7387e14 |
| WFL-07 | Replace developer jargon in the node configuration panel and label the header controls | 7387e14 |
| WFL-10 | Give the Condition step somewhere to say what it tests | 7387e14 |
| WFL-11 | Make workflow delete recoverable and keep previous versions | 9980e12, 7387e14 |
| WFL-12 | Fix "Dashboard not found", which says the dashboard can't be recovered when it can, and add a way back to its chat | 897dcf2 |
| WFL-13 | Stop KPI trends treating "up" as good and "down" as bad | 897dcf2 |
| WFL-14 | Add legends to pie, doughnut and multi-series charts | 897dcf2 |
| WFL-16 | Add "Duplicate" to the workflow library | 7387e14 |
| WFL-17 | Warn about incomplete or nonsensical workflow shapes before saving | 7387e14 |
| WFL-18 | Add a description or purpose field to workflows | 9980e12, 7387e14 |
| WFL-20 | Clear "Saved. Audited." once the workflow changes again | 7387e14 |
| WFL-23 | Stop charts and tables dropping data without saying so | 897dcf2 |
| WFL-24 | Fix the contradictory "not found" / "malformed" dashboard state | 897dcf2 |
| SYS-01 | Make every model field editable after creation | d00f679 |
| SYS-02 | Separate the reranker row from chat models and explain what its checkbox does | ad7503f |
| SYS-03 | Warn before disabling, restricting or removing a model that agents depend on | 7eee877 |
| SYS-04 | Add service health badges to the Appliance dashboard | d6cf180 |
| SYS-05 | Make each dashboard tile lead to the place where you fix it | d6cf180 |
| SYS-06 | Replace "Remove" with retire/disable; don't hard-delete catalog rows | 7eee877 |
| SYS-07 | Prevent the default model from being disabled (or ask for a new default) | 7eee877 |
| SYS-08 | Make "Purpose" a fixed choice and keep non-chat models out of the chat picker | 7eee877 |
| SYS-09 | Keep the Add form's contents when the server refuses it, and show readable errors | d00f679, 7eee877 |
| SYS-10 | Explain the model catalog in plain language | 7eee877 |
| SYS-11 | Make group-visibility edits deliberate, and warn that the first tick hides the model from everyone else | 7eee877 |
| SYS-12 | Let the admin pick from models actually installed, or at least check the tag exists | 7eee877 |
| SYS-17 | Label the dock icons for keyboard and touch users too | 9c737c3 |
| SYS-19 | Make the one-administrator banner say how to fix it, without slug jargon | 9c737c3 |
| SYS-20 | Give Home something to do for users who can't chat | 9c737c3 |
| SYS-22 | Show who last changed each model and when; give the catalog an empty state | 7eee877 |
| SYS-23 | Warn when a model is enabled with no measured VRAM | 7eee877 |
| SYS-24 | Add an "as of" time and a Refresh to the dashboard | d6cf180 |
| SYS-25 | Show "no queries in the last 7 days" instead of silently dropping the tile | d6cf180 |
| SYS-26 | Use readable status names in the Agents tile | d6cf180 |
| SYS-27 | Explain the Freshness terms | d6cf180 |
| SYS-28 | Base the dashboard's 7-day windows on a reliable clock | d6cf180 (already correct; comment added) |
| SYS-29 | Make About useful for a support call | 9c737c3 |
| SYS-30 | Stop `/api/health` claiming a probe it doesn't do | 9c737c3 |
