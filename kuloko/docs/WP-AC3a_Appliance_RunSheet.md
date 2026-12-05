# WP-AC3a — verifying on Mike Rosen's appliance

Same shape as `WP-AC2_Appliance_RunSheet.md` (Tery's default: a normal deploy, a click test, one
command). Brief: `WP-AC3_LevelsAsTags_Kickoff.md` §8 (AC3a = the engine half, decision ζ).

**What AC3a changes, in one line:** a role now holds a *set* of levels instead of one ceiling, and
**a higher level no longer includes the lower ones**. Tery, 2026-11-04: "We have NO valid data in
the database. I don't see the need for backwards compat." So the deploy gives each role **only its
old level** (a Protected B role holds Protected B, not Protected A), and each agent only its own
level. Unclassified stays visible to everyone. **Access changes at the deploy on purpose.** That is
what this sheet checks.

## 1. Before deploying

1. **Tery pushes `temilson/access-control`.** CC never pushes.
2. **Mike checks the box isn't running code this branch lacks:**
   ```bash
   cd ~/kuloko && git fetch origin
   git merge-base --is-ancestor HEAD origin/temilson/access-control && echo OK || echo STOP
   ```
   `STOP` means don't deploy; tell Tery.

There is no "before" capture to take.

## 2. Deploy

Deploy **the way you normally do on this box**, from `temilson/access-control`. Then confirm:
```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT version_num FROM alembic_version"   # 0028
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "import kuloko_api.levels" && echo AC3a
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "from kuloko_api.build_info import API_LEVEL; print(API_LEVEL)"   # 5
```
- The migration line in the deploy output shows `0028`.
- **Rebuild and install the desktop app from this branch** (`windows-client\build-qa-installer.bat`).
  The appliance now reports API level 5. An app built before AC3a says "Appliance too old", and that
  is deliberate (no compatibility layer).

## 3. Click test (about 15 minutes, browser and the new desktop app)

**Where to point the browser:** from the VM, use **`https://query.rag.local:7443`** (the router
forwards 7443 to the appliance). On the appliance itself the address is `https://query.rag.local`
(port 443). Same site, two ways in.

The accounts are the AC2 click-test accounts:
- **ac1-inside** and **ac1-outside**: Protected B, through the **Detectives** role.
- **ac1-lower**: Protected A, through the **Staff** role. Lower's file is the Protected A
  `report.txt.txt`.
- An **admin**.

| # | Who | Does | Expected |
|---|---|---|---|
| 1 | ac1-inside, ac1-outside | Open the register. Search for `report.txt.txt` | **Not there.** Before AC3a they could see ac1-lower's Protected A `report.txt.txt`. Now Protected B does not include Protected A. Their own Protected B documents are still there |
| 2 | ac1-lower | Open the register | `report.txt.txt` is there (positive check for row 1). No Protected B document |
| 3 | Admin | Groups & Permissions → **Detectives** | Shows **Protected B** |
| 4 | Admin, then ac1-lower | Open **Staff**, set its level to **Protected B**, save. ac1-lower reloads the register | Saving works. ac1-lower now sees Protected B documents and **no longer sees** `report.txt.txt` (Protected A) |
| 5 | Admin, then ac1-lower | Set **Staff** back to **Protected A**, save. ac1-lower reloads | `report.txt.txt` is back. No Protected B document |
| 6 | ac1-inside, then ac1-lower | Open the upload panel | The level picker defaults to **the user's own level**: Protected B for ac1-inside, Protected A for ac1-lower |
| 7 | Desktop app (rebuilt) | Connect, then send one small file | It connects (no "Appliance too old": the appliance is API level 5). The file uploads at the user's level |

Any line that doesn't match: note the line number, the account, and a screenshot.

## 4. One command: the checks with no button

Brief §6 lines 1, 3–8, 11 and 12: every untouched role holds exactly its old level and every
untouched agent exactly its own (line 1), the group-delete cascade, a role set to Protected B that
sees no Protected A, the upload rule, agents, briefs, faces, the code pin, and the removed
`PUT /ceiling` route. Line 2 prints as "dropped" (it compared access before and after, which no
longer applies). Lines 9–10 (hiding levels) are AC3b and print as "not run". The box must be in
**serve mode** (lines 4 and 6 ask the model). Run **on the appliance**:

```bash
cd ~/kuloko
bash docs/checkpoint_wp_ac3.sh
```

Don't set anything first. The script runs k3s commands directly (`sudo k3s kubectl -n rag exec deploy/...`)
and sends HTTP to `https://query.rag.local` on port 443 (the appliance's own address, not the 7443
forward the VM uses). It needs no Docker, no PATH change and no port setting. `sudo` asks for its
password once at the start. It writes its own log to `docs/run-logs/wp-ac3/` and prints the path.
It takes about 15–25 minutes; the two agent runs take most of that. Don't run it at the same time
as the acceptance suite.

The last line should say `WP-AC3a checkpoint PASSED`. Send the output either way.

## 5. Report back to Tery

- The §2 checks (`0028`, `AC3a`, `5`).
- The click-test lines that didn't match, if any.
- The checkpoint's last lines.

CC records them in `WP-AC3_LevelsAsTags_Assumptions_Confirmed.md` and handoff §9a.
