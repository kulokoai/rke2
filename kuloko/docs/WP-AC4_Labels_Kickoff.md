# WP-AC4 — Compartments become labels: many per document, open or need-to-know

**Status:** **LOCKED — Tery 2026-11-04: "All as recommended. Do it. Continue."; AC4a and AC4b BUILT (handoff §9a)** Decisions 1–5
answered as proposed (§10). Assumptions confirmed in `docs/WP-AC4_Labels_Assumptions_Confirmed.md`
(cited as **A-n**): no STOP condition.
Fourth build WP of the WP-AC0 design (**LOCKED**, ratified by Mub 2026-11-03).
**Standing direction (Tery, 2026-11-03 and 2026-11-04):** no backwards compatibility; there is no
valid data on the box. **The data rules still hold** (CLAUDE.md §6, §7.5): never hard-delete; freeze,
don't drop.
**Branch:** `temilson/access-control`.
**Depends on:** AC3a and AC3b verified on Mike Rosen's appliance (run sheets
`WP-AC3a_Appliance_RunSheet.md`, `WP-AC3b_Appliance_RunSheet.md`). ~~Do not start coding AC4 until
their records are in handoff §9a.~~ **Waived by Tery, 2026-11-04 ("Do it. Continue"):** AC4a is
built before AC3 is verified on the box; Mike verifies AC3a, AC3b and AC4 together.
**Source:** `WP-AC0_AccessControl_Design.md` §3.1, §3.3, §8, §9, §11, §14 row AC4; decisions Q-9,
Q-10; meeting items #19, #20.

---

## 1. Why this exists

Today a document can sit in **one** compartment, and every compartment's name is secret from
non-members. Two things are missing:
- **Department labels** (meeting item #20): HR, Payroll, Finance, Operations. Their names are not
  secret, and a document often belongs to more than one ("HR" and "Payroll").
- **More than one label per document** (#19). A payroll dispute file is both HR and Payroll; only
  people in both should see it.

## 2. Objective

1. **A document carries zero or more labels.** It is visible only to someone who holds **every**
   one of them (and every one on its parent, for split pages). Adding a label only ever narrows.
2. **Each label is either open or need-to-know.** Need-to-know behaves exactly like today's
   compartments: its name is shown only to holders and label managers. Open labels (departments)
   are named to anyone who can label documents. **Both kinds gate access the same way.**
3. **Every existing compartment becomes a need-to-know label**, with the same holders and documents.
4. **The screens say "Labels"**, and the wireframe is updated in the same work (Q-9). "No compartment
   change" stays word for word on the label picker (Q-10).

## 3. Design decisions

| # | Decision | Status |
|---|---|---|
| — | **`document_labels (document_name, compartment_id)` PK, `tagged_by`, `tagged_at`.** Backfilled from `document_compartments`, which is then **frozen** (app role keeps SELECT, loses INSERT/UPDATE/DELETE). The `compartments` table keeps its name (additive rule) and gains `visibility text NOT NULL DEFAULT 'need_to_know' CHECK (visibility IN ('open','need_to_know'))` | AC0 §3.3: **locked** |
| — | **One coverage predicate.** `hidden_document_names` reads `document_labels`; `document_tags` returns a **set** per name; one shared `covered()` replaces the four inline copies (A-3). Grep pin: no `document_compartments` read outside the migration and the frozen-table fixtures | AC0 §3.2: **locked** |
| — | **Writers add or remove one label at a time.** Release and clear delete by `(document_name, compartment_id)`, never by name only (A-4) | follows from multi-label |
| — | **Agents:** unchanged — a run's labels are the agent's ∩ the invoker's (A-6) | locked (C4) |
| — | **Prep contract:** `assignable_labels` (list, with `visibility`), token `label_ids` (list). **API level 6**; the desktop requires 6 (A-10) | standing direction |
| — | **Locked wordings:** "No compartment change" verbatim (Q-10); the upload screen never shows the word "need-to-know" (δ-8, A-9); pickers still omit without explanation (δ-2) | locked |
| **1** | **Scope.** **Proposed:** AC4 builds multi-label, open/need-to-know, the Labels screen and the upload default-labels profile only. **Role templates move to AC5F** (they are the same kind of installable data as the industry starter sets). **Upload profiles' "document types" and "extra fields" (case number) move to AC5**, where cases give them meaning. **Alternative:** all of it in AC4, as AC0 §14 lists it | **Tery 2026-11-04: as proposed** |
| **2** | **Who may assign an open label.** Today you can assign only compartments you belong to (or all, with `compartments.manage`). **Proposed:** any `documents.compartment` holder may assign any active **open** label, even one they don't hold, because filing a document to HR is the point of department labels. The existing C5.1 cue then says it "won't appear in your register". Need-to-know labels keep today's rule. **Alternative:** open labels follow today's rule too | **Tery 2026-11-04: as proposed** |
| **3** | **The C-series checkpoints.** About 25 assertions read `document_compartments` directly, and three pin "one compartment per document" (A-8). **Proposed:** their table reads move to `document_labels` and the single-object assertions change on purpose, recorded in each header; every access assertion stays identical | **Tery 2026-11-04: as proposed** |
| **4** | **Faces.** A face point holds one `compartment_id`, and the filter's "match any" is wrong for "must hold all" (A-5). **Proposed:** document and video faces rely on the AC1 `must_not source ∈ H` pushdown (already correct for many labels) and their payload `compartment_id` is no longer written. **Face-import photos** keep one payload label (they have no Postgres row to carry more), filtered as today | **Tery 2026-11-04: as proposed** |
| **5** | **Split.** **Proposed: two WPs.** **AC4a (engine):** the table, the column, every reader and writer, faces, list shapes in the API, Prep contract v3, a multi-select label picker on the existing screens. **AC4b (screens):** the Compartments screen becomes **Labels** (open or need-to-know, holders, documents, state), the Groups screen's grants become editable label chips, slug descriptions and the wireframe (Q-9), and the default-labels upload profile. **Alternative:** one WP | **Tery 2026-11-04: as proposed** |

## 4. What to build (assuming decisions 1–5 as proposed)

**AC4a — backend**
1. Migration `0030_document_labels`: `document_labels` + backfill; `compartments.visibility`;
   freeze `document_compartments`. Idempotent.
2. `compartments.py`: `hidden_document_names` and `document_tags` read `document_labels`;
   `document_tags` returns `{name: frozenset(ids)}`; one `covered()`; `covered_compartment_labels`
   returns a **list** of `{key, label}` per name (only labels the viewer holds — C5 rule).
3. Every inline coverage copy calls `covered()` (download, governance, purge, provenance).
4. Writers: upload (`labels` form field, a list; on replace, the existing labels are kept unless
   the uploader changes them, and every existing label must be one the uploader may assign — the
   C6-θ guard over the set), register editor (`PUT /{name}/labels` with the full set), bulk retag
   (by label), retire.
5. `assignable_compartments`: per decision 2.
6. Response shapes: `labels: [{key, label}]` on register rows, chat sources and the SSE frame, the
   cue, the editor. Workflow node snapshot: a list.
7. Faces per decision 4. Video jobs carry no label (the re-check against `H` decides).
8. Prep contract v3, `API_LEVEL = 6`.

**AC4a — UI and desktop**
9. The upload label picker and the register editor become multi-select, with "No compartment
   change" kept verbatim. Chips render a list. The desktop review offers the same multi-select.
   `REQUIRED_API_LEVEL = 6`. Mock appliance at level 6.

**AC4b**
10. Labels screen (today's Compartments): create with open or need-to-know, holders (groups),
    documents, state; the dormant/retired lifecycle unchanged.
11. Groups screen: label grants become editable chips (the C2 grant path stays the only writer).
12. Slug descriptions by migration (as 0020 did); the wireframe `Kuloko_UI_Prototype_v2_1.html`
    updated in the same commit (Q-9).
13. `role_upload_profiles (group_id PK, default_label_ids)`: a role's default labels pre-fill the
    upload picker; "Upload as…" when a user has several profiles.

## 5. Out of scope

- Restricted cases, case types, the label-gap warning (Q-17) — AC5.
- Role templates (decision 1 → AC5F); document types and extra fields (→ AC5).
- O-1 (brief read re-check) → AC5.

## 6. Acceptance criteria — `docs/checkpoint_wp_ac4.sh` (lines for AC4a; AC4b adds its own)

Positive control before every negative; audit assertions use an `id` watermark.

| # | Check | Pass |
|---|---|---|
| 1 | **Backfill:** every `document_compartments` row has an identical `document_labels` row; every existing compartment is `need_to_know` | zero rows differ |
| 2 | **Two labels, AND:** a document labelled HR + Payroll | a holder of both sees it (search, register, download, events); a holder of HR only does **not** (identical 404 / absence); positive first |
| 3 | **Adding a label only narrows:** add Payroll to an HR document | an HR-only holder stops seeing it; removing Payroll restores it |
| 4 | **Open vs need-to-know names:** an open label and a need-to-know label | a non-holder with `documents.compartment` sees the open label's name in the picker (per decision 2) and **not** the need-to-know one; both gate access identically |
| 5 | **Release deletes one label:** release a document from HR when it also has Payroll | Payroll remains |
| 6 | **Replace keeps labels; θ over the set:** replace a two-label document | labels kept; a replacer who may not assign one of them gets the uniform 404 |
| 7 | **Faces:** a face of a two-label document | not returned to a one-label holder; returned to a holder of both |
| 8 | **Agents:** agent holds HR, invoker holds HR + Payroll | the run sees HR-only documents, not HR + Payroll ones |
| 9 | **Pin:** no `document_compartments` read outside the migration and fixtures; no inline coverage copy | grep clean |
| 10 | **Locked wordings:** "No compartment change" present; no `need-to-know` text in the upload screen | `deliberate-by-design.test.ts` green |

**Existing gates:** suite, eval, C-checkpoints, AC1–AC3 checkpoints, T-9 probe: access assertions
identical; table reads and single-object shapes change on purpose (decision 3).

## 7. Commit

`WP-AC4a: labels engine — many labels per document, open or need-to-know` and
`WP-AC4b: Labels screen, label grants, default labels, wireframe` (or one commit
`WP-AC4: compartments become labels` if decision 5 is "one WP").

## 8. Verification on Mike Rosen's appliance

Same shape as AC3 (deploy, rebuild the desktop app for API level 6, click test, the checkpoint).
Click test: label a document HR + Payroll; a user with only HR doesn't see it; one with both does;
an open label's name appears in the picker for a non-member, a need-to-know one doesn't.

## 9. Size

AC4a is about AC3a's size: ~15 backend files (the coverage helpers, four gates, four writers, upload,
Prep, faces, workflows, gateway chips), ~10 UI files, the desktop contract, ~25 checkpoint reads.
AC4b is mostly screens.

## 10. Decisions needed before coding

1. **Scope:** templates to AC5F and profile types/fields to AC5 (proposed), or all in AC4.
2. **Open labels:** any labeller may assign any open label (proposed), or today's member-only rule.
3. **C-checkpoints:** table reads and single-object assertions change on purpose (proposed).
4. **Faces:** documents and videos rely on the hidden-set pushdown; face imports keep one label (proposed).
5. **Split:** AC4a engine + AC4b screens (proposed), or one WP.
