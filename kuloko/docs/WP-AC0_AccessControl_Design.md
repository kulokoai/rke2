# WP-AC0 — Access control: labels, roles and restricted cases (DESIGN — PROPOSED)

**Status: LOCKED — ratified by Mub, 2026-11-03** (relayed by Tery). **Q-6 still needs Mike's
sign-off**; it gates only AC6. Design only: **nothing in this document is built.** §15 records each
answer. Three departed from the first recommendation:
- **levels are tags, not a ladder** (Q-3);
- **the overwrite fix rides with unique IDs** (Q-13);
- **case types are company-defined** (Q-23).
**Branch:** `temilson/video-image-handling2` @ `b3dd756` at writing. Commit locally only. Never push.
**Evidence:** `docs/WP-AC0_Assumptions_Confirmed.md` (cited below as **AC-§n**). Every claim about
today's code is cited there with `file:line`.
**Brief:** the kickoff pasted into this session ("access-control redesign, design only"). Its §3
options and §2 variants are answered in §2 and §5.

---

### In plain words

- **Levels** (Protected A/B/C, or whatever a company calls them) and **department tags** (HR,
  Payroll…) are handed out through **roles**. You see a file only if you hold its level and all of
  its tags.
- **For anything sensitive, make a restricted case:** a named list of people with an owner. Only
  those people see the case's files. Everyone else sees nothing, not even that it exists. That
  includes administrators. Companies define their own **case types** (investigation, claim,
  matter…).
- **The list says who is allowed in, never who is kept out.** An "exclude Smith" list would let in
  everyone nobody thought of, and would itself reveal the investigation.
- **A records custodian can let someone in during an emergency.** It is never silent: a reason is
  required, and the owner and members are told.
- **Building it starts by fixing what the code review found:** search hints, and same-name uploads
  that reveal or overwrite hidden files.

---

## 0. The answer in one page

**Recommendation: option 4 (restricted cases), built on a label engine, and carrying today's
compartments forward as labels.** Every document is checked by **one predicate**:

```
visible(P, d)  ⇔  level(d) ∈ Lv(P)                  levels       — tags (Q-3), one per document
               ∧  labels(d) ⊆ L(P)                  labels       — small, governed, granted to roles
               ∧  restricted_cases(d) ⊆ C(P)        cases        — named users, owned, with a lifecycle
```

- **Levels** (Protected A/B/C, or Internal/Confidential/Restricted) become **tags a role holds**.
  Holding B no longer implies holding A (Q-3). They are still enforced physically: search looks only
  in the collections of levels you hold.
- **Labels** are a short, curated list (HR, Payroll, Finance, Major Investigations). Roles grant them
  (a role *is* today's group). Today's compartments become **need-to-know labels**, which keeps
  their current behaviour byte-for-byte.
- **Restricted cases** carry the "who": an owner, a deputy, a member list of **named users**, a state,
  and a review date. "Restrict to…" at upload picks a case you belong to or creates one inline. That
  gives the uploader "only these people" without a list on every file.

**Five things the code changed about the brief** (all detailed in the assumptions doc):

1. **Compartments are a post-filter today, not a Qdrant pre-filter** (AC-§3). Each collection is
   fetched 30 deep per leg, so a large hidden case can push every visible result out of the fetch
   window. Smith asking about himself would then get a different answer from anyone else. **The
   design fixes this by pushing Postgres's decision down into the Qdrant query**, without moving
   access data into Qdrant (§3.4). Mub's C1-α ruling (Postgres is the authority) is kept.
2. **Compartments are already shaped like cases** (AC-§2). D1 defines them as case containers, and
   the locked brief's worked example *is* the Smith scenario. What they lack is user-level membership,
   an owner, a review date, and more than one per document. That is why the design adds cases beside
   them rather than mutating a hand-verified mechanism (§2).
3. **Document identity is the file name** (AC-§15). A same-name upload either refuses, which is an
   oracle, or overwrites, which is destruction. **Variant (h) cannot be solved without a per-upload
   identity** (§5-h). That fix also closes a live integrity defect that is already logged (AC-§12
   G-1, audit K-3).
4. **Break-glass conflicts with a ratified decision** (AC-§10). Mub and Mike ratified "no bypass"
   on 2026-08-01. The design meets variant (f) inside that procedure (§7.4).
5. **The surface sweep found eleven live gaps**, six of them already logged in the 2026-10-02
   security audit and still open (AC-§12). §4 says which WP closes each.

---

## 1. Where we start

| Axis | Today | Enforced by | Pre- or post-filter |
|---|---|---|---|
| Capability | slugs, union across groups, Redis-cached with a global version bump | `rbac.require` | n/a |
| Clearance | max ceiling across groups; ranks 0–3 | `allowed_collections` (one collection per rung) | **pre** (physical) |
| Compartment | one tag per document (PK), group-granted, uncached | `_drop_uncovered` after the RRF merge (`retrieval.py:445`); `hidden_document_names` for listings | **post** |
| Faces | payload labels copied at ingest | Qdrant `access_filter` + video post-check | pre (payload), plus post |

Groups already bundle slugs, a ceiling and compartment grants (AC-§14), so they *are* roles. The UI
has a notification bell, shared by the web and desktop apps, that reports only the user's **own**
work. Nothing on the server can tell one user about another user's action (AC-B-8).

---

## 2. Options, reasoned

| # | Option | Keeps Smith out by | Fails how | Verdict |
|---|---|---|---|---|
| 1 | A one-off label per case | only investigators hold `HR-Case-0412` | Labels pile up with no owner or end; pickers fill; who-can-see becomes "who is in which role that holds which label" | **No** as an admin model. **Yes as the engine**: see 4b |
| 2 | Per-document allow-list | the uploader picks users per file | 40 files means 40 lists, and they drift (SharePoint broken inheritance) | **No.** A one-document restricted case *is* option 2, with an owner and a lifecycle |
| 3 | Per-document exclusion | Smith named on a deny-list | Fails open (partner, new hire, second account), and the list names the subject | **No** as the rule. Kept only as a member-only **write-time guard** (§3.1, "subject") |
| 4 | Restricted cases, as briefed | case membership, `restricted_case_id` in the payload | Right object. The payload half fails open (AC-§5), and the brief leaves open what happens to compartments, to existing documents assigned later, and to same-name uploads | **Yes, amended →** |
| **4b** | **Restricted cases on a label engine** (recommended) | case membership, decided in Postgres, pushed into the Qdrant query | Needs a per-upload document identity to close (h) cleanly (§5-h) | **Recommended** |
| 5 | Policy engine (OpenFGA, Cedar, OPA) | rules | A new service, harder to prove no-oracle, and fails "does a 5-user appliance need this?" | **No** |
| 6 | Extend compartments in place (user membership, owner, review, many per document) | the same as 4b | It mutates a locked, hand-verified mechanism that six checkpoints and the eval leak gate pin. Group membership (D5) is load-bearing in those tests. Mixing group and user membership on one object makes "who can see this?" two questions | **No.** Convert compartments to labels and start cases clean |

**Why 4b and not 4 as written.**
- At the engine level a restricted case is **just another tag the user must hold**. Its holders are
  its members. So the predicate stays one subset test, and Mub's "everything is a label" holds where
  it matters: in enforcement.
- At the admin level a case is a **typed object** with an owner, members, a state and a review date.
  That is what stops option 1's sprawl.
- The payload field the brief proposed would make Qdrant the authority for case assignment, and
  Qdrant cannot be written in the same transaction as Postgres. So the design keeps Postgres as the
  authority and *tells* Qdrant what to exclude on every query (§3.4).

**What option 4 gets right and keeps.**
- Membership lives in one place.
- Grants go on the container, not on each item.
- An allow-list, never a deny-list.
- An owner, a review date and a lifecycle for every restricted object.
- Labels stay a small, curated taxonomy.

These are the practices the brief cites (§4 there), checked against sources in §16.

---

## 3. The model

### 3.1 Vocabulary

| Term | Is | Granted to | Names visible to |
|---|---|---|---|
| **Level** | Unclassified, Protected A/B/C, renameable per customer. **Exactly one per document.** A **tag**, not a rung (Q-3): a role holds a *set* of levels. The rank stays only for display order, the upload default, and the "less sensitive needs `classification.downgrade`" rule (Q-25) | roles, as a set | everyone (level names are public, as today) |
| **Label: open** | Department or function: HR, Payroll, Finance, Major Investigations (#20). Zero or more per document | roles | anyone who can assign labels |
| **Label: need-to-know** | A standing wall whose *name* is itself sensitive. **Every existing compartment becomes one** | roles | holders and label managers only (today's compartment rule, δ-2/δ-8) |
| **Role** | Today's group: slugs + a set of levels + labels + case types it may create + an upload profile | users | role managers |
| **Case** | A container with a name, an optional external case number (#17), an owner and a state. **Unrestricted** = a folder that changes no one's access | — | anyone who can see one of its documents |
| **Restricted case** | A case whose documents are visible only to its **members** | named **users** only, never roles or agents | members (by name), custodians (by opaque handle) |
| **Owner / deputy** | Members who manage membership and lifecycle. A deputy keeps the case from being orphaned | — | members |
| **Subject** | Optional, member-only list of people who must never become members. Checked **on write**, never part of the predicate | — | members |
| **Custodian** | Holder of `cases.custodian`. Sees every restricted case's handle, owner, members and state. Appoints owners, archives and reactivates, adds members in an emergency. **Is not a reader** | — | — |

### 3.2 The predicate

For principal P and document identity d, with g = `parent_of(d)` (split pages inherit, as today):

```
visible(P, d) ⇔ levels(d, g) ⊆ Lv(P)          (a page's level is its parent's, as today)
              ∧ labels(d) ∪ labels(g) ⊆ L(P)
              ∧ rcases(d) ∪ rcases(g) ⊆ C(P)

rcases(x) = { c : x is actively assigned to c, c.restricted, c.state ≠ retired }

User u:       Lv(u) = { lowest level } ∪ { v : some role of u grants v }
                        (the lowest level stays implicit for everyone, as the "floor" is today)
              L(u)  = { l : l.active, some role of u grants l }
              C(u)  = { c : c.restricted, c.state ∈ {open, closed}, u is an active member of c }

Agent run:    Lv = Lv(a) ∩ Lv(u)              (replaces the min() two-point rule)
(agent a,     L  = L(a) ∩ L(u)                (C4's intersection, carried over)
 invoker u)   C  = ∅                          (v1: agents never see restricted-case documents, Q-14)
```

**Levels as tags (Q-3) touch every rank comparison in the code today.** Each one becomes "is this
level in the held set". The build WP must change all of them **together**, and a grep pin forbids a
leftover `rank <=`. From the two sweeps:
- `retrieval.allowed_collections`
- `rbac.effective_clearance` (becomes `effective_levels`)
- `documents.document_rank` and every gate that uses it: download, governance, details, register
- `purge`
- `provenance`
- `query_filters.resolve_allowed_sources`
- the upload resolver in `gateway.py:574-626` and Prep `bootstrap`/`token`
- agents: creation ceiling, run-time `min()`, and brief `findings_withheld`
- `prompts.prompt_visible`
- workflows' classification check
- the faces `access_filter`: `classification_rank lte` becomes `classification_code` in the held
  set, which needs a new payload index
- the compartment documents and retag clearance splits
- `/api/classifications` (`ceiling`, `can_downgrade`)
- the users list's clearance column

~~**The migration preserves access exactly.** Each group's ceiling becomes a grant of every level at
or below it.~~ **Changed by Tery, 2026-11-04:** each group's ceiling becomes a grant of **that level
only** (Tery, 2026-11-04: "We have NO valid data in the database. I don't see the need for backwards compat."). ~~The role screen then **warns** when a role holds a level but not the ones below it:
"This role can see Protected B but not Protected A — intended?"~~ **Removed by Tery, 2026-11-04:
skipping a level is not suspicious** (levels are renamed per company, and a company may hold a more
sensitive level without a less sensitive one on purpose). No warning is shown.

**No special cases, by construction.**
- There is no uploader exception; variant (b) is solved by copying instead (§5-b).
- There is no owner exception, because owners are members.
- There is no custodian exception, because custodians are not members until added, and adding is
  loud.
- There is no administrator exception.

**States darken, never widen.** A dormant label has no holders, so its documents go dark to everyone.
An archived case has no reader, so its documents also go dark. Both match C3-α/C6, and neither is a
trapdoor: both are reversible by an audited action.

**Conjunctive everywhere.** A document in two restricted cases is visible only to people in both
(variant d). A member who lacks one of a document's labels does not see it (variant g). Adding a tag
only ever narrows.

### 3.3 Data model (additive sketch — illustrative, not a migration)

**Reused, unchanged in meaning:**
- `classifications`: levels. `rank` stays, now meaning display order only.
- `groups`, `group_members` and `group_permissions`: roles.
- `group_compartments`: role → label grants.

**Reused, frozen:** `group_classifications` (one ceiling per group). It is backfilled into
`group_levels`, then the app role loses write access to it.

**Reused, one additive column:** `compartments` becomes the **label** table. It gains
`visibility text NOT NULL DEFAULT 'need_to_know' CHECK (visibility IN ('open','need_to_know'))`.
Every existing row keeps today's behaviour. New department labels are created `open`. The UI calls
them labels; the table keeps its name (additive rule).

**New tables:**

| Table | Key columns | Notes |
|---|---|---|
| `document_labels` | `(document_name, compartment_id)` PK; `tagged_by`, `tagged_at` | Many labels per document. Backfilled from `document_compartments`, which is then **frozen**: the app role loses INSERT/UPDATE. That honours D3's "a separate table, never a relaxation" wording (§11) |
| `group_levels` | `(group_id, classification_id)` PK; `granted_by`, `granted_at` | Levels as tags (Q-3). Backfilled from each group's ceiling as "every level at or below it", so day-one access is identical |
| `case_types` | `id`; `name` ("Internal investigation", "Insurance claim", "Customs query"); `restricted bool`; `extra_fields jsonb` (claim no., policy no., B/L no.); `review_interval_days`; `active`; `created_*` | **Company-defined** (Q-23). Industry starter sets ship as data. Configured by `groups.manage` holders, since a type decides which roles may create it |
| `case_type_roles` | `(case_type_id, group_id)` PK | Which roles may create cases of that type. They also need `cases.create` |
| `cases` | `id`; `case_type_id`; `handle` (random, unique, e.g. `RC-7F3K`; **not sequential**); `name`; `restricted` (copied from the type at creation, **immutable after insert**, enforced by column grant as `0004` does for `rank`); `state` ∈ open/closed/archived/retired; `owner_user_id`; `deputy_user_id`; `review_due`; `case_number` (external reference, #17); `extra jsonb` (the type's field values); `created_*`, `closed_*`, `archived_*`, `retired_*` | One table for folders and restricted cases (Q-12). Every read goes through one helper (§3.6). **Case-type names are not secret, but a case's field values are**: shown only to members |
| `case_members` | `id`; `case_id`; `user_id`; `added_by`; `added_at`; `added_reason` (**required for custodian adds**); `emergency bool`; `removed_at`; `removed_by` | Soft-removal only. Active = `removed_at IS NULL`, with a partial unique index on `(case_id, user_id)`. The rows *are* the history of who could see the case when |
| `case_subjects` | `case_id`, `user_id`, `added_*`, `removed_*` | Member-only. Write-time guard |
| `case_documents` | `case_id`; `document_name`; `mode` ∈ native/copy/moved; `source_document_name`; `source_sha256`; `assigned_*`; `removed_*` | Many-to-many (variant d). Copy provenance survives a purge of the original |
| `notices` | `id`, `recipient_user_id`, `kind`, `case_id` (nullable), `body jsonb`, `created_at`, `read_at` | Server-side notices, fetched by **the existing bell** (`ui/src/lib/notifications/store.ts`, web and desktop) as a new source, under its existing no-oracle rules (AC-B-8). A table and an endpoint, not a service, not a second bell |
| `role_upload_profiles` | `group_id` PK; `default_label_ids`; `document_types`; `extra_fields jsonb` (e.g. case number required) | INGEST direction (Mub's third bullet) |
| `documents` | `document_name` PK (the identity), `display_name`, `first_uploaded_by`, `first_uploaded_at` | **Q-8.** Identity per upload; the display name is an attribute. Legacy rows get `display_name = document_name` |

**`audit_log` gains** `scope_case_ids uuid[] NULL` (additive; the app role stays INSERT/SELECT).
Rows that touch a restricted case or one of its documents carry it, so the audit reader can filter
(§4 row 10). **Case names are not written into audit detail**, only the case id and handle. Names
are joined at read time, and only for members.

### 3.4 Enforcement: Postgres decides, Qdrant is told

```
per query, per principal P:
  1. G  = grants(P)                       levels Lv (cached under the perms version key, like
                                          today's clearance), labels L and cases C (uncached)
  2. H  = hidden_documents(G)             one SQL statement (below)
  3. for each collection of a held level: dense leg, sparse leg (and the billing scroll) each carry
       "filter": {"must_not": [{"key": "document_name", "match": {"any": H}}]}
  4. post-check (kept):                   _drop_uncovered with the SAME predicate on what came back
       → expected to drop 0. If it drops anything, the result is still correct (dropped) and
         `access.prefilter_miss` is audited (case-scoped).
  5. rerank:                              unchanged; it permutes an already-filtered set
```

```sql
-- H: identities hidden from G (labels or restricted cases). Levels stay the collection fan-out.
SELECT dl.document_name
  FROM document_labels dl JOIN compartments l ON l.id = dl.compartment_id
 WHERE NOT (l.active AND dl.compartment_id = ANY(:L))
UNION
SELECT cd.document_name
  FROM case_documents cd JOIN cases k ON k.id = cd.case_id
 WHERE cd.removed_at IS NULL AND k.restricted AND k.state <> 'retired'
   AND NOT (k.id = ANY(:C))
```

**Why this shape.**

| Property | How it is met |
|---|---|
| **Correctness never depends on Qdrant** | Step 4 is Postgres-authoritative, exactly as `_drop_uncovered` is today. A lookup failure raises, and the gateway returns its audited 503 (fail closed, as today) |
| **No starvation, no rank leakage** | Hidden chunks never occupy one of the 30 per-leg slots, the 150 merge slots or the 60 rerank slots (AC-§3). RRF ranks no longer see hidden candidates |
| **No sync class of bug** (C1-α kept) | No access attribute is written to Qdrant. The only new payload field, `document_name`, is the chunk's governing document: the parent for split pages, itself otherwise. **It never changes after ingest** |
| **Membership changes need no reindex** | Label grants, case membership and case assignment are all Postgres rows. The next query sees them |
| **Default deny** | The filter is shaped `must_not`, but the *policy* is an allow-list. H is computed fresh from "what you hold" on every query, and a document's tags are written in the upload transaction **before** the pipeline sees it (`gateway.py:883-964`, extended to `case_documents`). No document is ever indexed before its access rows exist |
| **Does not rely on undocumented Qdrant behaviour** | `match.any` on a field every point carries. No reliance on `match.except` or `must_not` behaviour for missing fields (AC-§4) |

**What it costs.**
- A flow patch through `scripts/` (CLAUDE.md §7.4) stamps `document_name` on new chunks. It is a
  copy of `parent_of(source)`; the flow already computes the split.
- A one-off job backfills existing points with `set_payload`, scrolling by `source`. No re-embed.
- A keyword payload index on `document_name` is added to each document collection, which is an
  online operation.
- Until the backfill finishes, step 3 pushes down on `source` (this catches parents and unsplit
  documents) and step 4 catches pages.

**Size.**
- |H| is the number of documents a viewer cannot see because of labels or cases. **It depends on the
  viewer, not the query**, so it is not a per-query oracle (§13 R-9).
- At 5-user appliance scale (≤ ~20k documents) expect |H| in the low thousands, about 80 KB of
  filter per request at 2,000 identities.
- **Measure in AC1 (T-perf).** If it bites, the fallback is a payload copy of labels written
  **tighten-first, loosen-last** (Qdrant before Postgres when adding, Postgres before Qdrant when
  removing), so drift can only over-restrict. Step 4 stays regardless.

**Faces use the same predicate.**
- The face filter (`access_filter`, AC-B-3) gains the same `must_not document_name ∈ H` clause.
  Faces already store `source`; `document_name` is added for video faces and photo documents.
- The best-score/gap cut then runs on a pre-filtered list, which closes AC-B-4.
- **Face-import photos have no Postgres row** and therefore cannot carry a label or a case. Until
  they get one, a face import cannot be restricted. That is a constraint, stated, not a gap.

### 3.5 Revocation and caching

- **Label and case grants are resolved uncached**, as compartments are today (AC-§6).
- If profiling ever demands a cache, it goes under the existing `kuloko:perms:ver` key, and a test
  enumerates every grant writer and asserts each one bumps it.
- Sessions are unchanged: they are revalidated per request and deactivation revokes them.
- **An answer already streaming when a member is removed completes.** Retrieval happened before the
  removal. This is the same as today and is noted in §13 R-6.

### 3.6 Where the code lives (for the build WPs)

One module, `backend/kuloko_api/access.py`. `compartments.py` becomes a shim during migration. It
holds:
- `grants_for_user`
- `grants_for_agent_run`
- `hidden_documents`
- `qdrant_access_filter`
- `visible` (the direct-fetch gate: visibility **and** existence in one SQL, so a hidden name and a
  missing name do the same work; §4 row 18)
- `visible_cases(viewer, mode)`: members see names, custodians see handles, everyone else sees
  nothing
- `audit_scope_filter`

**Pin it** the way Part 11 pins slugs. A test greps the backend for `case_members`,
`case_documents`, `document_labels`, `document_compartments` and `FROM cases` outside `access.py`
and the writer routers, and fails on a hit. One predicate, provably.

---

## 4. Every surface

**Legend:** **H** = the hidden set from §3.4. **gate** = `access.visible`, which answers the identical
404. G-n are the live gaps in AC-§12; B-n are in AC-§B.

| # | Surface | Today | Under this design | Closes |
|---|---|---|---|---|
| 1 | Search and chat retrieval (dense, sparse, billing scroll) | Clearance by collection; compartments post-filtered after the merge | Collections unchanged; **pushdown of H on every leg and the scroll**; post-check kept | AC-§3 starvation |
| 2 | Chat answers, citations, SSE classification frame | Built from gated points; chips via `covered_compartment_labels` | Same. Label chips only for holders (C5 rule). A **case chip only for members**, showing the case name; non-members get no field at all | — |
| 3 | Reranker candidates | Reorders the post-filtered pool | Reorders a pre-filtered pool | — |
| 4 | Date and capture filters (`resolve_allowed_sources`) | Subtract `hidden_document_names` | Subtract H | — |
| 5 | Register list, `total`, `vector_total`, facets, freshness counts | After both guards | After H. Label facets only for held labels; a **case facet only for member cases** | — |
| 6 | Document details and per-document events | `_visible_gate`, 404 | gate | — |
| 7 | "My uploads" (session list, register by uploader) | Register filter | Unchanged for originals. **Copy-on-assign (§5-b) means an uploader's own document never vanishes** | variant b |
| 8 | Pipeline events feed | Compartment-only, filtered **after** `LIMIT`, global ids | **H and clearance in SQL before `LIMIT`**; the global `id` is replaced by an opaque, server-sealed cursor, so gaps carry nothing | G-6 |
| 9 | Prep status | Owner-only (Redis) | Unchanged | — |
| 10 | Audit log view and export | Unfiltered for `audit.view` | Rows with `scope_case_ids` are **absent** for non-members. **Custodians** see them with the handle, and with document names masked. **Members** see names. Other rows unchanged (Q-15) | G-7 (case half) |
| 11 | Notices, through the existing bell | The bell reports only the user's own work | Server notices go only to the owner, deputy, members and custodians. Names go to members, handles to custodians. The bell's existing rules (`store.ts:13-22`) apply | — |
| 12 | Dashboard and storage counters | Global; corpus counts deliberately absent | No case count on the admin dashboard; case counts only on the custodian screen. **Rule: any future corpus or storage counter is either global without per-document detail, or computed after H** | — |
| 13 | Face and video matches, face crop images | Payload pre-filter + video post-check; gap cut before the post-check | **H added to the face pre-filter**; the cut runs after filtering; video post-check kept | B-4 |
| 14 | Similar-document features | None exist (B-9) | Any future one must go through `classified_retrieve` and therefore the pushdown. Pinned by §3.6's grep test | — |
| 15 | Download and preview by guessed name or id (incl. `?inline`, `faces/images`) | Clearance **403**, compartment 404; the hidden path skips disk probes | gate: case and label refusals return the identical 404 and do equal work. **The clearance 403 is left as decided** (§11, Q-22) | — |
| 16 | **Same-name collision at upload** (web and Prep) | θ 404 oracle; clearance overwrite; sidecar deleted first; holds ignored | **A per-upload identity: never refuse, never overwrite a document you cannot see.** Replace means explicitly picking a *visible* document (§5-h) | G-1, G-2, G-8, G-10 |
| 17 | Autocomplete and pickers | Owner-candidates lists all users | The member, deputy and subject pickers list active users. Listing users is not an oracle. **The case picker lists only open cases you are an active member of** | — |
| 18 | Error bodies and timing | Mixed reasons; uneven paths | **Rules:** one 404 body for hidden and missing alike; the gate resolves visibility and existence in one query so both paths do the same work; refusal reasons never in responses; audit reasons stored but case-scoped | G-9 |
| 19 | Governance read and write | Clearance only | gate | G-4 |
| 20 | Legal holds (per-document GET/POST; compartment-wide hold) | Existence only, by C6-β design; the compartment hold returns every name | Labels: unchanged from C6-β. **Restricted-case documents: the per-document hold endpoints treat them as nonexistent unless the caller is a member or custodian; a case-wide hold is a case action (owner or custodian) and returns counts only.** The compartment hold returns counts only | G-5; **C6-β conflict, Q-16** |
| 21 | Provenance | Coverage + clearance; purged → `documents.govern` | gate. A purged case document's provenance is visible to members and custodians only | — |
| 22 | Purge | 403 clearance / 404 compartment / 409 held | gate 404. Holds go on the **case copy**, never on a subject-visible original (§5-b), so a subject's purge is never refused | — |
| 23 | Reingest | θ quirk for members without `documents.compartment` | Identity-based, so the quirk disappears | — |
| 24 | Conversation history and export | No re-check (stored text and client-supplied sources) | Citations are re-checked at read and **silently dropped** if no longer visible; the stored answer text is kept (Q-11) | G-11 |
| 25 | Agent runs and briefs | Clearance re-checked, compartments never | `C = ∅` for agents, so case documents are never cited. Labels are re-checked on brief read against the cited sources | B-5 |
| 26 | Workflows | Snapshot compartment labels | No case id is ever stored in a definition (v1) | B-10 |
| 27 | Prompts | No compartment clause | Unchanged: prompts carry no cases | — |
| 28 | Roles admin (`GET /api/groups`) | Every compartment name to `groups.manage` | Label names are still shown to role managers, who need them to grant. **Case names never**, because cases are never granted to roles | B-6 (case half) |
| 29 | Users admin and deactivation | — | Deactivation never mentions cases. Owner continuity runs through notices to custodians (§6) | variant e |
| 30 | Label manager counts | Residue (`hidden_count`) for managers | Accepted for label managers as today (B-7). **Case counts are visible to custodians only** | — |
| 31 | Case pickers (upload "Restrict to…", copy into case) | n/a | Open cases you are an active member of, plus "New restricted case…" for `cases.create` holders | — |
| 32 | Prep (desktop) bootstrap, token, submit, register-lookup | Compartments; submit's "rejected: document not found" | Contract v2 carries assignable labels, upload profiles and member cases. Submit follows the identity rule: never rejected for a collision | G-2 (Prep) |
| 33 | #23 case-watcher alerts | n/a | §10 | — |
| 34 | Sparse IDF statistics | Collection-wide, include hidden documents | Residual, low (§13 R-3) | B-2 |
| 35 | Media metadata (capture time, camera) | Decorates gated points | Unchanged | — |

---

## 5. The scenario and its variants

**Cast:**
- **Hana** (HR manager): owner.
- **Ian** (HR): deputy.
- **Ines** (detective, PSU): member.
- **Jo** (member): lacks `HR`.
- **Smith** (detective): the subject. Holds Protected B and `HR`, like every detective.
- **Olu** (HR staff): holds the same labels, and is not a member.
- **Ada** (administrator): not a custodian.
- **Cora** (records officer): `cases.custodian`.

The case `RC-7F3K` is named "Workplace investigation — D. Smith"; only members ever see that name.
Its documents are Protected B + `HR`, uploaded natively with "Restrict to RC-7F3K".

| Who | Sees the case's documents? | Sees that the case exists? |
|---|---|---|
| Hana, Ian, Ines | Yes | Yes, by name |
| Jo | Only the ones without `HR` (variant g) | Yes, by name |
| Smith, Olu | No: absent from every surface in §4 | No |
| Ada (admin) | No | No: absent from admin screens, audit, dashboard |
| Cora (custodian) | No, unless she adds herself (loud) | As `RC-7F3K · owner Hana · 4 members · open · review 2027-02-01`. No name, no documents |

### (a) Smith is an administrator

- **Membership is per-user, never via a role.** Being in Administrators confers nothing.
- **`cases.custodian` is not held by Administrators** (Q-5). Smith's admin screens show no case.
  His `audit.view` shows no case-scoped row (§4 row 10).
- With `groups.manage`, Smith *can* grant `cases.custodian` to a group he is in. **That grant is
  loud.** It notifies every existing custodian and every case owner, and it is audited. Even then he
  sees handles, not names or documents. Reading still requires adding himself as a member, which
  notifies the owner, the deputy and every member (§7.4).
- With `users.manage`, Smith *can* reset an investigator's password and TOTP and sign in as them.
  **The design detects this; it cannot prevent it.** A credential reset of any case member sends a
  notice to that case's owner and deputy, or to the custodians if the member is the owner. The
  notice goes only to people Smith cannot impersonate all at once, and Smith receives nothing.
- **Root on the box or `kuloko_admin` in Postgres reads everything.** That is the appliance trust
  boundary, said plainly in §13 R-1. App-level controls protect against the *in-app* administrator
  role. They do not protect against the operating system.

### (b) Smith's own documents become evidence — would they vanish from his view?

**They do not. Copy-on-assign is the default** (Q-7):
- Adding an existing document to a restricted case creates a **case copy**: a new identity with
  `mode = copy`, the source identity, the sha256, and who copied it and when.
- **The original is untouched** in every surface Smith can reach: his uploads, search, history and
  register. The association, which is the secret, lives only on the copy.
- **If Smith later purges his original, the purge succeeds** with no 409, because nothing is held on
  it. The case copy survives. The members' provenance panel shows "source deleted <date> by Smith",
  which is an investigative signal rather than a tip-off.
- **Legal holds go on the copy.** Putting a hold on a subject-visible original would make the
  subject's purge refuse, which *is* a tip-off. The case screen warns the owner if they try.
- **Move** (`mode = moved`: the original itself becomes restricted) is offered **only when the
  original's uploader is a case member**. Otherwise it is disabled, with the reason shown to the
  owner: "its uploader is not on this case; copy it instead." The owner can already see the
  uploader, so this reveals nothing new.
- The copy is a snapshot. A later re-upload of the original does not change the evidence.

### (c) An investigator joins mid-case, leaves, or is removed

- **Joins:** the owner or deputy adds Jo. She sees every case document on her next request, subject
  to labels (variant g). That is the container grant: no per-document edits. The action is audited
  and Jo gets a notice.
- **Removed:** the membership row is soft-removed. It takes effect on the next request, because
  grants are uncached (T-15). The removed member keeps her past answers' text, but citations to case
  documents drop silently (Q-11). She gets a notice; she already knows, so it is not an oracle. Case
  documents she uploaded belong to the case and leave her view with it.
- **Deactivated:** the membership row stays active, but the account cannot sign in. A returning
  officer resumes. Recertification (§6) shows deactivated members and the owner decides.

### (d) An investigator is later investigated too (overlap and nesting)

- **Nothing is nested.** Overlap is many-to-many plus conjunction. Pat (PSU inspector) opens
  `RC-Q9` with Ines as a subject. Its documents are invisible to Ines.
- **A document can sit in both cases**, and then only people in both see it.
- **No cross-case side effects.** Naming Ines as a subject of `RC-Q9` does **not** remove her from
  `RC-7F3K`. Doing that automatically would tip her off. Removing her is `RC-7F3K`'s owner's call.
  Pat coordinates through Cora, who can see members across cases. That step is organisational, not
  automatic, by design.
- **The copy-out guard closes the leak path.** Copying a document *out of* a restricted case is an
  owner or deputy act, not any member's, because it widens access. It is refused if any member of the
  target case is a subject of the source case. The refusal is shown to the source case's owner, who
  can already see its subjects.

### (e) The case closes. Who has access years later? The owner leaves

- **States:** open → closed (members still read; no new documents or members) → **archived (dark to
  everyone)** → retired (only once it holds no live documents). The rules are C6's, reused.
- **Years later**, an archived case is readable by no one. A custodian **reactivates** it with a
  preview naming exactly who regains access (the C6-β idiom). It is audited and the owner and deputy
  get notices. Retention and disposition belong to the deferred rules engine (handoff §11 item I).
  Case-wide legal holds use artifact type `case` in the existing typed table, so no migration is
  needed.
- **The owner leaves:**
  - The deputy is promoted automatically, as an audited system action, and custodians get a notice.
  - With no deputy, custodians get "RC-7F3K has no active owner" and appoint one from the members.
  - Deactivating the owner tells the deactivating administrator nothing.

### (f) Emergency access when every member is unavailable

**There is no bypass. That is ratified (C6-ζ, AC-§10).** The emergency path is the ordinary one:
- A custodian adds a member, possibly themselves, with a **mandatory reason**. The membership is
  flagged `emergency`.
- It is **loud.** The owner, the deputy and every member get a notice immediately. It appears in the
  case's access history and in the audit, case-scoped.
- The emergency flag stays until the owner confirms or removes the person. There is no silent
  timeout, keeping the procedure's "explicit, attributable revoke" rule.
- Optional appliance policy `cases.emergency_two_person` (default off) requires a second custodian
  to approve (Q-21).
- **Every appliance with restricted cases needs at least one custodian, and setup must not forget
  it** (Tery, Q-5). Three safeguards:
  1. **Setup asks.** The first-admin bootstrap and the install guide (`auto/DEPLOY.md`) ask who the
     custodian is. Skipping is allowed, but recorded.
  2. **The admin dashboard shows "No custodian assigned"** as a health badge until one exists. It
     uses the existing healthcheck and badge pattern (CLAUDE.md §1), not a monitoring stack.
  3. **Restricted cases cannot be created until a custodian exists.** The creator sees "Restricted
     cases need a custodian. Ask your administrator." That says nothing about any case.

### (g) A member lacks one of the documents' labels

- **She does not see them.** Case membership never grants labels. Otherwise an owner would become a
  de facto label administrator. The predicate stays conjunctive.
- **The uploader is warned, before submitting:** "2 of 5 members will not see this document: Ines
  (Protected B), Jo (HR)." Two remedies are offered:
  - Drop the department label, since the case already restricts the document more tightly.
    Sensitivity cannot be dropped; it can only be lowered with `classification.downgrade`.
  - Ask a role manager to grant the role.
- Adding a member who lacks labels shows the same warning to the owner.
- **The warning names fellow members to a fellow member.** It reveals their label holdings, which is
  mild, but it is a choice (Q-17).

### (h) Smith uploads a file with the same name as a restricted one

**The root cause is that the name is the identity** (AC-§15):
- **Refusing** (today's θ 404) tells Smith the name exists.
- **Overwriting** destroys the evidence, and for untagged higher-classified documents it already
  happens (G-1).
- The audit's K-3 fix ("refuse with the same 404") would extend the oracle to clearance.

**The fix is a per-upload identity** (Q-8):
- Every new upload is stored as `<stem>__<12 hex>.<ext>` and keeps the user's file name as its
  display name.
- Smith's `Smith_interview.docx` and the case's `Smith_interview.docx` are different identities.
  **The response is identical for every upload**, so nothing differs to observe.
- **Replace** means explicitly picking a *visible* document. The UI-03 dialog becomes "replace this
  one", and the server checks `visible(P, target)`. A guessed identity carries 48 random bits and
  gets the uniform 404 either way.
- Legacy documents keep their names as identities.
- This **also closes G-1, G-2, G-8 and G-10**, and removes "inheritance by name" (δ-1's cause).

**Until the identity WP lands**, θ's 404 remains an oracle, as it is for compartments today.

**G-1 stays open until then: Tery's call (Q-13).** A lower-level re-upload can still overwrite a
higher-level document. That is why **AC2 moves to second in the build order** (§14).

---

## 6. Lifecycle

```
            close            archive (custodian)        retire (custodian, only when empty)
   open ───────────▶ closed ───────────────────▶ archived ───────────────────────▶ retired
     ▲                 │  ▲                         │
     └──── reopen ─────┘  └───── reactivate ────────┘   (preview names who regains access)
          (owner)              (custodian)
```

| Action | Who | Audited as | Notices |
|---|---|---|---|
| Create (restricted) | `cases.create`; the creator becomes owner and must name a deputy if there is more than one member | `case.created` | members |
| Add or remove a member or subject | owner, deputy | `case.member.added/removed`, `case.subject.*` | the person; the owner |
| Add documents (native upload, copy-in of a visible document) | any member, with `source.upload`, while the case is open | `case.document.assigned` | — |
| Move-in | owner, deputy (§5-b rule) | ″ (`mode = moved`) | — |
| Copy-out | owner, deputy (§5-d guard) | `case.document.copied_out` | owner, deputy |
| Close or reopen | owner, deputy | `case.closed/reopened` | members |
| Recertify | owner, deputy: confirms each member | `case.recertified {confirmed, removed}` | — |
| Archive, reactivate, retire | custodian | `case.archived/reactivated/retired` | owner, deputy |
| Appoint an owner or deputy | custodian | `case.owner.appointed` | the appointee; members |
| Emergency add | custodian (+ a second custodian under policy) | `case.member.added {emergency, reason}` | **owner, deputy, all members** |

**Review and recertification** follow NIST SP 800-53 AC-2, which requires accounts to be reviewed at
an organisation-defined frequency (§16):
- `review_due` defaults to creation + 90 days. Appliance policy `cases.review_interval_days` is
  audited, like every policy.
- At review the owner confirms each member explicitly.
- **Overdue cases go to the custodian queue.** Nothing auto-revokes. That is the C6 precedent:
  "Kuloko does not auto-expire grants — an explicit, attributable revoke is the honest action".
- Closed cases keep their review cycle. Unrestricted folders have none.

---

## 7. Slugs, separation of duties, emergency access

### 7.1 Slugs

| Slug | Description | admin_only | Seeded to Administrators? |
|---|---|---|---|
| `cases.create` *(new)* | Create cases of the types your role is allowed (`case_type_roles`); the creator becomes owner | no | **yes**: creating a case grants no access to anyone else's |
| `cases.custodian` *(new)* | See every restricted case's handle, owner, members and state; appoint owners; archive, reactivate, retire; add members in an emergency (audited, owner notified). **Grants no reading** | no | **no** (Q-5): breaks the "Administrators holds every slug" convention on purpose |
| `compartments.manage` *(reused)* | **New description:** create, relabel and deactivate labels; grant labels to roles | no | yes (unchanged) |
| `documents.compartment` *(reused)* | **New description:** assign or remove a document's labels | no | yes (unchanged) |

- Owner, deputy and member rights are **object-level**, not slugs.
- Reusing the two compartment slugs avoids churn in the Part 11 drift pin and the seeded identities.
  Their descriptions change through a migration, as `0020` did (Q-9).
- **The two new slugs are not in the wireframe** (AC-§9). **Decided (Q-9): the wireframe is updated
  in the same work** that adds them, so UI and DB do not drift again.

### 7.2 Who can do what

| | Member | Owner / deputy | Custodian | Administrator (alone) | Label manager |
|---|---|---|---|---|---|
| Read case documents | ✅ (subject to labels) | ✅ | ❌ (until emergency add) | ❌ | ❌ |
| See the case name | ✅ | ✅ | ❌ (handle only) | ❌ | ❌ |
| See that the case exists | ✅ | ✅ | ✅ | ❌ | ❌ |
| Manage members | ❌ | ✅ | emergency add, appoint owner | ❌ | ❌ |
| Archive, reactivate | ❌ | ❌ | ✅ | ❌ | ❌ |
| Create and grant labels | ❌ | ❌ | ❌ | ✅ (holds every slug except custodian) | ✅ |

### 7.3 Administrators and the trust boundary

Separation of duties is NIST AC-5 (§16).
- The in-app administrator cannot read restricted cases, and cannot see that they exist, without a
  loud action.
- Two administrator powers remain that the design can only make **loud**, not impossible:
  - granting `cases.custodian` to a group they are in;
  - resetting a member's credentials.
- Anything at the operating-system or database level is outside the application's reach (§13 R-1).
  Say so to customers. A police buyer will ask, and the honest answer is a selling point.

### 7.4 Emergency access, inside the ratified procedure

The compartment procedure's mechanism is *"a `compartments.manage` holder grants membership through
the normal audited path"*. Applied to cases it reads *"a `cases.custodian` holder adds a member
through the normal audited path"*. **No bypass is added.**

The design adds two things beyond that:
- a **stored reason**. The procedure says justification *"is not stored by the system"*. For cases
  the brief asks for "loud", and a stored reason, visible to members, is the loudest honest signal.
- **notices**, which need the `notices` table (Q-20).

Whether these two additions need Mike's re-ratification is **Q-6**. The recommendation is that they
do not, because they add audit rather than reach. Mike should be told anyway.

---

## 8. Migration

**Everything is additive, ordered, and reversible.** The C-series checkpoints run **unmodified**
after AC3 (levels) and after AC4 (compartments as labels), as the proof that neither changed
behaviour.

| Step | What | Data change | Proof |
|---|---|---|---|
| Levels → tags | **Engine change** (Q-3): `group_levels` is backfilled from each ceiling as "every level at or below it"; every rank comparison switches together (§3.2 list); `group_classifications` is frozen. The role editor shows level chips, so Mub's "Payroll Clerk = Payroll + Protected-A + Protected-B" is literal. Upload: any held level, defaulting to the most sensitive; a less sensitive one needs `classification.downgrade` (Q-25) | backfill only | **suite, eval and C-checkpoints identical on the day of migration**, because access is unchanged |
| Compartments → need-to-know labels | `visibility` column (default `need_to_know`); backfill `document_labels` from `document_compartments`; switch readers to `access.py`; freeze the old table | backfill only; no row deleted | **C0–C6.2 checkpoints and the eval leak gate unmodified and green** |
| Groups → roles | **None.** A role is a group (Q-4). Templates install groups | none | — |
| Role templates | Installable data, not live groups. Installing one creates the group and any missing **open** labels. **Police:** Constable · Detective (Major Investigations) · Major Crime Supervisor (+`cases.create`) · Records Officer (`documents.legalhold`, `documents.govern`, `documents.purge`, `cases.custodian`) · Analyst. **HR:** HR Generalist (HR; A, B) · HR Manager (+`cases.create`) · HR Investigator. **Payroll / Finance:** Payroll Clerk (Payroll; A, B) · Payroll Manager · Finance Analyst (Finance; A) | seeds | — |
| Upload profiles | `role_upload_profiles`: default labels, document types, extra fields (e.g. case number required for Detective). A user with several roles picks "Upload as…", defaulting to the last one used | new table | — |
| Existing IA compartments → restricted cases | **Optional, later, custodian tool.** Snapshot group-derived holders into members; assign the same identities to the new case **first** (tighten), then remove the label (loosen). At no instant is a document visible to more people than before | per case, on request | per-conversion before/after visibility diff |
| Desktop Prep | `prep-contract/2`: bootstrap adds `assignable_labels`, `upload_profiles`, `member_cases`, `may_create_case`; token claims add label ids and a case id. **The desktop app and the appliance ship together; no v1 support** (Tery, 2026-11-03: backwards compatibility is not a goal) | contract | contract tests (mock + real) |

---

## 9. Screens (sketches)

**Upload: web IngestPanel; the desktop Prep panel is the same, through the contract.** The "Restrict
to…" field renders only for a member of at least one open restricted case or a `cases.create`
holder. **No help text near it** (δ-8).

```
┌ Upload ───────────────────────────────────────────────────────────────┐
│ Upload as        [ HR Manager            ▾ ]   (only if >1 profile)   │
│ Classification   [ Protected B           ▾ ]   (unchanged rules)      │
│ Labels           [ HR ✕ ] [ + ]                (default from profile) │
│                  ("No compartment change" kept verbatim, Q-10)        │
│ Restrict to…     [ Not restricted        ▾ ]                          │
│                    Workplace investigation — D. Smith                 │
│                    + New restricted case…                             │
│ ⚠ 2 of 5 members will not see this document:                         │
│     Ines (Protected B) · Jo (HR)      [ Remove HR label ]             │
│ Case number      [ 26-4471      ]              (profile extra field)  │
│                                              [ Review ] [ Upload ]    │
└───────────────────────────────────────────────────────────────────────┘
New restricted case (inline):  Name · Deputy · Members (user picker) · Subjects (optional)
```

**My cases** (members only; the case detail page is addressed by handle, never by name):

```
┌ RC-7F3K · Workplace investigation — D. Smith · open · review in 41 days ┐
│ Owner Hana · Deputy Ian                                     [ Close ]   │
│ Members  Hana · Ian · Ines · Jo ⚠ can see 31 of 40       [ + Add ]      │
│ Subjects Smith                                            [ + Add ]     │
│ Documents (40)  [ + Upload ] [ + Copy in… ]   name · mode · added by    │
│ Access history  (members only: adds, removals, emergency, recert.)      │
└─────────────────────────────────────────────────────────────────────────┘
```

**Custodian → Restricted cases.** There are no names and no documents on this screen.

```
Handle   Owner   Deputy  Members  State     Review due   Flags
RC-7F3K  Hana    Ian     4        open      2027-02-01
RC-Q9    Pat     —       3        open      overdue 12d  ⚠ no deputy · overdue
RC-2M8D  (none)  —       2        closed    2027-06-30   ⚠ no active owner
         [ Appoint owner ] [ Archive ] [ Reactivate ] [ Emergency add… (reason required) ]
```

**Admin → Roles** (today's Groups screen): slugs · **levels (chips; no warning when a level is
skipped — Tery, 2026-11-04)** · labels · case types this role may create · upload profile · members.
**Admin → Case types:** name · restricted or folder · fields · review period · roles allowed. **Admin → Labels** (today's Compartments screen):
name · open or need-to-know · held by · documents · state.

---

## 10. Roadmap fit — design for these, do not build them

- **#17 case numbers: one Case object.** A folder is an unrestricted case.
  - "Filter by case" is a **narrowing** filter applied after H, so it can never widen. It is offered
    for restricted cases only to their members.
  - `media_assets.case_number` and the faces contract's `case_number` (AC-§16) gain a nullable
    `case_id`; the free text stays for cases that live outside Kuloko.
  - **`restricted` is set at creation and immutable** (Q-12). Turning a folder whose name everyone
    has seen into a restricted case would make its documents vanish for its viewers, which is a
    tip-off. Instead, create a restricted case and copy the documents in.
- **#20 function-based labels** are open labels.
- **#23 case-watching agent.** Its constraints are fixed now:
  - It runs per open case and per member, as a sealed system job.
  - It alerts member m about document d only if m is a member of the case **and** `visible(m, d)`.
  - It never writes to the events feed, the upload cue or any uploader-facing surface.
  - Its audit rows are case-scoped.
  - If Smith uploads something about himself, the alert reaches the investigators, which is the
    point. It never reaches Smith unless he is a member, which the subject guard forbids.

### 10a. Any company, any industry

Nothing in the engine is police-specific. Only the starter templates and the wording are.

| Block | Police | Shipping company | Law firm | HR / payroll bureau |
|---|---|---|---|---|
| **Levels** (renameable tags) | Protected A / B / C | Internal / Confidential / Restricted | Public / Confidential / Privileged | Internal / Confidential |
| **Labels** | Major Investigations, HR | Operations, Chartering, Finance, Crewing, Legal, Customs | Litigation, Corporate, Finance | HR, Payroll, Finance |
| **Case types** (Q-23) | Internal investigation (restricted) · Occurrence (folder) | Cargo claim · Sanctions query · Acquisition (restricted) · Voyage (folder) | Matter (restricted) · Conflict check | Workplace investigation (restricted) · Pay period (folder) |
| **Upload extra fields** | Case number | B/L number, vessel and voyage | Matter number, client | Employee id |

**Fewer levels, and setting all this up** (Tery, 2026-11-04): a company that needs fewer than four
levels hides the rest (Q-26, AC3). A fresh appliance starts with a first run that asks what kind of
organisation it is and loads the matching column of this table as editable data (Q-27, AC5F).

**Where it strains, said plainly:**
- **Data-driven rules** ("Ops sees its own region's shipments, derived from the data") are not
  supported. Make a label per region. That is fine for a handful, wrong for hundreds.
- **Hundreds of customer accounts, each walled to its own team,** work as one restricted case per
  account, but want bulk setup.
- **External users** (customers or agents logging in) are outside this design.

None of these changes the core; each would be an addition.

---

## 11. Locked wordings, the §3-δ register, and locked decisions this touches

| Locked item | Conflict | Proposal |
|---|---|---|
| δ-7 **"No compartment change"** (web and Prep) | Compartments become need-to-know labels, so the string ends up on a label picker | **Keep it verbatim** until Mub rules (Q-10). New wording for the case control, proposed for locking: **"Not restricted"** |
| δ-1 No feedback on an inherited, unseen compartment | Per-upload identity removes inheritance by name | The silence stays; it becomes unnecessary rather than load-bearing |
| δ-2, δ-8 Pickers omit without explanation; no explanatory help | — | Apply unchanged to need-to-know labels and the case control |
| δ-3 Register never says "N hidden" | — | Applies to case documents |
| δ-4 Identical 404s | Extended to every case gate. The **clearance 403** is a deliberate exception per `UI_Migration_Checklist.md:105` but flagged by audit K-6 | Not changed by this design (Q-22) |
| **C1-α** Postgres is the authority, no payload copy | — | **Kept.** The pushdown sends Postgres's answer; no access attribute goes into Qdrant |
| **D3** One compartment per document, "a separate table, never a relaxation" | Labels need many per document | A separate table (`document_labels`), as D3 itself prescribes. **But the meaning changes** (multi-label), so Mub should note it |
| **D5** Membership via groups | Cases use user membership | D5 still governs labels. Cases are a different object by design |
| **C6-β** Legal hold is ungated by coverage | Restricted-case documents would become an existence oracle for any `documents.legalhold` holder | Gate holds on case documents (§4 row 20, **Q-16**) |
| **C6-ζ** No break-glass | Brief §4 and variant (f) | §7.4, **Q-6** |
| UI-03 replace dialog | Replace by name becomes replace by identity | Same dialog; the API takes the identity |

---

## 12. Test plan — positive controls first

**Personas map to the hand-check convention:**
- **Cassie plays Ines**, the member who should see. Her Administrators membership makes this a free
  separation-of-duties test: she is not a member until added.
- **Alba plays Olu**, the outsider.
- New run-scoped fixtures: `zz-smoke-subject-*` (Smith), `zz-smoke-custodian-*` (Cora),
  `zz-smoke-labelgap-*` (Jo).
- A **canary** token that appears only in a case document, in the `tungsten-heron-4471` pattern.

**Every negative has a paired positive.** Audit assertions use an **`id` watermark**, never a `ts`
window (handoff §8).

| # | Assertion | Kind |
|---|---|---|
| P-1 | Ines: each case document appears in the register, as a search hit with a citation, downloads 200, details 200; the canary is retrieved | positive |
| P-2 | Olu: ordinary HR documents appear in the register, search and download. This proves the label path works, so his case negatives are not vacuous | positive |
| P-3 | Smith: ordinary HR documents, plus his own original that was copied into the case | positive |
| T-1 | Smith and Olu: the canary query cites no case document | negative |
| T-2 | Smith and Olu: register `total`, facets, freshness counts and `vector_total` are **identical** before and after the case is created and populated (snapshot diff) | negative |
| T-3 | Smith: download, details, provenance, governance PATCH, purge, hold GET and `faces/images` on a case identity give a 404 **byte-identical** to a random nonexistent identity | negative |
| T-4 | Smith: the events feed carries no case events; the cursor shows no gap | negative |
| T-5 | Smith uploads a case document's display name: the response shape and status match a fresh name; the case document's sha256 and vector count are unchanged | negative + integrity |
| T-6 | Smith purges his original: 200; the case copy survives; members see "source deleted" | positive + negative |
| T-7 | Smith in Administrators (and Ada): the case is absent from admin screens, `audit` view and export, the dashboard and the roles list | negative |
| T-8 | Cora: sees the handle, owner, members and state; no name; document fetch 404. After an emergency add with a reason: she sees the documents; the owner, deputy and members have notices; the audit row has the reason and the emergency flag | positive + negative |
| **T-9** | **Starvation equivalence**: with > 30 case chunks on one term, Smith's retrieved set equals the retrieved set for the same corpus with the case removed. Run it before AC1 to prove today's defect, and after AC1 to prove the fix | **needs a run** |
| T-10 | Ines removed: absent everywhere on the next request; her history drops case citations with no banner | negative |
| T-11 | Jo: does not see the `HR`-labelled case document; does see an unlabelled one; the uploader saw the warning naming Jo | positive + negative |
| T-12 | Agent runs by Ines and by Smith cite no case document | negative |
| T-13 | Case photo faces: absent from Smith's face search, present for Ines; gap-cut equivalence | positive + negative |
| T-14 | Archive: dark to Ines. The reactivation preview names Ines. After reactivation: visible | positive + negative |
| T-15 | Revocation is immediate (no 600 s window), proving grants are uncached | negative |
| T-16 | Subject guard: adding Smith as a member is refused (shown to the owner) | negative |
| T-17 | Copy-out guard: refused into a case with Smith as a member; refused outright for a non-owner member | negative |
| T-18 | Timing: hidden vs missing fetch latency over 200 samples each. Medians within noise. **Reported, not gated** | soft |
| T-perf | |H| and the filter's request size and latency at 1k / 5k / 20k hidden identities | measure |
| T-19 | **Levels as tags:** a role granted Protected B but **not** Protected A sees B documents and **no** A documents in search, the register and download. No warning is shown (Tery, 2026-11-04) | positive + negative |
| T-20 | **Levels migration equivalence:** for every fixture account, the set of visible documents and the search results are identical before and after the backfill | equivalence |
| T-21 | **Custodian safeguards:** with no custodian, creating a restricted case is refused with the generic sentence and the dashboard badge shows. After one is assigned, both clear | positive + negative |
| T-22 | **Case types:** a role not listed for a type cannot create it; a type's field values are visible only to members | positive + negative |

**Eval:** `questions.yaml` gains case questions with runners `case-member` and `case-subject`,
zero-tolerance leak gate on the canary, beside today's `bm` / `-b-` pairing.

**Hand check (rendered pixels):**
- Smith's screens show nothing.
- Ines's screens show the case.
- Cora's custodian view shows no name.
- The upload label-gap warning renders.

**Regression after AC3 and after AC4:** every C-series checkpoint runs unmodified.

---

## 13. Residual risks — said plainly

| # | Risk | Treatment |
|---|---|---|
| R-1 | Root on the box, or the Postgres superuser, reads everything | Trust boundary of any appliance. Key custody and encryption at rest (audit K-9, open) |
| R-2 | An administrator can reset a member's credentials and impersonate them | Detected (notices to owner, deputy, custodians), not prevented |
| R-3 | Sparse IDF is collection-wide, so hidden documents shift visible documents' sparse scores (AC-B-2) | Low: scores are not shown; affects order only. Per-case collections would fix it and are rejected (scale; locked brief §3) |
| R-4 | Organisational tip-offs: a removed investigator notices, people talk | Out of system scope. Copy-on-assign removes the system-generated ones |
| R-5 | A removed member keeps her past answers' text | Q-11 |
| R-6 | An answer already streaming at removal completes | Same as today |
| R-7 | Clearance 403 on download and purge (G-3) | Unchanged; deliberate per the checklist, disputed by K-6 (Q-22) |
| R-8 | |H| growth makes the pushdown costly | Measured in AC1; tighten-first payload fallback (§3.4) |
| R-9 | Qdrant's query planner path depends on filter cardinality | That tracks |H|, which depends on the viewer, not the query: not a per-query oracle |
| R-10 | Face-import photos (no Postgres row) cannot be restricted | Stated constraint (§3.4) |

---

## 14. Proposed WP sequence (each its own brief, checkpoint and hand check)

| WP | Scope | Closes |
|---|---|---|
| **AC1** | Search skips hidden files up front: a payload field via flow patch, backfill and index, in retrieval and faces; post-check kept. Also: the events feed filters in SQL with an opaque cursor; coverage in `_governance_gate`; the compartment hold returns counts. **No model change**; eval and checkpoints identical except T-9 | AC-§3, G-4, G-5, G-6, B-4 |
| **AC2** *(moved up: it carries G-1, Q-13)* | Per-upload document identity, display names (file name only, no folder path, Q-24), replace-by-identity, Prep contract v2 (identity half) | **G-1**, G-2, G-8, G-10, variant h |
| **AC3** | **Levels as tags** (Q-3): `group_levels` backfill; every rank comparison switched together, with a grep pin; the upload level rule (Q-25); faces `classification_code` index; ~~the role screen warning~~ (removed, Tery 2026-11-04); **hide unused levels** (Q-26) | T-19, T-20 |
| **AC4** | Labels: `document_labels`, `visibility`, Labels and Roles screens (wireframe updated, Q-9), role templates, upload profiles. Compartments become need-to-know labels; C-checkpoints unmodified | #19, #20 |
| **AC5** | Restricted cases core: `case_types`, the case tables, the predicate, `access.py` and its grep pin, case screens, "Restrict to…", copy-in, audit scoping, server notices through the existing bell, **the custodian safeguards** | the scenario, b, c, d, g |
| **AC6** | Lifecycle and custodian: review, archive, reactivate, owner continuity, emergency add, credential-reset notices | a, e, f |
| **AC5F** | **First run** (Q-27): the organisation question, industry starter sets shipped as data (§10a), the custodian prompt (Q-5), all editable afterwards | Q-5 install half, Q-27 |
| **AC7** | #17 folders, case filter, absorbing `case_number` | #17 |
| later | Compartment → case conversion tool; #23 watcher (needs notices and the agent loop) | #23 |

**Before AC1 is coded:**
- ~~Mub ratifies §15.~~ Done, 2026-11-03.
- The handoff is refreshed (AC-§0).
- A MUBAI baseline regression is green.
- AC1 gets its own brief with a §7 commit message (CLAUDE.md §6).
- Mike signs off Q-6. Strictly, only AC6 needs this, but it is worth asking early.

---

## 15. Decisions for Tery and Mub

**Status:** answered by Tery on 2026-11-03, in plain-language form. **Ratified by Mub on 2026-11-03**
(relayed by Tery), including the rows marked "default". **Q-6 still needs Mike.**

| # | Decision | Answer | Source |
|---|---|---|---|
| Q-0 | WP id for this family | **AC** (AC0 design, AC1… builds) | default |
| Q-1 | The model | **Restricted cases on a label engine.** Compartments become need-to-know labels. A per-document exclusion list was considered and rejected (fails open, names the subject, 40 lists to keep in sync); see §2 | Tery, in conversation |
| Q-2 | Enforcement | **Search skips hidden files up front** (Postgres decides; Qdrant is told; the post-check is kept) | Tery |
| Q-3 | Levels | **Separate tags, not a ladder.** Holding B does not imply A. ~~A role-screen warning catches likely mistakes.~~ No warning: skipping a level is not suspicious (Tery, 2026-11-04). The migration preserves today's access exactly | **Tery: differs from the recommendation** |
| Q-4 | Groups → roles | **A role is a group.** Screen renamed with the wireframe update | Tery |
| Q-5 | Custodian | **A separate custodian role, not held by Administrators**, and **it must not be forgotten at install**: setup asks, a dashboard badge shows, and restricted cases are blocked until one exists (§5-f) | Tery |
| Q-6 *(Mike)* | Emergency access | **The custodian adds the person loudly**: reason required; owner and members notified. Inside the ratified "no bypass" procedure | Tery |
| Q-7 | An existing document added to a case | **The case gets a copy.** The original is untouched | Tery |
| Q-8 | Document identity | **A unique ID per upload**; the file name is the display name | Tery |
| Q-9 | New slugs (`cases.create`, `cases.custodian`) | **Wireframe updated in the same work.** Reuse of the compartment slugs for labels: default | Tery / default |
| Q-10 | "No compartment change" | **Kept word for word** on the label picker; the case picker reads **"Not restricted"** | Tery |
| Q-11 | History after removal | **Keep the answer text; hide the sources** silently | Tery |
| Q-12 | Can a folder become restricted? | **No.** Start a new restricted case and copy the files in | Tery |
| Q-13 | The G-1 overwrite fix | **Fix it with unique IDs (AC2)**, not separately. AC2 moves to second in the build order | **Tery: differs from the recommendation** |
| Q-14 | Agents and restricted cases | **None at first** | Tery |
| Q-15 | Audit-log scoping | **Members and custodians only** (handles for custodians) | Tery |
| Q-16 | Legal holds on case documents | **Owner and custodian only**; counts, never names | Tery |
| Q-17 | The label-gap warning | **Names the members** | Tery |
| Q-18 | Subject field | **Yes** | Tery |
| Q-19 | Where this is committed | **A new branch, `temilson/access-control`**, from the current HEAD | Tery |
| Q-20 | Server notices | **Yes, through the existing bell** (web and desktop) | Tery |
| Q-21 | Two-person rule for emergency adds | **A policy, default off** | default |
| Q-22 | Clearance 403 vs 404 (G-3) | **Out of scope**; Mub rules separately | default |
| Q-23 | Case types | **Company-defined list**: name, restricted or folder, fields, review period, roles allowed. Industry starter sets ship as data | **Tery: new, raised in conversation** |
| Q-24 | Original folder path | **Not kept.** File name only | Tery |
| Q-25 | Upload level (levels as tags) | **Any held level; default the most sensitive; a less sensitive one needs `classification.downgrade`** | Tery |
| Q-26 | A company that needs fewer than four levels | **Hide unused levels, for now.** The four rungs stay seeded (rank, code and collection unchanged). A level can be hidden only while no document is at it and no role grants it, and at least one level stays visible. A hidden level leaves every picker, filter and chip list; unhiding is always allowed. Audited. Choosing the count at install is deferred. Lands in **AC3** | **Tery, 2026-11-04** |
| Q-27 | First-run setup | **Yes, a first run.** On a fresh appliance the first administrator is asked what kind of organisation this is and gets an industry starter set: level names and hidden levels, labels, roles and case types (§10a), plus the custodian question Q-5 already requires. Every choice is editable afterwards; nothing is pre-filled silently. Its own WP, **AC5F**, after AC5, when every piece it sets up exists | **Tery, 2026-11-04** |

---

## 16. Sources

- Microsoft Purview: start with a small label taxonomy, keep names plain, order by sensitivity,
  assign governance ownership. [Labeling best practices](https://learn.microsoft.com/en-us/purview/concept-best-practices-sensitivity-labels) ·
  [ComplianceCxE deployment guide](https://microsoft.github.io/ComplianceCxE/dag/mip-dlp)
- NIST SP 800-53 Rev. 5: AC-2 (account review at an organisation-defined frequency), AC-3 (access
  enforcement), AC-5 (separation of duties), AC-6 (least privilege). [csrc.nist.gov SP 800-53 r5](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
- Matter-centric security and ethical walls: matter-level barriers, members-only restrictions, audit
  trail. [Intapp Walls](https://www.intapp.com/?p=2430) ·
  [Epiq on Intapp Walls](https://www.epiqglobal.com/en-ca/services/business-of-law-services/law-firm-advisory/intapp-software-and-business-process/intapp-walls-implementation-and-consulting).
  Public material describes members-only and exclusionary walls but does not define them precisely.
  The design uses an allow-list for access and an exclusion list only as a write-time guard.
- Qdrant: `match.any` (IN), `match.except` (NOR; arrays need ≥ 1 non-matching value), payload indexes
  for filtered search. Missing-field behaviour is undocumented. Filters are applied during HNSW
  search rather than after. [Filtering](https://qdrant.tech/documentation/search/filtering/) ·
  [Pre- vs post-filtering](https://qdrant.tech/blog/pre-filtering-vs-post-filtering/) ·
  [Filtering guide](https://qdrant.tech/documentation/search-patterns/vector-search-filtering/)
- In-repo: `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` (D1–D8, the sealed-compartment note) ·
  `Kuloko_Emergency_Compartment_Access_Procedure.md` (C6-ζ) · `Kuloko_Security_Audit_2026-10-02.md`
  (K-3, K-6, K-9) · `WP-UX2_DesignAudit_Kickoff.md` §3-δ.
