# WP-AC0 — assumptions confirmed against HEAD (`b3dd756`), 2026-11-03

**Design only. No code, no schema, no flow, no deploy.** Every finding below is a **read**, with
`file:line`, unless it says *measured*. No stack is reachable from this workstation, so nothing was
run. Each claim marked **"needs a run"** must be probed on MUBAI before the WP that depends on it is
built (CLAUDE.md §6: "unaffected because the fixture never reaches the changed branch" needs a run,
not a read).

Branch `temilson/video-image-handling2`. HEAD was `ec69511` at session start and is `b3dd756` at
writing: Tery committed `80719e0` and `b3dd756` (video) in parallel. Two uncommitted
`windows-client/` edits in the tree are someone else's and are not part of this WP.

**The WP id `AC0` is provisional.** The handoff numbering has no next number for this family
(C = compartments, A = agents, UX, P, F, S, V, RT). "AC0" mirrors C0 (data model and design first).
It is decision Q-0 in the design doc.

**One assumption fails in a way that conflicts with a ratified decision (§10, break-glass).** The rest
either hold, or fail in ways the design absorbs. Separately, the surface sweep found **eleven live
no-oracle or integrity gaps** (§12). **Six of them were already logged** by the 2026-10-02 security
audit (K-3, K-6) and are still open at HEAD.

---

## 0. Session state against the handoff — DRIFTED (docs only; not a blocker for a design WP)

| Handoff says | Repo says |
|---|---|
| §0 TL;DR and §3: branch `phase1b-value`, HEAD `b117ccb` (written 2026-08-14) | `temilson/video-image-handling2` @ `b3dd756` |
| §9a latest record: WP-V5 (2026-10-30) | Later commits exist: `ec69511` **WP-RT1** (no §9a record), `80719e0`, `b3dd756` |

The handoff knows about the `temilson/*` branches: its §9a records WP-P1 → WP-V5 on them. **Only the
TL;DR, §3 and §11 were never refreshed past 2026-08-14.** That is the exact drift CLAUDE.md warns
about, so it is reported, not fixed here. This WP writes no code and needs no green baseline. **A WP
that builds any of this design must start from a refreshed handoff and a MUBAI regression.**

## 1. "Clearance: Protected A < B < C, a strict ladder" — HOLDS (four rungs, not three)

- Four rungs, ranks 0–3: Unclassified, Protected A/B/C (`seeds.py` `CLASSIFICATION_LADDER`). `rank` is
  immutable at the DB layer. The app role has a column-level UPDATE on the labels only, with no
  INSERT and no DELETE (`0004_classification_ladder.py:9-16`).
- **One ceiling per group.** Effective clearance is the MAX rank across the user's groups
  (`rbac.py:56-92`); with no ceiling it falls to the floor.
- **Enforced physically:** one Qdrant collection per rung; `allowed_collections(rank)` searches only
  rungs ≤ the user's rank (`retrieval.py:87-107`). **This is a true pre-filter.** An over-clearance
  chunk is never fetched.

## 2. "Compartments: the user must hold every compartment on a document; granted through groups" — PARTLY

- **Granted through groups — holds.** `user_compartment_set` = `group_compartments ⋈ group_members`,
  active only, **uncached** (`compartments.py:27-50`). Agents: `agent_group_members`, intersected with
  the invoker (C4, `compartments.py:53-78`).
- **"Every compartment" is degenerate.** `document_compartments.document_name` is the PRIMARY KEY:
  **one compartment per document**, enforced by the schema (`0016_compartments.py:23-26`). `covered()`
  is written as set coverage so that a later multi-tag table "tightens nothing"
  (`compartments.py:224-232`). In practice a chunk carries **at most two** tags: its own and its
  parent's (split pages inherit, `compartments.py:216-221`; `governance.py:32-37`).
- **Live compartments are case-shaped, not department-shaped.** The handoff lists `ia-case-heron`,
  `ia-case-kestrel` and `ia-ultra-secret` (`zz-pixel-check` is dormant; `cassie` is retired). D1 of
  the locked brief defines a compartment as a *"client/case/file container … many of them, created
  continuously"*. Its worked example is **the Smith scenario itself**
  (`Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md:14-20`). **The design treats this as decisive:**
  restricted cases are the evolution of compartments, not a parallel invention (design §2).

## 3. "Is the filter a Qdrant pre-filter?" — NO, for compartments. ASSUMPTION FAILS; the design absorbs it

- Compartment tags are **not in any Qdrant payload**. Mub's ruling C1-α(B), 2026-07-22: *"Postgres is
  the query-time authority … no copy in Qdrant payloads, so no sync class of bug. The Qdrant-native
  filter remains a deferred performance optimisation"* (`compartments.py:10-13`).
- Enforcement is a **post-filter on the candidate pool**: `_rrf_merge` → `_drop_uncovered` → rerank
  (`retrieval.py:441-448`). The billing-scroll path does the same (`:409`).
- **The C1 docstring's anti-starvation claim holds only at the merge stage.** It says the 150-cap
  merge "refills the pool from below, so dropped candidates cannot starve top-K"
  (`retrieval.py:352-357`). But each collection is fetched with `limit = retrieval_top_k = 30` per
  leg (`config.py:64`; `retrieval.py:364`, `:157-165`). If ≥ 30 hidden chunks outrank the best
  visible chunk in a collection **on both legs**, that collection contributes nothing visible, and
  no refill can happen, because nothing below rank 30 was ever fetched.
  - **Consequence in the Smith scenario:** a 40-document investigation about Smith easily has > 30
    chunks that rank highest for the query "Smith". Smith asking about himself gets a thinner or
    "not found" answer from that collection. Asking about anyone else does not. **That difference
    is an oracle.** It is statistical, and needs a baseline to exploit, but it is real.
  - Separately, RRF ranks and fused scores are computed **with hidden candidates still in the pool**
    (`retrieval.py:441` before `:445`). Surviving scores therefore depend on hidden documents.
    Scores are not sent to the browser by the gateway (agent sweep: `gateway.py:522-552`), so this
    is ranking order only.
  - **Needs a run** (design test T-9): seed > 30 case chunks on one term and compare a non-member's
    answer against the same corpus with the case removed.
- The brief's §4 rule *"pre-filter, never post-filter"* is therefore **violated today**. The design
  moves to a pre-filter **without** reversing C1-α: Postgres stays the authority and pushes its
  answer down into the Qdrant query (design §3.4).

## 4. "The usual trick is must_not: match any label the user lacks. Do compartments already do this?" — NO

- Nothing compartment-related reaches Qdrant (§3).
- Qdrant's documented semantics (filtering docs, fetched 2026-11-03):
  - `match.any` = IN.
  - `match.except` = NOR; *"if the stored value is an array, it should have at least one value not
    matching any of the given values."* So `must_not: {labels: {except: <user's labels>}}` **is a
    subset test** on an array field. That makes "holds every label" expressible.
  - **What happens to a point that lacks the field is not documented**, for either `except` or
    `must_not`. The design therefore does not depend on missing-field behaviour (design §3.4).
  - Payload indexes are recommended for filtered search, ideally created before ingest.

## 5. "Restricted cases as a payload field (`restricted_case_id`) filtered against membership" — FITS MECHANICALLY, but fails OPEN unless writes are ordered

- Membership changes would not touch the payload: the filter is built from the user's memberships at
  query time. **That holds.**
- **Assigning an existing document to a case would.** It needs a Qdrant `set_payload` on every chunk
  of the document, and that cannot be one transaction with Postgres. If the Qdrant write lags or
  fails, the chunks stay visible to non-members. **That is the fail-open direction.** The kickoff's
  own §4 ("default deny") rules it out as the *authority*.
- **The payload is written by the Node-RED flow at ingest** [§B below]. A payload field means a
  flow patch through `scripts/` (CLAUDE.md §7.4), and legacy points lack the field.
- **Design consequence:** case membership stays Postgres-authoritative and is pushed down per query
  (design §3.4). A payload copy is offered only as a later optimisation, with tighten-first,
  loosen-last write ordering so that drift can only over-restrict.

## 6. "Revocation takes effect instantly (opaque Redis sessions). Check for caches" — HOLDS, with one dependency

- Sessions: every request reads the Redis session, checks the absolute deadline, slides the idle TTL
  (`sessions.py:50-63`), then **re-reads the user row** (`deps.py:79`). An inactive user is revoked
  and gets 401 (`:80-82`). Deactivation calls `revoke_all_for_user` (`users.py:179-184`).
- **Permissions and clearance are cached** in Redis for 600 s under one global version key
  (`rbac.py:24-92`). The version is bumped by `invalidate_permissions()` at `groups.py:232,348,421,480`,
  `users.py:128` and `classifications.py:116`. Revocation is instant **only because every writer
  bumps**. A new writer that forgets is a 10-minute leak-shaped bug.
- **Compartment sets and legal holds are deliberately uncached** (`compartments.py:15-17`;
  `legal_holds.py:27-28`).
- Prep tokens hold resolved claims for 15 min (`prep.py:369-374`), but `ingest_upload` re-resolves
  at submit (`gateway.py:853-855`). Not a revocation gap.
- No other permission or filter caching exists (`lru_cache` only on `get_settings` and
  `build_stamp`).
- **Design consequence:** label and case grants are resolved **uncached**, like compartments today.
  If they are ever cached, they go under the same version key, and a test asserts every writer bumps.

## 7. "Membership changes must not require reindexing" — HOLDS today and in the design

Compartment membership is Postgres-only. In the design, label grants, case membership **and case
assignment** are Postgres-only. No Qdrant write happens on any access change except a classification
change, which already moves points (WP1a-5).

## 8. "Additive, reversible, soft-deactivate; audit log append-only" — HOLDS

- App role holds INSERT/SELECT on `audit_log` (CLAUDE.md §9).
- `legal_holds` is a pure append-only event log (handoff §8).
- Compartments have `active` and `retired_at`, never delete (`0019`).
- **But `audit_log` is read unfiltered by any `audit.view` holder** (`audit_log.py:40-81`). Today
  that is Administrators only, since `audit.view` is admin_only (`seeds.py`). Rows name hidden
  documents and compartments, and their refusal reasons tell hidden from nonexistent
  (`documents.py:186` vs `:206`). This matters for variant (a), design §5.

## 9. "Slugs come from `Kuloko_UI_Prototype_v2_1.html`" — HOLDS AS A RULE, with a strong precedent for exceptions

- The wireframe's checklist (lines ~1897-1930) enumerates **only** query, prompt, source and agent
  slugs. It has **no** clearance, classification, compartment, purge, governance, policy,
  legal-hold or model slug.
- **Eight** seeded slugs are commented *"mandated by \<locked brief\>, not the wireframe"*
  (`seeds.py`: `classification.downgrade`, `models.manage`, `documents.purge`, `documents.govern`,
  `policies.manage`, `compartments.manage`, `documents.compartment`, `documents.legalhold`).
- **Design consequence:** new slugs (`cases.create`, `cases.custodian`) need either a wireframe
  revision or that precedent. **This is decision Q-9.**

## 10. "Break-glass access is possible, loud, audited, and notifies the owner" (brief §4, variant f) — CONFLICTS WITH A RATIFIED DECISION

`docs/Kuloko_Emergency_Compartment_Access_Procedure.md`, **ratified 2026-08-01 by Mub with Mike**
(C6-ζ):

> *"There is no bypass mechanism in Kuloko. This document is the mechanism: every emergency access
> scenario resolves through an ordinary, audited, reversible administrative action — never a
> privileged path that defeats compartment enforcement."*

It names the conditions for reopening: Kuloko becoming a system of record, an accreditation naming a
bypass, or evidence of repeated delays. It requires *"Mike's explicit sign-off, two-person control on
the mechanism itself, and per-access auditing"*.

**Per CLAUDE.md §6.1 and §7.3, this is reported rather than designed around.** The design meets
variant (f) **inside** the ratified procedure. A `cases.custodian` holder adds a member, possibly
themselves, through the ordinary membership path. That is the compartment procedure's "managing ≠
membership" step applied to cases. The design adds only **loudness**: a mandatory reason, and an
in-app notice to the owner, the deputy and the members. Whether that addition needs Mike is
decision Q-6.

## 11. "The locked wordings and the §3-δ register still apply" — HOLDS; six of eight items are touched

| δ item | Where this design touches it |
|---|---|
| 1. No feedback when an upload inherits an unseen compartment | Variant (h). The design removes *inheritance by name* itself (design §5-h), so the silence stays and stops being necessary |
| 2. Picker omits compartments without explanation | Applies unchanged to the **need-to-know label** picker and the **case** picker |
| 3. Register never says "N hidden" | Applies to case documents |
| 4. Identical 404s | Extended to case surfaces. **Today's clearance 403 on download/purge is a deliberate exception** (`Kuloko_UI_Migration_Checklist.md:105`: *"the classification ladder is public"*), and the 2026-10-02 audit flags it (K-6). Not changed by this design; noted |
| 7. **"No compartment change"** upload default | Also on the desktop (`windows-client/app/src/prep/PrepPanel.tsx:276`). If compartments become labels, this string sits on a label picker. **Conflict, decision Q-10** |
| 8. No contextual help near compartment controls | Applies to need-to-know labels and the case control |

## 12. Today's no-oracle surfaces — the sweep found live gaps; two are already logged and still open

The redesign replaces the predicate everywhere, so every surface was inventoried (two read-only
agent sweeps, spot-checked by hand where marked ✔). The full table is design §4. **Gaps live at
HEAD:**

| # | Gap | Where | Status |
|---|---|---|---|
| G-1 ✔ | **A lower-clearance re-upload of an existing, untagged name downgrades and overwrites a higher-classified document**: the mapping is rewritten, and higher-level vectors are deleted | `gateway.py:889-912`, `:995-1001`; no existing-rank check before (`:574-626`) | **Already logged: audit 2026-10-02 K-3. Still open.** |
| G-2 ✔ | The C6-θ upload guard is itself an existence oracle: a hidden tagged name gets 404, a new name succeeds, and no audit row is written. K-3's proposed fix ("same 404") would extend this oracle to clearance | `gateway.py:932-950`; Prep: `prep.py:618-623` | **New observation.** It is the root of variant (h) |
| G-3 ✔ | Download and purge answer 403 for above-clearance and 404 for unknown | `documents.py:157-168`, `:122-143`; `purge.py:196-207` | Audit K-6. **Deliberate** per the UI migration checklist ("ladder is public"). Unresolved between the two docs |
| G-4 ✔ | `_governance_gate` checks clearance only. A non-member `documents.govern` holder reads and edits a compartmented document's governance (200 vs 404) | `documents.py:293-313` | Audit K-6. Still open |
| G-5 ✔ | `POST /api/compartments/{id}/hold` returns every document name in the compartment to any `documents.legalhold` holder, with no membership check | `legal_holds.py:428-470` | Audit K-6. Still open |
| G-6 ✔ | Events feed: no clearance filter, filters **after** `LIMIT`, returns global ids (gaps count hidden events) | `ingestion.py:66-98` | Audit K-6 (clearance half). Still open |
| G-7 | `audit.view` reads every row, including hidden names and "not covered" reasons | `audit_log.py:40-81` | **New for this WP** (admin-only today). Matters for variant (a) |
| G-8 | Prep `submit` deletes a pending sidecar for the name **before** θ runs, so a non-member can delete a hidden name's pending sidecar | `prep.py:576` vs `:606-623` | **New.** Integrity, minor |
| G-9 | `PUT /documents/{f}/compartment` with an unassignable id answers "compartment not found" for a hidden document and "document not found" for a missing one | `documents.py:467-485` | **New.** Needs `documents.compartment` |
| G-10 | Legal holds do not stop a re-upload from overwriting a held document | `current_hold` used only at `documents.py:918`, `purge.py:244` | Audit K-3 (mentions holds). Still open |
| G-11 | Conversation history replays stored answers and client-supplied sources without re-checking visibility after a revoke | `conversations.py:110-122` | **New for this WP.** Design §5-c |

**These are not built or fixed in this WP** (design only). Design §4 assigns each to the WP that
would close it. G-1 is an integrity defect any `source.upload` user can trigger by knowing or guessing
a name. The first recommendation was to fix it alone, now. **Tery decided (design Q-13) to fix it
with the per-upload identity work (AC2), which moves to second in the build order.** Until AC2
lands, G-1 stays open.

## 13. "The desktop client also picks a classification at upload" — HOLDS; the Prep contract carries compartments too

- `GET /api/prep/bootstrap` returns the full ladder, the assignable compartments and the caller's
  permissions (`prep.py:232-267`). `POST /api/prep/token` issues a classification-and-compartment
  token (`:333-374`).
- `PrepPanel.tsx:475-537` renders only what the appliance supplies. It hides the compartment field
  unless `may_assign_compartment`, and repeats the δ-7 default.
- **Design consequence:** labels and cases change the **Prep contract** (bootstrap snapshot and token
  claims). That is a desktop release, versioned like `faces-contract/1`.

## 14. Groups are already role bundles — HOLDS

A group carries slugs (`group_permissions`), one clearance ceiling (`group_classifications`) and
compartment grants (`group_compartments`). That is exactly Mub's "role = named bundle of labels".
**No new role table is needed** (design §8).

## 15. Document identity is the basename, everywhere — HOLDS, and it is the root of variant (h)

`0004_classification_ladder.py:22-26`: the basename is *"the document's identity everywhere today
(the rag-files volume, the download route, `ingestion_events.display_name`, and the Qdrant payload
`source`)"*. `document_classifications`, `document_compartments` and `document_governance` are keyed
on it. A same-name upload either collides with a document the uploader cannot see (refuse = oracle,
G-2) or overwrites it (integrity, G-1). **Only a per-upload identity removes both** (design §5-h,
decision Q-8).

## 16. Case numbers already exist as free text — relevant to #17

`media_assets.case_number` is captured from the upload form (`media.py:292-467`;
`gateway.py:813`, `:870`; `prep.py:612`). The proposed faces contract makes `case_number` +
`purpose` mandatory on a face search and audits them (`Kuloko_Faces_API_Contract_PROPOSED.md:35,
114-115`). A Case object (#17) should **absorb** these rather than add a third spelling.

## 17. Meeting items #17, #19, #20, #23 — not in the repo

Not found under `docs/` or anywhere else in the tree. They are taken as the brief states them.

## 18. Administrators holds every slug — a convention, maintained by each migration

`SYSTEM_GROUPS`: *"Administrators … Holds every permission slug."* Each slug migration grants itself
to Administrators (`0016_compartments.py:110-118`). The UI groups list shows it as "All permissions".
**A custodian slug withheld from Administrators breaks this convention on purpose.** Decision Q-5.

---

## §B — second sweep (faces, media, agents, admin routers, Qdrant payload)

Items marked ✔ were re-read by hand.

**B-1 ✔ Chunk payload: no access attribute, and no index on `source`.**
- Written by the flow node "build qdrant req" (`appliance/ragtiny.json:695-711`, rag-code twin
  `:1985-2001`).
- The payload is `{text, source, chunk_index, chunk_type, parser}` plus `doc_id` when present.
  Classification is implied by the **collection**, not stored. The point id is
  sha256(`"rag-docs:"+source+":"+idx`) in every collection.
- The only payload index is full-text on `text` (`compose/init/qdrant-init.sh:46-47`,
  `qdrant-classified-init.sh:44-46`). Purge already filters on `source` unindexed (`purge.py:89`,
  `:113`).
- **Split pages are separate `source` values** (`<stem>-page-<n>.pdf`, `ragtiny.json:1472`). The
  parent is derivable **only by regex** (`governance.py:32-37`). A pushdown keyed on the parent name
  therefore misses pages unless the payload carries the governing document name (design §3.4: an
  immutable `document_name` payload field written by a flow patch, backfilled once, no re-embed).

**B-2 Sparse vectors use Qdrant's collection-level `idf` modifier** (`qdrant-classified-init.sh:9-10`,
`auto/19-job-qdrant-init.yaml:23-24`, `ragtiny.json:800`).
- Hidden documents share their collection with visible ones, so **IDF statistics include hidden
  terms**. A visible document's sparse score depends on what hidden documents contain.
- Residual side channel (design §13). Scores are not sent to the browser. This is ranking influence
  only, and low.

**B-3 ✔ Faces already use a Qdrant payload pre-filter**, the precedent the brief asks about.
- `access_filter` = `classification_rank ≤ clearance` AND (`compartment_id` is empty OR in the
  caller's set) (`faces.py:143-166`). Payload indexes exist on `classification_rank` and
  `compartment_id` (`qdrant-faces-init.sh:79-84`).
- **Photo faces have no Postgres row.** Their labels are copied once at ingest and never re-synced.
  They are never purged with a document; only `auto/purgefaces.sh` deletes them.
- **Video faces** are post-checked against Postgres (`video_source_visible`, `faces.py:695-707`) and
  purged with the video (`purge.py:259-268`).

**B-4 ✔ Face search applies its best-score/gap cut BEFORE the video post-filter**
(`faces.py:849-861`; text path `:1033-1054`), and hidden video faces consume `limit` slots. That is the
same starvation shape as §3, on faces. A pre-filter removes it.

**B-5 Agent briefs re-check clearance on read but never compartments** (`agents.py:509-572`).
- No compartment set is stored with the brief; it exists only in the `agent.run.started` audit row.
- Audit rows carry cited source names (`agent.py:448`) and sub-question text (`:303`).
- The brief also leaks a "brief not available" vs "run not found" distinction (`:559`, `:574`),
  owner-only.

**B-6 Role administration reveals and erases compartment information.**
- `GET /api/groups` returns every compartment's key and label, including dormant and retired ones,
  to any `groups.manage` holder (`groups.py:114-119`).
- Group DELETE **cascades `group_compartments` silently** (`0016:80`; audited only as
  `group.deleted`, `groups.py:233-237`). A members PUT audits **counts only** (`:349-356`), so who
  gained or lost coverage is not recorded (handoff A1-1).

**B-7 Compartment managers see count residue by design.** `GET /compartments/{id}/documents` returns
`hidden_count` and a `live_count` that includes above-clearance documents (`compartments.py:669-673`).
Retire's 409 does the same (`:780-785`).

**B-8 A notification bell exists in the UI, but nothing on the server can feed it another user's
event.** *(Corrected 2026-11-03, on Tery's challenge. The first version of this item said "no
notification mechanism exists". That was true of the backend sweep only, which never looked at the
UI.)*
- **The bell:** `ui/src/lib/notifications/store.ts` is the shared notification area. The web UI uses
  it, and so does the desktop app (`windows-client/app/src/prep/bridge.ts:1-16`, which drives Prep
  batch and runtime notices into it). It is **in memory only**, discarded on sign-out
  (`store.ts:7-11`).
- **It already carries no-oracle rules** (`store.ts:13-22`): never a compartment name or cue (δ-1),
  refusals no sharper than the screen (δ-4), "No extractable text" never "failed" (δ-6).
- **What feeds it:** only the user's **own** long-running work, through sources
  `upload | prep | agent | system`.
- **What the server lacks:** no email, websocket, server push or notices table. `users.email` is
  stored and never used. The workflow `send_notification` node is a stored definition behind a 501.
  The only SSE is the `/api/query` reply.
- **Design consequence:** "loud" emergency access (variant f), credential-reset alerts and #23
  alerts need a small **server-side notices table**, fetched by **the existing bell** as a new
  source and subject to its existing rules. That is a table and an endpoint, **not** a new service
  or dependency, and **not** a second bell (design §7.4).

**B-9 No autocomplete, "similar documents" or "more like this" surface exists.** The nearest are
owner-candidates (all active users, `documents.govern`), group-candidates, and register `?q` (applied
after `hidden_document_names`). These are listed in design §4 for completeness.

**B-10 Workflows snapshot compartment labels into stored definitions** with no re-check on read
(`workflows.py:197-198`, `:350-483`). Owner-only. Minor.

**B-11 The `face.search` slug is referenced by the gateway (`gateway.py:478`) but seeded nowhere.**
The chat-answer face path is dormant. Not this WP's concern; noted because a slug in code but not in
`seeds.py` is the drift the Part 11 pin exists to catch.

**B-12 Reclassification does not move points.** It deletes the stale points from every other
collection and re-embeds into the new one (`gateway.py:991-1001`; `purge.py:97-121`). The only Qdrant
write on an access change today is therefore a **delete plus re-ingest**. Nothing today does a
`set_payload` on access change.
