# WP-AC6 — verifying on Mike Rosen's appliance

Brief: `WP-AC6_CaseLifecycle_Kickoff.md`. Assumptions: `WP-AC6_CaseLifecycle_Assumptions_Confirmed.md`.
Checkpoint: `docs/checkpoint_wp_ac5a.sh` (lines 13–17 are AC6's).

**Mike: emergency access (Q-6) is yours to sign off.** It is built as recommended: a custodian adds a
person through the ordinary audited path, with a reason every member sees and a notice to every
member. There is no bypass. Brief §7 says exactly what it adds and how to take it out if you say no.

## 0. One sitting for AC3a through AC6

Tery waived the per-WP wait, so all of AC3a, AC3b, AC4a, AC4b, AC5a, AC5b and AC6 can be verified
in one sitting.
- **Deploy once**, at the head of `temilson/access-control`.
- The deploy shows **migration 0035** and `/api/version` reports **API level 8**. Where an earlier
  run sheet says a lower migration or level, the higher one is expected.
- **Rebuild the desktop app once**, from the head. It requires level 8.
- Then work through the run sheets in order: AC3a, AC3b, AC4a, AC4b, AC5a, AC5b, then this one.
- **Run `checkpoint_wp_ac5a.sh` once, at the end.** It covers AC5a, AC5b and AC6 (lines 1–17).

## 1. Deploy checks

```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT version_num FROM alembic_version"   # 0035
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT count(*) FROM cases WHERE review_due IS NULL"   # 0
curl -sk https://query.rag.local/api/version   # "api_level": 8
```

## 2. Click test (about 20 minutes)

Continue from the AC5b click test: the case "AC5b click test", owned by **ac1-inside**, the
custodian **ac5-custodian**, and **ac1-outside**. If AC5b's row 9 removed ac1-outside, ac1-inside
adds them back first (case page → Add member).

| # | Who | Does | Expected |
|---|---|---|---|
| 1 | ac1-inside | Case page → **Lifecycle and review**: Deputy = ac1-outside → **Save deputy** | "Deputy saved…". People shows Deputy: ac1-outside |
| 2 | ac1-inside | **Close case**, confirm. Then on the upload screen open **Restrict to:** | The page shows closed. The case is no longer listed under Restrict to. The documents still open |
| 3 | ac1-inside | **Reopen case** | Open again. It is listed under Restrict to again |
| 4 | ac5-custodian | Admin → Restricted cases → **Manage** on the case → Emergency access: Person = **admin**, Reason "Owner and deputy unavailable, court Monday" → **Add for emergency access**, confirm | "admin was added for emergency access. Members were told." |
| 5 | ac1-inside and ac1-outside | The bell | "Emergency access: admin was added to AC5b click test (RC-…)", with "By custodian ac5-custodian. Reason: Owner and deputy unavailable, court Monday" |
| 6 | admin | My cases, then the case | admin now sees the case and its documents. That is an ordinary membership, which is what emergency access is |
| 7 | ac1-inside | Case page | An amber line names admin, the custodian and the reason, with **Confirm admin**. Instead of confirming, **Remove** admin (People), confirm |
| 8 | admin | My cases | Empty again. The case code in the address bar says "case not found" |
| 9 | ac1-inside | **Review members**, untick ac1-outside, **Save review**, confirm | "1 member was removed". The review date moves about 90 days ahead. ac1-outside is told and loses the case |
| 10 | ac5-custodian | Manage → **Archive**, confirm | State archived. ac1-inside: My cases no longer lists it; the code says "case not found" |
| 11 | ac5-custodian | **Retire** | Refused: "Retire is possible only once the case holds no documents." |
| 12 | ac5-custodian | **Reactivate…** | It names exactly who regains access: ac1-inside. **Reactivate**: the state shows closed, and ac1-inside sees the case again (closed). ac1-inside reopens it |
| 13 | ac1-inside | Add ac1-outside back, then set them as deputy (rows 1 and 9 undone) | Done |
| 14 | admin | Users → **ac1-inside** → **Reset two-factor** if it is on, otherwise **Reset password** (then give ac1-inside the temporary password) | ac1-outside's bell: "ac1-inside of AC5b click test had their sign-in reset" |
| 15 | admin | Users → deactivate **ac1-inside** | The usual confirmation, nothing about cases. ac1-outside's bell: "ac1-outside now owns AC5b click test". ac5-custodian's bell names the code only. **Reactivate ac1-inside afterwards** (Users → Show deactivated → **Reactivate**) |

Any line that doesn't match: note the number, the account, and a screenshot.

## 3. One command

```bash
cd ~/kuloko
bash docs/checkpoint_wp_ac5a.sh
```

It now runs lines 1–17 and ends with `WP-AC5/AC6 checkpoint PASSED (lines 1-17)`. Line 17 deactivates
its own test owner on purpose, to test owner continuity. Its fixture is removed at the end, as
before.

## 4. Report back to Tery

The §1 checks, any click-test line that didn't match, the checkpoint's last lines, and **Mike's
answer on Q-6**.
