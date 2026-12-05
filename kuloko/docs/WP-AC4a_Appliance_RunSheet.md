# WP-AC4a — verifying on Mike Rosen's appliance

Same shape as `WP-AC3b_Appliance_RunSheet.md` (Tery's default: a normal deploy, a click test, one
command). Brief: `WP-AC4_Labels_Kickoff.md` §6 lines 1–10, §8. Assumptions:
`WP-AC4_Labels_Assumptions_Confirmed.md`.

**Mike may run this in the same sitting as AC3a and AC3b.** Tery waived the wait (2026-11-04: "Do
it. Continue"), so the three are verified together. Run the AC3a and AC3b sheets' checks first if
they haven't been run yet; this sheet assumes the box is on `temilson/access-control` with AC4a.

**What AC4a changes, in one line:** a document can carry **several labels** (today's compartments),
and it is visible only to someone who holds **every one** of them. Adding a label only ever narrows.

The rules:
- Every existing compartment becomes a **need-to-know** label, with the same holders and documents.
  Nobody's access changes at the deploy.
- A label is either **need-to-know** (its name is shown only to holders and label managers, as
  compartments are today) or **open** (a department label: anyone who can label documents sees its
  name and may file a document under it, even without holding it). **Both kinds gate access the same
  way.**
- The upload panel, the register editor and the desktop app pick **several** labels.
  "No compartment change" stays word for word.
- Releasing a document from one label (Compartments screen → release) removes **only that label**.
- Replacing a document keeps its labels.
- **The Compartments screen is not renamed yet** (that is AC4b, with the Labels screen and the
  open/need-to-know setting). For this test an open label is made with one SQL line (§3, step 0).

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
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT version_num FROM alembic_version"   # 0032
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT to_regclass('public.document_labels')"   # document_labels
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT (SELECT count(*) FROM document_compartments), (SELECT count(*) FROM document_labels)"   # the two counts match
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT visibility, count(*) FROM compartments GROUP BY 1"   # need_to_know only
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "from kuloko_api.build_info import API_LEVEL; print(API_LEVEL)"   # 6
curl -sk https://query.rag.local/api/version   # {"version": "...", "api_level": 6}
```
- The migration line in the deploy output shows `0032`.
- **Rebuild and install the desktop app from this branch** (`windows-client\build-qa-installer.bat`).
  The appliance now reports **API level 6**. An app built before AC4a says "Appliance too old", and
  that is deliberate (no compatibility layer).

## 3. Click test (about 20 minutes, browser and the new desktop app)

**Where to point the browser:** from the VM, use **`https://query.rag.local:7443`** (the router
forwards 7443 to the appliance). On the appliance itself the address is `https://query.rag.local`
(port 443). Same site, two ways in.

The accounts are the AC2/AC3 click-test accounts:
- **ac1-inside** and **ac1-outside**: Protected B, through the **Detectives** role.
- An **admin**.

**Step 0 — set up two labels and who holds them (admin, about 5 minutes).**
1. **Compartments** screen → create a compartment with key **`ac4-hr`**, name **HR**, and another
   with key **`ac4-payroll`**, name **Payroll**.
2. Make Payroll an **open** label (AC4a has no button for this; AC4b's Labels screen will):
   ```bash
   sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c "UPDATE compartments SET visibility='open' WHERE key='ac4-payroll'"
   ```
3. Create a third compartment, key **`ac4-ia`**, name **Internal Review** (it stays need-to-know).
   Grant it to **no one** for now.
4. Grant **HR** to **Detectives** (both ac1-inside and ac1-outside now hold HR).
5. Groups & Permissions → create a role **AC4 Payroll** with only **ac1-inside** as a member, and on
   the Compartments screen grant **Payroll** to it. Now **ac1-inside holds HR + Payroll** and
   **ac1-outside holds HR only**.
6. If **Detectives** doesn't have **Assign document compartments** (`documents.compartment`), tick it
   for the test (the label picker only shows to holders of that permission). Untick it at the end if
   it wasn't there before.

| # | Who | Does | Expected |
|---|---|---|---|
| 1 | ac1-inside | Upload panel → choose a small text file → in the label picker tick **HR** and **Payroll** → upload | It uploads. The cue under the upload names **both** labels. "No compartment change" is still the first entry of the picker |
| 2 | ac1-inside | Reload the register | The new document is there, with **two** label chips (HR, Payroll) |
| 3 | ac1-outside | Reload the register; search for a phrase that is only in the new file | The document is **not** in the register and the search does **not** cite it. Nothing on the page names Payroll |
| 4 | ac1-inside | Register → the document's label editor → untick **Payroll**, save | The chips show **HR** only |
| 5 | ac1-outside | Reload the register | The document **is** there now (HR only). Then ac1-inside ticks Payroll again, saves; ac1-outside reloads: it's **gone** again |
| 6 | ac1-outside | Open the upload panel's label picker | **Payroll** is listed (an open label: shown to a labeller who doesn't hold it). **Internal Review** is **not** listed (need-to-know, not granted to them). There is no message explaining why a label is missing, and the word "need-to-know" appears nowhere on the upload screen |
| 7 | ac1-outside | Upload a small file with **Payroll** ticked | It uploads. The cue says it **won't appear in your register** (ac1-outside doesn't hold Payroll). ac1-outside's register doesn't show it; ac1-inside's does |
| 8 | Desktop app (rebuilt), signed in as ac1-inside | Connect, add a small file, tick **HR** and **Payroll** in the review, send | It connects (no "Appliance too old": the appliance is API level 6). The file lands with **both** labels: ac1-inside sees it with two chips, ac1-outside doesn't see it |
| 9 | Admin | Compartments screen → **HR** → release the document from row 1 | The document now carries **Payroll** only (ac1-inside's chips show Payroll). ac1-outside still does **not** see it (Payroll still gates it) |

Any line that doesn't match: note the line number, the account, and a screenshot.

Leave the three click-test labels in place (they are ordinary data; nothing needs undoing).

## 4. One command: the checks with no button

Brief §6 lines 1–10: the backfill (every old compartment row has an identical label row; every old
compartment is need-to-know); a two-label document seen by a holder of both and not by a holder of
one, on search, register, download and events, with the same 404 as a missing document; adding a
label narrows and removing it restores; open vs need-to-know names in the picker and in the Prep
bootstrap, and both kinds gating access; release removing one label only; replace keeping the labels
and the uniform 404 for a replacer who may not assign them; faces of a two-label document; an agent
holding HR run by someone holding HR + Payroll seeing HR-only documents and not HR + Payroll ones;
the code pin (nothing reads the frozen table, one coverage check everywhere); and the locked upload
wordings, read from the source.

The box must be in **serve mode** (lines 2 and 8 ask the model). Run **on the appliance**. Because
the click test made **`ac4-payroll`** open on purpose, name it so line 1 doesn't count it:

```bash
cd ~/kuloko
ALLOW_OPEN=ac4-payroll bash docs/checkpoint_wp_ac4.sh
```

(If you run the checkpoint **before** the click test, just `bash docs/checkpoint_wp_ac4.sh`.)

Nothing else to set. The script runs k3s commands directly (`sudo k3s kubectl -n rag exec deploy/...`)
and sends HTTP to `https://query.rag.local` on port 443 (the appliance's own address, not the 7443
forward the VM uses). It needs no Docker, no PATH change and no port setting. `sudo` asks for its
password once at the start. It writes its own log to `docs/run-logs/wp-ac4/` and prints the path.
It takes about 10–20 minutes (the agent run dominates). Don't run it at the same time as the
acceptance suite.

Line 1 compares the frozen copy of the old compartment table with the new label table. If a
document that had a compartment before the deploy has since been relabelled through the app (for
example by the click test, or by `checkpoint_wp_c3.sh`'s restore), its row prints as a `NOTE` with
the action that explains it. Only an **unexplained** difference fails.

When it ends, success or failure, it puts things back: it removes its test documents, the synthetic
face it planted, its agent, its labels and roles, and deactivates its test accounts.

The last line should say `WP-AC4a checkpoint PASSED`. Send the output either way.

**Afterwards, the existing gates** (brief §6 "Existing gates"; their table reads and single-object
shapes were changed on purpose, access assertions are identical): `tests/acceptance_phase1.sh`, the
retrieval eval (`--gate`), the C-series and AC1–AC3 checkpoints, and the T-9 probe
(`tests/wpac1_starvation_probe.py`). Each script's header has a `WP-AC4a` note saying what changed.

## 5. Report back to Tery

- The §2 checks (`0032`, `document_labels`, the two matching counts, `need_to_know` only, `6`), and
  that the rebuilt desktop app connected.
- The click-test lines that didn't match, if any.
- The checkpoint's last lines, and any `NOTE` lines it printed.

CC records them in `WP-AC4_Labels_Assumptions_Confirmed.md` and handoff §9a.
