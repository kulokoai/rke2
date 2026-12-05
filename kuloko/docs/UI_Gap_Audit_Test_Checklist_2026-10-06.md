# UI Gap Audit — Test Checklist

Hand-check sheet for the work on `temilson/ui-refresh-as-per-mikeR` (2026-10-06). Remaining work is in `docs/Kuloko_UI_Gap_Audit_2026-10-04.md`.

**Accounts:** Admin (groups.manage) · **Cassie** (inside/member, should SEE) · **Alba** (outside/non-member, should see NOTHING she isn't entitled to) · a fresh test user.
**Rule:** every "refused/hidden" check needs its positive control passing first. Audit checks use an `id` watermark, never a time window.

## 0. Bring it up (nothing below means anything until this passes)

- [ ] Rebuild `kuloko-api` and the UI. Run `alembic upgrade head`; it must reach **0023**.
- [ ] `docker exec kuloko-db psql -U kuloko_admin -d kuloko -Atc "select version_num from alembic_version"` → `0023`.
- [ ] Run the full regression from CLAUDE.md §4 and compare it with the handoff §9a:
  - smoke, acceptance (Part 1 plus the parts 2–19 tally), and the eval gate (`GATE: GREEN`);
  - `tsc`;
  - vitest: only `query-workspace` may fail.
- [ ] Expected count changes in the acceptance suite:
  - Part 12 gains one check (prompt delete archives).
  - Part 6's model "delete" now retires, so `zz-smoke-model-*` rows remain as retired rows.
- [ ] Run `docs/checkpoint_wp_w1.sh`; it gained workflow soft-delete, restore and version checks.

## 1. Users & Profile

- [ ] **Edit:** your own row shows **Change password** (goes to /profile); there's no Reset password or Deactivate on it. Another admin's row has both.
- [ ] **Edit details:** Edit opens a full-width row. Change only the display name → only that is saved. Clear the email → it shows blank afterwards.
- [ ] **Create:** create a user. The notice says the account has no permissions until it's in a group. A bad username is flagged before submit.
- [ ] **Unlock:**
  - Enter 5 wrong passwords for the test user.
  - The row shows "Sign-in locked · N min left" with **Unlock**.
  - Unlock → they can sign in, and a `user.unlocked` audit row is written.
  - Reset password on a locked user also lets them in.
- [ ] **Password reuse:** in Profile, change your password to the same value → refused with a clear message.
- [ ] **Show deactivated:** the toggle is off by default. A search finds deactivated users anyway.
- [ ] **Deactivate:** the confirm text says what is kept.
- [ ] **Reactivate:** shows the groups and clearance that come back, with an optional "Also reset their password".
- [ ] **Status words:** the status column shows "Awaiting first sign-in" or "Password reset pending" (no 🔑), and "Created {date}".
- [ ] **Groups… on a user row:**
  - Add to a plain group → saved, no question.
  - Add to Administrators or a clearance group → confirm first.
  - Remove yourself from an admin group → you must type your username.
  - **Check after:** that group's agent members are unchanged.
- [ ] **View activity:** goes to the audit log filtered to that person.
- [ ] **Sign out everywhere** (under More): the target's session dies; not offered on your own row.
- [ ] **Two-factor:**
  - The column reads "Two-factor On/Off".
  - The confirm on "Reset two-factor" says what happens.
  - Profile enrolment shows numbered steps, the key in blocks, and Copy key.
  - The header shows "N of M accounts use two-factor".
- [ ] **Profile:** shows your clearance and role, not a permissions count. The account menu role label matches it.
- [ ] **Login:** the lock message doesn't reveal whether the account or the IP is locked. Five bad TOTP codes → "Too many incorrect codes. Start again."

## 2. Groups & Permissions

- [ ] **Labels:**
  - The group description shows under the name.
  - The columns read "What members of this group can do" and "Who is in this group".
  - Each permission row leads with plain words; the slug sits small underneath.
- [ ] **Clearance:** the label reads **Clearance granted to members**. The empty option reads "None — this group grants no clearance", with the max-across-groups explainer.
- [ ] **Rename:**
  - Rename a non-system group and change its description → saved.
  - Rename it to an existing name → refused.
  - System groups show no Rename.
- [ ] **Adding members:**
  - Adding to Administrators or a clearance group asks first; declining saves nothing.
  - **Positive control:** adding to a plain group asks nothing.
- [ ] **Members panel:**
  - The member list is separate from "Add members".
  - Pending changes stay marked until Save.
  - Deactivated members appear greyed and can be removed, but aren't offered for adding.
- [ ] **Before Save:** a preview shows what changes and for whom. A partly failed save names what did save.
- [ ] **Admins:** "Who?" names each administrator; the count updates after a save.
- [ ] **All Users:** says it grants nothing; the count matches the number of accounts.
- [ ] **Rename clearance levels:**
  - Relabel a level → the new label appears on user chips straight away, with a `classification.relabeled` audit row.
  - A duplicate label is refused.
- [ ] **Not-yet-available permission:** `source.upload.delete` shows "(not yet available — grants nothing today)".
- [ ] **Regression:**
  - Editing only users never removes the group's agents (WP-A1).
  - Switching groups with unsaved edits asks first.
  - Create group with unsaved edits asks first.

## 3. Compartments

- [ ] **Contents as a manage-only user:** with **only** `compartments.manage` (no `documents.compartment`), Contents opens, and Retag/Retire work.
- [ ] **Purged-only compartment:** purge the last document in a compartment.
  - Contents shows it as "(purged — tag will be cleared on retire)".
  - Retire is enabled and succeeds.
  - No retag audit row is written for the purged file.
- [ ] **Live-document guard:** a compartment with a live document keeps Retire disabled.
- [ ] **Grant (two steps):**
  - Preview names who gains coverage → Confirm.
  - All Users isn't offered.
  - Each member group shows "N accounts", expandable.
- [ ] **Revoke:** the confirm says who loses and who keeps coverage (overlap through another group).
- [ ] **Create:** the key is suggested from the label, checked inline, and marked "(cannot be changed later)".
- [ ] **Retag selected:** moves only the ticked documents.
- [ ] **List:** Retired is folded by default, and state counts show.
- [ ] **Created/granted details:** created by/at and each grant's granter and date show.
- [ ] **🔒 Alba:**
  - Reach shows no clearance or permission data.
  - A document above the manager's clearance is never named.
  - The register wording is unchanged: no explainer, no "need-to-know".

## 4. Audit Log

- [ ] **Filters:**
  - From/To narrows correctly. Check a known event's time against the "your time zone" column.
  - Who picker works; clicking an actor name filters too, even as an auditor without users.manage.
  - Clear filters resets everything.
- [ ] **Event type:** pick a category or a single action. Each row has a plain-language sentence. "Other" lets you type a prefix.
- [ ] **Export CSV:**
  - The file matches the screen's filter.
  - One `audit.exported` row is written.
  - A cell starting with `=` is prefixed with `'`.
- [ ] **Sign-in attempts:** a failed sign-in for an unknown name shows *typed "name"*; system events show "System".
- [ ] **Expanded row:** shows IP, user agent and the UTC time. The column reads "Result: Succeeded / Refused or failed". Rows open with Enter.
- [ ] **Dashboard link:** a dashboard tile link (e.g. Refused attempts) opens the audit log pre-filtered.

## 5. Documents & Ingestion

- [ ] **Register:**
  - Sort by column, Load more past the first page.
  - Filters: department, tag, Under legal hold.
  - The search waits until you stop typing.
- [ ] **Labels:** "Added" column, department and expiry. "Searchable chunks" replaces "Vectors". A status legend is available.
- [ ] **Details panel** (click a document name): summary, governance, legal hold history with names, pipeline history, "Text extraction" (Prep vs appliance), "Last uploaded by".
- [ ] **Failed documents:**
  - A failed document shows a plain reason.
  - **Retry ingestion** (needs `source.upload.reindex`) → it ends up processed, with `ingest.upload` and `ingest.reindex` audit rows.
  - Without that permission, no Retry is offered.
- [ ] **Legal hold:** a reason is required to place a hold; releasing asks for one.
- [ ] **Reviews:**
  - "Mark reviewed now" stays disabled until a review interval is set.
  - "Last reviewed on" refuses future dates.
- [ ] **Upload:**
  - The "reviewed" box clears after each drop.
  - Governance applies only to that drop.
  - `documents.govern` holders get an owner picker.
- [ ] **Errors and empty states:**
  - A validation error reads "field: message", never `[object Object]`.
  - "Could not load" is distinct from first-run "no documents".
- [ ] **Clearance:** the intro names your clearance.
- [ ] **🔒 Alba:**
  - Facets (owners, departments, tags) never include documents she can't see.
  - Details on an above-clearance, other-compartment or nonexistent name gives the identical 404.
  - Locked wordings unchanged: "No extractable text", no upload cue, "No compartment change".

## 6. Chat

- [ ] **No history permission:** a user with **Submit queries** but **without** "View conversation history" can ask and follow up.
  - "aren't saved" note shows; no History panel.
  - New chat works.
  - Nothing appears in `conversations` for them.
- [ ] **Passages to search** (was Top K):
  - The maximum is 200; a saved value of 250 loads as 200.
  - It's saved as your default only via "Save as my default".
  - A failed query reads as a sentence, not JSON.
- [ ] **No sources:** a question with no matching documents → "No documents were used for this answer.", and it is still there after a reload.
- [ ] **Advanced filters:** shows one "Added to Kuloko between" range only.
- [ ] **Sources drawer:** shows a passage excerpt and page when known. The answer numbering in "Sources for answer N" is correct.
- [ ] **Non-default settings:** with a filter or a different number of passages, the answer shows "Searched with 1 filter · N passages".
- [ ] **Stop:** cancels an answer; the question stays, marked "Stopped".
- [ ] **Markdown:** tables and lists render; raw HTML is not rendered.
- [ ] **Answer footer:** each answer shows its time and model name.
- [ ] **History:**
  - Filter by title; "Search messages too" finds message text, only in your own chats.
  - Renaming a chat doesn't move it to the top.
  - A list of many chats loads quickly, and opening one fetches its messages.
- [ ] **Dashboard regenerate:** adds a new version and keeps the old one; it survives a reload.

## 7. Prompts & Agents

- [ ] **Import:**
  - Import a pack containing a prompt that already exists → it's skipped by default.
  - With "Replace prompts with the same name" ticked, it's replaced and keeps its classification.
  - A per-item result list appears.
- [ ] **Builder:**
  - "Who can use this prompt" help, and the scope locked after the first save.
  - A prompt you can't edit opens read-only with "Copy as new".
  - Saving without a template change creates no new version.
  - Version history is viewable before loading.
- [ ] **Archive:**
  - Archive (was Delete) a shared prompt; the warning says it's hidden for everyone.
  - It appears under Archived; Restore brings it back.
  - An archived prompt can't be used in chat or tested.
- [ ] **Library:**
  - "Use →" opens chat with that prompt selected.
  - Category list includes imported categories.
  - Scope buttons show counts.
- [ ] **Agents:**
  - Edit an agent; changing to a model you can't use or a ceiling above your clearance is refused.
  - Disable asks first.
  - The model picker lists only models you may use.
- [ ] **Runs:**
  - Cancel a running run → status failed / "cancelled by user", with an `agent.run.cancelled` audit row.
  - Someone else gets a 404 on cancel.
  - My runs shows times, a failure reason and details. A run in progress is picked up again after a page reload.

## 8. Workflows & Dashboards

- [ ] **Step classification:**
  - Set the workflow to Protected A → a step's Protected B option is disabled "(above this workflow's classification)".
  - A step left above it is flagged on the canvas, and Save names it.
- [ ] **Delete/restore:**
  - Delete → "Recently deleted" (owner only) → Restore.
  - Another user can't see or restore it.
- [ ] **Versions:** every save adds a version; the Versions panel lists them.
- [ ] **Builder additions:**
  - Duplicate.
  - Purpose field.
  - A non-blocking checklist beside Save.
  - Arrows can't end on a trigger.
  - Condition step "Decide based on".
  - RAG Query can pick a saved prompt.
- [ ] **Generated dashboard:**
  - Classification banner on screen and on every printed page, never lower than its sources.
  - "AI-generated" note and source list.
  - "Back to conversation" link.
- [ ] **Charts:**
  - Legends on all charts.
  - KPI trend colour is neutral unless the dashboard says good or bad.
  - A multi-series pie becomes a bar chart, with a note.

## 9. Models, Appliance Dashboard & Shell

- [ ] **Models screen:**
  - The reranker shows as "Answer re-ranking: ON/OFF"; turning it off asks first.
  - The API refuses to delete it or make it the default.
- [ ] **Edit model:** every field except the tag. A bad num_ctx → "Check these values", and the form stays open.
- [ ] **Agent guard:** disabling, retiring or narrowing a model used by agents → warning with the count; the server refuses without confirmation.
- [ ] **Default guard:** the default model can't be disabled or retired. "Choose another default first."
- [ ] **Retire:**
  - Remove retires the model; it appears under Retired, with Restore.
  - Re-adding the same name points you to Restore.
- [ ] **Purpose:**
  - Purpose is a fixed choice.
  - An embedding model never appears in the chat picker, even when enabled.
- [ ] **Installed models:** the tag field suggests installed Ollama models; a row whose model isn't installed says "Not installed".
- [ ] **Measured VRAM:** enabling a model with no measured VRAM asks first.
- [ ] **Visibility:** group ticks are applied on Save. Going from everyone to some groups warns first.
- [ ] **Policies:**
  - Flipping a policy confirms; "Last changed by" shows.
  - A `policies.manage`-only user reaches it via "Models & Policies".
- [ ] **Appliance dashboard:**
  - Service health badges as admin; a non-admin never sees them, and `/api/dashboard/health` returns 403.
  - Each tile links to where it's fixed.
  - "as of HH:MM", Refresh, auto-refresh.
  - "No queries in the last 7 days" when that's true.
  - Plain status words.
- [ ] **Home:**
  - A user without chat sees "Your apps".
  - The admin-floor banner gives steps in screen names.
  - About shows the API version.
- [ ] **Dock:** the dock label appears on keyboard focus.

## 10. Security spot-checks (Cassie vs Alba, rendered pixels)

- [ ] **Refusal parity:** every new refusal (Retry, details, reach, cancel run, restore) gives Alba the same body as "doesn't exist".
- [ ] **Answer note:** the "No documents were used" note never says "you can't see" or "N hidden".
- [ ] **Dashboard sign-out:** sign out with a generated dashboard open in the browser tab. Known exposure until WFL-01: its sessionStorage now also holds source names.
- [ ] **Admin floor:** the floor guard still blocks removing or deactivating the last administrator, from Users, Groups and the new user-row Groups editor.
