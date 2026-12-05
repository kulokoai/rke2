# WP-UX4 — Assumptions confirmed (and two that change the shape of α)

**Branch:** `phase1b-value` · **HEAD at confirmation:** `d618cba` · **Date:** 2026-08-22
**Brief:** `docs/WP-UX4_GroupsPermissions_Kickoff.md`
**Sources:** `docs/WP-UX2.1a_HandCheck_Findings.md` F5/F6/F7 · `docs/WP-A1_AgentMembership_Kickoff.md`
**Evidence log:** `docs/run-logs/ux4_assumptions_probe_20260822-*.log` (gitignored; regenerable)

**Outcome: PROCEED, with α larger than the brief assumes.** §8.1 is confirmed exactly as predicted —
the hardcoded category map *is* the whole story, and "22" is a count of the map. But §8.2 comes back
**negative**, and that is the finding that changes the work: **no endpoint serves the permission
catalog at all.** α cannot "render the list from the API" until an API serves it. It is neither a
one-line fallback nor a UI rewrite — it is a small additive backend read plus a UI render-path
rewrite.

One favourable measurement: the defect is **invisibility only, not data loss**. An out-of-catalog
grant survives a save.

Nothing was built. No enforcement code was touched.

---

## 0. Baseline

| Check | Result |
|---|---|
| Branch / HEAD | `phase1b-value` @ `d618cba`, level with `origin/phase1b-value` |
| Working tree | clean except the untracked UX4 kickoff docs |
| `docker compose -p kuloko ps` | 16/16 up; every service with a healthcheck **healthy** |
| `permissions` table | **29** rows |
| Host `:5432` | nothing listening (`cp-postgres` down) |

---

## 1. §8.1 — how the list is built today — **CONFIRMED. It is the hardcoded category map, and "22" is its size.**

`ui/src/components/admin/GroupsScreen.tsx` declares `PERMISSION_CATALOG` (line 62), a literal array of
6 categories holding **22** slugs, each with a description **restated in the component**. Line 125
derives `CATALOG_SLUG_COUNT` from it. The render loop at line 558 iterates
**`PERMISSION_CATALOG`, not the API**:

```tsx
{PERMISSION_CATALOG.map((category) => (
  ...
  {category.slugs.map(({ slug, description, adminOnly }) => {
```

**The screen never fetches a permission list.** `GET /api/groups` returns each group's *granted*
slugs (`permissions: string[]`); the set of *grantable* slugs exists only in this file.

### Measured, not inferred

| Measurement | Result |
|---|---|
| Slugs in `PERMISSION_CATALOG` | **22** |
| Rows in `permissions` | **29** |
| Difference | exactly F5's seven |
| Rendered occurrences of `query.run` (in catalog) | **1** |
| Rendered occurrences of `documents.compartment` (not in catalog) | **0** |
| Counter text on a group holding 2 slugs, one out-of-catalog | **"(2 of 22 granted)"** |

The seven absent slugs are exactly: `compartments.manage`, `documents.compartment`,
`documents.govern`, `documents.legalhold`, `documents.purge`, `models.manage`, `policies.manage`.

**So "22" is not a coincidence — it is `CATALOG_SLUG_COUNT`.** The denominator on screen is the size
of the map, and the numerator counts *granted* slugs including ones it cannot draw. A group can read
"2 of 22 granted" while one of those 2 is invisible.

### The favourable half: no data loss

`checkedSlugs` is seeded from `selected.permissions` — the group's real grants, all 29 possible — and
the save sends `Array.from(checkedSlugs)` with **no filter against the catalog**. Measured
end-to-end: a group holding `documents.compartment`, saved after ticking an unrelated visible slug,
sent

```
["query.run","documents.compartment","query.history.view"]
```

**The out-of-catalog grant survived.** So the seven are invisible and un-toggleable, but not silently
revoked. α is a repair, not a rescue — and there is no urgency to protect existing data.

### What this decides about α

The brief's α ("render the list from the API; unknown slugs under Other") is **the right fix and the
root one**, but it has a prerequisite the brief did not anticipate — see §2. Adding seven entries to
the map would leave slug 30 to vanish identically; the fallback is the point.

---

## 2. §8.2 — is there an endpoint serving `description` and `admin_only`? — **NO. This is the finding.**

**There is no permissions-catalog endpoint anywhere in the API.**

Enumerated every route decorator across all 19 routers in `backend/kuloko_api/routers/`. Everything
matching permission/group/compartment:

```
/api/groups                      GET, POST
/api/groups/{group_id}           PATCH, DELETE
/api/groups/{group_id}/ceiling   PUT
/api/groups/{group_id}/members   PUT
/api/groups/{group_id}/permissions   PUT      <- a WRITER, not a reader
/api/compartments…               (the C2/C6 surface)
```

The only server-side read of the `permissions` table is `groups.py:315`,
`SELECT slug, admin_only FROM permissions WHERE slug = ANY(:s)` — used to *validate* an incoming
write, never to serve a list. `description` is read nowhere.

*(The live OpenAPI schema is disabled outside dev — `main.py:77-79` sets `openapi_url=None` unless
`env == "dev"` — which is correct hardening, so the route table was enumerated from the source
decorators and cross-checked against `main.py`'s 19 `include_router` calls.)*

**Consequence: α needs an additive backend read.** The UI cannot render from the API until the API
serves it. This is a small, read-only, additive change — no enforcement touched — but it is backend
work the brief's §4 does not list.

### Recommendation — extend the consolidated read, do not add a route

`GET /api/groups` is already the `groups.manage`-gated consolidated endpoint this screen calls, and
**WP-C5.1 set exactly this precedent**: it added `agent_members` to this very query rather than
minting an endpoint, with the comment *"closes the C4 API-only gap without a new endpoint."*

So: add a sibling key to the same response.

```
{ "groups": [...],
  "permission_catalog": [ {slug, description, admin_only}, ... ]   # all 29, ORDER BY slug
}
```

One round trip, one permission gate, no new route, and it satisfies the C2.1 discipline §8.5 invokes.
Descriptions then come from the database — and the database's are **better than the component's**:
`groups.manage` reads *"Manage groups, memberships, permissions, and source assignment"* in the table
versus *"Manage groups, memberships, permissions"* restated in the component. The restated copy has
already drifted.

---

## 3. §8.3 — what the member save sends for `agent_ids` — **CONFIRMED: a WHOLE SET, sent only when the agent set changed. δ's rule is LOAD-BEARING.**

`GroupsScreen.tsx:366-368`:

```tsx
if (agentMembersChanged && canWriteAgentMembers) {
  membersBody.agent_ids = Array.from(agentMemberIds);
}
```

**Measured, not read** — WP-A1's own pin (`ui/src/__tests__/groups-agent-membership.test.tsx`) runs
green at `d618cba`, **3/3**:

| A1 test | Asserts | Result |
|---|---|---|
| omits `agent_ids` on a users-only save | field **absent** | ✅ |
| omits `agent_ids` when nothing is touched | field **absent** | ✅ |
| sends `agent_ids` when the agent set is edited | field present, `[]` | ✅ |

So the semantics are exactly A1-α: **absent = leave agents alone; populated = make the agent set
exactly this.**

### Why that makes δ's never-hide rule load-bearing, not a nicety

The hazard is not that hiding a row edits `agentMemberIds` by itself — it does not; that set is
seeded from `selected.agent_members` (line 268), independent of what is drawn. The hazard is the
**next agent-touching save**:

> An admin hides nothing deliberately. They tick one *enabled* agent. `agentMembersChanged` flips
> true, and the payload becomes `Array.from(agentMemberIds)` — **the whole set**. If δ's filtering
> has anywhere removed the disabled member from that set (or the payload is rebuilt from the
> *rendered* rows rather than from `agentMemberIds`), the disabled agent is evicted, the save reports
> success, and nothing records it. That is precisely the WP-A1 defect — `checkpoint-desk` silently
> dropped from `Administrators` — reintroduced through the UI instead of the API.

**Therefore the implementation constraint is explicit:** δ must filter only the **rendered roster**,
never `agentMemberIds`, and the payload must continue to be built from `agentMemberIds`. A disabled
member is rendered, checked, and marked. Acceptance line 5 is the regression pin for this.

### Live agent state — and why line 5 needs a fixture

| Agents | Count | Group memberships |
|---|---|---|
| enabled | 6 (all `zz-smoke-*` fixtures) | 4 hold one each |
| **disabled** | **7** (`Indiana Jones`, `checkpoint-desk`, `hv-alba-own`, `hv-desk-a`, `hv-desk-b`, `hv2-research-desk`, `hv3-research-desk`) | **0** |

**No disabled agent is currently a member of anything**, so the trap is not live on this box today —
which is exactly why it would survive unnoticed into a customer appliance. **Acceptance line 5 must
create the condition itself**: a disabled agent inserted into `agent_group_members` for a run-scoped
group, then assert the row survives a save that does not touch it.

---

## 4. §8.4 — does any other screen render a permission list? — **NO. The bug is confined to one component.**

`PERMISSION_CATALOG` appears in exactly one file. Searched for the catalog symbol and for three
distinctive slugs across all of `ui/src`:

| File | What it does | A instance of this bug? |
|---|---|---|
| `components/admin/GroupsScreen.tsx` | holds and renders the catalog | **yes — the subject** |
| `components/layout/AppSidebar.tsx` | `hasPerm("models.manage")` etc. to gate nav items | **no** — it *checks* slugs, it never offers a grantable list |

`UsersScreen` assigns **groups**, not slugs, so it has no permission list to get wrong. **No
follow-up is required.**

---

## 5. §8.5 — which endpoint serves a group's compartment grants? — **One exists, but under the wrong slug. Extend the consolidated read instead.**

`GET /api/compartments/manage` (`compartments.py:88`) returns every compartment with its member
`groups` — the data ε needs, already joined. **But it is gated on `compartments.manage`, not
`groups.manage`.**

That matters: the two are distinct, delegable slugs. `Administrators` holds everything so an admin
would not notice, but a future `groups.manage`-only administrator would get a 403 and ε would either
break the screen or render a misleading empty state. Depending on a second permission to draw a
read-only panel on a `groups.manage` screen is the wrong coupling.

**Recommendation — same shape as §2:** add the grants to the per-group rows of `GET /api/groups`:

```
"compartments": [ {id, key, label}, ... ]     # via group_compartments, ORDER BY label
```

No new route, inherits `groups.manage`, one round trip, and it matches the C5.1 `agent_members`
precedent already living in that query. **ε stays strictly read-only** — no writer is added, and
acceptance line 7 asserts the absence of one.

---

## 6. §8.6 — do `models.manage` and `policies.manage` correspond to working screens? — **YES, both. Granting them is not a lie.**

| Slug | Screen | Route |
|---|---|---|
| `models.manage` | `ModelsScreen.tsx` — the WP1a-4b model catalog admin | `/admin/models` |
| `policies.manage` | `ModelsScreen.tsx:337` — the Phase A / WPA-3 appliance-policies section | `/admin/models` |

`AppSidebar.tsx:268` gates the nav entry on `hasPerm("models.manage")`. Both slugs are `admin_only`,
so they are the two of the seven that are *not* delegable — but they are real capabilities behind
real screens, and an administrator granting them gets what the description promises. **No finding.**

---

## 7. Assumptions ledger

| § | Assumption | Verdict |
|---|---|---|
| 8.1 | how the list is built | **CONFIRMED** — hardcoded `PERMISSION_CATALOG`; "22" is `CATALOG_SLUG_COUNT`; measured 22 vs 29, and the out-of-catalog slug renders 0 times |
| 8.2 | an endpoint serving `description` + `admin_only` | **FAILED — none exists.** α needs an additive read; recommend extending `GET /api/groups` per the C5.1 precedent |
| 8.3 | what the save sends for `agent_ids` | **CONFIRMED — whole set, only when changed** (A1's 3 pins green). δ's never-hide rule is **load-bearing**; filter the roster, never `agentMemberIds` |
| 8.4 | another screen with the same bug | **NO** — confined to `GroupsScreen`; `AppSidebar` only checks slugs |
| 8.5 | endpoint for a group's compartment grants | **EXISTS but under `compartments.manage`** — extend `GET /api/groups` instead so ε inherits `groups.manage` |
| 8.6 | `models.manage` / `policies.manage` back real screens | **YES, both** (`ModelsScreen`, `/admin/models`) — no finding |
| — | out-of-catalog grants lost on save? | **NO — they survive** (measured). Invisibility only, not data loss |

---

## 8. What this means for the build

**Unchanged from the brief:** β (the `DOCUMENTS & RECORDS` category), γ (the row grid), δ (agent
filtering, with the constraint in §3), ε's read-only posture, and every acceptance line.

**Changed:** α acquires a backend half — one additive, read-only extension of `GET /api/groups`
carrying `permission_catalog` (all 29, from the table) and per-group `compartments`. No new route, no
enforcement change, no writer. §4 of the brief should read:

- α: **`GET /api/groups` also returns `permission_catalog`**; the UI renders from it; unmapped slugs
  under "Other"; descriptions from the database.
- ε: **the same response carries each group's `compartments`**; rendered read-only with a link to the
  Compartments screen.

**Recommended before coding:** Mub's nod on putting both on `GET /api/groups` rather than minting
`GET /api/permissions`. It follows the stated C2.1 preference and the C5.1 precedent, and it is the
reason ε does not need `compartments.manage`.
