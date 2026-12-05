# WP-AC5 — Restricted cases: documents only named people can see

**Status:** **LOCKED — Tery 2026-11-04: 1 split; 2 leave the history re-check for now; 3 as
recommended** (§10). **AC5a and AC5b BUILT (handoff §9a).** Everything else is locked
by the AC0 design (Tery's answers, ratified by Mub 2026-11-03). Assumptions:
`docs/WP-AC5_RestrictedCases_Assumptions_Confirmed.md` (cited as **A-n**): no STOP condition.
**Standing direction:** no backwards compatibility; never hard-delete; freeze, don't drop.
**Branch:** `temilson/access-control`.
**Depends on:** AC4 (built). Mike may verify AC3–AC5 together (Tery waived the per-WP wait).
**Source:** `WP-AC0_AccessControl_Design.md` §3, §4, §5, §7, §9, §14 row AC5; Q-1, Q-5, Q-7, Q-9,
Q-10, Q-11, Q-12, Q-14–Q-18, Q-20, Q-23.

---

## 1. Why this exists

Levels and labels are granted to **roles**. Some material must be limited to **named people**
regardless of role: an internal investigation of an officer, a workplace complaint, a sanctions
query. A role-based wall can't do that without making a new role per matter and still names the
matter to everyone who manages roles. A **restricted case** is a container whose documents are
visible only to its **members** (named users), on top of their level and labels.

## 2. Objective

1. **A restricted case's documents are visible only to its active members** — and only if they also
   hold the documents' level and every label (conjunctive; membership never grants a level or a
   label, variant g).
2. **Nobody else learns the case exists** — not administrators, not role managers, not label
   managers. A non-member's search, register, events, counts, audit view, holds and errors behave
   exactly as if the documents did not exist (D4).
3. **A custodian oversees without reading** (Q-5): sees every restricted case's handle, owner,
   members and state, never names or documents.
4. **Putting an existing document into a case copies it** (Q-7); the original is untouched, so the
   subject never sees anything vanish (variant b).

## 3. Locked decisions (AC0, Tery)

| Item | Decision |
|---|---|
| Model | `cases` (one table for restricted cases and later folders, Q-12), `case_types` (company-defined, Q-23: name, restricted or folder, review period, roles allowed), `case_type_roles`, `case_members` (soft removal; rows are the history), `case_subjects` (member-only; write-time guard, Q-18), `case_documents` (native/copy/moved, source identity + sha256), `notices`, `audit_log.scope_case_ids` |
| Predicate | `visible(P,d) ⇔ level ∧ labels ∧ rcases(d) ⊆ C(P)`; `C(u)` = restricted, state open or closed, active member. Agents: `C = ∅` (Q-14) |
| Code | one module `access.py` (hidden set incl. cases, `visible`, `visible_cases`, `audit_scope_filter`); grep pin: no `case_members`/`case_documents`/`document_labels`/`FROM cases` outside it and the writer routers |
| Restricted is immutable | set at creation from the type; a folder never becomes restricted (Q-12) |
| Handles | random, unique, not sequential (e.g. `RC-7F3K`); the case page is addressed by handle |
| Custodian | new slug `cases.custodian`, **not** seeded to Administrators (Q-5); sees handles/owner/members/state; **grants no reading** |
| New slugs | `cases.create`, `cases.custodian`; **the wireframe is updated in the same work** (Q-9) |
| Upload | "Restrict to…" lists open restricted cases you are an active member of, plus "New restricted case…" for `cases.create`; it reads **"Not restricted"** (Q-10); **no help text near it** (δ-8) |
| Copy-in | default copy (Q-7); move only when the original's uploader is a member; holds go on the copy |
| Label gap | the uploader is warned before submitting and the warning **names the members** who won't see it (Q-17) |
| Audit | rows touching a case carry `scope_case_ids`; non-members don't see them; custodians see handles with document names masked; members see names (Q-15) |
| Holds | per-document holds on case documents: owner and custodian only, others get "nonexistent"; a case-wide hold returns counts only (Q-16) |
| Notices | server notices through the existing bell (Q-20) to owner, deputy, members, custodians; names to members, handles to custodians |
| Custodian safeguards (Q-5) | (2) dashboard badge "No custodian assigned"; (3) no restricted case can be created until a custodian exists ("Restricted cases need a custodian. Ask your administrator.") |
| Out of AC5 | lifecycle (close/archive/reactivate/retire, review, owner continuity, emergency add — AC6, needs Mike's Q-6), first run (AC5F), folders and case filter (AC7) |

## 4. What to build (assuming decisions as proposed)

**AC5a — engine and API**
1. Migration `0032_cases`: the tables above; `audit_log.scope_case_ids`; slugs `cases.create`
   (seeded to Administrators) and `cases.custodian` (not seeded).
2. `access.py`: the hidden set = labels ∪ restricted cases not in `C(P)` (AC0 §3.4 SQL); per-document
   `visible` covering cases; every current caller of `hidden_document_names` / `document_tags`
   routes through it; the grep pin.
3. Cases API: create (type, name, deputy, members, subjects; blocked without a custodian), get by
   handle (members), add/remove member (owner/deputy; soft), subjects (write-time guard: a subject
   can never be added as a member).
4. Upload "Restrict to…": `case_id` on upload and Prep (contract v4, **API level 7**);
   `case_documents` row in the upload transaction; the label-gap warning endpoint (members who'd
   miss it, named to the uploader).
5. Copy-in: `POST /api/cases/{handle}/documents` copy (new identity, source recorded) or move
   (only if the original's uploader is a member).
6. Audit scoping: writes set `scope_case_ids`; the reader filters (members: names; custodians:
   handles, names masked; others: absent).
7. Holds gate (Q-16); brief re-check against the hidden set (A-10); custodian list endpoint (handles
   only); dashboard "No custodian assigned" badge.

**AC5b — screens**
8. Upload "Restrict to…" + "New restricted case…" inline + the label-gap warning; desktop the same.
9. **My cases** (members) and the case page by handle (members, subjects, documents, copy-in, access
   history); **Custodian → Restricted cases** (handles only); **Admin → Case types**.
10. Notices through the bell (web and desktop).
11. Wireframe and slug descriptions for `cases.create` / `cases.custodian` (Q-9).

## 5. Acceptance (`checkpoint_wp_ac5.sh`) — positive control before every negative

Members see case documents (search, register, download, events); a non-member with the same level
and labels sees **nothing**, with identical 404s and no count residue; an administrator who is not a
member sees nothing; a custodian sees the handle and members but no document or name; a subject can't
be added; a copy-in leaves the original visible to its uploader and the uploader's purge succeeds;
move refused when the uploader isn't a member; the label-gap warning names the right member; audit
rows absent for non-members, masked for custodians; holds on case documents refused for non-members
as nonexistent; no restricted case without a custodian; agents never cite a case document; the grep
pin is clean.

## 6. Commit

`WP-AC5a: restricted cases engine` and `WP-AC5b: case screens and notices`.

## 7. Size

AC5a is the largest backend WP so far (new tables, `access.py` and every caller, upload, copy-in,
audit scoping, holds). AC5b is large on screens.

## 10. Decisions — answered by Tery, 2026-11-04

1. **Split: yes** — AC5a engine and API, then AC5b screens and notices.
2. **History re-check: left for now** (not in AC5a; G-11 stays open).
3. **Custodian setup question: in AC5F's first run**; AC5 keeps safeguards 2 and 3.

The original options:

1. **Split:** AC5a engine + AC5b screens (proposed), or one WP.
2. **History re-check (Q-11):** re-check stored answers' citations at read time and silently drop
   ones no longer visible, in AC5a (proposed — case documents make it matter), or later.
3. **"Setup asks for a custodian" (Q-5 safeguard 1):** do it in AC5F's first run (proposed — the
   first run already asks the organisation questions), keeping AC5's safeguards 2 and 3; or add it
   to the bootstrap CLI now.
