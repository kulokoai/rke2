# WP-C4 — Compartments: agent compartment intersection scoping

**Phase:** Compartments · **Package:** WP-C4 — scope agent retrieval by compartment, via intersection.
**Branch:** `phase1b-value` · **local commits only, never push.**
**Depends on:** WP-C3 committed (`0884c65`). C1 enforcement, C2 tagging, C2.1 enumeration guard, C3 management/membership all in place. The agent path has been passing an **empty** caller compartment-set since C2.1 (conservative — agents currently see no compartmented docs); C4 replaces that stub with real intersection scoping.
**Parent brief:** `Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md` (D1–D8).
**Related:** agent clearance already exists (WPB1/WPB3) — C4 adds compartments *on top of* clearance, it does not touch clearance.

---

## 0. Pre-flight — two carried constraints to honour before coding

1. **The `query.history.admin` dangling slug (from the C3 §0 finding).** C3 recorded a
   seeded capability slug `query.history.admin` ("view any user's history") that is offered
   in the Groups UI but **backed by no endpoint** — no live path today. C4 works near agent-run
   history/briefs (see below), so: **do not wire `query.history.admin` into any cross-user
   history/enumeration path.** If C4 needs to touch agent-run briefs, they stay **per-invoker**
   (the C3 decision: per-user, audit-legitimate). Confirm in writing that C4 leaves this slug
   unwired, or if it must be touched, that it is built as a privileged, per-access-audited
   surface — never a silent cross-user reader.

2. **The C3 residual decision holds.** Agent-run briefs persist the invoker's own citation
   names to the invoker's own history — per-user, audit-legitimate, no retroactive scrub. C4
   must not turn that into a cross-user or post-revocation leak: a revoked invoker keeps only
   their own frozen record; no agent run may surface a hidden compartment's docs or name to
   anyone who doesn't currently cover it.

## 1. Objective

An agent's effective compartment coverage on any run is the **intersection** of what the
agent is granted and what the invoking user covers. An agent can never read a compartment
its invoker can't, and a user can never use an agent to reach a compartment the agent isn't
granted. Default-deny: if either set lacks a compartment, the agent does not see that
compartment's docs. Untagged docs are unaffected (D3). Clearance scoping (WPB1/WPB3) is
unchanged and stacks on top — compartment coverage is an additional, narrower filter.

## 2. Design decisions — TO LOCK before coding (recommendations below)

**C4-α — intersection, not union. RECOMMENDED (this is the security core of C4).**
Effective agent set = **(agent's granted compartments) ∩ (invoker's covered compartments)**,
resolved **live per run** from the same Postgres authority as C1 retrieval. Empty on either
side ⇒ empty intersection ⇒ no compartmented docs. This is the whole point: neither party can
lend the other coverage. *(Rejected: union, or "agent inherits invoker," or "agent inherits
owner" — each lets one principal borrow the other's clearance, which is the exact failure a
compartment is meant to prevent.)*

**C4-β — agent identity carries its own compartment grants. RECOMMENDED.** An agent is a
first-class principal whose compartment grants are group-based (D5), granted/revoked through
the **same C3 `compartments.manage` surface** used for users — not a bespoke agent-only path.
The C1 resolver resolves the agent's set exactly as it resolves a user's. *(Confirm in §7 how
agent principals hold group membership today — this decision assumes agents can be group
members the same way users are; if they can't, that gap is the first thing to close.)*

**Confirm C4-α and C4-β (or adjust) before CC starts.**

## 3. What to build

- **Replace the empty-set stub in the agent query path** with the live intersection (C4-α):
  resolve the agent's compartment set and the invoker's compartment set (reuse the C1 resolver
  for both), intersect, pass the result as the caller-set into the *existing* `classified_retrieve`
  predicate. **Do not modify `classified_retrieve`** — C4 only computes the set it's handed, the
  same way the user path does.
- **Agent compartment grant/revoke** rides the C3 `compartments.manage` surface (C4-β) — if agents
  aren't already grantable there, extend the C3 grant target to include agent principals;
  server-enforced, audited, no new UI idiom.
- **No-oracle carries to agent surfaces (D4).** Agent citations, briefs, and the agent-authoring
  document/source picker must never surface a compartment name or document the effective set
  doesn't cover — same absence-only rule as C2.1, now on the agent output path. The authoring
  picker keeps the C2-β visibility rule (author sees only compartments they may assign).
- **Live revocation.** Revoking either the agent's or the invoker's membership takes effect on
  the **next run** (resolver reads fresh) — no cached agent scope.
- **Audit.** Agent compartment grant/revoke audited like C3; per-run retrieval follows existing
  agent-run audit conventions (no new per-citation audit expected).
- **Do not touch** `classified_retrieve` (C1), the C2.1 enumeration guard, the C2 tagging path,
  or clearance scoping (WPB1/WPB3). C4 is additive: compute-and-pass the intersection + make
  agents grantable.

## 4. Out of scope

| Deferred / not this WP | What |
|---|---|
| WP-C5 | Compartment chips on citations/rows; register/governance surfacing |
| — | The two WP-C3 hand-check findings (uploader-cue, `skipped_empty` signal) — see `WP-C3_HandCheck_Findings.md`; UX/product, not C4 |
| — | Wiring `query.history.admin` — explicitly left unwired (§0) |
| — | Full agent CRUD / agent clearance changes — C4 adds compartments only |

## 5. Acceptance criteria — `checkpoint_wp_c4.sh` + hand UI

Reuse the standing `ia-case-kestrel` fixture + ephemeral `zz-smoke` accounts, plus an agent
principal grantable to the compartment. The core is the **AND truth table** (C4-α):

| Agent granted X? | Invoker covers X? | Expected: agent retrieves X docs? |
|---|---|---|
| 1. Yes | Yes | **Yes** |
| 2. Yes | No  | **No** (invoker can't borrow the agent's grant) |
| 3. No  | Yes | **No** (agent can't exceed its grant, even for an entitled invoker) |
| 4. No  | No  | **No** |

**Scripted:**

1. All four rows of the truth table above, through the real agent query path (not a direct
   `classified_retrieve` call) — rows 2 and 3 are the ones that prove intersection, not union.
2. **Live revocation:** with row 1 passing, revoke the invoker's membership → next agent run
   excludes X; re-grant → included again. Repeat revoking the *agent's* grant → same result.
3. **No-oracle on agent output:** for a non-covering run, no hidden compartment **name** and no
   hidden **document** appears in the agent's citations/brief/authoring picker — absence only.
4. **D3 non-regression:** an untagged doc is retrieved by the agent identically regardless of
   compartment sets.
5. **`query.history.admin` stays unwired** (negative check) — no live endpoint; agent-run briefs
   remain per-invoker.
6. **Audit:** agent compartment grant/revoke rows present, `id DESC`.
7. **Regression:** full suite + retrieval eval GREEN with the C1 leak gate armed; `checkpoint_wp_c1.sh`,
   `checkpoint_wp_c2.sh`, `checkpoint_wp_c2_1.sh` (6/6), and `checkpoint_wp_c3.sh` all still pass.

**Hand UI (rendered pixels):** run an agent as a covering invoker vs a non-covering invoker and
confirm the intersection at the citation/brief level; in agent authoring, confirm no compartment
name the author isn't entitled to appears in the source picker.

## 6. Commit

```
WP-C4: agent compartment intersection scoping (agent-set ∩ invoker-set)

- agent effective compartment coverage = agent grants ∩ invoker coverage,
  resolved live per run via the C1 resolver; empty either side ⇒ empty (D4)
- replaces the C2.1 empty-set stub on the agent query path; classified_retrieve
  untouched — C4 only computes the set it is handed
- agents grantable through the C3 compartments.manage surface (group-based, D5);
  grant/revoke server-enforced + audited; revocation live next-run
- no-oracle carries to agent citations/briefs/authoring picker (absence only);
  query.history.admin left unwired; agent-run briefs stay per-invoker
- clearance scoping (WPB1/WPB3), C2 tagging, C2.1 enumeration guard, C3
  management untouched; untagged docs unchanged (D3)
```

**Stop after the WP-C4 checkpoint is green and committed. Report back — do not start WP-C5.**

## 7. Assumptions to confirm before coding

1. **Agent principal identity (blocks C4-β):** can an agent be a group member the same way a
   user is, so the C1 resolver resolves its compartment set unchanged? If agents don't currently
   hold group membership, closing that gap is the first task.
2. **The exact seam** where the agent query path currently injects the empty caller compartment-set
   (added in C2.1) — that is where the intersection goes.
3. **The C1 resolver is reusable for two independent sets** (agent + invoker) in one request, and
   set intersection is done in-app before the retrieve call (not in the predicate).
4. **Agent-run brief/history persistence** — confirm it is per-invoker and stays that way under C4
   (the C3 residual decision); no cross-user surface introduced.
5. **The agent-authoring source picker** — confirm it already consumes the C2-β visibility rule, or
   route it through the same list path.
6. **Clearance vs compartment ordering** — confirm compartment intersection is applied *in addition
   to*, not instead of, the existing agent clearance filter (both must hold; compartment is the
   narrower gate).
