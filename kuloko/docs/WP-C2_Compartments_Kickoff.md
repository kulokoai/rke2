# WP-C2 — Compartments: ingest & tagging path

**Phase:** Compartments (Phase-1a scale, but C2 is the value layer, not the security core)
**Package:** WP-C2 — make compartment tagging usable through the product.
**Branch:** `phase1b-value` · **local commits only, never push.**
**Depends on:** WP-C1 verified + committed (`947d124`). `classified_retrieve` already enforces compartments on the read side.
**Parent brief:** `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` (D1–D8).

---

## 1. Objective

Replace the SQL we used to seed the C1 fixture with real product surfaces: a **compartment selector on upload** and a **tag/untag editor** for existing documents. Enforcement already exists (C1) — C2 only *writes* tags and exposes the picker; it must not touch the read path. Lower risk than C1, with two things to respect: don't regress the uncompartmented upload/ingest path (the majority case), and enforce the tagging capability **server-side**, not just by hiding UI.

## 2. Two design decisions — LOCKED (confirmed by Mub 2026-07-24)

**C2-α — who may assign a compartment. LOCKED.** Assigning or removing a compartment — at upload *or* via the editor — **requires the `documents.compartment` slug** (D6). Users without it upload uncompartmented (default none, D8); an admin/manager tags afterward. One assignment rule in both places. (The rejected alternative — any uploader self-tagging into a compartment they belong to, without the slug — was declined: compartment assignment stays a governed action for police-grade tagging.)

**C2-β — no-oracle picker (applies D4). LOCKED.** The compartment picker lists only compartments the actor may assign: **compartments they are a member of, plus ALL active compartments if they also hold `compartments.manage`.** A plain `documents.compartment` holder never sees the names of compartments they're not in — compartment names are themselves sensitive (knowing `ia-case-kestrel` exists is a leak). Managers can tag anything; a scoped tagger sees only their own.

## 3. What to build

- **Upload selector.** Add an optional compartment field to the upload flow, mirroring exactly how classification is captured today; **default none**. On submit, if a compartment is chosen and permitted (C2-α/β), the gateway writes `document_compartments` (name-keyed) atomically with the ingest request. An uncompartmented upload must behave **byte-identically to today**.
- **Tag/untag editor.** A governance-style editor (mirror the WPA2 governance editor pattern) to **set / replace / clear** a document's compartment after upload, keyed on `document_name` so **legacy docs are taggable**. Single-compartment per doc (set/replace/clear, never multi-add) — the `document_compartments` PK already enforces one per doc; the UI must reflect that, not fight it.
- **Endpoints, server-enforced.** Every assign/remove checks `documents.compartment` server-side and returns **403** if missing, regardless of UI state. The list/picker endpoint applies the C2-β visibility rule server-side too.
- **Audit.** Every tag / retag / untag writes an audit row (actor via `formatIdentity`, `document_name`, old→new compartment). `audit_log` has no `created_at` — order by `id DESC`.
- **No new read code.** Do **not** touch `classified_retrieve` or the enforcement predicate — C1 owns the read side. C2 only writes tags and lists compartments.

## 4. Out of scope (later WPs)

| Deferred to | What |
|---|---|
| WP-C3 | Compartment CRUD, relabel/deactivate, membership grant/revoke UI (`compartments.manage`) |
| WP-C4 | Agent compartment intersection scoping |
| WP-C5 | Compartment chips on citations/rows; register/governance surfacing |

## 5. Acceptance criteria — run `checkpoint_wp_c2.sh` + a hand UI click-through

**Scripted (API + retrieval + DB + audit):**

1. Tag a previously-untagged doc via the API as a slug-holder → a compartment **member** retrieves it, a same-clearance **non-member** does not (reuses C1 enforcement); DB shows the tag.
2. Untag → the doc is visible again to everyone at its clearance.
3. Upload a new doc with a compartment selected → it arrives tagged; retrieval reflects it.
4. Upload with none selected → untagged, behaves as today (D8 default; the regression case).
5. A user **without** `documents.compartment` → **403** on the tag endpoint (server-side, not just a hidden button).
6. Picker visibility (C2-β): a plain slug-holder's list shows only their compartments; a `compartments.manage` holder's shows all active; verify against the list endpoint.
7. Single-compartment: tagging an already-tagged doc **replaces**, doesn't accumulate.
8. Audit rows exist for each tag/retag/untag, `id DESC`.
9. **Regression:** the uncompartmented ingest path is unchanged; full suite + retrieval eval green (the C1 leak gate still armed and passing).

**Hand UI click-through (Cassie/Alba, rendered pixels not just DOM):** the upload screen shows the compartment selector only when the actor may assign; the editor sets/replaces/clears cleanly; **no compartment name the actor isn't entitled to ever appears** in either surface; chips/labels render and print (reuse the locked chip grammar if you surface the current tag).

## 6. Commit

One commit once the checkpoint is green:

```
WP-C2: compartment tagging — upload selector + tag/untag editor (server-enforced)

- optional compartment on upload (default none, D8); write path -> document_compartments
- governance-style tag/untag editor, name-keyed (legacy docs taggable), single-compartment
- documents.compartment enforced server-side (403); no-oracle picker (members + managers)
- tag/retag/untag audited; classified_retrieve untouched; uncompartmented path unchanged
```

**Stop after the WP-C2 checkpoint is green and committed. Report back — do not start WP-C3.**

## 7. Assumptions to confirm before coding

- The upload endpoint and **how classification is captured + written today** — mirror that exact path for the compartment field.
- The **WPA2 governance-editor UI pattern** to reuse for the tag/untag editor.
- The slug-check middleware/dependency used elsewhere (reuse for `documents.compartment`).
- The shape of a list-compartments endpoint (new in C2) and where the picker consumes it.
- ~~Confirm C2-α and C2-β~~ — **LOCKED 2026-07-24** (both as recommended: slug-gated assignment, member-scoped picker with manager-sees-all).
