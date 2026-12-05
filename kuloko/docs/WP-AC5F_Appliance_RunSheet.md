# WP-AC5F-1 — verifying on Mike Rosen's appliance

Brief: `WP-AC5F_FirstRun_Kickoff.md` (locked: all decisions as recommended, Tery 2026-11-05).
Checkpoint: `docs/checkpoint_wp_ac5f.sh`. Can run in the same sitting as AC3a–AC6
(`WP-AC6_Appliance_RunSheet.md` §0): one deploy at the branch head.

**What AC5F-1 adds:**
- An **organisation profile**: name, kind of organisation, and restricted cases on or off.
- **Admin → Organisation** to change it.
- A **first run** that sets a fresh appliance up from a **Police** or **General business** starter
  set.
- **Your box already has data,** so it is marked "first run skipped" and behaves exactly as before.
- **API level 9.** Rebuild the desktop app.

## 1. Deploy checks

```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT version_num FROM alembic_version"   # 0036
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT value->>'first_run' FROM appliance_policies WHERE key='appliance.profile'"   # skipped
curl -sk https://query.rag.local/api/version            # "api_level": 9
curl -sk https://query.rag.local/api/appliance/public   # {"organisation_name": null}
```

## 2. Click test (10 minutes, as an administrator)

| # | Does | Expected |
|---|---|---|
| 1 | Admin → **Organisation** | Name (empty), "Police service · first set-up was skipped", restricted cases **on** |
| 2 | Type a name, e.g. "Northfield Police Service", **Save name**. Then sign out | The name shows beside KULOKO at the top, and on the sign-in page under "Kuloko AI Foundry" |
| 3 | Organisation → **Turn restricted cases off** → OK | If any case is open, closed or archived: refused with "Restricted cases can be turned off only when none is open, closed or archived. Retire them first." Nothing changes |
| 4 | Organisation → **Run the starter set again** → Police service → Yes → review the starter set → Next | Every level, label, role and kind of case is listed with a tick. Untick one and tick it back: the tick returns |
| 5 | Custodian: choose a test account → Next → **Set up Kuloko** | A list of ✓ lines. Anything that already existed says "already exists, left unchanged". The last line is "Organisation settings saved" |
| 6 | Groups & Permissions | The new roles (Constable, Detective, Major Crime Supervisor, Records Officer, Analyst) with their levels and permissions; Labels shows Patrol, Major Crime, Professional Standards |

Any line that doesn't match: number, account, screenshot.

## 3. One command

```bash
cd ~/kuloko
bash docs/checkpoint_wp_ac5f.sh
```

It restores the profile exactly as it found it and deactivates its two accounts. Last line:
`WP-AC5F-1 checkpoint PASSED`.

## 4. For the demo (a fresh box)

On a fresh database, the first administrator (from the bootstrap CLI) is taken straight to the first
run after the forced password change. Choose **Police service** and appoint a custodian. That's the
demo appliance's set-up done in about two minutes.
