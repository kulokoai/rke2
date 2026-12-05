# WP-UX6 — Assumptions confirmed before coding

**Written:** 2026-08-27 · **Branch:** `phase1b-value` · **On top of:** `70f245f`
**Method:** `CLAUDE.md` §6.2 — confirm the brief's §8 assumptions, report failures before building.

**Three of the six checks contradict the brief, and a seventh question the brief never asked — where
the dashboard's numbers actually come from — turned out to drive the whole tile design.** None is a
stop-and-report condition. Detail below, summary here:

| # | Assumption | Verdict |
|---|---|---|
| 1 | Is there an existing token source? | ⚠️ **PARTLY** — two competing ones. β is consolidation, not creation |
| 2 | What does `.k-btn` inherit, and from where? | ✅ **CONFIRMED** exactly as UX2 described. Blast radius measured |
| 3 | How many bespoke rows / dialogs / banners? | ✅ **COUNTED** — 22 row classes, 3 notices, 8 cards, 16 `window.confirm` |
| 4 | Is `admin_count` sufficient for F1? | ➖ **MOOT** — F1 belongs to Groups, deferred to WP-UX6.1 |
| 5 | Is the aesthetic direction locked? | ✅ **LOCKED** — the prototype, per `CLAUDE.md` §9 |
| 6 | Which viewport is the density target? | ⚠️ **CHANGED** — targeting 1366×768, the stricter case |

---

## 1. Existing token source — PARTLY, and there are two of them

β is **extraction and consolidation**, which the brief correctly flagged as the risky shape.

| Source | Where | Contents |
|---|---|---|
| shadcn `--ui-*` HSL triplets | `globals.css:15-33` | colour roles only, consumed by `tailwind.config.ts` |
| the prototype palette | `kuloko-theme.css:93-114` | `--navy --blue --gold --slate --mid --red --amber` + fonts, **"verbatim from the wireframe `:root`"** |
| a third, orphaned set | `globals.css:7-14` | `--bg --panel --text --muted --border --accent --radius` |

**44 custom properties across the two files, and no overlap in naming.** What does **not** exist
anywhere:

- **no spacing scale** — every gap is a hand-written `px` value
- **no type scale** — same
- **no focus ring**, and **`grep -c focus src/app/globals.css` returns `0`.** UX2's severity-4
  finding is confirmed literally: 2,396 lines, zero `:focus` rules
- **no dark theme.** `tailwind.config.ts` declares `darkMode: ["class"]` and **no `.dark` block
  exists in either stylesheet**

**A finding the brief did not have.** `ThemePreference = "system" | "light" | "dark"`
(`lib/types/user-data.ts:1`) is stored in `user_preferences` and **never applied to the DOM.**
`ThemeColorProvider.tsx:29` sets `data-theme-color` for the *accent* preference; nothing anywhere
sets a dark class or attribute. **Dark mode is a preference the user can save and that does
nothing.** β's light-and-dark token set is what makes that preference honest, so it is in scope.

## 2. `.k-btn` — confirmed exactly, blast radius is app-wide

`.k-btn` (`kuloko-theme.css:164`) declares padding, radius, font, border, flex — **and no
`background`.** The background arrives from a legacy element rule:

```css
/* globals.css:129 */
:where(button):not(.ui-button) { ... background: var(--accent); color: #fff; }   /* --accent: #111827 */
```

So a bare `<button class="k-btn">` renders **solid near-black**, while `.k-btn.k-btn-ghost`
(which *does* declare `background: transparent`) renders as a link. That is UX2's "Preview beside
an identically-classed Edit" finding, reproduced from source.

**Blast radius, measured:** `.k-btn` is used in **10 screen components**; the `:where(button)` rule
governs **every `<button>` in the application** that does not carry `.ui-button`. **Removing or
altering that rule is therefore an app-wide visual change and is NOT in this WP** — UX6 migrates one
screen. β defines the button tokens; the legacy rule is left standing and is item 1 on the ε
checklist for each screen that migrates.

## 3. Bespoke implementations — counted, so ε is sized honestly

Distinct class families defined across `globals.css` + `kuloko-theme.css`:

| Primitive | Count | Examples |
|---|---|---|
| **row** | **22 classes / ~9 families** | `documentRow*` (6), `sourceRow*` (8), `ingestionMetricRow`, `modelMenuItemRow`, `promptBuilderRow`, `promptTagRow`, `k-row-danger` |
| **card** | **8** | `card`, `k-card`, `k-card-sm`, `k-login-card`, `promptCard`, `promptCardHeader`, `dashboardChatCard`, `ingestionSourceCard` |
| **banner / notice** | **3** | `dashboardWarning`, `documentsActionNotice`, `ingestionNotice` |
| **modal** | **6 class combinations** | `workspaceModal` × 3 variants, `overlayBackdrop`, `adminModalActions`, `workspaceModalHeader` |
| **confirm** | **16 `window.confirm` call sites** across 8 screens | Compartments, Groups, Models, Users, PromptBuilder, PromptPicker, IngestPanel, WorkflowBuilder |

**`StandingBanner.tsx` already exists** (WP-UX5-γ) and was written to be generic — its own header
says *"Generic on purpose… the brief asks for reuse rather than a bespoke component per condition."*
**γ's banner primitive is therefore that component, kept and adopted, not a replacement.** Rewriting
it would break `admin-floor-ui.test.tsx` for no gain and would violate acceptance criterion 2.

## 4. `admin_count` and F1 — moot in this WP

`admin_count` is present on the `/api/auth/me` payload (`controlPlane.ts:111`) and is already
consumed by `AdminFloorBanner`. **F1's capability display lives on Groups & Permissions, which this
WP no longer rebuilds** — the reference implementation is the dashboard. F1 moves to **WP-UX6.1**
with the rest of that screen. Nothing here regresses it: the floor banner is untouched.

## 5. Aesthetic direction — LOCKED, and it was already locked

The brief's §3-α said "NEEDS MUB'S DECISION" and §8.5 said to stop if unlocked. **It is locked, and
the lock predates the brief:** `CLAUDE.md` §9 states *"the wireframe is the spec"*, and
`kuloko-theme.css:2` records the palette as *"ported from docs/Kuloko_UI_Prototype_v2_1.html …
verbatim from the wireframe `:root`"*. Mub's instruction to extract tokens **from the prototype**
confirms it.

**So α is not a new choice — it is writing down the one already made** and stopping the drift away
from it. `docs/Kuloko_Design_Direction.md` records it. **No stop-and-ask is required.**

## 6. Density target — 1366×768, not 1440×900

The brief's §6.6 asked the question and answered it provisionally. **Taking the brief's own
prompt seriously: a records officer on a 1366×768 laptop is the constraining case**, and a layout
that fits there fits 1440×900 necessarily. **The density target is therefore 1366×768** and the
measurement is stated against it.

---

## 7. The data behind the dashboard — MEASURED, and the brief's figures do not survive

**This is the assumption the brief did not list and the one that mattered most**, because the WP's own
thesis is that *a plausible number looks like working software*. Every proposed tile was run as SQL
against `kuloko-db`, against Qdrant, and finally end-to-end through the API as three real principals.

**The brief's "429 documents and 1,211 chunks" are whole-corpus, page-level, unguarded figures. They
are not what the appliance should display, for two independent reasons.**

### 7.1 Where 429 and 1,211 come from

| Candidate | Measured 2026-08-27 | |
|---|---|---|
| `count(*) FROM ingest_files` | 445 | |
| ...`WHERE status='finalized'` | **428** | ← the brief's "429" |
| `count(*) FROM ingest_file_chunks` | 1,155 | |
| `sum(chunk_count)` | 1,153 | |
| **Qdrant `points_count`, all five collections** | **1,209** | ← the brief's "1,211" |
| distinct PARENT documents (`-page-N.pdf` rolled up, real regex) | **58** | |
| **`GET /api/documents` `total`, at PROTECTED_C** | **56** | ← what the register actually reports |
| **`GET /api/documents` `vector_total`, at PROTECTED_C** | **1,196** | |

### 7.2 Why 429 is not a document count at all

`ingest_files` rows are **page files**. The corpus is PDFs split per page, so 445 rows roll up to
**58 parent documents** — and the register, which is the screen users already read, reports **56**
after its guards. **Calling 429 "documents" would be wrong even with no security model in play:**
they are pages. The dashboard would have been off by roughly 8×, in the confident direction.

### 7.3 Why a raw count would ALSO be a count oracle

Even corrected to parents, a global count on the landing page tells a caller how much exists beyond
what they can see. That is deliberate-by-design item 3 — *the register never says "N documents hidden
from you"* — reintroduced by another door, on the first screen every user lands on.

**Measured, through the API, as three real principals:**

| Principal | clearance | `total` | `vector_total` |
|---|---|---|---|
| fixture at PROTECTED_B, no compartments | PROTECTED_B | **55** | 1,194 |
| same fixture raised to PROTECTED_C | PROTECTED_C | **56** | 1,196 |

The counts move with entitlement, which is exactly the property required.

### 7.4 The resulting design

**The corpus and freshness tiles are fed by `GET /api/documents` — the register itself.** Its `total`
and `freshness_counts` are computed **after** the clearance guard and the WP-C2.1 compartment guard
and **before** the page slice, so the number is *that caller's* corpus by construction. `vector_total`
was **added additively** in the same place, under the same guards. This is `CLAUDE.md` §6's "one
enforcement predicate, reused everywhere" — the alternative was re-implementing two security guards
in a second place, which is how oracles get built.

| Tile | Source | Gate |
|---|---|---|
| Documents · freshness | register `total` / `freshness_counts` | `source.view` (the register's own) |
| Chunks (vectors) | register `vector_total` (**new, additive, post-guard, pre-slice**) | same |
| Median + p95 query latency | `audit_log.detail->>'latency_ms'`, `action='query.run'` — present on **4,246/4,246** rows | `audit.view` |
| Refused attempts | `audit_log` `authz.denied` | `audit.view` |
| Agent activity | `agent_runs` by `status`; `agents WHERE enabled` | `agent.run` or `agent.create` |
| Access model | `users` / `groups` / `compartments` | `groups.manage` |

**Verified end-to-end against the running appliance** (`GET /api/dashboard/summary`, three fixtures):

- **Alba** (`query.run`, `source.view`) → `{"window_days": 7}` and nothing else.
- **Cassie** (adds `agent.*`) → the `agents` section **only**.
- **Auditor** (`audit.view` + `groups.manage`) → `queries` (p50 **12,540 ms**, p95 **32,966 ms**,
  294 runs), `authz_denied` **162**, `access` (60 users / 67 groups / 3 compartments).

**A section the caller is not entitled to is ABSENT — not null, not zero.** Absence means "not
entitled to know"; zero means "none". The UI checks `!== undefined`, never `> 0`.

**A tile that cannot be computed is not built.** Checked and deliberately absent: storage/disk
consumption (no source on the control plane), GPU utilisation (the mode-lock arbitrates it and
exposes no metric), retrieval quality (the eval harness is offline, not a live query), and
active-session counts (Redis holds opaque tokens with no queryable index).

**No number is hardcoded anywhere.** Consequently **the dashboard will show an administrator ~56
documents, not 429** — and that is the correct number. This is the single most important thing for
Mub to confirm by eye, and it is called out in §12 of the report.

## 8. Blast radius of the landing-page change

`/` currently renders `KulokoChatShell`. **Only two files couple to that**: `KulokoChatShell.tsx`
and `AppSidebarShell.tsx` (`getConversationHref` → `/?conversationId=…`). Chat moves to `/chat`,
deep links become `/chat?conversationId=…`, and `/` becomes the dashboard. **Reported rather than
assumed silently**, because it changes a route a user may have bookmarked.

## 9. Baseline recorded before any edit

`npx tsc --noEmit` **clean** · `npx vitest run` **200 passed / 1 failed (201)** — the single failure
is the known pre-existing `query-workspace.test.tsx` (`CLAUDE.md` §4). **The vitest baseline has
moved again** since handoff §9a's `125/126` at `141b895`; UX3/UX4/UX5 added files. 200/201 is the
number this WP is measured against.
