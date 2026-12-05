# WP-C3 — Compartments: management & membership control surface

**Phase:** Compartments · **Package:** WP-C3 — the governed control surface (create/relabel/deactivate compartments + grant/revoke membership).
**Branch:** `phase1b-value` · **local commits only, never push.**
**Depends on:** WP-C2.1 committed (`c601880`). C1 enforcement (`classified_retrieve`), C2 tagging (upload selector + tag/untag editor), and the C2.1 enumeration guard (`hidden_document_names` + `name_hidden` in `compartments.py`) are all in place.
**Parent brief:** `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` (D1–D8).

---

## 0. Pre-flight — resolve the carried C2.1 residual FIRST

The WP-C2.1 wrap-up was cut off mid-sentence by an editor freeze, on a residual reading roughly: *"Conversation history: a document … ultimately queried … it leaves its [name/trace]…"*. Before writing any C3 code, re-derive and settle it, because **C3's new revocation feature is exactly what makes it reachable**: a user who legitimately queried a compartmented doc while a member keeps that doc's name/citation in their conversation history *after* you revoke them.

Re-derive and answer, in writing, three things:

1. Does a queried compartmented document's name persist in any **conversation/query-history** or **"recent documents / recently queried"** surface?
2. Is that surface **per-user** (only the querying member ever sees it) or **cross-user / shared** (another account could enumerate it)?
3. Does revocation change the answer — i.e. does a now-revoked member, or anyone else, gain a name-enumeration path through history that the C2.1 register guard doesn't cover?

**Decision rule:** if it's a live *cross-user* enumeration path, it is a C2.1-class no-oracle leak (D4) — close it as **WP-C2.2 before starting C3** (don't build the management layer on an open leak; same "don't half-build the wall" logic that created C2.1). If it's strictly **per-user history of what that account legitimately accessed at the time**, that is audit-legitimate — document the decision explicitly and proceed. Either way this is a *conscious, recorded* call, not a silent carry-past.

---

## 1. Objective

Replace the seed SQL used for the C1/C2 fixtures with real governed product surfaces:

- **Compartment CRUD** — create a compartment, relabel it, deactivate it.
- **Membership grant/revoke** — add/remove a user's membership in a compartment, which is the coverage the C1 caller-set resolver reads.

All of it gated by **`compartments.manage`**, enforced **server-side**. C3 writes the `compartments` and membership tables that C1/C2.1 already *read* — it must not touch `classified_retrieve` (C1), the enumeration guard (C2.1), or the C2 tag-write path beyond what management legitimately needs.

## 2. Design decisions — TO LOCK before coding (recommendations below)

**C3-α — deactivate, not delete. RECOMMENDED.** Compartments are **deactivated (soft state), never hard-deleted.** A deactivated compartment's already-tagged docs **remain hidden to non-coverers** (default-deny holds — deactivation must never *expose* previously-compartmented docs), its tags and audit history are preserved, and it stops being offered in the C2 assign picker. You cannot hard-delete a compartment that has ever had tags or history. Mirrors the appliance "additive only, never delete" discipline. *(Rejected alternative: hard delete — silently strands or exposes tagged docs and destroys audit lineage.)*

**C3-β — stable identity, mutable label. RECOMMENDED.** A compartment has a **stable, immutable identity** (id/slug); the human-readable **label is what relabel changes**, and relabel changes *only* the display label — never the linkage. Relabeling must not re-tag, orphan, or expose a single document. **⚠ Confirm the schema supports this before coding:** C2 described `document_compartments` as *name-keyed*. If the tag linkage is truly keyed on the compartment **name**, relabel is unsafe without a cascade — resolve this in §7 first (either the key is actually a stable slug with name as a label column, or relabel needs a transactional cascade). *(Rejected alternative: name as the key — makes relabel a data-integrity hazard.)*

**Confirm C3-α and C3-β (or adjust) before CC starts.** Membership grant/revoke is mechanical and needs no lock beyond "server-enforced + live revocation" (below).

## 3. What to build

- **Compartment management surface (endpoints + UI).** Create / relabel / deactivate, mirroring the WPA2 governance-editor pattern reused in C2. Every endpoint checks `compartments.manage` server-side and returns **403** if missing, regardless of UI state.
- **Membership grant/revoke (endpoints + UI).** Add/remove a user↔compartment membership. Server-enforced `compartments.manage`. Revocation is **live**: the C1 resolver reads membership fresh per request, so a revoked user loses coverage on their **next** retrieval — verify, don't assume.
- **Reuse, don't re-implement.** Same `compartments.manage` slug-check middleware/dependency as elsewhere; same C1 caller-set resolver semantics; same governance-editor UI idiom.
- **No-oracle carries (D4).** The management surface is reachable **only** by `compartments.manage` holders. A non-manager sees no management surface and no compartment names — absence/forbidden, never a leak of existence. Within the surface, a manager legitimately sees all active compartments (consistent with the C2-β manager branch).
- **Deactivate semantics per C3-α** — hidden stays hidden, tags/audit preserved, dropped from the assign picker.
- **Audit.** Every create / relabel / deactivate / grant / revoke writes an `audit_log` row (actor via `formatIdentity`; for membership: actor, target user, compartment, grant|revoke; for compartments: actor, compartment, old→new label or active→inactive). `audit_log` has no `created_at` — order by `id DESC`.
- **Do not touch** `classified_retrieve`, the C2.1 enumeration guard, or the C2 tag-write path beyond what management requires.

## 4. Out of scope

| Deferred to | What |
|---|---|
| WP-C2.2 (only if §0 finds a live cross-user leak) | Conversation-history / recent-docs name-enumeration path |
| WP-C4 | Agent compartment intersection scoping |
| WP-C5 | Compartment chips on citations/rows; register/governance surfacing |
| — | Full user CRUD — grant/revoke assumes users already exist; creating users is not C3 |
| — | Conversation-history retroactive scrub on revocation — a documented *decision* per §0, not a silent build |

## 5. Acceptance criteria — `checkpoint_wp_c3.sh` + hand UI

**Scripted (API + retrieval + DB + audit):**

1. **Create:** a `compartments.manage` holder creates a compartment via API → row exists, active; a `compartments.manage` holder's assign picker now offers it.
2. **Grant → coverage:** grant a user membership → that user now **covers** a doc tagged to the new compartment (retrieval reflects it, reusing C1 enforcement); DB shows the membership row.
3. **Revoke → live loss:** revoke → the user's **next** retrieval excludes the doc (proves the resolver reads live, not cached).
4. **Relabel (C3-β):** relabel the compartment → label changes; every doc stays tagged, retrieval unchanged, no orphaned or exposed doc — linkage/identity intact.
5. **Deactivate (C3-α):** deactivate → tagged docs **remain hidden** to non-coverers (default-deny holds, nothing exposed); tags + audit preserved; compartment no longer offered in the assign picker.
6. **Server-enforcement:** a user **without** `compartments.manage` gets **403** on every management and membership endpoint (create/relabel/deactivate/grant/revoke), regardless of UI — not just a hidden button.
7. **No-oracle (D4):** a non-manager sees no compartment names via the management surface; the surface is absent/forbidden and leaks no existence.
8. **Audit:** rows exist for each create/relabel/deactivate/grant/revoke, `id DESC`.
9. **Regression:** full suite + retrieval eval green; **C1 leak gate still armed**; **`checkpoint_wp_c2_1.sh` still 6/6** (enumeration guard intact); C2 tagging checkpoint still green. Untagged docs unchanged (D3).

**Hand UI click-through (rendered pixels, not just DOM):** a manager creates / relabels / deactivates and grants / revokes cleanly; a non-manager sees **no management surface and no compartment name anywhere**; chips/labels (if surfaced) render and print per the locked chip grammar.

## 6. Commit

One commit once the checkpoint is green:

```
WP-C3: compartment + membership management (server-enforced, compartments.manage)

- compartment CRUD: create / relabel / deactivate; stable identity, mutable
  label (relabel touches label only, never linkage); deactivate is soft —
  tagged docs stay hidden, tags + audit preserved, dropped from assign picker
- membership grant/revoke; revocation is live (C1 resolver reads fresh);
  granted user gains coverage, revoked user loses it next request
- compartments.manage enforced server-side (403) on every endpoint; no-oracle
  management surface (non-managers see nothing, no name leak; D4)
- every create/relabel/deactivate/grant/revoke audited (id DESC)
- classified_retrieve, the C2.1 enumeration guard, and C2 tagging untouched;
  untagged docs unchanged (D3)
```

**Stop after the WP-C3 checkpoint is green and committed. Report back — do not start WP-C4.**

## 7. Assumptions to confirm before coding

1. **Compartment identity (blocks C3-β):** is the `compartments` table keyed on a stable id/slug with a separate mutable label column, or is the name the key? Confirm how `document_compartments` links — if name-keyed, relabel needs a transactional cascade; settle this before writing relabel.
2. **Is there an `active`/`deactivated` column** on `compartments` (needed for C3-α soft-deactivate), or does the schema currently assume delete? Add the column additively if absent.
3. **Membership table shape** and the exact read the C1 caller-set resolver performs — confirm it reads live so revocation takes effect next request.
4. **The `compartments.manage` slug wiring** — same middleware/dependency used for `documents.compartment` in C2; reuse as-is.
5. **The WPA2 governance-editor UI pattern** to mirror for the management surface (same source C2's tag/untag editor reused).
6. **User enumeration for the grant UI** — does listing users to grant membership need its own capability or no-oracle handling, or is a manager already entitled to see the user list? Confirm before exposing a user picker.
