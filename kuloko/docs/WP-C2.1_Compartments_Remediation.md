# WP-C2.1 — Compartments: close the document-enumeration no-oracle leak

**Phase:** Compartments · **Package:** WP-C2.1 — a focused security remediation (not a feature).
**Branch:** `phase1b-value` · **local commits only, never push.**
**Depends on:** WP-C2 committed (`84a0286`). C1 enforcement + `document_compartments` in place; `classified_retrieve` is the model to mirror.
**Parent brief:** `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` (D3, D4).

---

## 1. Why this exists

WP-C2's own verification surfaced it: the document **register still lists a compartmented doc's row — including its filename — to a same-clearance non-member.** `IA_Case_Kestrel_Brief.txt` appearing to a non-investigator tells them an IA case named Kestrel *exists* — which is exactly the secret D4 (no-oracle) protects, and the exact bad moment in front of a police customer. This is **security, not surfacing polish**: it's the same class of gap as the billing-total scroll path closed in C1 — a document-enumeration surface that isn't running the compartment filter. C5's chip/label work can still ride later; the list *filtering* is closed here, now, so the wall isn't half-built through C3–C4.

## 2. Objective

A same-clearance non-member must be **unable to detect a compartmented document's existence through any enumeration or count surface** — not the register, not a total, not a governance/review queue, not a picker, not filename search. Compartmented docs the caller can't cover are **absent**: no row, no filename, not counted. No `403`, no placeholder, no "N hidden" marker — absence is the only no-oracle-safe signal (D4). Untagged docs are unaffected (D3).

## 3. What to build

- **Sweep every document-enumeration and document-count surface** — don't fix only the one probe caught. At least: the document register/list endpoint(s); the WPA2 governance/freshness register and its review queue; any document/source picker (prompt library, agent authoring, share targets); filename search / autocomplete; any document count or total shown in UI or API; export/download listings.
- **Route them through one compartment-aware listing path.** Mirror the "one gated predicate" discipline that makes `classified_retrieve` trustworthy: a single listing/enumeration helper that applies the compartment **coverage filter** (default-deny; compartmented doc kept only if the caller's set covers it or it's untagged), reused everywhere docs are listed or counted. If listing is currently scattered across ad-hoc queries, consolidating them behind that helper is the substance of this WP — scattered filters are how a forgotten surface leaks.
- **Reuse the C1 caller-set resolver.** Same membership resolution as retrieval; callers pass their resolved set (agent path passes empty until WP-C4 — consistent, conservative).
- **Counts must exclude hidden docs.** A total that silently includes a compartmented doc is a count oracle — treat it exactly like a row.
- **Do not change `classified_retrieve` (already correct) or the tagging surfaces (C2).** This is additive filtering on enumeration/count paths only. Listing stays a read — follow existing audit conventions (per-row list auditing is not expected).

## 4. Out of scope

C5's compartment **chips/labels** on rows that a member *is* entitled to see; management/grant UI (C3); agent scoping (C4). This WP is strictly: hidden docs don't appear or count for those who can't cover them.

## 5. Acceptance criteria — `checkpoint_wp_c2_1.sh` + hand UI

**Scripted (reuse the standing `ia-case-kestrel` fixture + ephemeral `zz-smoke` accounts):**

1. **Register/list:** the non-member's document list contains **no row and no filename** for the compartmented fixture; the member's list does contain it.
2. **Count/total:** any document count returned to the non-member **excludes** the compartmented doc (compare member vs non-member totals; the delta is exactly the compartmented set).
3. **Governance/freshness register + review queue:** compartmented doc absent for the non-member, present for the member.
4. **Picker / filename search:** the compartmented doc is not suggested/returned to the non-member by any document picker or filename search.
5. **No-oracle shape:** absence only — no `403`, no placeholder row, no "hidden"/redacted marker, no count discrepancy that reveals a number.
6. **D3 non-regression:** untagged docs are listed and counted identically for both users.
7. **Regression:** full suite + retrieval eval green, C1 leak gate still armed.

**Hand UI (the exact probe that first flagged this):** load the register as the non-member and confirm — at rendered pixels — **no row, no filename, no chip, and no count discrepancy** for the compartmented doc. This time the check is scoped to the *filename itself*, not just compartment labels/keys.

## 6. Commit

```
WP-C2.1: close document-enumeration no-oracle leak (register/list/counts compartment-filtered)

- compartment coverage filter applied to all document listing + count surfaces,
  routed through one compartment-aware listing path (mirrors classified_retrieve)
- compartmented docs absent (no row, no filename, not counted) to non-coverers; D4
- classified_retrieve and tagging surfaces untouched; untagged docs unchanged (D3)
```

**Stop after the checkpoint is green and committed. Report back — then WP-C3.**

## 7. Assumptions to confirm before coding

- Where document listing is implemented — a single repository/service function, or scattered queries per surface (the latter is the real work: consolidate or filter each).
- The WPA2 governance-register / review-queue query path.
- Any document/source picker and filename-search endpoints.
- How document counts/totals are computed and where they surface.
- Confirm the C1 caller-compartment-set resolver is reusable as-is for listing.
