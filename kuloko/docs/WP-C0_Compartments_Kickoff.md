# WP-C0 — Compartments: data model & migrations

**Phase:** Compartments (Phase-1a-scale, security core)
**Package:** WP-C0 — the foundation package. **Additive schema + slug seed only. No behavior change.**
**Branch:** `phase1b-value` · **local commits only, never push.**
**Parent brief:** `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED` (decisions D1–D8 LOCKED).

---

## 1. Objective

Lay the data model compartments will stand on, and nothing else. After WP-C0 the database knows what a compartment is, how groups get membership, and how a document is tagged — but **no code reads any of it yet**. Retrieval, ingest, agents, and UI are untouched. The whole point of this package is that it is provably inert: the full test suite and the retrieval eval must come out **identical** to before, which is the evidence that we added structure without changing behavior.

This mirrors the discipline that has worked all phase: build the keystone first, prove it changes nothing, then hang enforcement off it in WP-C1.

## 2. Guardrails (do not cross in this WP)

- **Do NOT touch `classified_retrieve`** or any retrieval path. No filtering yet.
- **Do NOT touch the Node-RED flows, the ingest/upload path, the agent code, or any UI.**
- **Do NOT add speculative columns or fabricated default rows.** Empty tables are correct. (Same "no fabricated defaults" rule as `document_governance`.)
- **Do NOT invent a new id/PK or naming convention.** Match whatever the existing native tables use (e.g. `document_governance`) — integer identity vs uuid, `snake_case`, timestamp type, FK style. Consistency over preference.

## 3. What to build

### 3.1 Migration

Add one new migration, using the repo's existing migration mechanism and the **next sequential number** after the current highest (the same mechanism that seeded `agent.create` / `agent.run` in migration 0001). If migrations are reversible in this repo, provide the down/rollback too.

The DDL below is **reference** — adapt types, PK style, and FK targets (`users`, `groups`) to the actual schema. Confirm the real table names for users and groups before writing the FKs.

```sql
-- Compartments: first-class, need-to-know containers (client/case/file). Relabelable.
CREATE TABLE compartments (
    id          <PK per repo convention>,
    key         TEXT       NOT NULL UNIQUE,           -- stable machine key, e.g. 'ia-case-2231'
    label       TEXT       NOT NULL,                  -- relabelable display, e.g. 'File 2231'
    active      BOOLEAN    NOT NULL DEFAULT TRUE,     -- deactivate, never delete (WP-C3)
    created_by  <FK users.id> NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Membership is granted via GROUPS (D5), mirroring clearance-via-groups.
CREATE TABLE group_compartments (
    group_id        <FK groups.id> NOT NULL,
    compartment_id  <FK compartments.id ON DELETE CASCADE> NOT NULL,
    granted_by      <FK users.id> NOT NULL,
    granted_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, compartment_id)
);

-- Document tagging. Keyed on document_name like document_governance, so LEGACY docs are taggable.
-- document_name as PRIMARY KEY enforces ONE compartment per document (D3 / Q3) at the schema level.
CREATE TABLE document_compartments (
    document_name   TEXT PRIMARY KEY,
    compartment_id  <FK compartments.id ON DELETE RESTRICT> NOT NULL,
    tagged_by       <FK users.id> NOT NULL,
    tagged_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

Notes on the constraints (these encode locked decisions — keep them):

- `document_compartments.document_name` as PK is how we enforce **one compartment per document** for now (Q3). If linking arrives later, it is a *separate* table, not a relaxation of this one.
- `ON DELETE RESTRICT` from `document_compartments` to `compartments` means a compartment that still tags documents **cannot be hard-deleted** — you deactivate it (`active=false`). That is the intended behavior; do not switch it to CASCADE.
- `group_compartments … ON DELETE CASCADE` on `compartment_id` is fine: removing a compartment that tags nothing should clean up stray grants.

### 3.2 Seed the two new permission slugs

In the same migration, seed the two slugs from D6 using the **existing slug-seed pattern** (whatever migration 0001 did for the agent slugs):

- `compartments.manage` — create/relabel/deactivate compartments + grant membership.
- `documents.compartment` — assign/remove a document's compartment tag.

Grant both to the **Administrators** role by default (match how `documents.govern` was granted). Do not grant them to anyone else. Seed the slugs only; **do not** wire any endpoint or UI to them in this WP.

### 3.3 Link-readiness / sealed-compartment non-preclusion

Two future features must not be blocked by this schema, and both are satisfied by doing nothing extra now — just don't paint us in:

- **Linking (future WP-CL):** `compartments.id` is the stable FK target a future `compartment_links` table will reference. Keeping compartments first-class (which this DDL does) is all that's needed. **Do not** build any link table now.
- **Sealed compartments (open design note):** a future `ALTER TABLE compartments ADD COLUMN sealed BOOLEAN NOT NULL DEFAULT FALSE` must remain a clean, no-rewrite change. Do **not** add a `sealed` column now (no speculative columns) — just don't structure anything that would make adding it later painful.

## 4. Out of scope (explicitly deferred to later WPs)

| Deferred to | What |
|---|---|
| WP-C1 | The compartment filter inside `classified_retrieve`; eval-harness leak checks |
| WP-C2 | Upload compartment selector; tag/untag editor; write path |
| WP-C3 | Compartment CRUD + membership-grant UI + audit |
| WP-C4 | Agent compartment intersection scoping |
| WP-C5 | Compartment chips + surfacing |

## 5. Acceptance criteria (WP-C0 is done when all pass)

Run the hand-checkpoint script `checkpoint_wp_c0.sh` and confirm every line PASS. In words:

1. The migration applies clean on a fresh up; (if reversible) the down drops all three tables and un-seeds the slugs.
2. Tables `compartments`, `group_compartments`, `document_compartments` exist with the columns and constraints above — in particular `document_compartments.document_name` is the PK (single-compartment-per-doc), and the `document_compartments → compartments` FK is `ON DELETE RESTRICT`.
3. Slugs `compartments.manage` and `documents.compartment` exist and show up in an **admin's** `/api/auth/me`; they do **not** appear for a non-admin (e.g. Cassie).
4. **No fabricated defaults:** all three tables are empty.
5. **Zero behavior drift:** the full suite is still GREEN at its prior count, and the retrieval eval is unchanged at its prior count. This is the load-bearing check — if either moves, WP-C0 touched something it shouldn't have.

## 6. Commit

One commit for the WP once the checkpoint is green. Suggested message:

```
WP-C0: compartments data model + slugs (additive, no behavior change)

- compartments, group_compartments, document_compartments (name-keyed, 1/doc)
- seed compartments.manage + documents.compartment, granted to Administrators
- no retrieval/ingest/agent/UI changes; suite + eval unchanged
```

If the build is interrupted: `git status` → WIP-commit anything uncommitted → resume from committed state. Git has protected every interrupted build this project; keep the habit.

## 7. Assumptions to confirm before writing code (flagged honestly)

These are repo specifics I could not verify from outside the codebase; confirm each against `~/gbox2/` before building:

- The migration framework/format and the current highest migration number.
- The real table names and PK types for **users** and **groups**, and the exact slug/permissions/role tables and the seed pattern used for `agent.*` in migration 0001.
- How `documents.govern` was granted to Administrators (copy that exactly for the two new slugs).
- The exact commands for the full test suite and the retrieval eval (`tests/retrieval-eval/`).
