# WP-AC4b — verifying on Mike Rosen's appliance

Same shape as `WP-AC4a_Appliance_RunSheet.md` (Tery's default: a normal deploy, a click test, one
command). Brief: `WP-AC4_Labels_Kickoff.md` §4 steps 10–13. Assumptions:
`WP-AC4_Labels_Assumptions_Confirmed.md`. Checkpoint: `docs/checkpoint_wp_ac4b.sh`.

**Mike may run this in the same sitting as AC3a, AC3b and AC4a.** Tery waived the wait
(2026-11-04: "Do it. Continue"). Run them in order (AC3a, AC3b, AC4a, then this sheet). This sheet
assumes the box is on `temilson/access-control` with AC4a and AC4b.

**What AC4b changes, in one line:** the **Compartments** screen becomes **Labels**, where a label is
created **open** or **need-to-know** and can be switched later. Roles get **label chips** and
**default labels** for upload.

The rules:
- **Open vs need-to-know changes who sees the label's NAME, never who sees a document.** An open
  label's name is shown to anyone who can label documents, and they may file a document under it.
  A need-to-know label's name is shown only to its holders and label managers. A document carrying
  either kind is visible only to people who hold it. Switching a label is audited.
- **Label chips on a role** grant and revoke labels. They use the same grant path as the Labels
  screen, which is still the only one.
- **Default labels:** a role can list labels that are pre-ticked on the upload screen for its members.
  A member is only offered defaults they may assign. A need-to-know default they don't hold is left
  out with no explanation. Someone in several roles with defaults gets **"Upload as…"** to choose one.
- The two permission descriptions now say "labels":
  - **Manage labels** (`compartments.manage`): "Create, rename and deactivate labels (open or
    need-to-know); grant labels to roles (audited)"
  - **Assign document labels** (`documents.compartment`): "Assign or remove a document's labels
    (audited; separate from classification and governance editors)"
- Unchanged and locked: the upload picker's "No compartment change" stays word for word, and the
  word "need-to-know" never appears on the upload screen.

## 1. Before deploying

1. **Tery pushes `temilson/access-control`.** CC never pushes.
2. **Mike checks the box isn't running code this branch lacks:**
   ```bash
   cd ~/kuloko && git fetch origin
   git merge-base --is-ancestor HEAD origin/temilson/access-control && echo OK || echo STOP
   ```
   `STOP` means don't deploy; tell Tery.

## 2. Deploy

Deploy **the way you normally do on this box**, from `temilson/access-control`. Then confirm:
```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT version_num FROM alembic_version"   # 0033
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT to_regclass('public.role_upload_profiles')"   # role_upload_profiles
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT slug, description FROM permissions WHERE slug IN ('compartments.manage','documents.compartment') ORDER BY slug"   # the two "labels" descriptions above
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "from kuloko_api.build_info import API_LEVEL; print(API_LEVEL)"   # 6
curl -sk https://query.rag.local/api/version   # {"version": "...", "api_level": 6}
```
- The migration line in the deploy output shows `0033`.
- **No desktop rebuild.** The API level is still **6**, the same as AC4a. The desktop app built for
  AC4a keeps working.

## 3. Click test (about 20 minutes, browser)

**Where to point the browser:** from the VM, use **`https://query.rag.local:7443`** (the router
forwards 7443 to the appliance). On the appliance itself the address is `https://query.rag.local`
(port 443). Same site, two ways in.

The accounts are the AC2–AC4a click-test accounts:
- **ac1-inside** and **ac1-outside**: Protected B, through the **Detectives** role. Detectives holds
  **Assign document labels** (`documents.compartment`) from AC4a step 0.6. Tick it if not.
- An **admin**.

**Step 0 — a role for ac1-inside only (admin, 2 minutes).** Groups & Permissions → create a role
**AC4b Audit** with only **ac1-inside** as a member. Leave its labels empty for now.

| # | Who | Does | Expected |
|---|---|---|---|
| 1 | Admin | **Labels** screen (the old Compartments screen; the menu and title say "Labels") → create key **`ac4b-finance`**, name **Finance**, kind **Open**. Then key **`ac4b-audit`**, name **Audit**, kind **Need-to-know** | Both appear. Finance has an **Open** chip, Audit a **Need-to-know** chip. Where the kind is chosen, the screen says what each kind means (open: anyone who labels documents sees the name; need-to-know: holders and label managers only) |
| 2 | Admin | Groups & Permissions → **AC4b Audit** → label chips → add **Audit** | The chip appears. On the Labels screen, Audit lists **AC4b Audit** as a holder. ac1-inside now holds Audit; ac1-outside doesn't |
| 3 | Admin | Groups & Permissions → **Detectives** → add the **Finance** chip, then remove it | Adding it: the Labels screen lists Detectives under Finance. Removing it: Detectives is gone from Finance. The audit log shows a grant and a revoke for Finance |
| 4 | ac1-inside | Upload a small text file with **Audit** ticked | It uploads. ac1-inside's register shows it with an **Audit** chip |
| 5 | ac1-outside | Upload screen → label picker. Then the register, and a search for a phrase only in row 4's file | The picker lists **Finance** and **not Audit**, with no message about a missing label. The register doesn't show row 4's file, and the search doesn't cite it |
| 6 | Admin | Labels screen → **Audit** → switch it to **Open** | The chip says **Open** |
| 7 | ac1-outside | Reload the upload screen's picker; reload the register; repeat the search | The picker now lists **Audit**. The register **still** doesn't show row 4's file, and the search **still** doesn't cite it. Only the name became visible |
| 8 | Admin | Labels screen → **Audit** → switch it back to **Need-to-know** | The chip says **Need-to-know**. ac1-outside reloads the picker: **Audit is gone** again |
| 9 | Admin | Groups & Permissions → **Detectives** → **Default labels** → tick **Finance** and **Audit**, save. Then **AC4b Audit** → **Default labels** → tick **Audit** only, save | Both save. The audit log shows two upload-profile changes |
| 10 | ac1-outside | Open the upload screen | **Finance** is pre-ticked. **Audit** is not offered, and nothing says a default was left out. "No compartment change" is still the first picker entry. The word "need-to-know" appears nowhere on the screen. ac1-outside has one role with defaults, so there is no "Upload as…" |
| 11 | ac1-inside | Open the upload screen | **"Upload as…"** offers **Detectives** and **AC4b Audit**. As Detectives, **Finance** and **Audit** are pre-ticked. As AC4b Audit, only **Audit** is |
| 12 | Admin | Groups & Permissions → any role's permission list | The two permissions show the "labels" descriptions quoted at the top of this sheet. "compartment tag" and "Create, relabel, and deactivate compartments" appear nowhere |

Any line that doesn't match: note the line number, the account, and a screenshot.

**Afterwards:** clear **Default labels** on Detectives and AC4b Audit (untick all, save) so later
tests see a plain upload screen. Leave the two labels and the role in place. They are ordinary data.

## 4. One command: the checks with no button

The checkpoint checks five things:
1. Labels created through the API as open and as need-to-know, shown with their kind in the manage
   list.
2. Switching visibility changes the name only. A labeller who holds neither label sees the open one
   and not the need-to-know one. After a switch to open they see it and may file under it. After the
   switch back it's gone. Both switches are audited. Throughout, a document carrying the label stays
   invisible to them: absent from the register, and a download gets the same 404 as a missing
   document.
3. A role's default labels. The labeller is offered only the open default. A member who holds the
   need-to-know label is offered both. An unknown or deactivated label id gets the same 404 as
   `compartment not found`. Every change is audited.
4. The two permission descriptions, in the database and in the image's seeds.
5. The grant path: nothing outside the Labels routes writes label grants (a code grep). A revoke and
   a re-grant work live.

Nothing in it asks the model, but its two test uploads must finalize. Run **on the appliance**:

```bash
cd ~/kuloko
bash docs/checkpoint_wp_ac4b.sh
```

Nothing to set. The script runs k3s commands directly (`sudo k3s kubectl -n rag exec deploy/...`) and
sends HTTP to `https://query.rag.local` on port 443 (the appliance's own address, not the 7443 forward
the VM uses). It needs no Docker, no PATH change and no port setting. `sudo` asks for its password
once at the start. It writes its own log to `docs/run-logs/wp-ac4b/` and prints the path. It takes
about 3–6 minutes. Don't run it at the same time as the acceptance suite or another checkpoint.

Its test accounts, roles, labels and documents are run-scoped (`zz-smoke-ac4b-*`, `zz-ac4b-*`). When
it ends, success or failure, it removes its test documents, upload profiles, labels and roles, and
deactivates its test accounts. `KEEP=1` leaves them for a look on screen (it prints who should see
what). `CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac4b.sh` then removes them.

The last line should say `WP-AC4b checkpoint PASSED`. Send the output either way.

**If the AC4a checkpoint runs after this click test,** name both open labels so its line 1 doesn't
count them:

```bash
ALLOW_OPEN=ac4-payroll,ac4b-finance bash docs/checkpoint_wp_ac4.sh
```

**Afterwards, the existing gates** as for AC4a: `tests/acceptance_phase1.sh`, the retrieval eval
(`--gate`), the C-series and AC1–AC4a checkpoints, and the T-9 probe. AC4b changed no access rule.
No existing tests/ or docs/checkpoint script pinned the two old descriptions, so none was edited. The
Part 11 pin compares slug **names** only, and those are unchanged.

## 5. Report back to Tery

- The §2 checks (`0033`, `role_upload_profiles`, the two descriptions, `6`).
- The click-test lines that didn't match, if any.
- The checkpoint's last lines, and any `NOTE` lines it printed.

CC records them in `WP-AC4_Labels_Assumptions_Confirmed.md` and handoff §9a.
