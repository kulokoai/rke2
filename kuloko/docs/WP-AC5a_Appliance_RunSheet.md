# WP-AC5a — verifying on Mike Rosen's appliance

Same shape as `WP-AC4b_Appliance_RunSheet.md` (Tery's default: a normal deploy, a click test, one
command). Brief: `WP-AC5_RestrictedCases_Kickoff.md` §4 steps 1–7 (AC5a). Assumptions:
`WP-AC5_RestrictedCases_Assumptions_Confirmed.md`. Checkpoint: `docs/checkpoint_wp_ac5a.sh`.

**Mike may run this in the same sitting as AC3a, AC3b, AC4a and AC4b.** Tery waived the per-WP
wait. Run them in order (AC3a, AC3b, AC4a, AC4b, then this sheet). This sheet assumes the box is on
`temilson/access-control` with AC5a.

**What AC5a changes, in one line:** a **restricted case** holds documents that only its named
**members** can see, on top of their level and labels. AC5a is the engine and the API only. **There
are no case screens yet.** They come in AC5b.

The rules:
- A case document is visible only to the case's active members, and only if they also hold its level
  and every label. Being a member never grants a level or a label.
- Nobody else learns the case exists: administrators, role managers and label managers included.
  For a non-member, search, the register, events, totals, the audit log, holds and error messages
  all behave as if the documents didn't exist.
- A **custodian** (new permission `cases.custodian`) sees every case's handle (e.g. `RC-7F3KQ`),
  owner, members and state. A custodian never sees a case's name or its documents. Administrators
  do **not** get this permission automatically. That is on purpose.
- No restricted case can be created until a custodian exists. Until then the API refuses with
  "Restricted cases need a custodian. Ask your administrator." and the dashboard health check
  reports **"No custodian assigned"**.
- Putting an existing document into a case **copies** it. The original stays where it was.
- New permissions: `cases.create` (given to Administrators) and `cases.custodian` (given to no one).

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
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT version_num FROM alembic_version"   # 0034
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT to_regclass('public.cases'), to_regclass('public.case_documents')"   # cases | case_documents
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT slug FROM permissions WHERE slug LIKE 'cases.%' ORDER BY slug"   # cases.create, cases.custodian
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT gp.permission_slug FROM group_permissions gp JOIN groups g ON g.id = gp.group_id WHERE g.name = 'Administrators' AND gp.permission_slug LIKE 'cases.%'"   # cases.create ONLY (never cases.custodian)
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "from kuloko_api.build_info import API_LEVEL; print(API_LEVEL)"   # 7
curl -sk https://query.rag.local/api/version   # {"version": "...", "api_level": 7}
```
- The migration line in the deploy output shows `0034`.
- **The health check reports no custodian.** Log in to the web UI as an admin, then open
  **`https://query.rag.local/api/dashboard/health`** in the same browser (from the VM:
  `https://query.rag.local:7443/api/dashboard/health`). The JSON ends with
  `"attention": [{"key": "no_custodian", "label": "No custodian assigned"}]`. It stays there until
  someone holds `cases.custodian`. The dashboard **screen** does not show this badge yet; that is
  AC5b. Only the API carries it in AC5a.
- **The desktop app:** the API level goes from 6 to **7**. If you are verifying AC5b in the same
  sitting (`WP-AC5b_Appliance_RunSheet.md`), rebuild the desktop from this branch: AC5b's UI requires
  level 7. A desktop built for AC4a also keeps working against this appliance.

## 3. Click test (about 10 minutes, browser)

There are no case screens to click yet. This click test only checks that AC5a broke nothing
ordinary. The checkpoint in §4 covers cases.

**Where to point the browser:** from the VM, use **`https://query.rag.local:7443`** (the router
forwards 7443 to the appliance). On the appliance itself the address is `https://query.rag.local`
(port 443). Same site, two ways in.

The accounts are the AC2–AC4b click-test accounts: **ac1-inside** and **ac1-outside** (Protected B,
through the **Detectives** role), and an **admin**.

| # | Who | Does | Expected |
|---|---|---|---|
| 1 | ac1-inside | Upload a small text file containing a made-up phrase (e.g. "the AC5a smoke word is juniper-lantern"), with no label ticked | It uploads and finalizes. The register shows it. The upload screen looks as it did after AC4b: no "Restrict to…" control yet (AC5b) |
| 2 | ac1-inside | Ask: "What is the AC5a smoke word?" | The answer cites row 1's file |
| 3 | ac1-outside | Open the register, and ask the same question | Row 1's file is listed and cited (it has no label and no case, so Protected B is enough) |
| 4 | Admin | Open the dashboard, then the health JSON from §2 | The dashboard loads as before. The health JSON still shows `no_custodian` (unless someone has since been given `cases.custodian`) |
| 5 | Admin | Groups & Permissions → **Administrators** → the permission list | **cases.create** is ticked. **cases.custodian** is listed and **not** ticked. Don't tick it |

Any line that doesn't match: note the line number, the account, and a screenshot.

**Afterwards:** row 1's file is ordinary data. Leave it, or purge it as admin.

## 4. One command: the checks with no button

The checkpoint checks eleven things, each refusal paired with a check that the same path works for
someone entitled:
1. **No case without a custodian.** While nobody holds `cases.custodian`, creating a case is refused
   with "Restricted cases need a custodian. Ask your administrator." and the health check reports
   `no_custodian`. After a test custodian is made, the badge goes away and creating a case works.
   (If the box already has a real custodian, the script says so and skips the refusal. It never
   removes a real custodian.)
2. **Members see, others don't.** A member uploads a document into the case. Members see it in the
   register, download, search, events and on the case page. A non-member with the same level and
   label sees nothing: identical 404s, no register entry, no events, no search citation, and the
   register total does not move. A subject, the custodian and an administrator who is not a member
   see nothing either. A member who lacks the document's label doesn't see it (membership grants no
   label).
3. **The custodian sees handles, not content.** The custodian list shows the handle, owner and
   members, never the name. The custodian can't open the case or download its document.
4. **Subjects can't be members.** Adding the subject is refused with a neutral sentence.
5. **Copy-in and move.** Copying an outsider's document into the case makes a new document. The
   original stays visible to its uploader, who can still purge it. The copy stays for the members.
   Moving the outsider's document is refused ("Its uploader is not on this case; copy it instead.").
   Moving a member's document works, and the outsider then loses sight of it.
6. **The label-gap warning** names the member who lacks the label, and the label.
7. **Audit.** Rows about the case document are absent from a non-member's audit log (rows and
   total), present for a member, and masked to the handle for the custodian.
8. **Holds.** A non-owner member and a non-member can't hold the case document (it looks
   nonexistent). The owner and the custodian can.
9. **Agents** never retrieve the case document. The member's own retrieval does.
10. **Prep.** The desktop's bootstrap lists the case for a member only. A non-member's token or
    upload naming the case's handle gets the same 404 as a handle that doesn't exist.
11. **Code grep.** The case tables are referenced only in `access.py`, `routers/cases.py` and
    `routers/gateway.py`. Everything else goes through `access.py`.

Lines 2 and 9 ask the model, so **the box must be in serve mode**. Its test uploads must finalize.
Run **on the appliance**:

```bash
cd ~/kuloko
bash docs/checkpoint_wp_ac5a.sh
```

Nothing to set. The script runs k3s commands directly (`sudo k3s kubectl -n rag exec deploy/...`) and
sends HTTP to `https://query.rag.local` on port 443 (the appliance's own address, not the 7443 forward
the VM uses). It needs no Docker, no PATH change and no port setting. `sudo` asks for its password
once at the start. It writes its own log to `docs/run-logs/wp-ac5a/` and prints the path. It takes
about 10–20 minutes. Don't run it at the same time as the acceptance suite or another checkpoint.
Line 2's "register total does not move" assumes nobody else uploads during those few minutes.

Its test accounts, roles, label, case type, case and documents are run-scoped (`zz-smoke-ac5-*`,
`zz-ac5-*`). One test account is put in **Administrators** for the run and taken out at the end.
When it ends, success or failure, it removes its documents, its cases and case type, its label, its
roles and its agent, and deactivates its accounts. The app can't delete case rows, so the script
removes those directly in the database. Audit rows stay, as always. **Its test custodian goes too,
so on a box with no real custodian the "No custodian assigned" report comes back afterwards.**
That is expected. `KEEP=1` leaves the fixture for a look (it prints who should see what).
`CLEANUP_ONLY=1 bash docs/checkpoint_wp_ac5a.sh` then removes it.

The last line should say `WP-AC5a checkpoint PASSED`. Send the output either way.

**Afterwards, the existing gates** as for AC4b: `tests/acceptance_phase1.sh`, the retrieval eval
(`--gate`), the C-series and AC1–AC4b checkpoints, and the T-9 probe. AC5a changed the access rule
(a case is one more requirement), but no existing fixture puts a document in a case, so the access
results should not move. The AC3a–AC4b checkpoints were changed on purpose to accept level 7
("6 or later").

**The slug checks stay green.** Both case slugs are listed in `seeds.py` (install parity), and
migration 0034 takes `cases.custodian` back off Administrators — it is the one slug they must not
hold (AC0 Q-5). `tests/smoke_phase0.sh` and `docs/checkpoint_wp_ux2_1a.sh` were changed on purpose
to check "every slug but `cases.custodian`". Any failure there is a real failure.

## 5. Report back to Tery

- The §2 checks (`0034`, the two tables, the two slugs, Administrators holding `cases.create` only,
  `7`, and the health JSON's `no_custodian`).
- The click-test lines that didn't match, if any.
- The checkpoint's last lines, and any `NOTE` lines it printed (especially "the box already has …
  custodian").

CC records them in `WP-AC5_RestrictedCases_Assumptions_Confirmed.md` and handoff §9a.
