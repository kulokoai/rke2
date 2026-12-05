# WP-UX5 — Assumptions confirmed, and α does not hold

**Branch:** `phase1b-value` · **HEAD at confirmation:** `ab37fd5` (Mub's incident-docs commit on top of
`5d38c15`) · **Date:** 2026-08-23
**Brief:** `docs/WP-UX5_AdminFloor_Kickoff.md`
**Sources:** `docs/F8_AdminLockout_Incident.md` · `docs/Kuloko_Emergency_Admin_Access_Procedure.md`
**Evidence:** `docs/run-logs/ux5_enumeration_20260823-*.log` ·
`docs/run-logs/ux5_enumeration2_20260823-*.log` (gitignored; regenerable)

---

## Outcome: **STOP AND REPORT.**

§8.1–§8.5 all confirm, and §8.1 found **four** unguarded routes where the brief named three.

**But §8.6 fails, and it is the one that decides the WP.** Reconstructed from the audit log, the
2026-08-22 incident was a **1 → 1 swap**, not a 2 → 1 removal. α as formally phrased — *"fewer than two
**and fewer than there are now**"* — **allows** a 1 → 1 swap, so **α would not have prevented the
incident it was written for.**

α is marked **LOCKED**, so the amendment is Mub's call, not mine. Per the kickoff's own instruction —
*"If α would not have prevented it, α is wrong. Say so and stop rather than shipping a guard that fits
the description but not the event"* — nothing was built.

Nothing was written to `Administrators`. All probing was on run-scoped fixtures; `Administrators` held
exactly one member (`admin`) at the start and at the end.

---

## 0. Baseline

| Check | Result |
|---|---|
| Branch / HEAD | `phase1b-value` @ **`ab37fd5`** — one commit ahead of the brief's `5d38c15` |
| That commit | **Mub's own**, `docs: F8 administrator lockout incident…`, adding the two documents this WP reads. Benign; `5d38c15` is in history as stated. `origin` is one behind (Mub pushes). |
| Working tree | clean except the untracked UX5 kickoff docs |
| `docker compose -p kuloko ps` | 16/16 up; every healthchecked service **healthy** |
| Host `:5432` | nothing listening (`cp-postgres` down) |
| `Administrators` membership | **1** (`admin`, active) — unchanged throughout this work |

### A live-state finding that matters for γ and for every test

Capability-wise the box does **not** currently have one administrator. Active humans holding
`groups.manage`:

| Principal | Via | Note |
|---|---|---|
| `admin` | `Administrators` (system) | the real one |
| `zz-smoke-c4mgr-c4chk` | `zz-smoke-c4mgrgrp-c4chk` (non-system) | WP-C4 checkpoint residue |
| `zz-smoke-c4mgr-c51chk` | `zz-smoke-c4mgrgrp-c51chk` (non-system) | WP-C5.1 checkpoint residue |

**Three, not one** — and the two extras are `zz-smoke-*` fixtures that the acceptance suite's Part 1
teardown sweeps and the checkpoint sweep re-seeds. **So the count this WP guards is ambient and moves
with the test fixtures.** Consequences, both of which the build must handle rather than discover:

- **γ's banner would not currently render** on a strict "exactly one administrator" test, even though
  `Administrators` has one member. The banner must key on the capability count (which is the right
  thing) and will flicker on this box as fixtures come and go. On a customer appliance it is a stable 1.
- **An end-to-end refusal test cannot rely on the ambient count.** See §7.

---

## 1. §8.1 — every route to the floor — **CONFIRMED, and it is four, not three**

Enumerated from the source (all 19 routers) and then **probed against the live API on fixtures**, with
the capability count measured before and after each attempt. The brief named membership, user
deactivation, and removing `groups.manage` from a granting group. **Group deletion is a fourth**, and
the emptiness guard turns out not to cover non-system granting groups.

| # | Route | Guard today | Probed | Reduces capability? |
|---|---|---|---|---|
| 1 | `PUT /api/groups/{id}/members` | `reject_everyone_group`; *"cannot be emptied"* only if `is_system` | 200 | **YES — the incident** |
| 1b | same, emptying a **non-system** granting group | **none** — the emptiness guard is `is_system`-only | 200 | **YES** |
| 2 | `PUT /api/groups/{id}/permissions` — strip `groups.manage` | `reject_system_group` (so `Administrators` is safe) | 200 | **YES for a customer granting group** |
| 3 | `DELETE /api/groups/{id}` | `is_system` only; `group_members` **CASCADEs** | 200 | **YES for a customer granting group** |
| 4 | `POST /api/users/{id}/deactivate` | *"cannot deactivate yourself"* only | 200 | **YES** |

**Not routes** — probed and confirmed harmless, worth recording so the guard is not bolted on
needlessly:

| Route | Result | Why |
|---|---|---|
| `PATCH /api/groups/{id}` (rename) | 200, count unchanged | α counts capability, which is name-independent |
| `PUT /api/groups/{id}/ceiling` | 200, count unchanged | clearance ≠ permission |
| `PUT .../members` with `agent_ids: []` | 200, count unchanged | agents are not counted (§8.2) |
| `PATCH /api/users/{id}` | — | can only set `is_active = true` (`reactivate`); cannot deactivate |
| `DELETE /api/users/{id}` | — | **no such route exists** |

**The two that the brief did not name are the interesting ones**, and both are the *capability-not-group*
case made concrete: `reject_system_group` protects `Administrators`' slug set and existence, so on
today's appliance routes 2 and 3 look safe. The moment a customer creates their own group holding
`groups.manage` — exactly the arrangement §7 of the incident record proposes to remove the bottleneck —
stripping its slug or deleting it silently removes administrators. **α must cover all four, or it hardens
the shape the appliance has today and leaves the shape it is being pushed toward wide open.**

Probe 4 also deserves a note: `deactivate_user` refuses only *self*-deactivation. `users.manage` and
`groups.manage` are distinct, delegable slugs, so a principal holding `users.manage` **without**
`groups.manage` can deactivate the last administrator. On this box both slugs sit only on
`Administrators`, which masks it; WP-UX4 made `users.manage` grantable through the UI, so it will not
stay masked.

---

## 2. §8.2 — how to count — **CONFIRMED**

**Agents are naturally excluded.** `agent_group_members` is a separate table from `group_members`; any
count joining `group_members → users` cannot see an agent. Probe 7 confirms it behaviourally: removing
the agent from the granting group moved the count not at all. This is the right answer for the right
reason — *an agent cannot recover a lockout*.

**`users.is_active` is the correct liveness test.** It is what the request path already enforces:
`deps.py:80` (`user is None or not user["is_active"]`), `auth.py:127` (login), `auth.py:171` (TOTP).
An inactive account cannot authenticate, so it cannot administer.

The predicate, measured working in the probe harness:

```sql
SELECT count(DISTINCT u.id)
  FROM users u
  JOIN group_members gm    ON gm.user_id  = u.id
  JOIN group_permissions gp ON gp.group_id = gm.group_id
 WHERE gp.permission_slug = 'groups.manage' AND u.is_active
```

`count(DISTINCT u.id)` is load-bearing: a user in two granting groups must count **once**, and must not
lose capability by leaving one of them. Probe 1c demonstrates it — dropping `A2` (capable via both `G1`
and `G2`) from `G1` left the count unchanged at 6.

---

## 3. §8.3 — does the baseline cover `user_ids`? — **YES, and no extension is needed**

Two different things are called "the baseline" and the answer differs:

- **`useDirtyState`'s baseline already includes `memberIds`** — `GroupsScreen.tsx:266-271` passes
  `{checkedSlugs, memberIds, agentMemberIds, ceilingCode}`. But it stores it as an opaque
  `stableStringify` **string** and exposes no way to read the old member set back, so β cannot diff
  against it.
- **A readable loaded-member baseline already exists** and needs nothing built:
  `users.filter(u => u.groups.includes(selected.name))` — the exact expression the sync effect uses at
  `GroupsScreen.tsx:326` to seed `memberIds`. This is the same idiom `agentMembersChanged` uses for
  agents (recomputing the baseline from `selected.agent_members` rather than tracking a diff).

**So β should recompute the loaded member set the way `agentMembersChanged` does, and must not derive
its count from the payload** — the payload is the *after* state and cannot know what was there before.
No change to `useDirtyState`.

---

## 4. §8.4 — is there a banner slot? — **NO. One must be created; the mount point is obvious**

No banner component exists anywhere in `ui/src/components`. The natural slot is
`AppSidebarShell.tsx:121`:

```tsx
<main className="chatMain">{children}</main>
```

That shell wraps `{children}` on **all 12 nav-reachable routes** and is already the codebase's
designated one-interception-point (WP-UX2.1a-1 mounted the navigation guard there for exactly this
reason). A banner rendered just inside `<main>` is app-wide by construction.

**γ needs a count, and `GET /api/auth/me` is the carrier** — it is already called app-wide by the
session provider, is per-user, and already returns `permissions` and `clearance`. Adding the
administrator count there needs no new route, consistent with the WP-UX4/C5.1 precedent.

**Recommendation to gate it:** include the count **only** when the caller holds `groups.manage`.
Telling every records officer that the appliance has one administrator is a disclosure with no upside —
they cannot act on it — and γ's own text ("add a second administrator") is addressed to someone who can.

Keep the component generic (`StandingBanner` or similar): γ will not be the last standing warning, and
the brief asks for reuse.

---

## 5. §8.5 — the two `deploy.sh` strings — **CONFIRMED present, user-facing, and the allowlist shrinks to empty**

`ui/src/lib/api/queryStreamClient.ts`, lines **187** and **196**. Both are `new Error(...)` values
passed to `onError?.(error)` and then thrown — they reach the user verbatim.

They are worse than the brief states. Beyond `./auto/deploy.sh` and `git pull`, line 187 says *"Check
node-red and ollama **pod** logs"* — `pod` is K3s vocabulary for a stack where K3s is disabled and
slated for removal.

**The allowlist test is the one named:** `ui/src/__tests__/honest-copy.test.ts`. Two of its three specs
key on it —

- `const ESCALATED = new Set(["lib/api/queryStreamClient.ts"])` (line 67);
- *"the escalated file is still exactly one file — the allowlist has not grown"* asserts
  `hits` **equals** `[...ESCALATED]`.

So ε must **empty `ESCALATED` and invert that spec** to assert no file matches, or the suite will fail
for the good reason that the allowlist is now stale. §6.9's grep then genuinely returns nothing. The
regex in use is `/kubectl|deploy\.sh|namespace rag|-n rag/i` — note it does **not** cover
`docker compose`, so the replacement copy must be checked against the third spec's wider list
(`kubectl`, `docker compose`, `Node-RED`, `Ollama`, `deploy.sh`, `git pull`), which is the standard
`3100f75` set.

---

## 6. §8.6 — would α have prevented the incident? — **NO. This is the blocker.**

### What actually happened, reconstructed from the audit log

`group.members.updated` carries `{name, member_count}` — the count **after** the write — so the
pre-state comes from the preceding row for the same group. Every `Administrators` member write, in **id
order** (never a `ts` window: `audit_log.ts` is app-stamped and runs behind the DB clock):

| audit id | after count | date | what it was |
|---|---|---|---|
| 228–245 | 1 | — | early seeding |
| 15835–15840 | 2 | — | a second member added |
| 21194 | 2 | — | |
| **23100–23104** | **1** | 2026-08-17 | the **F3** event — `Administrators` went 2 → 1 during the UX2.1a hand check |
| **25842** | **1** | 2026-08-22 | **the F8 incident** — actor `admin`, the last such write |

**There is no `Administrators` member write between 23104 and 25842.** So immediately before the
incident the group held **one** member, and immediately after it held **one** member — `Alba`. The
recovery then re-inserted `admin`, and it is the sole member today.

> **The 2026-08-22 incident was a 1 → 1 swap, not a 2 → 1 removal.**

Corroborating: the actor on 25842 is `admin` (`106ebe97…`); recovery §4 of the procedure only ever
re-inserted `admin`; and the incident record's own wording — *"saved with Alba checked and `admin`
unchecked"* — is a replacement, not a removal from a pair.

### α, applied to both events

Let **B** = active human principals holding `groups.manage` before, **A** = after.
α as written: *refuse iff `|A| < 2` **and** `|A| < |B|`.*

| Event | B → A | `\|A\| < 2` | `\|A\| < \|B\|` | α verdict |
|---|---|---|---|---|
| **2026-08-17 (F3)** | {admin, X} → {X} | ✔ 1 < 2 | ✔ 1 < 2 | **refused** ✅ |
| **2026-08-22 (F8) — the incident this WP exists for** | {admin} → {Alba} | ✔ 1 < 2 | ✘ 1 < 1 is false | **ALLOWED** ❌ |

**α would have caught the earlier event and let the actual incident through.** The `AND fewer than
there are now` clause — the clause that exists to stop the guard bricking a one-administrator install —
is precisely the clause that permits a swap at the floor.

The brief's prose already states the correct intent: *"At one administrator you can therefore only
**add** — which also enforces add-before-remove, the correct order for the swap that caused the
incident."* **The formal rule does not express that.** A 1 → 1 swap is not an add, and the decision
table's `| 1 | 1 | allowed |` row permits it explicitly.

### The minimal amendment — one clause, same anti-brick property

Make the rule about the **set** at the floor, not only the **count**:

> Refused if `|A| < 2` **and** ( `|A| < |B|` **or** `B ⊄ A` ) — i.e. at the floor, a current holder may
> never lose capability. You may keep, or add; you may not swap or remove.

| Now → After | Rule as written | Amended | Wanted |
|---|---|---|---|
| 1 → 0 (remove) | refused | refused | refused |
| 2 → 1 (F3) | refused | refused | refused |
| **1 → 1 swap (F8)** | **allowed** | **refused** | **refused** |
| 1 → 1 same principal | allowed | allowed | allowed — the anti-brick case |
| 1 → 2 (add) | allowed | allowed | allowed |
| 3 → 2 | allowed | allowed | allowed |

**Nothing bricks.** At one administrator the only permitted changes are "leave them alone" and "add",
which is exactly the brief's stated intent and exactly `add-before-remove`. Every other row of the
brief's table is unchanged.

**This is a defect to report, not a decision to take.** α is LOCKED and this changes its rule, so it is
Mub's amendment to make.

---

## 7. One consequence of α's global count, for whenever it is built

α counts capability **appliance-wide**, which is correct. It also means **an end-to-end refusal cannot
be produced on demand**: with the ambient count at 3 (§0), no single fixture removal crosses the floor,
so every route returns 200 and a naive checkpoint would report "no refusal" as a pass.

The build should therefore:

1. **unit-test the predicate** against all six rows of the table above — the arithmetic, exactly, with
   an injected before/after set. That is where the 1 → 1 swap case is pinned;
2. **integration-test the wiring** on all four routes of §1 — that each one calls the guard at all —
   driving the population to the boundary rather than assuming it;
3. **never** assert against the ambient count, and **never** touch `Administrators` to create a
   boundary. The fixture setup already builds its own granting groups for this reason.

`docs/checkpoint_wp_ux3.sh`'s mistake is the one to avoid in the other direction too: assert a property
of the **change**, not of the tree or of whatever fixtures happen to be seeded.

---

## 8. Assumptions ledger

| § | Assumption | Verdict |
|---|---|---|
| 8.1 | enumerate every route to the floor | **CONFIRMED, and wider than stated** — 4 routes reduce capability (membership, permissions-strip, group delete, deactivate); the emptiness guard is `is_system`-only; rename/ceiling/agents/`PATCH user` are not routes; no user DELETE exists |
| 8.2 | how to count active human principals | **CONFIRMED** — agents excluded structurally (`agent_group_members` is a separate table, probe 7); `users.is_active` is the request path's own liveness test; `count(DISTINCT u.id)` for the two-groups case (probe 1c) |
| 8.3 | does the baseline cover `user_ids` | **CONFIRMED, no extension needed** — `useDirtyState` includes `memberIds` but stores it opaquely; the readable loaded baseline is `users.filter(u => u.groups.includes(selected.name))`, the `agentMembersChanged` idiom |
| 8.4 | is there a banner slot | **NO** — create one; mount at `AppSidebarShell.tsx:121` (`<main className="chatMain">`), count via `GET /api/auth/me`, gated on `groups.manage` |
| 8.5 | the two strings, and the allowlist test | **CONFIRMED** — lines 187/196, thrown `Error`s, also leaking `pod`/`node-red`/`ollama`; `honest-copy.test.ts`'s `ESCALATED` set must empty and its second spec invert |
| 8.6 | **would α have prevented the incident** | **FAILED** — the incident was a **1 → 1 swap** (audit 23104 → 25842, both `member_count: 1`); α allows it. One-clause amendment proposed in §6 |

---

## 9. What is ready the moment α is re-issued

α's four call sites are identified and the counting predicate is written and measured. β, γ and ε are
unaffected by the amendment: β needs the loaded-member baseline (§3, exists), γ needs the count and a
mount point (§4, both identified), ε is two strings plus an allowlist inversion (§5). **ε is fully
independent of α** and could land on its own if that is useful while α is decided.
