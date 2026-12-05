# WP-AC3b — verifying on Mike Rosen's appliance

Same shape as `WP-AC3a_Appliance_RunSheet.md` (Tery's default: a normal deploy, a click test, one
command). Brief: `WP-AC3_LevelsAsTags_Kickoff.md` §3 (Q-26 row), §6 lines 4, 9, 10.

**What AC3b changes, in one line:** a role holds **any set of levels** (one tick box per level), a
company can **hide a level it doesn't use**, and workflow steps and agents follow the held set.
Levels are still tags: a higher level does not include the lower ones, and the lowest level is
visible to everyone. There is no "gap" warning (Tery removed it).

The hide rules:
- A level can be hidden only while **nothing uses it**: no document at it, no role or agent granting
  it, no prompt, workflow or workflow version at it. Otherwise the screen says *"This level is in
  use (…), so it can't be hidden."*
- **The lowest level can't be hidden** (*"The lowest level can't be hidden: everyone can see it."*).
- **Unhide always works.** Hiding and unhiding are audited.
- A hidden level leaves every picker and the role tick boxes. Its code, rank and collection never change.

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
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT version_num FROM alembic_version"   # 0029
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT code, hidden FROM classifications ORDER BY rank"   # every level, hidden = f
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "from kuloko_api.routers.classifications import set_hidden" && echo AC3b
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "from kuloko_api.build_info import API_LEVEL; print(API_LEVEL)"   # 5
```
- The migration line in the deploy output shows `0029`.
- `GET /api/classifications` rows now carry `hidden` (the checkpoint asserts this too).
- **No desktop rebuild needed.** The API level is still **5**, the same as AC3a. The AC3a desktop
  app keeps working.

## 3. Click test (about 15 minutes, browser)

**Where to point the browser:** from the VM, use **`https://query.rag.local:7443`** (the router
forwards 7443 to the appliance). On the appliance itself the address is `https://query.rag.local`
(port 443). Same site, two ways in.

The accounts are the AC2/AC3a click-test accounts:
- **ac1-inside** and **ac1-outside**: Protected B, through the **Detectives** role.
- **ac1-lower**: Protected A, through the **Staff** role. Lower's file is the Protected A
  `report.txt.txt`.
- An **admin**.

| # | Who | Does | Expected |
|---|---|---|---|
| 1a | Admin | Groups & Permissions → **Staff** | One **tick box per level**. Protected A is ticked. No level select |
| 1b | Admin, then ac1-lower | On **Staff**, untick Protected A, tick **Protected B only**, save. ac1-lower reloads the register | Saving works with **no warning** shown. ac1-lower sees Protected B documents and **not** `report.txt.txt` (Protected A) |
| 1c | Admin, then ac1-lower | Tick **both** Protected A and Protected B on Staff, save. ac1-lower reloads | ac1-lower sees `report.txt.txt` **and** the Protected B documents |
| 1d | Admin, then ac1-lower | Put Staff back to **Protected A only**, save | `report.txt.txt` is there, no Protected B document (as before the test) |
| 2a | Admin | Groups & Permissions → **Rename clearance levels** panel | Every level has a **Hide** button except the lowest (Unclassified), which has none |
| 2b | Admin | **Hide** a level nothing uses (usually Protected C; if every level is in use, skip 2b–2d and say so) | It hides. It is gone from the **upload panel's level picker** and from the **role tick boxes** |
| 2c | Admin | **Unhide** it | It is back in the upload picker and the role tick boxes |
| 2d | Admin | **Hide** a level that is used (Protected A: `report.txt.txt` is at it) | Refused with *"This level is in use (… documents …), so it can't be hidden."* Nothing changes |
| 3 | Admin (or a user with agent.create holding A and B) | Agent Studio → create or edit an agent | The agent can hold **several levels** (e.g. Protected A and Protected B ticked together). After saving, reopening it shows both |

If you hid a level in 2b, make sure 2c unhid it before running §4.

Any line that doesn't match: note the line number, the account, and a screenshot.

## 4. One command: the checks with no button

Brief §6 lines 4, 9 and 10, plus the workflow and agent rules: a role set to Protected B only sees
B and not A, and with A ticked too sees both (register, download, search); a used level can't be
hidden and an unused one can; a hidden level shows `hidden: true`, is refused on a role exactly like
an unknown code, and comes back on unhide (both audited); the lowest level can't be hidden; a
workflow author holding only Protected B can't put a step at Protected A; an agent can hold
{A, B}, and an editor holding only B can't give an agent A; no warning anywhere.

**If every level except the lowest is in use on the box,** the script can't show a successful hide.
It prints a `NOTE` and skips that part. It **never** deletes or moves real data to free a level. The
refusals still run.

The box must be in **serve mode** (line 1 asks the model). Run **on the appliance**:

```bash
cd ~/kuloko
bash docs/checkpoint_wp_ac3b.sh
```

Don't set anything first. The script runs k3s commands directly (`sudo k3s kubectl -n rag exec deploy/...`)
and sends HTTP to `https://query.rag.local` on port 443 (the appliance's own address, not the 7443
forward the VM uses). It needs no Docker, no PATH change and no port setting. `sudo` asks for its
password once at the start. It writes its own log to `docs/run-logs/wp-ac3b/` and prints the path.
It takes about 5–10 minutes. Don't run it at the same time as the acceptance suite.

When it ends, success or failure, it puts things back: it **unhides any level it hid** (only the ones
it hid itself), removes its test documents, agents, workflows and roles, and deactivates its test
accounts.

The last line should say `WP-AC3b checkpoint PASSED`. Send the output either way.

## 5. Report back to Tery

- The §2 checks (`0029`, the `hidden` column, `AC3b`, `5`).
- The click-test lines that didn't match, if any. Say if 2b–2d were skipped because every level is in use.
- The checkpoint's last lines, and any `NOTE` lines it printed.

CC records them in `WP-AC3_LevelsAsTags_Assumptions_Confirmed.md` and handoff §9a.
