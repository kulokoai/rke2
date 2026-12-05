# WP-AC4 — Assumptions confirmed (compartments become labels; many per document)

**Status:** step 2 of the CLAUDE.md §6 rhythm. **No code written.** Read against
`temilson/access-control` @ `d5124f3` (2026-11-04).
**Brief:** `docs/WP-AC4_Labels_Kickoff.md` (DRAFT, awaiting Tery's go-ahead).
**Scope source:** `WP-AC0_AccessControl_Design.md` §3.1 (labels), §3.3 (`document_labels`,
`visibility`, `role_upload_profiles`), §8 rows "Compartments → need-to-know labels", "Role
templates", "Upload profiles", §9 (Labels and Roles screens), §11 (D3, δ-7, δ-8), §14 row AC4;
decisions Q-9, Q-10; meeting items #19, #20.
**Evidence:** one read-only sweep of backend, migrations, UI, desktop, faces and tests (`file:line`
below).

**Verdict: no STOP condition.** Three assumptions fail as worded (A-5, A-8, A-11). Each needs a
decision from Tery, not a redesign.

---

## How compartments work today

- **One compartment per document.** `document_compartments.document_name` is the PK
  (`0016_compartments.py:93`; its docstring: "if linking arrives later it is a separate table,
  never a relaxation of this one" — D3).
- **A user holds a compartment through a group** (`group_compartments`); only **active**
  compartments count (`compartments.user_compartment_set`, `:46`). A tag into a dormant or retired
  compartment hides the document from everyone.
- **Names are need-to-know:** the picker shows only compartments you belong to, or all for
  `compartments.manage` (`assignable_compartments`, `compartments.py:100-134`).
- **One coverage predicate, two shapes:** `hidden_document_names` (sets, for lists, counts, the
  events feed and the AC1 Qdrant pushdown) and `document_tags` + `covered` (per name, for the
  post-filter authority and the download, governance, purge and provenance gates).

## The assumptions

| # | Assumption AC4 depends on | Verdict | Evidence |
|---|---|---|---|
| A-1 | **A new `document_labels (document_name, compartment_id)` table, backfilled from `document_compartments`, gives every document the access it has today** | **CONFIRMED** | Each document has at most one tag today, so the backfill is one row per tagged document. "Visible only if the viewer holds every label" with one label is today's rule |
| A-2 | **`hidden_document_names` already gives the multi-label rule if pointed at the new table** | **CONFIRMED** | It selects names with any row whose compartment is not in the caller's set (`compartments.py:155-156`, `:164`). With several rows per name that is "hidden unless every label is held". The AC1 pushdown, register, events feed, date filters, `visible_names`, video-face re-check and replace lookup all go through it |
| A-3 | **`hidden_document_names` is the only predicate to change** | **FAILS as worded; one more function** | `document_tags` returns one id per name (`compartments.py:91-97`, `{r[0]: str(r[1])}` — the last row silently wins) and `covered` compares one value (`:279-280`). They feed the post-filter authority (`retrieval._drop_uncovered`, `:337-344`) and four gates that copy the check inline: download `documents.py:184`, governance `:326`, purge `purge.py:226`, provenance `legal_holds.py:246-249`. **`document_tags` must return a set per name, and every inline copy must call one shared `covered` instead.** Mechanical, but it must be all of them together (the same discipline as AC3's pin) |
| A-4 | **Writers can be switched safely** | **CONFIRMED, with one trap** | Writers: upload `gateway.py:1097-1109`, register editor `documents.py:510-526`, bulk retag `compartments.py:722-740`, retire `:789-794`. **Trap:** release and clear delete by document name only (`compartments.py:723-727`, `documents.py:511`). On a multi-label table that would wipe every label, not just the one being released. Each must delete by `(document_name, compartment_id)` |
| A-5 | **Faces carry over** | **FAILS** | A face point carries one `compartment_id` (`faces.py:601-602`) and the filter is `match any` on it (`:143-172`). On an array that means "holds at least one label", which is wrong for "must hold all". **Document and video faces are already gated by the AC1 `must_not source ∈ H` pushdown**, which is correct for many labels. **Face-import photos have no Postgres row**, so the payload is their only gate. Decision needed (brief decision 4) |
| A-6 | **Agents carry over** | **CONFIRMED** | The run's set is agent ∩ invoker (`routers/agents.py:363-365`), then it goes to `classified_retrieve`, which uses `hidden_document_names`. Unchanged for label sets |
| A-7 | **The `visibility` column changes only who sees NAMES, never who sees DOCUMENTS** | **CONFIRMED by design** | Coverage reads only the document's label rows and the caller's held set; `visibility` plays no part (A-2). "Open" changes `assignable_compartments` (who may see and assign the label), not access |
| A-8 | **The C-series checkpoints run unmodified after AC4** (AC0 §8) | **FAILS** | About 25 checkpoint assertions read or write `document_compartments` directly, and some pin the mechanism: `checkpoint_wp_c0.sh:54-55` (PK = document_name, "1 compartment/doc"), `checkpoint_wp_c2.sh:97-100` ("exactly 1 tag row … PK enforces single-compartment"), `checkpoint_wp_c5.sh:122-134` ("chip field is ONE {key,label} object, never a list"), `checkpoint_wp_w1.sh` (one snapshot per node). Their **access** assertions can stay; their **table reads** move to `document_labels`, and the single-object shape assertions change on purpose. Consistent with Tery's "no backwards compatibility" (2026-11-04). Decision 3 |
| A-9 | **The locked wordings survive** | **CONFIRMED, with care** | δ-7 "No compartment change" stays verbatim on the label picker (Q-10; pinned by `deliberate-by-design.test.ts`). **δ-8 bans the substring `need-to-know` in `IngestPanel.tsx`**, so the upload screen must not show the visibility value. The Labels admin screen may. δ-2 (the picker omits without explanation) applies to need-to-know labels unchanged |
| A-10 | **The desktop needs a contract change** | **CONFIRMED** | Prep sends one `compartment_key` (`routers/prep.py:333`, `:351-361`, token claim `:387`; desktop `types/contract.ts:30-44`, `PrepPanel.tsx:658-665`, `commands/mod.rs`, `session/mod.rs:85`, mock `main.py:329-358`). Many labels means a list. **API level 5 → 6**; no compatibility layer |
| A-11 | **Role templates and upload profiles are small add-ons** | **FAILS as scoped** | Nothing exists for either. Templates overlap AC5F's industry starter sets (Q-27), which install the same kind of data on first run. Profiles' "document types" and "extra fields (case number)" belong with cases (AC5). Decision 1 |
| A-12 | **Response shapes can become lists** | **CONFIRMED** | Single objects today: register `r["compartment"]` (`documents.py:940`), chat `s["compartment"]` (`gateway.py:293`), editor GET/PUT (`documents.py:478`, `:536`), the C5.1 cue (`gateway.py:1235-1237`, `:1278-1281`), workflow node snapshot (`workflows.py:186-201`), video job `compartment_id` (`video_queue.py:157-165`). Each becomes a list (`labels`) |

## Observations outside scope

- **O-1. Brief reads are not compartment-checked** (`routers/agents.py:583`, `:640` check levels
  only). A brief's findings were already filtered at retrieval, so this is not a known leak, but a
  member removed from a label after a run still reads that run's brief. AC0 §4 row 25 plans this
  re-check; it is noted for AC5, where restricted cases make it matter.
- **O-2. `GET /api/groups` lists every group's compartment grants, including inactive ones**
  (`routers/groups.py:97-118`), to `groups.manage`. Unchanged by AC4; noted because need-to-know
  label names reach role managers by design (AC0 §4 row 28).

## What this means for the brief

- **No STOP.**
- **Must state:** `document_tags` returns sets and one `covered` replaces the inline copies (A-3);
  writers delete by label, never by name only (A-4); the C-checkpoint table reads move on purpose
  (A-8); δ-8's ban on `need-to-know` in the upload screen (A-9); API level 6 (A-10).
- **Decisions for Tery:** where templates and profiles go (A-11), who may assign an open label,
  the checkpoint change (A-8), the face rule (A-5), and the screen renaming.

---

## What the AC4a build found (2026-11-04)

1. **The upload picker stays a native multi-select.** The locked test pins the exact
   `<option value="">No compartment change</option>`, so it cannot become checkboxes; the register
   editor, workflow builder and desktop use checkboxes. Choosing "No compartment change" clears the
   other choices.
2. **A face import takes one label at most.** Choosing several stops the batch with a plain
   sentence, rather than silently filing the photos under fewer labels than chosen (decision 4).
3. **Bulk release/retag is still audited as `document.compartment.updated`**; the per-document
   editor writes `document.labels.updated`. The audit screen reads both.
4. **Checkpoint line 1 tolerates an open label created for the click test** (`ALLOW_OPEN=`), and
   reports documents relabelled through the app after the deploy as notes, not failures.
5. **`checkpoint_wp_ux1.sh` line 8** pinned the old editor's "None (clear)"; it now pins the label
   editor's "Clear labels" (changed on purpose; explicit clearing still lives only in the register
   editor).
