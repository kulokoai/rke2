# WP-UX6 — findings

**Written:** 2026-08-27 · **Branch:** `phase1b-value` · **On top of:** `70f245f`
**Companions:** `WP-UX6_Assumptions_Confirmed.md` · `Kuloko_Design_Direction.md` ·
`Kuloko_UI_Migration_Checklist.md` · `HandCheck_UX6.md`

| # | Finding | Severity | Disposition |
|---|---|---|---|
| 1 | **The brief's 429 / 1,211 are page files and raw vectors, not documents and not this caller's** | 🔴 | **Mub's decision.** Built the honest way; §1 |
| 2 | Dark mode is a stored preference that does nothing | 🟡 | tokens shipped; toggle deliberately not wired |
| 3 | An acceptance assertion pinned a source string the nav refactor legitimately replaced | 🟡 | superseded and **strengthened**; §3 |
| 4 | Screenshots and the measured-height line could not be produced here | 🟡 | deferred to the hand check; §4 |
| 5 | `.k-btn` / `:where(button)` left standing on purpose | 🟢 | ε checklist item 1 |
| 6 | A killed suite run leaves prompt fixtures that fail the NEXT run | 🟡 | **process**; §6 |

---

## 1. 🔴 The dashboard's headline numbers are not the brief's numbers

**The brief specifies "429 documents and 1,211 chunks". Neither figure should appear on the screen,
for two independent reasons, and the second is a security property.**

**Reason one — 429 is not a document count.** Every candidate that lands near it is **page-level**:
`ingest_files WHERE status='finalized'` is **428**, and the eval harness's own read-only Qdrant
enumeration reports **409 distinct source documents across 5 collections**. The corpus is PDFs split
one row (and one vector source) per page. Rolled up by the register's `-page-N.pdf` regex they are
**58 parent documents**, and **56** after the guards. Labelling 429 as "documents" would overstate
the corpus by roughly **8×**, confidently, on the landing page. `1,211` is the raw **Qdrant vector
total** across all five collections (1,209 today).

**Reason two — a whole-corpus count on the landing page is a count oracle.** It tells every user how
much exists beyond what they can see. That is deliberate-by-design item 3 — *the register never says
"N documents hidden from you"* — reintroduced on the first screen everyone lands on.

**Built instead:** the corpus and freshness tiles read `GET /api/documents`, whose `total`,
`freshness_counts` and the new `vector_total` are computed **after** the clearance guard and the
WP-C2.1 compartment guard and **before** the page slice. Measured moving with entitlement:

| Principal | clearance | documents | vectors |
|---|---|---|---|
| fixture, no compartments | PROTECTED_B | 55 | 1,194 |
| same fixture raised | PROTECTED_C | **56** | **1,196** |

**So an administrator sees ~56, not 429.** Every alternative was checked and none is both honest and
non-leaking. **If you want the whole-corpus figure shown to administrators specifically, that is a
legitimate product call — but it is a decision to take deliberately, not a default**, and it belongs
in its own WP with the oracle question answered explicitly.

## 2. 🟡 Dark mode was a preference that did nothing

`ThemePreference = "system" | "light" | "dark"` (`lib/types/user-data.ts:1`) is stored in
`user_preferences` and **never applied to the DOM**. `ThemeColorProvider.tsx:29` applies the *accent*
preference via `data-theme-color`; nothing anywhere sets a dark class or attribute, and no `.dark`
block existed in either stylesheet despite `darkMode: ["class"]` in `tailwind.config.ts`.

**β ships the complete dark semantic layer. The toggle is deliberately NOT wired**, because nine
screens still hard-code light colours and flipping `data-theme="dark"` today renders most of the
application unreadable. **The switch is thrown by the LAST screen to migrate**, and that is recorded
as §4 of the migration checklist rather than left as a surprise.

## 3. 🟡 An acceptance assertion pinned a source string, and the nav refactor replaced it

`tests/acceptance_phase1.sh` Part 19 grepped `AppSidebar.tsx` for the literal

```
hasPerm("agent.run") || hasPerm("agent.create")
```

UX6-η replaced ten independent inline ternaries with one data-driven `NAV_TIERS` table, so the
literal no longer exists **while the gating is unchanged** — Agent Studio's entry carries
`slugs: ["agent.run", "agent.create"]` and the renderer admits an item on `item.slugs.some(hasPerm)`.

**The assertion was superseded, and replaced with a strictly stronger pair:** the declaration is
still grepped for **both** slugs (which catches a silent narrowing to one — something a behavioural
test that supplies both slugs would miss), **and** the rendered sidebar is now asserted for real by
`ux6-design-baseline.test.tsx`, which mounts it as Alba, as Cassie and as an administrator. **A grep
could never do the second.** Precedent: `checkpoint_wp_c6_1.sh` line 5, deliberately superseded by
WP-C6.2 (`WP-C6.2_Findings.md` finding 3).

**This is the only assertion this WP changed.** `checkpoint_wp_ux2_1a.sh`, `checkpoint_wp_ux4.sh`,
`checkpoint_wp_ux5.sh` and `admin-floor-ui.test.tsx` all pass **unmodified** — including against the
re-tokened `StandingBanner`, whose behaviour, wording, `role="status"` and absence of a dismiss
control were untouched.

## 4. 🟡 Two acceptance criteria could not be produced in this environment

**§6.8 (before/after screenshots) and the measured-height half of §6.6 both need a browser.** There
is no headless Chromium on this box, and installing Playwright or Puppeteer would add a dependency
**and** fetch a browser binary — which §6.4 ("`package.json` diff is empty") and the air-gap rule
both forbid. **Faking either was the wrong answer**, so both are deferred to `HandCheck_UX6.md`
(Part B, steps 10–11), which is the primary gate for this WP anyway.

The density *target* is stated and designed to: **1366×768**, not the brief's 1440×900, because the
constraining case is a records officer on a standard-issue laptop and a layout that fits there fits
everything above it (`WP-UX6_Assumptions_Confirmed.md` §6).

## 5. 🟢 `.k-btn` and the legacy `:where(button)` rule are left standing, deliberately

`.k-btn` (`kuloko-theme.css:164`) declares no `background` and inherits near-black from
`:where(button):not(.ui-button)` (`globals.css:129`) — UX2's "Preview renders solid black beside an
identically-classed Edit", reproduced from source. **`.k-btn` is used in 10 screen components and
the legacy rule governs every `<button>` in the application.** Touching it is an app-wide visual
change inside a one-screen WP, so it is **item 1 on the per-screen checklist** instead. The new
`.k-ui-btn` declares its own background in every variant, which is the defect not repeated.

## 6. 🟡 Process — a killed suite run poisons the next one

The first full-suite invocation was killed at a 10-minute tool cap, mid-run. It left
`zz-p14-orgB-…` and `zz-p14-nosy-…` prompt rows behind, and **the next run failed two Part 13/14
assertions because of them** — `picker list composes scope AND clearance … (got: nosy,nosy,use)` and
`no prompt rows from this part remain (got: 2)`. Neither was a code regression; the run ids proved
it (leftovers `p1a2604893`, the clean run `p1a2656329`).

**Standing note for future sessions:** the suite takes well over ten minutes and **must be run
detached, never under a foreground timeout.** Part 1's teardown sweeps `zz-smoke-*` but the
`zz-p13-*` / `zz-p14-*` prompt fixtures are cleaned inline, so a run that dies mid-flight leaves
them. Before re-running after an aborted attempt:

```
docker exec kuloko-db psql -U kuloko_admin -d kuloko \
  -c "DELETE FROM prompt_versions WHERE prompt_id IN (SELECT id FROM prompts WHERE name LIKE 'zz-p1%');" \
  -c "DELETE FROM prompts WHERE name LIKE 'zz-p1%';"
```

## 7. Open, carried forward

- **F1** (capability vs membership on Groups & Permissions) → **WP-UX6.1**, with the rest of that
  screen. Untouched here; the floor banner and `admin_count` are unaffected.
- **`policies.manage`** is seeded, grantable since WP-UX4, and has **no screen**. It is deliberately
  **absent** from the new navigation rather than listed and dead → **WP-UX7**.
- **The CHATS panel** still occupies ~40% of the sidebar and is usually empty. It needs a decision
  (is Chat or the register the primary surface?), not a migration — IA §8.
- **F5** — the smoke fixtures holding `groups.manage` — remains Mub's, unchanged by this WP.
