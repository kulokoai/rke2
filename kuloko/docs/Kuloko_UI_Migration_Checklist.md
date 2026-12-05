# Kuloko — UI migration checklist

**Status:** LIVE, from `WP-UX6-ε`, 2026-08-27.
**Companions:** `docs/Kuloko_Design_Direction.md` (α) · `docs/Kuloko_Information_Architecture.md`
**Baseline shipped by WP-UX6:** `ui/src/styles/kuloko-tokens.css` ·
`ui/src/styles/kuloko-primitives.css` · `ui/src/components/ui/primitives/`

---

## 0. How this is meant to be used

**WP-UX6 migrated exactly one screen — the dashboard — and shipped this list instead of migrating the
rest.** That is deliberate: every WP on this project that stayed narrow landed cleanly, and the two
that grew mid-flight (C6, UX2.1a) both needed remediations. A UI rewrite is the most tempting thing
yet to let grow.

**One screen per work package. Copy §2 into the WP's brief and tick it.**

## 1. What is already done, and what is left

The baseline exists. The screens do not use it yet.

| | Count | Where it goes |
|---|---|---|
| **row** implementations | **22 classes / ~9 families** — `documentRow*` (6), `sourceRow*` (8), `ingestionMetricRow`, `modelMenuItemRow`, `promptBuilderRow`, `promptTagRow`, `k-row-danger` | → `KFormRow`, or a real `<table>` |
| **card** implementations | **8** — `card`, `k-card`, `k-card-sm`, `k-login-card`, `promptCard`, `promptCardHeader`, `dashboardChatCard`, `ingestionSourceCard` | → `KCard` |
| **banner / notice** | **3** — `dashboardWarning`, `documentsActionNotice`, `ingestionNotice` | → `StandingBanner` |
| **modal / overlay** | **6 class combinations** — `workspaceModal` ×3, `overlayBackdrop`, `adminModalActions`, `workspaceModalHeader` | → `KConfirmDialog` where it is a confirmation |
| **`window.confirm` call sites** | **16**, across 8 screens | → `KConfirmDialog` |

**Screens, in recommended order.** Worst-first, because the baseline is proven by the hard cases:

| # | Screen | Why this position | WP |
|---|---|---|---|
| 1 | **Groups & Permissions** | the worst screen, the one the tester keeps hitting, and where friction already cost an administrator lockout. Carries **F1** (capability vs membership) | **WP-UX6.1** |
| 2 | Compartments | shares the master-detail shape; migrate straight after Groups so the pattern is settled once | — |
| 3 | Data Ingestion → **Documents** | 14 of the 22 row classes live here | — |
| 4 | Prompt Library / Prompt Builder | 4 row classes, 2 card classes, 2 confirm sites | — |
| 5 | Agent Studio | — | — |
| 6 | Workflow Builder | **contains register item 5** (visible-but-disabled Deploy). Read §3 twice | — |
| 7 | Users · Models · Audit Log | small, mostly tabular | — |
| 8 | Login | one card, no logic | — |
| 9 | Chat / query workspace | last: it owns the known-failing test and the streaming states | — |
| — | **The sidebar's empty CHATS panel** | ~40% of sidebar height, usually empty. **Needs a decision, not a migration** — IA §8 | — |
| — | **`policies.manage`** | seeded slug, no screen. Build it, or record that it is unbuilt | **WP-UX7** |

## 2. The per-screen checklist

Tick every line. A screen is not migrated until all of them are true.

**Tokens**
- [ ] No hex, `rgb()`, `hsl()` or hand-typed `px` in the screen's CSS — every value is a `--k-*` token.
- [ ] Nothing reaches past the semantic layer to a raw palette value (`--k-navy`, `--k-blue`, …).
- [ ] Spacing comes from `--k-space-*`; type from `--k-text-*`. No bare numbers.
- [ ] The screen renders correctly with `data-theme="dark"` on `<html>` (see §4).

**Primitives**
- [ ] No new card, row, banner or dialog component was written. Imports come from
      `@/components/ui/primitives`.
- [ ] Every `window.confirm` on the screen is replaced by `KConfirmDialog`.
- [ ] Tabular data is a `<table>`, not a stack of divs (direction rule 1).
- [ ] No card inside a card (direction rule 2).
- [ ] The accent colour appears **once**, on the primary action (direction rule 3).

**Focus and keyboard**
- [ ] Every interactive element shows the focus ring. Tab through the whole screen and watch.
- [ ] The ring is **visible against its own background** — check any control that is itself accent-coloured.
- [ ] `KConfirmDialog` opens with **Cancel** focused, and Escape closes it.

**Density**
- [ ] The screen's primary content fits **one viewport at 1366×768** without vertical scrolling,
      or the WP states why it cannot and what was cut.
- [ ] **State the measured content height before and after.** A claim of "denser" without two
      numbers is not a result.

**The legacy button rule**
- [ ] Every `<button>` on the screen either carries `.k-ui-btn` or declares its own background.
      `.k-btn` declares none and inherits near-black from `:where(button):not(.ui-button)`
      (`globals.css:129`) — that is the "Preview renders solid black beside an identically-classed
      Edit" defect.
- [ ] **Do not delete the `:where(button)` rule** until the last screen migrates. It governs every
      button in the application; removing it early is an app-wide visual change inside a one-screen WP.

**Security — the part that is not cosmetic**
- [ ] `docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ re-read **before** touching copy. See §3 below.
- [ ] `ui/src/__tests__/deliberate-by-design.test.ts` passes **unmodified**.
- [ ] No count, badge or empty-state on the screen reports something the caller cannot see.
- [ ] Any tile/metric added is backed by a query, or is not added.

**Verification**
- [ ] `npx tsc --noEmit` clean · `npx vitest run` at or above the recorded baseline.
- [ ] The screen's own checkpoint script passes **unmodified**.
- [ ] Before/after screenshots at 1366×768, committed with the WP.
- [ ] Hand check as `admin` **and** as a non-entitled account (Alba), rendered pixels, not a green script.

## 3. The eight behaviours a coherence pass will want to "fix"

**They are load-bearing anti-oracles. Do not normalise them.** Full text in
`docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ; asserted in `ui/src/__tests__/deliberate-by-design.test.ts`.

1. No feedback when an upload inherits a compartment the actor cannot see.
2. The compartment picker omits compartments **without explanation**.
3. The register never says "N documents hidden from you" — **absence only**.
4. Identical, unhelpful 404s on purge / provenance / download refusals.
   *(A `403 "document above clearance"` is correct and different — the classification ladder is
   public. The **compartment** gate is the one that must answer 404.)*
5. Deploy is **visible but disabled**, with "execution not yet available".
6. **"No extractable text — this document won't be searchable."** — never "failed".
7. **"No compartment change"** as the upload default — deliberately not "None".
8. No contextual help explaining what compartments *are*, near any compartment control.

**If a checklist line and one of these conflict, the anti-oracle wins and the inconsistency is
correct.**

## 4. Dark mode — defined, deliberately not switched on

`kuloko-tokens.css` ships a complete dark semantic layer, and `ThemePreference` has had a `"dark"`
value all along that **was never applied to the DOM**. WP-UX6 did **not** wire the toggle, and that
is a decision rather than an omission: nine screens still hard-code light colours, so flipping
`data-theme="dark"` today renders most of the application unreadable.

**The switch is thrown by the LAST screen to migrate, not the first.** Until then a migrating WP
tests dark by setting the attribute by hand in devtools and confirming its own screen.

## 5. Definition of done for the whole migration

- Every screen in §1 ticks §2.
- `globals.css` legacy vocabulary (`.card`, `.dataTable`, `:where(button)`) is unreferenced and
  deleted in one mechanical follow-up.
- `kuloko-theme.css`'s `k-*` classes are either promoted into the primitives or removed.
- The theme toggle is wired and `ThemePreference` finally means something.
- `docs/Kuloko_Design_Direction.md` still describes what the product looks like. **If it does not,
  update the document — do not let the code drift silently. That drift is what produced 34 findings.**
