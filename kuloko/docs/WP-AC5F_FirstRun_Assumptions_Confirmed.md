# WP-AC5F — assumptions confirmed (2026-11-05, against `d0a416f`, draft stage)

Each assumption was checked against the code before drafting. Re-check them when the brief is locked
and building starts.

| # | Assumption | Check | Holds? |
|---|---|---|---|
| A-1 | A key/value store exists for a single profile record | `appliance_policies (key text PK, value jsonb, updated_at, updated_by)`, migration 0014; the app role has SELECT and UPDATE. INSERT is needed for a new key, so 0034 inserts the row itself | **Yes** |
| A-2 | The policies API cannot carry the profile as is | `routers/policies.py`: `KNOWN_POLICIES` is `bool`-typed and `PolicyBody.value: bool` | **True:** the profile gets its own endpoint (§3.1) |
| A-3 | The first administrator's path is fixed and has a hook point | `kuloko_api/bootstrap.py` (`--username`, refused if an admin exists); forced password change via `must_change_password` (`routers/auth.py`); TOTP enrolment at first login. The wizard follows that, gated on `first_run = pending` | **Yes** |
| A-4 | Every starter-set item has an existing audited write path | Labels: `POST /api/compartments` and grants. Roles: `/api/groups` (permissions, levels, members). Level names and hiding: `PATCH /api/classifications/{code}`, `PUT /api/classifications/{code}/hidden`. Case types: `POST /api/case-types`, `PUT .../roles` | **Yes** |
| A-5 | Level names are already data, not code | `classifications.display_label`, renamed by `PATCH /api/classifications/{code}`; hidden by AC3b (`classifications.hidden`) | **Yes** |
| A-6 | The case vocabulary is hard-coded in the UI today | "My cases", "New restricted case", "Restricted cases" and "custodian" appear literally in `components/cases/*`, `upload/RestrictToPicker.tsx`, `chrome/SidebarChrome.tsx`, `layout/AppSidebar.tsx`, `lib/chrome/navConfig.ts`, and `casesClient.noticeText` | **True:** AC5F-2 moves them behind `useTerms()` |
| A-7 | The server's case refusal sentences are pinned | `routers/cases.py` `CASE_NOT_FOUND`, `NEED_CUSTODIAN`, `SUBJECT_REFUSAL`, `MOVE_REFUSAL`; `checkpoint_wp_ac5a.sh` compares them byte-for-byte | **True:** decision 3 keeps them fixed |
| A-8 | Hiding case screens when the switch is off changes no access decision | Enforcement is the coverage predicate (`access.py`): a document in no case carries no case token. Screens are separate from enforcement | **Yes** (to be proven by checkpoint: positive control with the switch on) |
| A-9 | The case handle format is fixed as `RC-` | `case_rules.HANDLE_RE` and `new_handle()`; the checkpoint uses `RC-ZZZZZ` as a missing handle | **True:** decision 4 recommends keeping it |
| A-10 | An appliance with data can be told apart from a fresh one | `SELECT count(*) FROM users` greater than 1, or any row in `document_classifications` | **Yes** (0034 uses it to write `first_run = skipped`) |
