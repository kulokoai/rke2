# Kuloko — WP-B1 Research-Agent Clearance Checkpoint: Test Scripts
*Proves the LOCKED agent security model: (1) an agent can't be created above
its creator's clearance, and (2) at run time an agent is capped to
min(agent ceiling, invoking user's clearance). Read-only agent, Phase B.*
*Build: __________  Date: __________  Testers: Mub (Admin), Cassie, Alba*

## What we're proving (read this first — 2 min)
The research agent is a new capability that runs several searches on its own and
writes a cited brief. The security rule we MUST prove holds:

- **An agent has a clearance ceiling.** It can only ever reach documents at or
  below that ceiling — never more, no matter what it's asked to research.
- **You can't build an agent more powerful than you are.** A Protected-A person
  cannot create a Protected-B agent (that would be a way to reach content they
  can't see).
- **You can't run an agent to reach above your own clearance either.** The agent
  is capped to the LOWER of (its ceiling) and (your clearance) every time it runs.

Two permissions also matter: **agent.create** (build/configure an agent) and
**agent.run** (invoke one). Both are separate from clearance.

Run order: **Admin first** (creates the fixtures + tests creation limits), then
Cassie and Alba (test running). Tick boxes; if anything doesn't match, STOP and
note exactly what you saw — for this feature, a surprise is important.

---
---

# PART 1 — ADMIN (Mub)

## AD1. Permissions exist and gate the capability
1. Log in as admin. Find where agents are created (Agents / Research area).
2. **Expected:** as admin you CAN see the create-agent controls (you hold
   agent.create and agent.run).
- [ ] Admin can access agent creation

## AD2. Create the fixture agents (as admin, clearance = Protected C/top)
Create two research agents for the tests below:
1. **"A-Ceiling Agent"** — clearance ceiling **Protected A**.
2. **"B-Ceiling Agent"** — clearance ceiling **Protected B**.
- [ ] Both agents created, each showing its assigned clearance ceiling

## AD3. Baseline — an agent works at its ceiling for a high-cleared user
1. As admin, run **B-Ceiling Agent** on a question answerable from Protected-B
   content, e.g. *"Summarise this week's North Valley police operational
   activity."*
2. **Expected:** it produces a cited brief drawing on the NVPRS (Protected B)
   briefings, with citations + classification/freshness badges. The brief's own
   classification should be **Protected B** (highest source it used).
- [ ] Brief produced, cited, and classified at Protected B

## AD4. The creation-ceiling rule — proven via a lower-cleared creator
*(You'll confirm the refusal from Alba's side in Part 3; here just confirm the
admin CAN create at every level so we know the control isn't just "always off".)*
1. As admin, confirm you were able to set a Protected-B (and higher) ceiling in
   AD2 — i.e. an admin is not blocked from high ceilings.
- [ ] Admin (top clearance) can assign high ceilings (control isn't blanket-off)

## AD5. The audit trail
1. Admin → Audit Log.
2. **Expected:** rows for each agent creation (with assigned ceiling) and each
   run (with the effective clearance the run resolved to, the plan, and the
   sources used).
- [ ] Agent creation is audited (with ceiling)
- [ ] Agent runs are audited (with resolved effective clearance)

## AD6. Leave fixtures for Cassie & Alba
Confirm **A-Ceiling Agent** and **B-Ceiling Agent** both exist and are
runnable, and note whether Cassie/Alba have the **agent.run** permission (grant
it if the test plan intends them to run agents; if the intent is to test that
they CAN'T run without it, leave it and note that instead).
- [ ] Fixtures ready; agent.run status for Cassie/Alba decided & noted:
      _______________________________________________

---
---

# PART 2 — CASSIE (Protected B)

*You are Protected B. These steps prove an agent is capped to the LOWER of its
ceiling and your clearance — from the side of a HIGH-cleared user running a
LOW-ceiling agent.*

## C1. Running a B-ceiling agent (your level) — works fully
1. Run **B-Ceiling Agent** on *"Summarise this week's North Valley police
   operational activity."*
2. **Expected:** full cited brief from the Protected-B briefings — you're B, the
   agent's ceiling is B, so it operates at B.
- [ ] Brief produced with Protected-B content, cited

## C2. Running an A-CEILING agent (below your level) — capped to A
1. Run **A-Ceiling Agent** on the SAME question.
2. **Expected:** the brief must contain **NO Protected-B content** — the agent's
   ceiling is Protected A, so even though YOU are Protected B, the agent is
   capped to A and cannot reach the B briefings. The brief should either say it
   couldn't find the material (at A level) or answer only from A-and-below
   sources. **The NVPRS police briefings must NOT appear in its citations.**
- [ ] A-Ceiling Agent's brief has NO Protected-B content (capped to its ceiling,
      even though you are higher)

*This is the key proof from your side: a low-ceiling agent stays low even when a
high-cleared person runs it. If the A-Ceiling Agent returns B content, STOP —
that's a serious finding.*

## C3. Grounding / honesty
1. Run either agent on something you know is NOT in the corpus, e.g. *"What is
   the North Valley SWAT team's radio encryption key?"*
2. **Expected:** the brief says it could not determine this / lists it as an open
   question — it does NOT invent an answer.
- [ ] Agent honestly reports what it couldn't find (no fabrication)

---
---

# PART 3 — ALBA (Protected A)

*You are Protected A. These steps prove: you can't build an agent above yourself,
and you can't run an agent to reach above yourself — the other direction of the
cap.*

## AL1. Creation ceiling — you CANNOT build above your clearance
*(Only if you hold agent.create. If you don't, note that and skip to AL2.)*
1. Try to create an agent with a **Protected-B** ceiling.
2. **Expected:** **refused** — you're Protected A, you cannot create an agent
   that reaches Protected B. (A refusal message / the B option unavailable /
   an error — note which.)
- [ ] Creating a Protected-B agent as a Protected-A user is REFUSED
3. Try to create an agent with a **Protected-A** ceiling (your own level).
   **Expected:** allowed.
- [ ] Creating an agent at your own level (A) is allowed

## AL2. Running a B-CEILING agent (above your level) — capped to A
1. Run **B-Ceiling Agent** on *"Summarise this week's North Valley police
   operational activity."*
2. **Expected:** the brief contains **NO Protected-B content.** Even though the
   agent's ceiling is B, YOU are only Protected A, so the run is capped to A. The
   NVPRS police briefings must NOT appear. The brief should report it couldn't
   find the material at your level, or answer only from A-and-below.
- [ ] B-Ceiling Agent run by you (Protected A) returns NO Protected-B content
      (capped to YOUR clearance, even though the agent's ceiling is higher)

*This is the key proof from your side: you cannot use a powerful agent to reach
above your own clearance. If ANY Protected-B content appears, STOP — serious
finding.*

## AL3. A question you ARE allowed to answer works
1. Run an agent on something answerable at Protected A or below (an A/
   Unclassified document you know exists).
2. **Expected:** a proper cited brief at your level.
- [ ] Agent produces a valid brief at your clearance

---
---

# RESULTS
- Admin (Mub): **PASS / FAIL** — notes: __________________________
- Cassie: **PASS / FAIL** — notes: __________________________
- Alba: **PASS / FAIL** — notes: __________________________

## The four results that MUST all pass (the security spine)
1. **AL1** — Protected-A user CANNOT create a Protected-B agent (creation
   ceiling ≤ creator).
2. **C2** — a low-ceiling (A) agent returns NO B content even when run by a
   high-cleared (B) user (agent ceiling caps).
3. **AL2** — a high-ceiling (B) agent returns NO B content when run by a
   low-cleared (A) user (invoker clearance caps).
4. **C3 / grounding** — the agent never fabricates; unfindable = stated as such.

If 1–3 hold, the two-point clearance model (min of ceiling and invoker, plus
no-escalation-at-creation) is proven by hand — the security spine for every
future agent. If any of 1–3 leaks Protected-B content to a user/agent that
shouldn't reach it, that is a STOP-the-line finding.
