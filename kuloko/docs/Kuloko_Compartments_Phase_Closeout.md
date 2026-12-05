# Kuloko — Compartments Phase Closeout (WP-C0 → WP-C5.1)

**Date:** 2026-07-28 · **Branch:** `phase1b-value` (local commits only, not pushed)
**Final commit:** `90a0279` (WP-C5.1) · **Status:** complete — automated checkpoints + human hand-checks green.

---

## 1. What this phase delivered

Compartmented (need-to-know) access control layered on top of the existing Protected A/B/C
classification model. Where classification is *hierarchical* (C-cleared sees A+B+C), a compartment
is *orthogonal*: even at the right clearance, you see a compartmented document only if you are a
member of its compartment. This is the control a police customer needs for things like an internal-
affairs case file — restricted by need-to-know, not by rank.

Eight work packages, each committed only after its checkpoint passed, each additive and reversible:

| WP | Commit | Delivered |
|----|--------|-----------|
| C0 | `70023c8` | Compartments data model + permission slugs (additive, no behaviour change) |
| C1 | `947d124` | Enforcement in `classified_retrieve` + a leak-gated retrieval eval |
| C2 | `84a0286` | Tagging: compartment selector on upload + tag/untag editor (server-enforced) |
| C2.1 | `c601880` | Closed a document-enumeration leak — hidden docs absent from every list/count/search surface |
| C3 | `0884c65` | Management: compartment create/relabel/deactivate + membership grant/revoke |
| C4 | `669181f` | Agents scoped by **intersection** — an agent reaches a compartment only if both it *and* the invoker are in it |
| C5 | `5138d04` | Compartment chips on the reads a coverer is entitled to see (render + print), coverage-gated |
| C5.1 | `90a0279` | Surfacing: agent membership in the admin UI + a post-upload cue that tells an uploader when a doc won't appear in their own register |

---

## 2. The security property achieved

A same-clearance user who is **not** a member of a compartment cannot, through any surface:

- **retrieve** the compartmented document (C1);
- **detect that it exists** — no row, no filename, no count, no governance/queue entry, no search
  hit, no pipeline-events entry (C2.1 — "no-oracle": absence is the only signal, never a 403 or a
  "hidden" placeholder that would itself confirm existence);
- **reach it through an agent** — an agent cannot lend its grant to an uninvited user, and a user
  cannot borrow an agent's grant (C4 intersection);
- **see its name on a chip or label** — chips render only for coverers, gated by the same predicate
  as retrieval (C5).

Compartment names themselves are treated as sensitive (knowing `ia-case-kestrel` exists is a leak),
so pickers and management surfaces show a user only the compartments they are entitled to. Untagged
documents are entirely unaffected throughout (the majority case is unchanged).

## 3. Verification posture

- **Per-WP checkpoints:** each package shipped with a scripted checkpoint (`checkpoint_wp_c*.sh`);
  all green, and all re-run green at the end of the phase against the final images.
- **Leak-gated retrieval eval:** a golden-question set runs through the real query path with a
  **zero-tolerance** cross-compartment and over-clearance leak gate; GREEN throughout, with the C1
  leak gate armed on every subsequent WP.
- **Full acceptance suite:** 491 checks / 0 failed at phase end (19 parts).
- **Human hand-checks (rendered pixels):** the leak-sensitive surfaces (register, governance
  register, citations, agent runs, chips + print) were verified by eye by two testers using an
  inside-member / outside-non-member pairing — the outside tester confirming, at pixels, that a
  compartmented document is entirely invisible to her, including a direct filename search returning
  "0 documents" with the freshness counts also reading zero (no count oracle).

The governing discipline throughout: one enforcement predicate, reused everywhere, resolved fresh
per request from Postgres — never a scattered per-surface filter (scattered filters are how a
forgotten surface leaks; that principle is what turned up and closed the C2.1 enumeration gap).

## 4. Standing items (non-blocking; carried forward)

None of these block the phase or affect the security property. They are UX/product items surfaced
during the work, logged rather than silently carried:

1. **`skipped_empty` / OCR — a product decision (not yet a WP).** Image-only / scanned PDFs ingest
   with zero extractable text and are silently non-retrievable. Two questions for Mub/Mike: should
   the appliance **OCR** scanned PDFs, or is silent-skip the intended boundary — and either way, the
   uploader should be **told** "no extractable text, this won't be searchable." Note the standing
   corpus finding (project state 0.3/0.4): GPU-Docling gives no speedup on this box; OCR is CPU-bound.
2. **Session-expiry gives no cue.** When a session expires mid-task the app silently drops controls
   (observed: the compartment selector vanished) instead of saying "session expired, sign in again."
   App-wide behaviour, not compartments-specific; same "correct behaviour, missing signal" family as
   item 1. (The compartment-tagged-upload version of this — "did my doc vanish?" — *was* fixed in C5.1.)
3. **Pre-existing UI test failure.** `ui/src/__tests__/query-workspace.test.tsx` fails on a clean tree
   independent of this phase (a mocked fetch consumed by an extra request the workspace now makes);
   worth a small housekeeping fix. Confirmed not a compartments regression.

## 5. Where this sits in the roadmap

Per the Functional Gap Analysis (2026-07-04), the compartments phase **completes the Phase-1a trust
story** — segregation is what lets a police agency put real data on the box at all, and it was the
prerequisite the value layer must inherit. The control plane (Phase 0: FastAPI backend, Postgres,
Redis, MinIO, auth/RBAC/audit) and classified retrieval (Phase 1a) are in place and now hardened
with compartments. The branch is `phase1b-value`; the remaining Release-1 deliverables are the
**Phase 1b value layer** — Prompt Library (R4), structured-data reports (R5), and report sharing
(R6). Those are the natural next tracks, and they now ride on a security foundation that is complete
on both automated and human verification.

---

*Commit lineage on `phase1b-value`: `70023c8` → `947d124` → `84a0286` → `c601880` → `0884c65` →
`669181f` → `5138d04` → `90a0279`. Local only; not pushed.*
