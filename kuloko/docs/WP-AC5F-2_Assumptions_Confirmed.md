# WP-AC5F-2: assumptions confirmed

**Brief:** `WP-AC5F_FirstRun_Kickoff.md` §3.4, §3.5, §4 (AC5F-2), §6, §9. Locked by Tery on 2026-11-05 ("all as recommended"; "A then B").
**Confirmed against the code at `861b1a3`.**

| # | Assumption | Confirmed by | Result |
|---|---|---|---|
| A-1 | The profile already carries the industry, and its values match the brief's six kinds. | `profile.py` `INDUSTRIES = ("police", "education", "shipping", "legal", "hr", "general")`. The wizard writes `industry: pack.id` (`lib/firstRun.ts`). | ✓ Pack ids equal industry ids. |
| A-2 | A new pack is data only: a JSON file is served by the existing endpoint and applied by the existing first run. | `routers/organisation.py` `_packs()` globs `starter_packs/*.json`. `test_every_pack_reference_resolves` iterates every file. | ✓ No code change is needed to add a pack. |
| A-3 | The server's case refusals are module constants and never read the profile, so they stay byte-identical for every customer (decision 3). | `routers/cases.py` `CASE_NOT_FOUND`, `NEED_CUSTODIAN`, `SUBJECT_REFUSAL`; `profile.py` `CASES_OFF`. | ✓ A test pins them. The checkpoint (line 6) compares the wire under police, education and legal. |
| A-4 | The desktop app's case control is the web's `RestrictToPicker`, so one hook covers web and desktop. | `windows-client/app/src/prep/PrepPanel.tsx` imports `@/components/upload/RestrictToPicker` (tsconfig maps `@/*` to `ui/src/*`). | ✓ No desktop-only strings. Prep bootstrap carries no wording. |
| A-5 | Notices are worded on the client, so they can follow the industry without a server change. | `casesClient.noticeText` words every `case.*` notice. The server sends only facts (names, handle, by). | ✓ |
| A-6 | Pack levels map onto the four fixed codes by renaming and hiding (AC3a). | The pack format has `{code, display_label, hidden}`. The base level can't be hidden (test). | ✓ School keeps 2 levels, Shipping and Law 3, HR 2. The rest are hidden with their standard names. |
| A-7 | The "RC-" code prefix stays for every industry (decision 4). | Handle format in `case_rules.new_handle`. | ✓ Unchanged. |

**One wording decision inside the locked scope.** The brief's table gives "restricted" as an adjective per industry. Joined to the case word it would read "confidential confidential file" for a school. The dictionary therefore carries the phrase whole (`rcase`: "restricted case", "confidential file", "restricted claim", "walled matter", "confidential file", "restricted folder"). The vocabulary is the brief's; only the joining changed.

**Police reads as before.** Police terms are today's words. `localiseRefusal` returns the server's sentence unchanged for police, and an unloaded or unknown profile counts as police. A few police sentences were reworded for every industry where the old text named "members" in a way other industries couldn't share (e.g. "Reason (everyone on the case sees it)"); none of them is a locked wording.
