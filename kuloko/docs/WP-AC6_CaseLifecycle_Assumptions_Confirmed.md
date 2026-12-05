# WP-AC6 — assumptions confirmed (2026-11-05, against `0d9a224`)

Each assumption was checked against the code before building. Where one did not hold, the brief
says what was done instead.

| # | Assumption | Check | Holds? |
|---|---|---|---|
| A-1 | An archived case is already dark to everyone, so archive needs no access-rule change | `access.member_case_tokens` gives tokens only for `open`/`closed` (`_READABLE_STATES`); `case_document_tokens` still tags the documents, so nobody covers them | **Yes** |
| A-2 | A closed case already refuses new documents and members | `gateway._resolve_upload_case` takes `states=("open",)`; `add_member` and `add_case_document` likewise | **Yes** |
| A-3 | The app role can write the lifecycle columns | 0032 grants UPDATE on `name, state, owner_user_id, deputy_user_id`; `review_due` needs a new grant (0033) | **Yes, with 0033** |
| A-4 | There is a numeric policy store for `cases.review_interval_days` | `routers/policies.py` `KNOWN_POLICIES` is `bool`-typed and `PolicyBody.value: bool` | **No.** The type's period or 90 days is used (brief §4) |
| A-5 | User deactivation and credential reset have one code path each to hook | `routers/users.py` `deactivate_user`, `reset_totp`, `reset_password`. Nothing else in the API sets `is_active = false` or clears credentials. `auth.py` is the user's own password change. `reset_admin_password.py` is the operator's break-glass CLI on the box, outside the app (AC0 §7.3, R-1), and is not hooked | **Yes** |
| A-6 | The hooks can live outside `users.py` so the grep pin holds | The pin allows `routers/cases.py`; `users.py` imports two functions and names no case table | **Yes** |
| A-7 | `audit()` takes `actor_user_id=None` for a system action | `audit.py` `actor_user_id: ... | None = None` | **Yes** |
| A-8 | Notices already reach the bell | AC5b `serverNotices.ts` polls `/api/notices` | **Yes** |
| A-9 | "Retire only when empty" can be decided without the custodian reading documents | A count of active `case_documents` rows whose document still has a classification row; the custodian learns only yes/no | **Yes** |
| A-11 | Retiring a case that still holds documents would be harmless | **No.** `case_document_tokens` and `case_hidden_names` skip `retired` cases, so a retired case's documents would lose the case requirement and become visible to everyone at their level and labels. **Retire must refuse while any document of the case still exists**, checked in the same transaction as the state change | **No: enforced** |
| A-10 | Q-6 is answered | Still Mike's. Built as recommended (brief §7) | **Open: Mike** |
