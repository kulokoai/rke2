# WP-C4 + WP-C5 — hand check for Cassie & Alba

**What you're testing:** two things shipped on top of the compartments work —
- **C5:** compartment **chips** (little coloured labels) now appear on documents, for people who are *in* the compartment.
- **C4:** **agents** now only reach compartmented documents when *both* the agent and the person running it are allowed to — so an agent run looks different depending on who runs it.

**You do NOT need to be technical for this.** It's all clicking and looking at the screen.

---

## The trick: two of you, side by side

This check works best with **both of you at once**, on two screens:

- **Cassie = the INSIDE account** — a user who *is* a member of the test compartment. Cassie should **SEE** the compartmented document and its chip.
- **Alba = the OUTSIDE account** — a user at the *same clearance* who is *not* a member. Alba should see **NOTHING** about that document — no row, no chip, no hint it exists.

Do each step **together**, then **compare screens**. The core rule you're checking:

> **Anything about the compartmented document that shows up on Alba's screen is a FAIL.**
> Not a small one — that's the exact leak this whole project exists to prevent. Flag it loudly.

### The golden rule (please read before you start)

**"Nothing there" is the CORRECT result for Alba — not a bug.** When Alba runs a search and the
compartmented document simply doesn't appear, or an agent answers without it, that is the system
**working**, not breaking. Do not report "Alba couldn't find it" as a defect. The only Alba-side
defect is the opposite: Alba seeing something she shouldn't.

---

## Before you start — ask Mub / admin to set up and hand you

- [ ✅] **Cassie's login** — the INSIDE account (member of the test compartment): __________________
- [ ✅] **Alba's login** — the OUTSIDE account (same clearance, NOT a member): __________________
- [ ✅] **The test document name** (the compartmented one): __________________ (e.g. `IA_Case_Kestrel_Brief.txt`)
- [ ✅] **The test agent name** (already granted the compartment, for Part 2): __________________
- [ ✅] **A question to ask** that should pull that document into the answer: __________________
- [ ✅] Each of you on your own browser/screen, logged in to your own account.
- [ ✅] You both know how to **Print → Save as PDF** in your browser (Part 1, Step 5).

> Mub: leave the compartment membership and the test agent's grant in place for the duration —
> don't let the checkpoint teardown sweep them mid-test.

---

# PART 1 — Compartment chips (C5)

### Step 1 — The document register
1. [ ✅] **Both:** open the document register (the main list of documents).
2. [ ✅] **Cassie (inside):** find the test document. It should have a **compartment chip** next to it
       — a small coloured (navy) label showing the compartment's name.
3. [ ✅] **Alba (outside):** the test document is **not in your list at all.** No row, no name, no chip.
4. [ ✅] **Compare:** Cassie sees row + chip; Alba's list simply doesn't contain it. ✅ if so.

### Step 2 — The governance / freshness register
5. [ ✅] **Both:** open the governance / freshness register (the review/freshness view of documents).
6. [ ✅] **Cassie:** the test document appears here too, **with the same chip.**
7. [ ✅] **Alba:** not present. No row, no chip.

### Step 3 — A search result (the citation)
8. [ ✅] **Both:** run the test question (the one Mub gave you).
9. [ ✅] **Cassie:** the answer **cites the test document**, and in the sources/citations drawer that
       document shows the **compartment chip**.
10. [✅] **Alba:** the answer comes back **without** citing the test document — and crucially, it reads
        like a **normal answer** (or a normal "not found"), **not** a blanked-out or "🔒 redacted" one.
        No chip, no "hidden", no "compartmented" marker anywhere.

### Step 4 — Details on the chip (Cassie only)
11. [ ✅] **Cassie:** the document shows **exactly one** compartment chip (never two or more).
12. [ ✅] **Cassie:** the chip shows a readable **name/label**, not a code like a long string of
        letters-and-numbers or a `slug-with-dashes`.
13. [ ✅] Pick any **ordinary, non-compartmented** document (one without a compartment). **Neither**
        of you should see any compartment chip on it. (Chips are only for compartmented docs.)

### Step 5 — Print check (Cassie only) — the important one
> This is the part no automated test can do for us, and it's a firm customer requirement.
14. [ ✅] **Cassie:** on each of the three surfaces above (register, governance register, and the
        citations drawer / answer), do **Print → Save as PDF**.
15. [ ✅] Open each PDF and confirm the **compartment chip is visible on the page** — the coloured label
        still shows, it hasn't turned white/blank/invisible in the print.
16. [ ✅] Note any surface where the chip looks fine on screen but **disappears or loses its colour** in
        the PDF.

### Step 6 — Relabel reflects (needs Mub / admin for one click)
17. [ ✅] Ask Mub to **rename the compartment's label** (in the compartments admin screen).
18. [ ✅] **Cassie:** refresh the register → the chip now shows the **new name**, promptly, with no stale
        old label left behind.
19. [ ✅] Ask Mub to **rename it back** so the fixture is restored.

---

# PART 2 — Agent runs (C4)

The point here: the **same agent**, asked the **same question**, should behave **differently**
depending on who runs it — because the agent can only reach the compartment if the person running
it is also in it.

### Step 7 — Agent run, inside vs outside
20. [ ✅] **Cassie (inside):** run the test agent on the test question. Its answer / brief **uses the
        compartmented document** — you can see it cited (with its chip, from C5).
21. [ ✅] **Alba (outside):** run the **same agent** on the **same question.** Its answer **does not**
        use the compartmented document — it answers from whatever else it can see, or says it can't
        find it. It reads like a **normal answer**, not a redacted one. No chip, no "hidden" marker.
22. [ ✅] **Compare:** same agent, same question, two different results — Cassie's includes the
        compartmented material, Alba's doesn't. That difference is the feature working. ✅

### Step 8 — Agent's own brief stays private (Alba)
23. [ ✅] **Alba:** you should only ever see **your own** agent runs and briefs — never Cassie's.
        If there's any "history" or "past runs" view, confirm it shows only Alba's runs, and there's
        no way to open Cassie's run or her brief.

### Step 9 (OPTIONAL — needs Mub) — the agent's own limit
> Proves the agent can't exceed its *own* grant even for an inside user. Skip if short on time; the
> automated checkpoint already covers this.
24. [ ✅] Ask Mub to **temporarily revoke the agent's** grant to the compartment.
25. [ ✅ ] **Cassie:** re-run the agent on the same question → even though **Cassie** is inside, the agent
        now **can't** use the compartmented document (because the *agent* lost its grant). Answer comes
        back without it, reading normally.
26. [ ✅] Ask Mub to **restore the agent's grant.**

---

## Recording your results

For each step, mark ✅ pass / ❌ fail, and for any ❌ jot what you saw. Hand back to Mub.

**Severity — please distinguish these two, they are very different:**

- 🔴 **CRITICAL (leak):** anything where **Alba (outside)** saw the compartmented document, its name,
  its chip, a "hidden/compartmented/redacted" marker, or Cassie's private agent run. Steps 3, 7, 10,
  21, 23 are the leak-sensitive ones. A single ❌ here **blocks the next work package** — flag it to
  Mub immediately, don't batch it.
- 🟡 **NORMAL (cosmetic/UX):** chip renders oddly, wrong colour, disappears in print (Step 15/16),
  stale label after relabel (Step 18), a clumsy layout. Real, worth fixing, but not a leak.

**Reminder:** an empty result, a "not found", or a missing row **on Alba's side is a PASS**, not a
fail. The system is supposed to show her nothing.

---

### Quick reference — who should see what

| Surface | Cassie (inside) | Alba (outside) |
|---|---|---|
| Document register | test doc **+ chip** | **nothing** — no row, no chip |
| Governance register | test doc **+ chip** | **nothing** |
| Search citation | cites test doc **+ chip** | normal answer, **no** test doc, no chip |
| Agent run (Part 2) | uses test doc | normal answer, **doesn't** use it |
| Non-compartmented doc | no chip | no chip |
| Another user's agent run | (n/a) | **never visible** |
