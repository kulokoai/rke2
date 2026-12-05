# WP-AC2 — verifying on Mike Rosen's appliance

Same shape as `WP-AC1_Appliance_RunSheet.md` (Tery's default: a normal deploy, a click test, one
command). Brief: `WP-AC2_DocumentIdentity_Kickoff.md` §8.

**What AC2 changes, in one line:** every upload is now its own document. Two people's `report.pdf`
are two documents, and replacing one means picking it explicitly.

## 1. Before deploying

1. **Tery pushes `temilson/access-control`.** CC never pushes.
2. **Mike checks the box isn't running code this branch lacks:**
   ```bash
   cd ~/kuloko && git fetch origin
   git merge-base --is-ancestor HEAD origin/temilson/access-control && echo OK || echo STOP
   ```
   `STOP` means don't deploy; tell Tery.

## 2. Deploy

```bash
cd ~/kuloko
git status --short            # should print nothing; if not, ask before switching
git switch temilson/access-control && git pull
git log -1 --oneline          # the AC2 commit
```
Deploy **the way you normally do on this box**. Then confirm:
```bash
sudo k3s kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc "SELECT version_num FROM alembic_version"   # 0027
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "import kuloko_api.document_identity" && echo AC2
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "from kuloko_api.build_info import API_LEVEL; print(API_LEVEL)"   # 4
```
- The migration line in the deploy output shows `0027`.
- **Rebuild and install the desktop app from this branch** (`windows-client\build-qa-installer.bat`).
  AC2 changes the contract: an app built before AC2 says "Appliance too old", and that is
  deliberate (no compatibility layer).

## 3. Click test (about 20 minutes, browser and the new desktop app)

**The address is `https://query.rag.local`**: port 443, the k8s ingress, from the appliance's local
network. (Tery's run used `:7443` only because Tery reached the box through a router forward from
outside. That isn't the appliance's address.) **Search the exact test phrase**: a
three-word file scores below the answer floor for a full question. **Admin is Unclassified** and
cannot see a Protected B document, so give the Inside-only group `documents.legalhold` and let Inside
place the hold in line 5. Windows may save `report.txt` as `report.txt.txt`; that is fine as long as
every test file has the same name.

**Setup, as admin** (reuse AC1's if it is still there):
- One compartment.
- **Inside** and **Outside**: same clearance (e.g. Protected B); only Inside is in the compartment.
- **Lower**: a lower clearance (e.g. Protected A).
- A small text file `report.txt`, plus a second version of it with different text.

| # | Who | Does | Expected |
|---|---|---|---|
| 1 | Inside | Uploads `report.txt` with a phrase only it contains, tags it into the compartment | Reaches done. The register shows **`report.txt`** (not a long code). Asking for the phrase cites `report.txt` |
| 2 | Lower | Uploads a different `report.txt` | It simply uploads. **Inside's document is unchanged**: Inside still gets its own phrase back. Lower sees only their own `report.txt` |
| 3 | Outside | Uploads a file named `report.txt` | **It simply uploads**, exactly like any new name. No error, no question. Inside's document is untouched |
| 4 | Inside | Uploads `report.txt` again | A dialog: "A document named report.txt already exists", **Replace it** / **Keep both**, with **Keep both** as the default. Choose **Replace it**: still one row, new text answers, old text doesn't. Repeat and choose **Keep both**: two rows |
| 5 | Inside (with `documents.legalhold`) | Puts their own document on legal hold, then tries **Replace it** | Refused: "under legal hold". Release the hold; Replace works |
| 6 | Inside | Retries a document from the register | Still one row |
| 7 | Anyone | Downloads a new document | The saved file is named `report.txt`, not the long code |
| 8 | Desktop app | Send a file whose name you already have | The same Replace / Keep both choice before Send |

Any line that doesn't match: note the line number, the account, and a screenshot.

## 4. One command: the checks with no button

Brief §8.3 covers lines 5, 6, 8, 14 and 15, the checks with no button: replacing a hidden or
above-clearance document, the Prep sidecar, the `../` name and the code pin. Run on the appliance:

```bash
cd ~/kuloko && git pull
bash docs/checkpoint_wp_ac2.sh
```

Don't set anything first. The script runs k3s commands directly (`sudo k3s kubectl -n rag exec deploy/...`)
and sends HTTP through the ingress on 443. It needs no Docker, no PATH change and no port setting.
`sudo` asks for its password once at the start. It writes its own log to `docs/run-logs/wp-ac2/` and
prints the path. It takes about 20–30 minutes, and the 81-page PDF takes most of that.

The last line should say every check passed. Send the output either way.

## 5. Report back to Tery

- The click-test lines that didn't match, if any.
- The §2 checks (`0027`, `AC2`, `4`).
- The checkpoint's last lines.

CC records them in `WP-AC2_Assumptions_Confirmed.md` and handoff §9a.
