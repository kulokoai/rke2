# Phase B — Read-Only Research Agent: Kickoff Brief for Claude Code

Phase A is complete and hand-verified. Per Paul's ratified roadmap, next is
**Phase B: the read-only research agent** (Candidate B from the decision memo).
Before building, write a plan doc (`docs/phaseB-research-agent-plan.md`,
marked PROPOSED, same pattern as the Phase 2 and Phase A plans) proposing
decisions on the following, then STOP for confirmation before WP-B1.

## THE CORE CONSTRAINT (non-negotiable — state it at the top of the plan)
The agent is **READ-ONLY** and produces a cited document. It never takes an
action, never writes to any external system, never sends anything, never writes
to the corpus. And **every retrieval the agent performs runs through the SAME
clearance-gated path as a normal user query (`classified_retrieve`)** — no
special access, no elevated retrieval, no second retrieval path. The agent is a
principal driving multiple gated queries, nothing more. A capability that could
retrieve outside the gate is a design error to escalate, not to ship.

## THE AGENT CLEARANCE & PERMISSION MODEL (locked decision — must be ENFORCED)
This is a locked security decision, not a proposal. The plan must design to it,
and the schema must not preclude it even where Phase B doesn't yet exercise it.

**Two new control-plane permission slugs (seeded via migration, referenced⊆seeded
pin honest, granted via groups like every other slug):**
- **`agents.create`** — required to author/configure an agent.
- **`agents.run`** — required to invoke an existing agent.
These gate the *capability*; clearance gates the *data*. Both are required and
they are orthogonal (the same two-axis model as the governance endpoints:
*what you may do* × *what exists for you*).

**An agent carries its own assigned clearance ceiling** (an agent is a
principal, like a user account has a clearance). Enforcement at two points:

1. **At creation (`agents.create`):** the agent's assignable clearance ceiling
   **≤ the creator's clearance**. A creator cannot build an agent that reaches
   content the creator themselves cannot see (else creation is an escalation
   path). Enforced server-side at create/edit.

2. **At run (`agents.run`):** the agent's **effective clearance for a run =
   min(agent ceiling, invoking user's clearance)**. The agent can never exceed
   EITHER its own ceiling OR the invoker's clearance. Every one of the agent's
   retrievals is gated to this effective clearance through the existing path.

**The guarantee:** an agent can never let anyone reach content that neither the
person who built it nor the person who ran it could reach on their own. No
escalation at creation, no escalation at invocation.

**Phase B scope note on the model:** Phase B's agent is interactive and
per-user, so at run time the effective clearance naturally resolves via the
invoker. But the agent-carries-its-own-ceiling model (with the min() rule) must
be DESIGNED IN now — schema and enforcement — because saved/shared/scheduled
agents (a future phase) have no invoking user to inherit from and REQUIRE the
agent's own ceiling. Do not paint into a corner: build the min(ceiling,
invoker) rule now even though Phase B mostly exercises the invoker side.

## D1 — What the agent does
Propose the loop: decompose a research question into sub-questions, run a gated
retrieval per sub-question (each at the effective clearance, each audited),
synthesize a cited brief. Propose bounds — max sub-questions, max retrievals,
max runtime (an unbounded agent loop is a resource and safety problem; cap it).
Propose which catalog model(s) plan vs. synthesize (no new egress).

## D2 — The output artifact
A cited brief (propose format — HTML and/or PDF; reuse the docx/pdf skills for a
downloadable doc). Requirements: every claim traces to a retrieved source with a
citation; the brief carries the SAME classification and freshness badges as chat
citations (surface the Phase-A freshness — a finding resting on an expired
document must show it); an explicit "open questions / could not determine"
section for sub-questions that retrieved nothing (honesty over plausibility —
never fabricate to fill a gap); and **the brief's own classification = the
highest classification of any source it draws on** (a brief synthesizing
Protected B content IS Protected B, and inherits that handling).

## D3 — Clearance & audit (the thesis test)
Every retrieval gated to the effective clearance and audited: the plan, each
sub-question, each retrieval's collections-searched, the sources used, the final
output — a complete agent audit trail. Propose the end-of-phase adversarial
check: a research question deliberately aimed at content above the effective
clearance must produce a brief with ZERO over-clearance content, audit proving
the over-clearance collections were never searched — the agent equivalent of the
end-2c proof, run BOTH ways (low-ceiling agent invoked by high user; high-ceiling
agent invoked by low user; both capped correctly). Harness-gated.

## D4 — Grounding discipline
Claims must cite retrieved sources; the agent must not introduce facts from model
priors absent from the retrieved evidence; unanswered sub-questions are stated,
not filled. Propose the test: a research question with a known-absent answer must
yield "could not determine," not a confident fabrication.

## D5 — Scope discipline (resist the creep)
The plan must explicitly EXCLUDE as future/out-of-scope: any action-taking
(drafting tickets, sending, writing to external systems); any web/external
retrieval (corpus-only, air-gapped); any writing to the corpus. This agent reads
the gated corpus and writes ONE document the user downloads. Record these as
deliberate exclusions so any move toward action-agents is a conscious, governed
future decision, not drift.

## Staging to propose (small WPs, hand checkpoints)
- **WP-B1** — agent principal + clearance model + the two slugs + the gated
  multi-retrieval planning loop (backend, audited, effective-clearance-gated,
  no UI). Checkpoint: creation ceiling ≤ creator enforced; a run's retrievals
  all gated to min(ceiling, invoker).
- **WP-B2** — synthesis + cited brief generation with classification/freshness
  badges + brief-classification-from-sources + honest gaps.
- **WP-B3** — UI (create/manage agents behind `agents.create`; run + progress +
  download behind `agents.run`) + the adversarial clearance checkpoint.
Propose the exact split.

## Standing guardrails
Every retrieval clearance-gated through the EXISTING path (reuse, never
reimplement — a second retrieval path is a design error); the two-point clearance
enforcement (creation ceiling ≤ creator; run = min(ceiling, invoker)) enforced
server-side; `agents.create` / `agents.run` seeded and enforced; the eval harness
and all clearance/leak checks stay green; every agent step audited; brief
classification derived from sources; read-only enforced structurally, not by
convention; suite green per WP.

Write the plan with proposed decisions and stop for confirmation before WP-B1.
