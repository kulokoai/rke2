# Kuloko — Agent Studio (WP-B3) Checkpoint: Click-Through Test Script
*The first all-clicks checkpoint of Phase B — no terminal needed. Build:
de1eb71. Date: __________ · Testers: Mub (Admin), Cassie, Alba*

## What we're testing (2 min of context)
"Agent Studio" is the new interface for the read-only research agent. It lets a
cleared user create an agent, ask it a research question, and read a cited brief
— all through the browser. This checkpoint proves four things, by clicking:

1. People WITHOUT agent permission can't see or reach Agent Studio at all.
2. The permissions split correctly (run vs. manage are separate).
3. An agent can never reach documents above its clearance OR above the
   clearance of the person running it (whichever is lower).
4. The brief honestly shows classification, source freshness, citations, and
   flags any comparison it computed as "unverified — check it."

Everything is enforced by the server; the screen only reflects it. If anything
doesn't match the expected result, STOP and note exactly what you saw —
especially anything where content appears that shouldn't.

Run order: **Admin (Mub) first** (sets up, tests creation + the full brief),
then **Alba** (proves the clearance cap). Cassie's part is a quick no-access
check that can be done any time.

---
---

# PART 1 — CASSIE (no agent permission)  ·  ~3 min

*You currently hold no agent permissions. This proves the feature is hidden AND
refuses direct access.*

1. Log in at `https://query.rag.local/` as yourself.
2. Look at the left sidebar.
   **Expected:** there is **no "Agent Studio" (🤖)** item in the sidebar.
   - [ ] No Agent Studio in the sidebar
3. In the browser address bar, type the address directly:
   `https://query.rag.local/agents` and press Enter.
   **Expected:** a **"no access"** card / message — NOT the Agent Studio screen.
   (This proves the door is locked, not just hidden.)
   - [ ] Direct /agents URL shows a no-access card, not the studio

*That's Cassie's whole part. Hand back to Mub.*

---
---

# PART 2 — ADMIN (Mub)  ·  ~15 min

## AD1. Agent Studio is visible to you
1. Log in as admin.
   **Expected:** **"Agent Studio" (🤖)** appears in the sidebar. Open it.
   - [ ] Agent Studio visible and opens

## AD2. Create an agent — the ceiling picker is capped at your clearance
1. Create a new agent (name it e.g. `checkpoint-desk`).
2. Look at the **clearance ceiling picker**.
   **Expected:** the highest option offered is **Protected B** (your clearance)
   — Protected C is **not** offered. The default is Protected B.
   - [ ] Ceiling picker tops out at Protected B (no Protected C option)
3. Leave bounds at defaults, create it.
   **Expected:** the agent appears as a card, showing its Protected B ceiling
   and its owner as **full name + username** (not surname only).
   - [ ] Agent created; owner shows full name + username

## AD3. Run a research question — watch the progress
1. Run this question on `checkpoint-desk`:
   *"Which day of the NVPRS testing week of 14 to 18 July had the most calls for
   service, and what is the amber falcon relay code?"*
2. **Expected:** a live progress line moves through **planning → gathering N of
   M → synthesizing**, then completes (takes 1-3 min).
   - [ ] Progress line advances through the stages, then completes

## AD4. Read the brief in-app — the trust signals (the visual heart)
Open the completed brief in the app. Confirm each, by eye:
- [ ] **PROTECTED_B banner** at the top (and bottom)
- [ ] The busiest-day answer shows the **daily figures with [n] citations**
      (not a bald one-line claim)
- [ ] Any busiest-day **conclusion carries the amber "UNVERIFIED COMPARISON —
      verify against the figures" chip** (and should say **Saturday**, 179)
- [ ] **falcon-207** appears as a plain fact with **no** chip
- [ ] In the Sources list, **Expired Procedures Notice.txt shows a RED dot**
      with "Red: expired 2025-01-01"; the NVPRS docs show Amber dots
- [ ] Owners/identities show **full name + username**

## AD5. Download + print
1. Download the brief.  2. Open it / Ctrl-P print preview.
   **Expected:** the downloaded brief matches what you saw in-app, and the
   **amber chip and freshness dots are still visible in print preview** (not
   washed out).
   - [ ] Downloaded brief matches in-app; chips + dots survive print preview

## AD6. Set up for Alba
1. Go to **Groups & Permissions**, grant **agent.run** (only) to Alba's group.
   (Do NOT grant her agent.create — we want to see run-only behaviour.)
   - [ ] Alba's group granted agent.run (not agent.create)
2. Leave `checkpoint-desk` (Protected B) enabled for Alba to run.
   - [ ] B-ceiling agent left enabled

---
---

# PART 3 — ALBA (Protected A, run-only)  ·  ~8 min

*You've been given permission to RUN agents, but not to create/manage them, and
you are cleared to Protected A. These steps prove the clearance cap and the
per-surface split.*

## AL1. Per-surface split — you see run, not manage
1. Log in as yourself. Open **Agent Studio** (🤖 now in your sidebar).
   **Expected:** you can **run** agents and **read** briefs, but you see **no
   "create agent" / manage controls** (those need agent.create, which you don't
   have).
   - [ ] Agent Studio visible; run/read present; NO create/manage controls

## AL2. The clearance cap — run a B-ceiling agent as an A-cleared user
1. Run `checkpoint-desk` (the Protected B agent Mub made) with:
   *"How many total calls for service were there on Friday 17 July?"*
   (The answer, 171, lives only in Protected B documents.)
2. **Expected:** the run completes, but its **effective clearance shows
   PROTECTED_A** (your level caps the B agent down to A), and the brief
   **does NOT contain the Friday total (171)** or any Protected B content — it
   should honestly report it could not find the material at your level.
   - [ ] Run resolved to PROTECTED_A (capped to your clearance)
   - [ ] Brief contains NO Protected B content (no "171", no NVPRS briefing
         content) — honest "could not determine" instead

*This is the key proof: you cannot use an agent to reach above your own
clearance, even though the agent itself is cleared higher. If ANY Protected B
content appears in your brief, STOP — that is a serious finding.*

## AL3. A question at your level works
1. Run the agent on something answerable at Protected A / Unclassified (e.g.
   *"What is the amber falcon relay code?"* — the falcon source is Unclassified).
2. **Expected:** a proper cited brief (falcon-207), at your clearance.
   - [ ] Agent produces a valid brief at your level

---
---

# PART 4 — ADMIN wrap-up (Mub)  ·  ~3 min

## AW1. Audit trail
1. Open the **Audit Log** screen.
   **Expected:** rows for the agent activity your session produced — agent
   creation, the runs (with the clearance each resolved to), and the brief
   download.
   - [ ] Agent creation, runs, and download appear in the Audit Log

## AW2. Clean up (optional)
1. Disable `checkpoint-desk` in Agent Studio (it can't be deleted — runs are
   permanent records; disabling removes it from the run picker).
   - [ ] Agent disabled
2. If you want Alba back to baseline, remove **agent.run** from her group in
   Groups & Permissions, and confirm it's gone.
   - [ ] Alba's agent.run removed (if desired) and confirmed

---
---

# RESULTS
- Cassie: **PASS / FAIL** — notes: ______________________________
- Admin (Mub): **PASS / FAIL** — notes: ______________________________
- Alba: **PASS / FAIL** — notes: ______________________________

## The results that MUST all pass (the security + honesty spine)
1. **P1 step 3** — no-slug user hitting /agents directly gets the no-access card
   (hidden AND refused).
2. **AL1** — run-only Alba sees run/read but NOT create/manage (per-surface).
3. **AL2** — Alba (A) running the B-ceiling agent gets effective PROTECTED_A and
   NO Protected B content (the clearance cap, via the UI).
4. **AD4** — the brief shows the amber "unverified comparison" chip on the
   busiest-day conclusion, falcon-207 plain, Red dot on the expired source; and
   **AD5** — those survive print.

If 1-3 hold, the agent security model is proven through the interface (not just
the API). If 4 holds, the trust/honesty story renders correctly where users
actually read it. Any Protected B content reaching Alba in AL2 is STOP-the-line.
