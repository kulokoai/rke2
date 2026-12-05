# WP-C5 — Compartments: chips & labels on entitled-viewer read surfaces

**Phase:** Compartments · **Package:** WP-C5 — surface the compartment on the reads a coverer is *already* entitled to see (citations, register rows, governance register). Leak-sensitive: this is the mirror image of C2.1.
**Branch:** `phase1b-value` · **local commits only, never push.**
**Depends on:** WP-C4 committed (`669181f`). C1 enforcement, C2 tagging, C2.1 enumeration guard, C3 management/membership, C4 agent intersection all in place.
**Parent brief:** `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` (D1–D8).
**Companion (next):** WP-C5.1 — management/UX surfacing (agent-member display + uploader cue), batched separately by risk class.

---

## 1. Why this is its own package (and why it's leak-sensitive)

Every place you *add* a compartment chip is a place you could accidentally render a
compartment **name** to someone who doesn't cover it — which is exactly the secret D4/C2.1
protect. C5 is the inverse of C2.1: C2.1 made hidden docs *absent*; C5 *labels* the docs a
coverer can see. The safety comes from one discipline — **a chip renders only where the
viewer already covers the compartment, gated by the same predicate as retrieval and
enumeration.** Because C2.1 already makes a non-coverer's row/citation absent, a correctly
gated chip inherits that safety; the risk is a chip-rendering path that bypasses the gate.
So this package gets its own **leak-gated checkpoint**, and a chip on a non-coverer's screen
is an instant, zero-tolerance failure — same class as a C2.1 leak.

## 2. Objective

For a viewer who covers a compartment, show the compartment on the surfaces where that
document already appears — its **citations** in a query answer, its **row** in the document
register, and its **row** in the WPA2 governance/freshness register — using the **locked chip
grammar**, rendering both on screen **and in print**. A non-coverer sees neither the row nor a
chip (inherited from C2.1) and never a placeholder/"compartmented" marker (D4). Untagged docs
show no chip (D3).

## 3. Design decisions — LOCKED

**C5-α — coverage-gated chips, absence-only for non-coverers. LOCKED.** A compartment chip
renders **only** for a viewer whose covered set includes that compartment, resolved through the
**same coverage predicate** used by C1 retrieval / C2.1 enumeration — never a separate or
UI-only check. No chip, badge, placeholder, "compartmented", or "N hidden" marker ever renders
to a non-coverer (D4); their row is simply absent as C2.1 already guarantees. Untagged docs get
no chip (D3). *(Rejected: any "this is compartmented" affordance shown to a non-coverer — that
is precisely the oracle the whole phase prevents.)*

**C5-β — reuse the locked chip grammar; single-compartment; label-driven. LOCKED.** Chips
reuse the **existing locked chip/badge grammar** (the same component family as the clearance
badges) — do not invent a new visual language. One chip per document (the `document_compartments`
PK is one-per-doc; the UI reflects that, never multi). The chip shows the compartment's **current
human label** (so a C3 relabel is reflected live), not the slug/UUID. *(Rejected: a bespoke chip
style, or keying the chip on the raw slug/id instead of the label.)*

## 4. What to build

- **Citations.** Where a query answer cites a compartmented document the viewer covers, render
  the compartment chip on the citation, reusing the clearance-badge render path so it inherits
  existing print behaviour. Coverage-gated per C5-α.
- **Document register rows.** The register row for a compartmented doc the viewer covers carries
  the chip. (The row's *presence* is already C2.1-gated; C5 only adds the label to rows that pass.)
- **Governance / freshness register rows.** Same chip on the WPA2 governance-register row for a
  covered compartmented doc.
- **One render gate, reused everywhere.** Mirror the "one gated predicate" discipline: a single
  chip-visibility helper that answers "does this viewer cover this doc's compartment?" from the
  same resolver C1/C2.1 use, called by every chip site. Scattered per-surface checks are how a
  forgotten chip leaks — consolidate.
- **Print.** The chip must survive the print/PDF path on every surface above — the recurring
  police-customer requirement. If clearance badges already print, route chips through the same
  print styles so they inherit it; verify, don't assume.
- **Do not touch** the read/enumeration/management/agent logic (C1–C4). C5 is presentation only:
  it *labels* rows that the existing gates already decided to show. It must not change which rows
  appear, which docs retrieve, or any count.

## 5. Out of scope

| Deferred / not this WP | What |
|---|---|
| WP-C5.1 | Agent↔group membership display in Groups/Compartments admin UI (the C4 API-only gap); post-upload "tagged to X, now hidden from you" uploader cue (`WP-C3_HandCheck_Findings.md` finding 1) |
| Product decision (not surfacing) | `skipped_empty` signal + whether to OCR image-only PDFs (`WP-C3_HandCheck_Findings.md` finding 2) — needs a scope call before it's sized; does **not** ride C5 |
| — | Any change to coverage, retrieval, counts, or management — C5 is presentation only |

## 6. Acceptance criteria — `checkpoint_wp_c5.sh` + hand UI (leak-gated)

Reuse the standing `ia-case-kestrel` fixture + ephemeral `zz-smoke` accounts (member + non-member).

**Scripted:**

1. **Coverer sees the chip:** a compartment **member** sees the chip on the fixture doc's
   citation, register row, and governance-register row, showing the compartment's current label.
2. **Non-coverer sees nothing:** a same-clearance **non-member** sees no row **and** no chip on
   all three surfaces — absence only, no placeholder/"compartmented"/redacted marker (D4).
   A chip visible to the non-member anywhere is an **instant gate failure**.
3. **Relabel reflected:** relabel the compartment (C3) → the chip shows the **new label** for the
   coverer, no stale slug/label.
4. **Single-compartment:** the doc shows exactly **one** chip, never multiple.
5. **D3 non-regression:** an untagged doc shows **no** chip for either viewer, on all three surfaces.
6. **Presentation-only invariance:** the set of rows returned, the counts, and retrieval results
   are **byte-identical** to pre-C5 for both viewers — C5 added labels, not visibility.
7. **Regression:** full suite + retrieval eval GREEN, C1 leak gate armed; `checkpoint_wp_c1/c2/
   c2_1 (6/6)/c3/c4` all still pass.

**Hand UI (rendered pixels + print — the police-customer check):** load citations, the register,
and the governance register as the **member** and confirm the chip renders per the locked grammar;
as the **non-member** confirm no row and no chip anywhere; then **print / export to PDF** each
surface as the member and confirm the chip **survives onto paper**, not just the screen.

## 7. Commit

```
WP-C5: compartment chips on entitled-viewer read surfaces (coverage-gated, render + print)

- compartment chip on citations, document-register rows, and governance-register
  rows for viewers who cover the compartment; reuses the locked chip grammar,
  single-compartment, current-label-driven (C3 relabel reflected)
- one chip-visibility helper reusing the C1/C2.1 coverage predicate — chip renders
  only where the row already passes; absence-only for non-coverers, no placeholder (D4)
- chips render on screen and survive the print/PDF path
- presentation only: no change to coverage, retrieval, counts, or management (C1–C4
  untouched); untagged docs show no chip (D3)
```

**Stop after the WP-C5 checkpoint is green and committed. Report back — then WP-C5.1.**

## 8. Assumptions to confirm before coding

1. **The locked chip/badge grammar + component** — where the clearance badge is rendered today;
   reuse that exact component/print path for compartment chips (C5-β).
2. **The coverage predicate is reusable at render time** — the viewer's covered-compartment set
   is available (or cheaply resolvable via the C1 resolver) on the citation / register / governance
   render paths; one shared chip-visibility helper wraps it.
3. **The three render sites** — citation rendering, document-register row rendering, governance/
   freshness-register row rendering — and whether they share a component (one change) or are three
   separate sites (wrap each through the shared helper).
4. **Print behaviour of the existing clearance badge** — does it already survive print/PDF? If yes,
   chips inherit by using the same styles; if no, that's a print-path gap to close for both.
5. **Single-compartment holds in every render site** (no multi-chip assumption anywhere).
6. **No count/visibility coupling** — confirm no chip site can alter which rows render or any count
   (presentation-only invariance, §6.6).
