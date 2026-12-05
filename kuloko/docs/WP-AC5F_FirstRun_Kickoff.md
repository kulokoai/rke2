# WP-AC5F — First run: pick your organisation, get only what you need (kickoff brief)

**Status: LOCKED — Tery, 2026-11-05: "all as recommended", demo asap.** **AC5F-1 BUILT (handoff §9a); AC5F-2 BUILT (handoff §9a).** Design: `WP-AC0_AccessControl_Design.md` §10a
(any company, any industry), Q-5 (custodian set-up, safeguard 1), Q-26 (hide unused levels), Q-27
(first run, Tery 2026-11-04). Builds on AC3a–AC6. Assumptions:
`WP-AC5F_FirstRun_Assumptions_Confirmed.md`.

**Context (Tery, 2026-11-05):** police are the first target and a demo is close. Kuloko must also suit
other industries and companies, and some of them need none of the police machinery.

## 1. In plain words

When a new appliance is first set up, the administrator answers a few questions:
1. **What kind of organisation are you?** Police service, school division, shipping company, law
   firm, HR or payroll bureau, or general business.
2. **Do you handle confidential matters that only named people may see?** For example
   investigations, complaints, claims or HR files.
3. **Here is a starter set for your kind of organisation:** level names, labels, roles and kinds of
   file. Untick or rename anything.
4. **Who is your custodian?** Only asked if the answer to 2 was yes.

Kuloko then shows **only the features that organisation uses, in its own words**:
- **A police service** gets everything: levels, labels, restricted cases, custodian.
- **A school division** gets the same engine with school words: "Confidential files", "Privacy
  officer", "Who this file is about".
- **A small engineering firm** gets a private document assistant with logins. It sees no levels, no
  labels, no cases and no custodian warnings.

Every answer can be changed later under **Admin → Organisation**. **Only screens and words change.
The access rules underneath are identical for every customer.**

## 2. Goals, in order

1. **Police demo ready.** A fresh appliance set up as "Police service" looks like a police product:
   Protected A/B/C, police roles and labels, internal investigations, and a custodian appointed, all
   in five minutes.
2. **Simple customers never see machinery they don't use.** Today every account sees "My cases";
   admins see "Case types" and a "No custodian assigned" warning; creators see "Restrict to…". For a
   company with no confidential matters, that looks broken or complicated.
3. **Other industries read naturally.** The words match their world, and the starter set matches
   their usual roles and kinds of file.

## 3. What gets built

### 3.1 The organisation profile (one record)

Stored in the existing `appliance_policies` table (key/value JSONB) under one key,
`appliance.profile`:

| Field | Meaning | Example (police / school / general) |
|---|---|---|
| `organisation_name` | Shown in the top bar and on the login page | "Northfield Police Service" |
| `industry` | Which pack was chosen | `police` / `education` / `general` |
| `features.restricted_cases` | Restricted cases on or off | on / on / **off** |
| `terms` | The words for the case vocabulary (§3.4) | police words / school words / police words (unused) |
| `first_run` | `pending`, `done` or `skipped` (and by whom, when) | `done` |

- `GET /api/appliance/profile` for any signed-in user: the name, features and terms only. Every
  screen needs them.
- `PUT /api/appliance/profile` is Administrators only and audited (`appliance.profile.updated`).

### 3.2 The first run (wizard)

- **When it appears:** right after the first administrator finishes the forced password change and
  two-factor enrolment (the existing bootstrap path; still no default credentials). It runs while
  `first_run` is `pending`.
- **Pages:**
  1. **Organisation:** the name.
  2. **Industry:** six choices, each with a one-line description.
  3. **Confidential matters:** yes or no. The industry pre-selects it: police, school and law say yes;
     general says no.
  4. **Starter set:** a review screen listing exactly what will be created, each item with a
     checkbox and editable names:
     - the level names, and which levels are hidden;
     - labels, open or need-to-know;
     - roles, with their levels, labels and permissions;
     - kinds of case (case types) and their review periods.
     **Nothing is created silently** (Q-27).
  5. **Custodian:** only if confidential matters is yes. Choose an existing user, create one, or
     "Later". "Later" is recorded, and the dashboard warning stays until one exists (Q-5
     safeguard 1).
  6. **Summary:** what was created, and where to change it.
- **How it applies:** through the **same audited code paths** the admin screens use (create label,
  create role, set levels, create case type, rename level, hide level). No back door, and every item
  appears in the audit log as the administrator's action.
- **Skip:** "Set up later" leaves today's defaults: the police level names, nothing created,
  restricted cases on. `first_run = skipped`, and it's reachable again from Admin → Organisation.

### 3.3 The restricted-cases switch

When `features.restricted_cases` is **off**:
- **Hidden:**
  - My cases (nav and Tools);
  - Admin → Case types;
  - Admin → Restricted cases;
  - "Restrict to…" on web upload and desktop;
  - the "No custodian assigned" dashboard warning;
  - `cases.create` and `cases.custodian` in the role editor's permission list;
  - case notices.
- **Server:** creating a case is refused with *"Restricted cases are turned off on this appliance."*
  Every enforcement path is unchanged: a document in no case is unaffected by cases.
- **Turning it off is refused while any case is open, closed or archived** (decision 2). Hiding a
  live case's screens would strand its members and its custodian.
- **Turning it back on** restores everything, and the custodian warning returns if there's no
  custodian.

**Labels and levels need no switch:**
- With **no labels created**, no label picker appears (already true on upload; to be checked on every
  surface).
- With **one visible level**, the level picker disappears and every document gets that level (Q-26
  hiding already exists; the single-level case still needs its picker hidden).

### 3.4 The words (terminology packs)

A small dictionary of the **case vocabulary only**. Every screen and notice reads it through one
`useTerms()` hook; there are no hard-coded "case" strings in the case screens.

| Key | Police | School division | Shipping / logistics | Law firm | HR / payroll | General |
|---|---|---|---|---|---|---|
| case / cases | Case / Cases | Confidential file / files | Claim / Claims | Matter / Matters | File / Files | Restricted folder / folders |
| My cases | My cases | My confidential files | My claims | My matters | My files | My restricted folders |
| case type | Case type | Kind of file | Claim type | Matter type | File type | Folder type |
| owner | Owner | File lead | Claim owner | Responsible lawyer | File owner | Owner |
| deputy | Deputy | Backup lead | Deputy owner | Supervising lawyer | Backup | Backup owner |
| members | Members | People on this file | Claim team | Matter team | People on this file | Members |
| subjects | Subjects | Who this file is about | Involved parties | Adverse / conflicted parties | Who this file is about | Excluded people |
| custodian | Custodian | Privacy officer | Compliance lead | Records / conflicts officer | HR records lead | Custodian |
| restricted | Restricted | Confidential | Restricted | Walled | Confidential | Restricted |

- **Not translated:** level names (they are already renameable data, AC3a), label names (data), and
  everything outside the case vocabulary.
- **The locked wordings stay locked** (WP-UX2 §3-δ). "No compartment change" and the identical refusal
  sentences are untouched. The server's refusal sentences ("case not found", "Restricted cases need
  a custodian…") stay **byte-identical on the wire** for every customer, so the uniform-404 checks
  and checkpoints keep working. **The UI shows the customer's word in their place** (decision 3).
  Because missing and forbidden produce the same server sentence, they produce the same displayed
  sentence too: still no oracle.

### 3.5 Starter packs (data, not code)

Six JSON files under `backend/kuloko_api/starter_packs/`, built from AC0 §10a. Each is plain data an
administrator can untick or rename in the wizard:

| Pack | Levels shown | Labels | Roles | Kinds of case | Restricted cases |
|---|---|---|---|---|---|
| **Police** (demo) | Unclassified, Protected A, B, C | Patrol (open), Major Crime, Professional Standards (need-to-know) | Constable · Detective · Major Crime Supervisor (+create) · Records Officer (custodian, holds) · Analyst | Internal investigation · Major crime · Informant handling | on |
| **School division** | General, Sensitive | Curriculum (open), Student Support, Staff (need-to-know) | Teacher · Counsellor (+create) · Principal (+create) · Privacy Officer (custodian) | Staff conduct complaint · Safeguarding concern · Special-needs file · Student discipline | on |
| **Shipping / logistics** | Internal, Confidential, Restricted | Operations, Chartering, Finance, Crewing, Customs (open), Legal (need-to-know) | Dispatcher · Claims Handler (+create) · Finance Analyst · Compliance Lead (custodian) | Cargo claim · Theft inquiry · Customs audit · Safety incident | on |
| **Law firm** | Public, Confidential, Privileged | Litigation, Corporate, Finance (open) | Associate · Partner (+create) · Records/Conflicts Officer (custodian) | Matter · Conflict wall | on |
| **HR / payroll bureau** | Internal, Confidential | HR, Payroll, Finance (open) | HR Generalist · HR Manager (+create) · Payroll Clerk · HR Records Lead (custodian) | Workplace investigation · Accommodation · Grievance | on |
| **General business** | **Internal only** (others hidden) | none | Staff · Administrators | none | **off** |

### 3.6 Admin → Organisation (new page, Administrators only)

Shows the profile (name, industry, features, terms) with:
- **Change industry words:** picks another terms pack. Nothing else changes, and nothing is
  created.
- **Turn restricted cases on or off:** §3.3 rules.
- **Run the starter set again:** the wizard's page 4 only. It creates only what's ticked and never
  deletes or renames what exists (additive rule).

### 3.7 Appliances that already have data

**No first run** on an appliance that already has documents or more than one user: Mike's box, the
workstation stacks and the QA box. Migration 0034 writes the profile as **Police, restricted cases
on, `first_run = skipped`**, which is exactly today's behaviour. An administrator can still change it
under Admin → Organisation.

## 4. Order of work (decision 1): split for the demo

**AC5F-1 — demo-critical (police first):**
1. Migration 0034: the profile key; Police defaults on existing appliances.
2. Profile API; the restricted-cases switch (§3.3) on server, web and desktop.
3. The first-run wizard with the **Police** and **General business** packs.
4. Custodian step (Q-5 safeguard 1).
5. Admin → Organisation (profile, switch, re-run).
6. Organisation name in the top bar and on the login page.
7. Single-level: no level picker.

**AC5F-2 — other industries:**
1. The terms dictionary and `useTerms()` across the case screens, notices and desktop.
2. The School, Shipping, Law and HR packs.
3. The UI mapping of fixed refusal sentences to the customer's word.
4. Wireframe update.

AC5F-1 alone is enough for the police demo, and for showing a "general business" appliance that
has no case machinery.

## 5. Out of scope (recorded)

- **Upload extra fields per role** (case number, B/L number, matter number; §10a row 4). That's its own
  WP, after AC7.
- **Folders** (unrestricted cases) and the case filter: AC7.
- **Data-driven rules** ("Ops sees its own region", AC0 §10a "Where it strains").
- **Translating the whole UI** into another language. This is the case vocabulary only.
- **Per-customer branding** beyond the organisation name (logos, colours).

## 6. Acceptance

**AC5F-1:**
- **Fresh appliance, Police:** after the wizard, the audit log shows each created item as the
  administrator's action. My cases, Case types and Restricted cases exist. The custodian chosen holds
  `cases.custodian`, and no warning shows.
- **Fresh appliance, General business:** no My cases, no Case types, no Restricted cases, no
  "Restrict to…", no custodian warning, no case permissions in the role editor. One level and no level
  picker on upload. Creating a case through the API is refused with the off sentence. **Positive
  control:** the same calls succeed with the switch on.
- **Switching off with a live case** is refused. After every case is retired, it succeeds.
- **Existing appliance after migration 0034:** behaviour identical to before. The suite, the eval
  gate and the AC/C checkpoints are unchanged.
- **Screenshots** of every changed screen at desktop and phone width, before reporting done.

**AC5F-2:**
- Every case screen, notice and desktop control shows the pack's words.
- The server refusals are byte-identical across packs, and the displayed sentence is identical for
  missing and forbidden.

## 7. Commits

`WP-AC5F-1: first run, organisation profile, restricted-cases switch` and
`WP-AC5F-2: industry words and starter packs`.

## 8. The police demo, specifically

Regardless of AC5F timing, the demo needs:
- **a fresh appliance or a clean database** set up with the Police pack, so it shows
  Protected A/B/C, police roles and an internal-investigation case;
- **seeded demo content:** a few documents at each level, one restricted case with two members and a
  subject, and a custodian;
- **two browser windows:** an investigator who sees the case, and an outsider who gets
  "case not found";
- **the UI review fixes** (`a89badf`) on the box.

A demo run-sheet can be written once the date is known.

## 9. Decisions needed

1. **Split:** AC5F-1 (police demo and the switch) first, then AC5F-2 (other industries' words and
   packs)? **Recommended: yes.**
2. **Turning restricted cases off while a case exists:** refuse until every case is retired, or allow
   and hide? **Recommended: refuse.** Hiding a live case would strand its members.
3. **Refusal sentences with another industry's words:** keep the server sentence fixed and show the
   customer's word in the UI, or change the server sentence per appliance? **Recommended: fixed on the
   server, translated in the UI.** The checks and checkpoints keep working, and there's still no
   oracle.
4. **The case code prefix "RC-":** keep it for every industry, or a prefix per pack (e.g. "CF-" for
   confidential file)? **Recommended: keep "RC-".** It is a random reference, and changing it touches
   the handle format and every checkpoint.
5. **Existing appliances:** no first run; treated as Police with cases on? **Recommended: yes.**
6. **The six industries in the first list:** Police, School division, Shipping/logistics, Law firm,
   HR/payroll bureau, General business. Add or drop any?
7. **Where the profile is changed later:** a new Admin → Organisation page, Administrators only?
   **Recommended: yes.**
