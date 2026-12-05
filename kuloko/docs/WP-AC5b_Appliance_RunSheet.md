# WP-AC5b — verifying on Mike Rosen's appliance

Same shape as `WP-AC5a_Appliance_RunSheet.md`. Brief: `WP-AC5_RestrictedCases_Kickoff.md` §4 steps
8–11 (AC5b). Checkpoint: `docs/checkpoint_wp_ac5a.sh` (line 12 is AC5b's).

**Run this in the same sitting as AC5a**, after the AC5a sheet. One deploy covers both: AC5b adds
no migration.

**What AC5b changes, in one line:** the restricted-case screens. Nothing about who can see what
changes. That was AC5a.

- **My cases** (every account): the restricted cases you are a member of. Click a case for its page,
  which shows the people, the subjects, the documents you can see, "Add an existing document", and
  the access history. For anyone not on the case, the page says only "case not found", exactly as
  for a code that doesn't exist.
- **Restrict to…** on the upload screen and in the desktop review dialog. It reads "Not restricted"
  by default, lists your open cases, and offers "New restricted case…" if you may create one. Choose
  a case and, if any member lacks the document's level or labels, a warning names them. The warning
  appears before you press Upload.
- **Restricted cases** (Admin, needs `cases.custodian`): every case's code, owner and members. It
  never shows a case name or a document.
- **Case types** (Admin, needs `groups.manage`): add a type, choose which roles may create it,
  deactivate it.
- **The bell** shows case notices from the appliance: you were added, someone was added or removed.
- **The dashboard** shows **"No custodian assigned"** in the Services card until someone holds
  `cases.custodian`.
- **API level stays 7. The desktop app needs a rebuild:** it now requires level 7, and its review
  dialog has "Restrict to…".

## 1. Deploy

The AC5a sheet's deploy covers this. Check `curl -sk https://query.rag.local/api/version` says
`"api_level": 7`. **Rebuild and reinstall the desktop app** from this branch.

## 2. Set-up for the click test (once, as admin, about 5 minutes)

Use the same accounts as before: **ac1-inside**, **ac1-outside** and **admin**. You also need a
third ordinary account to be the custodian. Call it **ac5-custodian** and create it in Users.

1. **Admin → Groups & Permissions.** Create a role **AC5 Custodians** with the permission
   **cases.custodian** only, and put **ac5-custodian** in it.
2. Still there, give the **Detectives** role (the one ac1-inside is in) the permission
   **cases.create**.
3. **Admin → Case types.** Add **Internal investigation**, review every 90 days. Click
   **Edit roles**, tick **Detectives**, then **Save roles**.

## 3. Click test (about 20 minutes, browser unless marked desktop)

From the VM use `https://query.rag.local:7443`.

| # | Who | Does | Expected |
|---|---|---|---|
| 1 | Admin | Before step 2.1 (or with the custodian role emptied): the dashboard | The Services card shows **Needs set-up · No custodian assigned**. After step 2.1 and a Refresh, it is gone |
| 2 | ac1-inside | **My cases** → **New restricted case…**. Type Internal investigation, name "AC5b click test", no deputy, member **ac1-outside**, no subjects. **Create** | You land on the case page. It shows a code like `RC-7F3KQ`, owner ac1-inside, and members ac1-inside and ac1-outside |
| 3 | ac1-inside | Upload a small text file with a made-up phrase ("the AC5b word is cobalt-heron"). **Restrict to:** choose "AC5b click test (RC-…)". Labels: none | No warning appears, because both members hold Protected B. It uploads and finalizes. The case page lists the file under Documents, "Uploaded into the case" |
| 4 | ac1-inside | On the upload screen choose a label that ac1-outside does **not** hold (or Protected C, if ac1-inside holds it), then choose the case under **Restrict to:**. Don't upload | A yellow line: "1 of 2 members will not see this document: ac1-outside (…)", naming what is missing |
| 5 | ac1-outside | The bell | "You were added to AC5b click test (RC-…)" by ac1-inside. **Open** goes to the case page |
| 6 | ac1-outside | **My cases**, then the case, then ask "What is the AC5b word?" | The case is listed. Its page shows row 3's file. The answer cites it |
| 7 | admin | Open `/cases/RC-…` (paste the code into the address bar), My cases, and the register | "case not found". My cases is empty. The register does not list row 3's file |
| 8 | ac5-custodian | **Admin → Restricted cases** | One row: the code, Internal investigation, open, owner ac1-inside, 2 members (ac1-inside, ac1-outside). **No case name anywhere** on the screen |
| 9 | ac1-inside | Case page → **Remove** beside ac1-outside, confirm | ac1-outside is gone from People. **Show who could see this case, and when** lists ac1-outside with an end date |
| 10 | ac1-outside | The bell, then the case code in the address bar | "You were removed from AC5b click test". The page says "case not found" |
| 11 | ac1-inside (desktop) | In the desktop app, add a file to Prep and open the review | **Restrict to:** is there, reading "Not restricted", with the case listed. Choose it and process. The case page (web) lists the file |
| 12 | Admin | **Groups & Permissions → Administrators** | The note says Administrators hold every permission but one: cases.custodian. In the list, **cases.create** is ticked and **cases.custodian** is not |

Any line that doesn't match: note the number, the account, and a screenshot.

**Afterwards:** the case and its documents are test data. Lifecycle (close, archive) is AC6. Until
AC6 is deployed, the case stays.

## 4. One command

The AC5a checkpoint now includes AC5b's line 12: the people picker, the access history (members
only), the desktop's gap form, and notices. The command is the same:

```bash
cd ~/kuloko
bash docs/checkpoint_wp_ac5a.sh
```

## 5. Report back to Tery

The click-test lines that didn't match, if any, and the checkpoint's last lines.
