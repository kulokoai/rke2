# Terminology audit: the access-control words

**Asked for by Tery, 2026-11-06:** "Are levels the same as labels? DAMN this is so confusing. Do a complete
audit of ALL these terms. We need terms that make sense to ANY industry, explained in ways any industry
understands."
**Audited against the code at `ad5438c`.** Display text only: the API, database, permission slugs and
audit event codes keep their names (`classification`, `compartment`, `group`). Changing those is not
proposed.
**Status: RULED by Tery, 2026-11-06.**
- Idea 1: **Sensitivity** ("sensitivity levels"); the person-side column reads **"Can see"**.
- Idea 2: **Topic**, with kinds **Unlisted** (was need-to-know) and **Listed** (was open).
- Idea 3: **Role** everywhere ("Roles & permissions").
- **Police keeps its own words for idea 1**: "Classification" for the document and "Clearance" for the person,
  through the AC5F-2 terms dictionary. Police uses Topic, Listed/Unlisted and Role like everyone else (the
  ruling named only Classification/Clearance).
- Locked item 7 ("No compartment change") is not touched by this ruling.

**BUILT 2026-11-06** (see handoff §9a "Terminology: Sensitivity, Topic, Role"). Proposal #7 ("All Users"
→ "Everyone") and the permission descriptions are server data and need a migration; not done.

---

## 1. The model in one paragraph (what the words have to carry)

A person sees a document only if **all three** of these let them through:

1. **How sensitive it is.** Every document has exactly one sensitivity (today "level"/"classification"). A person
   can see it only if one of their roles is allowed that sensitivity. *Allowed sensitivities are a set, not a
   ladder:* being allowed "Protected C" does not by itself allow "Protected B" (WP-AC3a).
2. **What it is about.** A document may carry need-to-know tags (today "labels"/"compartments"). A person
   needs **every** tag on it, through their roles. Most documents have none.
3. **Whose it is.** A document may be put in a restricted case. Then only the people named on that case see
   it. Being on a case never lifts rule 1 or 2.

Plus **roles** (today "groups"), which bundle what a person may *do* (permissions) and see (sensitivities
and tags), and the **custodian**, who looks after cases without reading them.

**One picture that works in every industry:** a building.
- **Sensitivity** = which **floors** your badge opens.
- **Tags** = which **locked rooms** on those floors you have a key to.
- **A restricted case** = a **guest list** for one meeting room. Being on the list doesn't get you onto a
  floor your badge doesn't open.

---

## 2. What the screens say today

### 2.1 Idea 1: how sensitive a document is. *Five words for one idea.*

| Word | Where people meet it |
|---|---|
| **Level** | Wizard step 4 ("Base level…", "In use"); help panel "Levels"; Agent Studio ("most sensitive of the levels…"); Workflow ("choose the lowest level that fits") |
| **Classification** | Upload field "Classification:"; Documents filter "All classifications"; document details; chat answer badge; prompts; workflows; photo results; Groups permission category "Classification" |
| **Clearance** | Groups: "Clearance granted to members", "Rename clearance levels"; Users table column "Clearance"; dashboard "Visible at your clearance"; "Defaults to your clearance"; "above your current clearance" |
| **Clearance ceiling** | Groups: "permissions and clearance ceiling are fixed by seed"; audit log "Changed a group's clearance ceiling" |
| **Cleared** | Prompts: "everyone cleared Protected B or higher" |

**Problems**
- Five words, and an admin can't tell they're one thing. Tery asked where levels are configured: the answer
  is a link called "Rename clearance levels" inside one group.
- "Classification" and "clearance" are government words. A school, shipping firm or HR bureau doesn't
  classify documents or clear people.
- "Level" alone is vague: level of what?
- **"Ceiling" and "or higher" are wrong**, not just unclear. Since WP-AC3a the allowed sensitivities are a set.
  `routers/prompts.py:67` checks `levels.holds_rank(row["rank"])`, the exact level. So someone allowed only C
  does *not* see a B prompt, but `lib/prompts/scope.ts:22` tells them they will.

### 2.2 Idea 2: what a document is about. *Two words, and the second is hidden from admins until the audit log.*

| Word | Where people meet it |
|---|---|
| **Label** | Menu "Labels"; upload field "Labels:"; Documents details; help; wizard |
| **Compartment** | Upload option **"No compartment change"** (locked, §3); audit log: "Created a compartment", "Granted … membership of compartment", "Retired a compartment"…; Groups: "Agent members change (compartment access only)" |
| **Need-to-know / Open** | The two kinds of label |

**Problems**
- **"Levels" and "Labels" differ by two letters** and sit side by side in the Groups screen, the wizard and
  the help. That's the confusion Tery hit. Every page that teaches one now has to say "not the other".
- "Label" already means other things on the same screens: a field's label, a level's "display label",
  "Relabelled".
- **"Open" reads as "anyone can see it".** It means the *name* is public and anyone may file under it, but
  only the tag's roles see the documents. I got this wrong myself in the first help draft (corrected and
  pinned by a test on 2026-11-05). If its author misreads it, so will a customer.
- The upload screen says "Labels:" with an option "No compartment change": two words on one control.

### 2.3 Idea 3: roles. *Two words for one idea, on the same pages.*

| Word | Where people meet it |
|---|---|
| **Group** | Menu "Groups"; page "Groups & Permissions"; heading "Security Groups"; list "Groups"; Users column "Groups"; Labels "Grant a group…", "No group holds this label"; Models "only members of the groups you pick"; sidebar "Users, groups, models, audit" |
| **Role** | Wizard step "Roles" and its "Sees:" lines; Case types "Roles that may create it"; help "A role (shown here as a **group**)" |

**Problem:** the help has to apologise for the screen. "Group" says nothing about what it does. "Role" says
it's a job, which is how every industry already thinks ("Constable", "Teacher", "Paralegal").

### 2.4 Restricted cases and the rest

| Idea | Words today | Verdict |
|---|---|---|
| Restricted case | Industry words since AC5F-2 (case / confidential file / claim / matter / file / folder). **But the wizard's step is called "Confidential matters"** for every industry. | Mostly good. Fix the wizard step. |
| Kind of case | Menu "Case types"; help "Kinds of case"; wizard "kinds of case" | Two names. Pick one. |
| Custodian | Industry words (Custodian / Privacy officer / Compliance lead / …) | Good |
| Owner, deputy, members, subjects | Industry words | Good. "Subjects" is the least obvious; the help covers it. |
| The everyone-group | "All Users" | Fine, but "Everyone" reads better beside "Base level: everyone…" |
| Base level | "Base level: everyone who signs in sees documents at this level" | Good after the 2026-11-05 rewrite. |
| Organisation set-up | Wizard steps "Organisation, Industry, Confidential matters, Starter set, Custodian, Finish" | "Industry" is odd for a police service or a school. |
| Permissions | "What members of this group can do" + category names | Fine. The category **"Classification"** goes with idea 1. |

---

## 3. What can't change without lifting a lock

Register `WP-UX2_DesignAudit_Kickoff.md` §3-δ:

- **Item 7: "No compartment change"** is the upload default, locked (UX1-δ). The point of the lock is that it
  must *not* read "None": choosing it keeps whatever tags the document already has, including ones the
  uploader can't see. That point survives a word swap ("No tag change"), but **the wording itself is locked.**
  Renaming idea 2 leaves this one option saying "compartment" until Tery and Mub explicitly lift item 7 for
  the word swap only.
- **Item 8: no explanatory help near the upload picker or "Restrict to…".** Renaming the field adds no
  explanation, so this is unaffected. The new names must be plain nouns, not hints.
- **Refusal sentences** ("case not found" etc.) stay byte-identical on the wire (AC5F decision 3). Untouched.

---

## 4. Proposal, for Tery to rule on

One word per idea, everywhere an admin or user reads it, the same in every industry. The industry still
supplies the *names*: the levels' names (Protected B / Confidential / Privileged), the tags' names (Major
Crime / Payroll), and the case words.

| # | Idea | Today | Proposed | Why |
|---|---|---|---|---|
| 1 | How sensitive a document is | level / classification / clearance / ceiling / cleared | **Sensitivity** (one document has one sensitivity; the list is "sensitivity levels") | Every industry has sensitive documents; few "classify" or "clear". It says what the thing *is*. |
| 2 | Need-to-know tag | label / compartment | **Topic** ("Payroll", "Major Crime", "Board") | A noun a school, a shipping firm and a police service all use. Sounds nothing like "sensitivity". |
| 2a | The two kinds | need-to-know / open | **Unlisted** / **Listed** | Says exactly what differs: whether people can see the name in the list. "Open" wrongly suggests open access. |
| 3 | Role | group / role | **Role** (menu "Roles"; page "Roles & permissions") | Ends the help's "a role (shown here as a group)" apology. |
| 4 | Kind of case | case type / kind of case | **Case type** (in industry words: "Matter type", "Claim type") | One name. It's already the menu item. |
| 5 | Wizard step 3 | "Confidential matters" | Industry words: "Restricted cases" / "Confidential files" / "Walled matters"… | Same words as the screens it turns on. |
| 6 | Wizard step 2 | "Industry" | **"Type of organisation"** | A police service isn't an industry. |
| 7 | Everyone-group | "All Users" | **"Everyone"** | Matches "Base level: everyone…". |

**How it reads afterwards**, one sentence per screen:
- **Upload:** "Sensitivity: Protected B · Topics: Major Crime".
- **Roles → Detective:** "Can see these sensitivity levels: Unclassified, Protected A, Protected B · Topics: Major
  Crime".
- **Users table:** column "Can see" (was "Clearance").
- **Prompts:** "Visible to: everyone who can see Protected B" (fixes the factual error).
- **Help, any industry:** "**Sensitivity**: how private a document is. Every document has one. **Topics**: what a
  document is about, for need-to-know material. Most documents have none. **Restricted cases**: a named
  list of people for one piece of work. A person needs all three to line up."

**Where sensitivity levels get set up** gets its own visible home. Today it's a link inside one group.
Proposed: a **"Sensitivity levels"** card at the top of Roles & permissions (rename, describe, hide/unhide),
with the help saying so. No new screen, no new route.

### Alternatives considered

| For | Rejected | Why not |
|---|---|---|
| 1 | Classification (keep) | Government word; it's the reason a school would need translating. |
| 1 | Level (keep) | Vague, and too close to "Labels". |
| 1 | Clearance | Describes the person, not the document. That's why the UI ended up with both. |
| 1 | Security level | Fine, but "security" suggests IT security / passwords on an appliance UI. |
| 2 | Compartment | Intelligence-community word; only police would know it. |
| 2 | Department / Team | Close, but tags often aren't teams ("Informants", "Board", "Payroll"). |
| 2 | Tag | Sounds casual/optional, like a blog. This one is an access rule. |
| 2 | Subject | Already used: a case's subjects. |
| 3 | Group | Says nothing. "Role" is how every industry names jobs. |

### Should police keep its own words?

The terms dictionary from AC5F-2 could show a police service "Classification" and "Clearance" while everyone
else sees "Sensitivity". **Recommended: no.** Police level *names* stay Protected A/B/C, so an officer still
reads "Sensitivity: Protected B", which is clear. And one vocabulary means one manual, one help text and
one set of screenshots. But it's Tery's call.

---

## 5. Size of the change, once ruled

- **Display text only**, across roughly 80 visible strings in `ui/src` (upload, documents, groups/roles, users, labels/topics,
  wizard, help, prompts, workflows, agents, dashboard, audit-log descriptions, menu). Web and desktop share
  the components.
- Help examples are rebuilt from the appliance's **live** level and topic names, with an example set per
  industry (the change agreed on 2026-11-06, which this audit paused).
- The wireframe `Kuloko_UI_Prototype_v2_1.html` gets the same words (it's the spec).
- Tests that assert old strings get updated. A vitest check that **no visible string says "clearance",
  "classification", "compartment" or "group"** (outside the locked item 7) stops them drifting back.
- **Not changed:** API fields, permission slugs (`compartments.manage` etc. stay; they're seeded from the
  wireframe), audit event codes, database, refusal sentences, locked item 7 (unless lifted).
- The prompt scope sentence (§2.1) is a factual bug and is fixed whatever the naming decision.
