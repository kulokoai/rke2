# WP-C3 §7 — assumptions confirmed against HEAD (c601880), 2026-07-25

1. **Compartment identity (C3-β): SAFE — no cascade needed.**
   `compartments` (migration 0016): `id` UUID PK + `key` TEXT UNIQUE (stable
   machine identity) + `label` TEXT (mutable display) + `active` BOOL +
   `created_by/created_at`. `document_compartments` links by **`compartment_id`
   UUID FK** (ON DELETE RESTRICT) — the "name-keyed" phrase in the C2 brief
   referred to the *document* side (`document_name` PK, so legacy rag-docs
   files are taggable), never the compartment side. **Relabel = `UPDATE
   compartments SET label` — touches nothing else; linkage rides the UUID.**

2. **`active` column: EXISTS** (0016, default true). C1's
   `user_compartment_set` and C2's `assignable_compartments` already filter
   `c.active` — deactivation darkens docs and leaves pickers, with zero new
   enforcement code. The FK RESTRICT already blocks hard-delete of a
   tagging compartment at the schema layer. No migration needed for C3.

3. **Membership shape + live revocation: CONFIRMED.**
   Membership is via groups (D5, locked): `group_compartments(group_id,
   compartment_id, granted_by, granted_at)` ∘ `group_members`.
   `compartments.user_compartment_set()` runs the join **fresh per request,
   explicitly uncached** ("a stale cached set here would be a leak-shaped
   bug") — so grant/revoke of a `group_compartments` row is live on the
   next retrieval. C3's "user↔compartment membership" surface therefore
   grants/revokes **group↔compartment** rows; a user's coverage follows
   from their group memberships, one mechanism, per D5. (Checkpoint grants
   the fixture user's own group, so "user gains/loses coverage" is still
   what is proven.)

4. **Slug wiring: reuse `require("compartments.manage")`** — same
   dependency C2 uses for `documents.compartment`. Slug seeded in 0016,
   granted to Administrators, description already says "create, relabel,
   and deactivate compartments; grant compartment membership via groups".

5. **UI pattern:** admin-screen idiom (`GroupsScreen.tsx` +
   `app/admin/<x>/page.tsx` + `AppSidebarShell`), nav item gated by
   `hasPerm("compartments.manage")` (absent for non-holders — the same
   WP6 slug-gating; server 403 is the guarantee). Editor interaction
   mirrors the WPA2 governance editor / C2 tag editor (cp() client,
   audited saves, notices).

6. **Principal enumeration for the grant UI:** grants target **groups**
   (D5), so no *user* list is needed. Group names for the grant picker
   are exposed via a new manage-gated candidates endpoint (id + name
   only) — the exact `owner-candidates` idiom WPA2 used for the owner
   picker (purpose-scoped list behind the capability that uses it),
   rather than requiring `groups.manage`. A `compartments.manage` holder
   learning group names is audit-legitimate admin surface; they learn no
   memberships, permissions, or compartment facts they don't already
   govern.

**C3-α and C3-β are confirmed as locked — no adjustment required.**
No new migration; C3 is app-layer only (endpoints + UI + checkpoint).
