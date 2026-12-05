# WP-AC1 — verifying on Mike Rosen's appliance

**Decision (Tery, 2026-11-03):** AC1 is verified on Mike Rosen's appliance in three parts:
- a normal deploy;
- a click test;
- one command.

The before-and-after deploys and the full regression suite in brief §9/§9b are **not** run for AC1.

## 1. Before deploying

1. **Tery pushes `temilson/access-control`.** CC never pushes.
2. **Mike checks that the box isn't running code this branch lacks.** Deploying the branch replaces
   whatever is there now.
   ```bash
   cd ~/kuloko && git fetch origin
   git merge-base --is-ancestor HEAD origin/temilson/access-control && echo OK || echo STOP
   ```
   **`STOP` means don't deploy; tell Tery.** One known case is Mike's `domain` branch
   (*rag.local → rag.lab1*). Deploying over it would put the old addresses back.
3. **On the QA server,** close port 7443 to the `qdrant`, `nodered`, `files` and `docling` hosts at
   the firewall first. The deploy re-applies those routes.

## 2. Deploy

**Switch the appliance's checkout to the branch first.** A deploy ships whatever is checked out:
```bash
cd ~/kuloko
git status --short                            # should print nothing; if not, ask before switching
git switch temilson/access-control
git log -1 --oneline                          # the branch head, not video-image-handling2
```
Then deploy **the way you normally do on this box**, and confirm the new code is live:
```bash
sudo k3s kubectl -n rag exec deploy/node-red -- grep -c ac1-document-name /mnt/data/node-red/flows.json   # 1
sudo k3s kubectl -n rag exec deploy/kuloko-api -- python -c "import kuloko_api.backfill_document_name" && echo AC1
```
- The deploy output shows *"Stamping document_name on existing document chunks"* with no `WARNING`
  after it.
- If either check fails, the old code is still running.

## 3. Click test (about 15 minutes)

Use a **Tauri app built from this branch, or the browser.** An app installed before AC1 still has the
old upload screen, so its uploads will look stuck against the new server. That is the deliberate
no-compatibility change, not a bug.

**Setup, as admin:**
- One compartment.
- Two users with the **same clearance**, for example Protected B:
  - **Inside** is in the compartment;
  - **Outside** is not.
- One user with a **lower** clearance, for example Protected A.
- Two documents at the shared clearance, each containing a phrase that appears nowhere else:
  - an **ordinary** document;
  - a document **tagged into the compartment**.

| # | Who | Does | Expected |
|---|---|---|---|
| 1 | Inside | Asks about the tagged document's phrase | The answer cites it. It is in Documents and in upload activity |
| 2 | Outside | Asks about the ordinary document's phrase | The answer cites it. *This proves Outside's search works, so line 3 means something* |
| 3 | Outside | Asks about the tagged document's phrase | The same reply as for something that doesn't exist. The document is in neither Documents nor upload activity |
| 4 | Lower clearance | Opens upload activity | Neither document's uploads appear |
| 5 | Anyone | Uploads a new file in the rebuilt app | Progress reaches done |

Any line that doesn't match: note the line number, the account, and a screenshot.

## 4. One command: the main fix

Clicking can't show AC1's main fix, that hidden documents no longer crowd visible ones out of
search. This command seeds its own data, measures, and removes the data again:
```bash
cd ~/kuloko && sudo k3s kubectl -n rag exec -i deploy/kuloko-api -- \
  env AC1_RUN_ID=t9$(date +%s) python - all < tests/wpac1_starvation_probe.py
```
- **`VERDICT: NOT REPRODUCED`:** the fix works.
- **Anything else:** send the output. This is the probe's first run anywhere.

The line with `"step": "cleanup"` should say `"ok": true`.

## 5. Report back to Tery

- The click-test lines that didn't match, if any.
- The probe's last few lines.

CC records them in `WP-AC1_Assumptions_Confirmed.md` and handoff §9a.

## Optional: the leaks the app has no button for

The app gives no way to try some of the leaks AC1 closes, such as editing a hidden document's
details directly through the API. Unit tests cover them. To check them live, run AC1's checkpoint
script with the k3s stand-in. The steps are in the headers of `docs/checkpoint_wp_ac1.sh` and
`tests/k3s/docker`.
