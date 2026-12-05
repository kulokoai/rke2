# WP-UX6 — hand-check sheet

**For:** Mub · **Build under test:** `phase1b-value`, WP-UX6 working tree
**Time:** ~20 minutes · **Accounts:** `admin`, plus **Alba** and **Cassie** for Part C

> **THIS IS THE PRIMARY GATE, NOT A SUPPLEMENT.** Density and legibility are pixel judgements. The
> checkpoint proves the entitlement gating and the anti-oracles; it cannot prove the screen is
> *better*, which is the entire point of the work package.

---

## P0 — Freshness gate. Do this first; if it fails, stop.

The standing rule from `HandCheck_UX5_Findings.md` **F2**: grep a **user-visible string this WP
introduces**, in the **served** path only. Author-verified non-zero before this sheet was issued
(result recorded in §9 of the report).

```
docker exec kuloko-rag-ui sh -c \
  "grep -rl 'Every figure below is queried live' /app/.next/server /app/.next/static | wc -l"
```

**Expect ≥ 1.** Zero means you are looking at an old bundle and **every observation below is void** —
rebuild (`docker compose -p kuloko build rag-ui && docker compose -p kuloko up -d rag-ui`) and re-run.

*Do not use image `CreatedAt`, and do not grep an identifier name — minifiers rename locals, and
`/app/.next/cache` is build cache, not served output. All three were tried in the UX5 round and all
three were wrong.*

---

## Part A — the dashboard is now the landing page (as `admin`)

| # | Step | Expect | ✅/❌ |
|---|---|---|---|
| 1 | Sign in | You land on **Appliance**, not Chat | |
| 2 | Read the tiles | Corpus · Freshness · Query performance · Access model · Agents · Refused attempts | |
| 3 | **Corpus — read the document count** | A number in the **fifties**, not four hundred. **See the note below — this is the most important line on the sheet.** | |
| 4 | Corpus subtitle | Says *"Visible at your clearance (PROTECTED_C)"* | |
| 5 | Query performance | A median **in seconds**, a 95th percentile, and a run count. Not a placeholder | |
| 6 | Agents | If nothing has run: the words *"No agent has run in the last 7 days."* — **not a bare 0** | |
| 7 | Every number | Plausible against reality. **Nothing is a dash, a spinner that never resolves, or a round number** | |

### ⚠️ Step 3 — the number changed on purpose, and you should push back if you disagree

**The brief said 429 documents and 1,211 chunks. The dashboard shows ~56 and ~1,196. Both of your
figures were checked and neither is what the screen should display:**

- **429** is `ingest_files` rows with `status='finalized'` (428 today). Those are **page files** — the
  corpus is PDFs split per page. They roll up to **58 parent documents**. Showing 429 as "documents"
  would be wrong by about 8×, in the confident direction, before any security question arises.
- **1,211** is the **raw Qdrant vector total** across all five collections (1,209 today).
- Both are **whole-corpus** figures. Putting a whole-corpus count on the landing page tells every
  user how much exists beyond what they can see — deliberate-by-design item 3 (*the register never
  says "N documents hidden from you"*), reintroduced on the first screen everyone sees.

**So the tiles read the register's own guarded totals**, which sit behind the clearance guard and the
C2.1 compartment guard. The number moves with entitlement — measured: 55 at PROTECTED_B, 56 at
PROTECTED_C. **If you want the whole-corpus figure shown to administrators, that is a legitimate
call, but it needs to be an explicit decision — say so and it becomes a follow-up WP.**

---

## Part B — the baseline itself (as `admin`)

| # | Step | Expect | ✅/❌ |
|---|---|---|---|
| 8 | **Press Tab repeatedly** from the top of the dashboard | **Every** focused element shows a visible blue ring. There was **no `:focus` rule anywhere** before this WP | |
| 9 | Tab onto a primary (blue) button | The ring is still visible **against the blue** — that is what the double-ring token is for | |
| 10 | Resize the browser to **1366×768** | The dashboard fits without vertical scrolling | |
| 11 | Look for anything ugly | Report it. This is the reference screen; if the baseline is wrong, it is wrong everywhere it goes next | |

---

## Part C — the navigation mirrors the permission model

| # | Step | Expect | ✅/❌ |
|---|---|---|---|
| 12 | As `admin`, read the sidebar | Three headings, in order: **WORKSPACE · OPERATIONS · SYSTEM** | |
| 13 | Check the renames | *Documents* (was Data Ingestion) · *Prompts* (was Prompt Library) · *Models* (was Model Catalog) · *Users* (was User Management) | |
| 14 | Click each one | Every item lands on **the same screen as before**. Content did not move | |
| 15 | Confirm **Groups & Permissions** is NOT renamed | Correct: it does not hold compartments yet. It becomes *Groups & Access* in **WP-UX6.1**, when the content actually moves | |
| 16 | Confirm there is **no Policies item** | `policies.manage` is seeded but has no screen. A nav item for an unbuilt screen is its own kind of lie — **WP-UX7** | |
| 17 | **Sign in as Alba** | She sees **WORKSPACE only**. No OPERATIONS heading, no SYSTEM heading — not greyed out, **absent** | |
| 18 | Alba's dashboard | **Corpus and Freshness only.** No Query performance, no Access model, no Agents, no Refused attempts | |
| 19 | **Sign in as Cassie** | She gains **OPERATIONS** and the **Agents** tile, and still no SYSTEM | |

**Step 18 is the security-relevant line.** A withheld tile must be **absent**, never a zero — zero
would assert that the appliance had no denials, which is a claim she is not entitled to and which may
be false.

---

## Part D — the anti-oracles survived a coherence pass

This WP is the single most likely thing to tidy one of these away. The suite asserts all eight
byte-identically (`ui/src/__tests__/deliberate-by-design.test.ts`); these two are worth an eyeball
because they are the ones a designer's instinct reaches for first.

| # | Step | Expect | ✅/❌ |
|---|---|---|---|
| 20 | Upload a PDF with no text layer | **"No extractable text — this document won't be searchable."** — verbatim, and specifically **not** "failed" | |
| 21 | Open the upload compartment picker | The default option reads **"No compartment change"** — **not** "None" | |
| 22 | Same picker | It lists only compartments you may assign, and **says nothing about the ones it omits** | |

---

## Part E — regressions this WP could plausibly have caused

| # | Step | Expect | ✅/❌ |
|---|---|---|---|
| 23 | Open **Groups & Permissions**, untick a member, **Save** | The removal confirmation still fires, naming who goes (WP-UX5 β) | |
| 24 | Look at the standing admin banner if the appliance is at one administrator | Amber, still present, **still no dismiss control**. Its styles were re-tokened; its behaviour was not touched | |
| 25 | Click **New chat** in the sidebar | Chat opens at **`/chat`**. Chat moved off `/` when the dashboard took the landing page | |
| 26 | Open a previous conversation | Deep link is now `/chat?conversationId=…` and it resolves | |

---

## What to report back

1. **Step 3** — the document count. Agree, or overrule with a decision.
2. Any **❌**, with the step number.
3. **Step 11** — anything that looks wrong, however small. It propagates from here.
4. Whether the density at 1366×768 is what you meant by *"compressed and made more user friendly"*.
