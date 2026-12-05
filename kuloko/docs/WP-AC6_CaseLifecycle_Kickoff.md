# WP-AC6 — Case lifecycle and the custodian (kickoff brief)

**Status: LOCKED — Tery, 2026-11-05 ("get AC5b + AC6 done").** Built as recommended. **Q-6 is
still Mike's.** The emergency add below follows the Q-6 recommendation: the ordinary audited path,
plus a stored reason and notices. Mike must be told before a customer box carries it (§6).

Design: `WP-AC0_AccessControl_Design.md` §5 (e) and (f), §6 (lifecycle table, review), §7.2–§7.4.
Builds on AC5a (engine), AC5b (screens). Assumptions: `WP-AC6_CaseLifecycle_Assumptions_Confirmed.md`.

## 1. In plain words

A restricted case now has a life: **open → closed → archived → retired**, with reopen and
reactivate going back.
- **Close** stops new documents and members; the members still read.
- **Archive** makes the case dark to everyone.
- **Reactivate** brings it back. It first shows exactly who regains access.
- **Retire** is final, and only works for an archived case that holds no documents.

The owner reviews the members every so often; nothing expires by itself. When the owner's account is
deactivated, the deputy takes over automatically. With no deputy, the custodians are told. When
every member is unavailable, a custodian adds someone, possibly themselves, with a reason that every
member sees. When an administrator resets a member's password or second factor, the case owner hears
about it.

## 2. Scope

| Who | Action | Audited as | Notices |
|---|---|---|---|
| Owner, deputy | Close; reopen | `case.closed`, `case.reopened` | members |
| Owner, deputy | Recertify: confirm each member, the rest are removed; resets the review date | `case.recertified {confirmed, removed}` | each removed member |
| Owner | Set or clear the deputy (an active member) | `case.deputy.set` | the appointee |
| Owner, deputy | Confirm an emergency member (clears the flag) | `case.member.confirmed` | — |
| Custodian | Archive (open/closed → archived) | `case.archived` | owner, deputy |
| Custodian | Reactivate (archived → closed), after a preview naming who regains access | `case.reactivated` | owner, deputy |
| Custodian | Retire (archived, no documents → retired) | `case.retired` | owner, deputy |
| Custodian | Appoint the owner from the active members | `case.owner.appointed` | the appointee; members |
| Custodian | Emergency add, reason required (open or closed case) | `case.member.added {emergency, reason}` | **owner, deputy, every member** |
| System | Owner deactivated: deputy promoted; with no deputy, custodians told | `case.owner.promoted` | new owner, members; custodians (handle) |
| System | A member's password or second factor reset | `case.member.credential_reset` (case-scoped) | owner, deputy; custodians (handle) |

**Review** (NIST AC-2): `cases.review_due` = creation + the type's review period, or **90 days**.
Recertify resets it to today + the period. **Nothing auto-revokes.** Overdue cases are flagged on the
custodian screen and on My cases, computed when read. Closed cases keep their review cycle.

## 3. Build

1. Migration `0033_case_lifecycle`: `cases.review_due` (backfilled), app role UPDATE on it.
2. `routers/cases.py`: the owner/deputy and custodian endpoints above; `GET /api/custodian/cases/{handle}`
   (handles, member ids for the pickers, never names of the case or its documents); review fields on
   My cases, the case page and the custodian list; hooks `on_user_deactivated` and
   `on_credentials_reset`, called from `routers/users.py`. The case tables stay inside the AC5a grep
   pin: `users.py` calls the hooks and never names a table.
3. Screens: the case page's lifecycle section (close, reopen, review, deputy, confirm); the custodian
   screen's per-case actions (archive, reactivate with preview, retire, appoint owner, emergency add);
   notices for every new kind.
4. Checkpoint: `checkpoint_wp_ac5a.sh` lines 13–17.

## 4. Out of scope (deferred, recorded)

- `cases.emergency_two_person` policy (Q-21, default off). The policy store holds booleans only and
  nothing reads this one yet; with the default off, behaviour is the same.
- An appliance-wide `cases.review_interval_days` policy. The policy store is boolean-only; the type's
  period or 90 days is used.
- Review-due notices pushed on a schedule. There is no scheduler on the appliance. The flags are
  computed when a screen is read.
- Case-wide legal holds, copy-out (§5 d), editing subjects after creation, the loud alert when
  `cases.custodian` is granted, and the history re-check (G-11).

## 5. Acceptance

Positive control before every negative:
- Close stops uploads and new members while members still read. Reopen restores both.
- Archive makes the case's documents invisible to the members. Reactivate's preview names exactly the
  active members, and afterwards they read again.
- Retire is refused while the case holds a document.
- Recertify removes the unconfirmed members, who lose sight at once, and moves the review date.
- An emergency add without a reason is refused. With one, the person reads, the flag shows, and every
  member gets a notice carrying the reason. Confirming clears the flag.
- Deactivating the owner promotes the deputy, and the deactivating administrator's response is
  unchanged.
- A credential reset notifies the owner, and leaves a case-scoped audit row a non-member never sees.
- None of these routes tell a non-member the case exists.

## 6. Commit

`WP-AC6: case lifecycle and custodian`

## 7. Q-6 — what Mike must hear

The emergency path adds **no bypass**: a custodian becomes an ordinary member through the normal
audited path, exactly the compartment procedure's mechanism ("a `compartments.manage` holder grants
membership through the normal audited path"), applied to cases. It adds two things the procedure did
not have:
- a **stored reason**, visible to members;
- **notices** to the owner, deputy and members.

Both add audit, not reach. If Mike says no, removing them is a one-line change each: drop the reason
requirement and the notice call.
