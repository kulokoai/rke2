# Kuloko — Optional Active Directory Integration: Audit & Plan (PROPOSED)

**Status:** PROPOSED. Not locked, not scheduled. Written 2026-10-26 to answer Mub's question: *"Are we
going to have security issues if the customer uses AD?"*
**Scope:** on-prem AD DS over LDAPS. Entra ID / OIDC is out of scope because it is a cloud IdP, and
air-gapped customers can't reach it (`Kuloko_Reference_Architecture.md` §"Cloud anything").
**Prior decision this builds on:** `phase1-decisions.md` Decision 2 says *"AD/Entra group-sync are
deferred; the model accommodates both later."* This document checks whether that claim still holds.

---

## 0. Short answer

**Today there is no AD exposure.** The codebase has no LDAP, Kerberos, SAML or OIDC code. Every
account is local (argon2id + optional TOTP), and every group membership is written by a Kuloko admin
through `PUT /api/groups/{id}/members`.

**AD becomes a security issue only if AD group membership is allowed to drive Kuloko access.** In
Kuloko, group membership is the *entire* access model:

| Group membership decides… | Code |
|---|---|
| permissions (incl. `groups.manage` = administrator) | `rbac.effective_permissions` |
| clearance ceiling (Protected A/B/C) | `rbac.effective_clearance` |
| need-to-know compartments | `compartments.user_compartment_set`, `assignable_compartments`, `hidden_document_names` |
| the administrator floor | `admin_floor.admin_principals` |

So if an AD group feeds a Kuloko group, then **anyone who can edit that AD group can grant Protected C
or open an IA compartment.** That includes Domain Admins, Account Operators, and any helpdesk role
with delegated rights over the OU. The trust boundary moves from "Kuloko administrators" to "Kuloko
administrators + whoever administers those AD groups." The customer has to accept that move
explicitly. The design below keeps it narrow, visible and fail-closed.

The model *does* accommodate AD cleanly. All four resolvers read `group_members`, so if AD sync writes
into `group_members` there is still **one enforcement predicate per resource type** and no
second path.

---

## 1. Audit findings: what in the current code matters for AD

| # | Finding | Where | Why it matters for AD |
|---|---|---|---|
| F1 | Membership is written by full replace: `DELETE FROM group_members WHERE group_id` then INSERT | `routers/groups.py` `put_members` | A sync job and a manual edit on the same group would wipe each other's rows. Each group needs exactly one owner. |
| F2 | Permission and clearance sets are cached for 600 s under a global version key | `rbac.py` `CACHE_TTL_SECONDS`, `invalidate_permissions` | Sync must call `invalidate_permissions()` after every change, or a removed AD member keeps access for up to 10 min. Compartments are uncached (good). |
| F3 | Each request re-reads the user row, and `is_active=false` kills the session | `deps._resolve` | This is the right hook for AD-disabled accounts. Sync must also call `revoke_all_for_user` (12 h absolute session lifetime). |
| F4 | Admin floor refuses any change that leaves fewer than 2 administrators (409, transaction aborts) | `admin_floor.guard_admin_floor` | If AD can feed `groups.manage`, a sync run could either brick the appliance or be blocked by the floor indefinitely. **AD must never be a source of `groups.manage`.** |
| F5 | Users are looked up by `lower(username)` | `deps.fetch_user_by_username`, `auth.login` | Matching an AD user to a Kuloko user by name allows takeover: a new AD `jsmith` inherits a departed `jsmith`, or an AD account named `admin` lands on the local admin. Bind on `objectGUID`, never on name. |
| F6 | The users table has no notion of source (`password_hash` is non-null text) | `models.User`, migration 0001 | We need `auth_source` + `directory_guid` so a local account can never authenticate via LDAP and an AD account can never use a local hash. |
| F7 | "All Users" is identified by name and auto-joined in `users.py` and `bootstrap.py` | `group_guards.EVERYONE_GROUP_NAME` | JIT-provisioned AD users must also join All Users. Mapping an AD group onto All Users is the compartment-abolition case `reject_everyone_group` exists for, so it must be refused. |
| F8 | Unknown usernames get a dummy argon2 verify for timing parity | `security._DUMMY_HASH` | An LDAP bind has a different latency profile. Without care, response time reveals "exists in AD" vs "doesn't" (a D4 no-oracle concern). |
| F9 | Lockout is 5 failures in 15 min per user | `ratelimit.USER_THRESHOLD` | Every failed Kuloko login is a failed AD bind. If the customer's AD lockout threshold is ≤ 5, Kuloko becomes a tool for locking people out of the whole domain. Kuloko's threshold must stay below AD's, checked at config time. |
| F10 | Self-service password change, admin reset-password and `must_change_password` all assume a local hash | `auth.change_password`, `users.reset_password` | These must refuse for AD accounts ("managed by your directory"). Otherwise an admin reset quietly creates a second, local credential for an AD user. |
| F11 | Agents use a separate table (`agent_group_members`) and the run scope is agent ∩ invoker | `compartments.agent_compartment_set` | Unaffected. AD changes to the invoker propagate to the next run automatically. Agents are never synced from AD. |
| F12 | `kuloko-internal` is a plain bridge (not `internal: true`), so `kuloko-api` already has outbound LAN reach | `compose/docker-compose.yml` | No new container or network is needed for an LDAPS connection to a DC. It *is* a new outbound flow, so it gets documented in DEMO.md §12 and the production sweep. |
| F13 | Audit `actor_user_id` is nullable | `models.AuditLog` | Sync-driven changes can be audited as actor = NULL with `detail.source = "directory"` and before/after member sets. |

---

## 2. Threat list and mitigations

| Threat | Mitigation in this plan |
|---|---|
| **AD admin or helpdesk grants themselves clearance or a compartment** | Only Kuloko groups an admin has explicitly marked *directory-mapped* take AD input. Mapping a group that grants `groups.manage`, `users.manage` or any `admin_only` slug is refused. Mapping a group that holds **compartment grants** needs a second Kuloko admin to attest (C6 attestation pattern), and the UI says plainly *"members of AD group X can see compartment Y."* Recommend that customers put mapped groups in a protected OU. That goes in the deployment guide; we can't enforce it. |
| **Termination lag** (disabled in AD, still in Kuloko) | Login always re-reads AD (bind + membership). Periodic sync defaults to 5 min. A disabled account in AD sets `directory_disabled` and revokes all sessions. Every sync runs `invalidate_permissions()`. |
| **AD unreachable** | **Fail closed.** No new AD logins and no cached AD passwords. Existing sessions keep last-synced membership for a bounded window (default 60 min, configurable). After that, directory-sourced memberships are suspended, which darkens access in the same safe direction as deactivating a compartment. Local break-glass admins are unaffected. |
| **Lockout of the appliance** | Administrators and every group holding `groups.manage` are local-only. At least 2 local admins are required before AD can be enabled (the floor already enforces ≥ 2). |
| **Account takeover by name collision or reuse** | Identity is keyed on `objectGUID`. An AD login whose username matches an existing *local* account is refused with the generic error. A GUID that changes under the same name is a new person. |
| **Kuloko deactivation overridden by sync** | Two independent flags: `is_active` (only Kuloko sets it) and `directory_disabled` (only sync sets it). Effective active = `is_active AND NOT directory_disabled`. Sync never re-enables an account. |
| **LDAP protocol pitfalls** | LDAPS or StartTLS only, with the customer CA pinned. Cleartext simple bind is refused at config time. **Empty passwords are rejected before bind** (an empty-password bind succeeds as an anonymous bind). Usernames are escaped (`escape_filter_chars`). Referral chasing is off. The service account is read-only, and its credentials live in `compose/.env`. |
| **Nested-group surprise** (someone nests "All Staff" inside a mapped group) | Direct membership only by default. Nested resolution (`LDAP_MATCHING_RULE_IN_CHAIN`) is a per-mapping opt-in, shown in the UI. |
| **Login oracle** (D4) | Every failure case returns the same 401 body: not in AD, wrong password, disabled, not in any mapped group, or local-name collision. The failure path pads to a fixed minimum latency. |
| **Domain-wide lockout via Kuloko** | Config validation refuses to enable AD unless Kuloko's per-user threshold is below the AD lockout threshold that the operator declares. The IP threshold still applies. |
| **AD password alone is weaker than our TOTP posture** | TOTP stays mandatory for AD accounts by default. It's a local Kuloko secret, so it works the same way. |
| **Silent group drift** | Every sync that changes membership writes one audit row per group with the added/removed GUIDs. The dashboard shows "last directory sync" as a healthcheck-style badge, with no monitoring stack. |

---

## 3. Design

### 3.1 Options (recommend B, ship in two steps)

| | What AD controls | Security delta | Effort |
|---|---|---|---|
| **A. Authentication only** | AD checks the password. Kuloko admins still assign groups by hand. | Small. AD can disable an account but grants nothing. | ~1 WP |
| **B. A + permission/clearance mapping** | Mapped Kuloko groups take membership from an AD group. Admin slugs are refused. Compartment-holding groups need attestation. | Moderate and explicit. The customer chooses which AD groups to trust. | ~2–3 WPs |
| C. B + Kerberos SSO from the Windows client | Silent sign-on (SPNEGO via Caddy/Tauri) | Larger: keytab handling, Caddy auth path, SPN registration. | Defer. Ask "does a 5-user appliance need this?" first. |

### 3.2 Schema (additive, one migration)

- `users`: `auth_source text NOT NULL DEFAULT 'local' CHECK (auth_source IN ('local','directory'))`,
  `directory_guid uuid UNIQUE NULL`, `directory_disabled bool NOT NULL DEFAULT false`,
  `directory_synced_at timestamptz`. `password_hash` becomes nullable *only* where
  `auth_source='directory'` (CHECK constraint).
- `groups`: `directory_group_guid uuid UNIQUE NULL`, `directory_nested bool DEFAULT false`,
  `directory_mapped_by uuid`, `directory_attested_by uuid`. A group is **either** local or mapped,
  never both. This answers F1 without touching any reader of `group_members`.
- `directory_config` (single row): host list, base DN, CA PEM, bind DN (the password stays in `.env`),
  sync interval, staleness window, declared AD lockout threshold, `enabled bool DEFAULT false`.

### 3.3 Code changes (no new container)

1. **`directory.py`** (new): LDAPS client (`ldap3`, a pure-Python wheel, a new pinned dependency that
   **needs Mub's approval**), with bind, user lookup by `sAMAccountName` → GUID, and group membership
   by GUID.
2. **`routers/auth.py` `login`**: branch on `auth_source`. For directory users, bind as the user, then
   resolve groups. Unknown names: if AD is enabled and the user is in ≥ 1 mapped group, JIT-provision
   (+ All Users). Otherwise fail with the generic 401. TOTP challenge unchanged.
3. **`deps._resolve`**: the active check becomes `is_active AND NOT directory_disabled`, plus the
   staleness-window suspension.
4. **Sync loop**: a background task inside `kuloko-api` (lifespan task, Redis lock so only one
   runs). For each mapped group, replace the `group_members` rows inside one transaction, audit, then
   `invalidate_permissions()`. For removed or disabled users, `revoke_all_for_user`.
5. **Guards**: put the new rules in `group_guards.py`, one module as it already is:
   `reject_directory_mapping(group)` refuses system groups, All Users, and any group holding an
   `admin_only` slug. `put_members` refuses manual edits to a mapped group (409). `put_permissions`
   refuses to add an `admin_only` slug to a mapped group.
6. **`users.py` and the password routes**: reset-password, change-password and `must_change_password`
   refuse for directory accounts.
7. **UI**: in Groups & Permissions, a "Directory-mapped" badge, read-only members with source shown,
   and the compartment-exposure sentence (§2, row 1). Settings gets a Directory screen. The dashboard
   gets a "last sync" badge. Wireframe slugs: adding `directory.manage` (admin_only) needs a wireframe
   update first (CLAUDE.md §9).

### 3.4 Things explicitly NOT changing

The retrieval predicate, compartment enforcement, the D4 refusal shapes, the session model (opaque
Redis tokens), the audit grants, and the locked wordings in UX2 §3-δ. AD only changes **who is in a
group**, never **what a group means**.

---

## 4. Work packages

| WP | Scope | Gate (beyond §4 regression) |
|---|---|---|
| **AD-0** | Assumptions doc. Stand up a test AD DS (Samba AD DC container on MUBAI, test-only, not shipped) and confirm LDAPS, GUID binding, nested-group behaviour, and lockout interplay. | Written `WP-AD0_Assumptions_Confirmed.md`. Stop and report if Samba ≠ AD behaviour on any point. |
| **AD-1** | Option A: schema, `directory.py`, login branch, password-route refusals, disable sync, config validation (TLS, lockout threshold, ≥ 2 local admins). | Checkpoint: positive AD login; then wrong password / empty password / disabled / local-name collision / unknown all return byte-identical 401s. Timing spread is measured. Disabling in AD kills the live session within one sync. |
| **AD-2** | Group mapping for permission and clearance groups, with sync loop, audit rows, cache invalidation, staleness fail-closed, and admin-slug refusal. | Checkpoint: add a user to an AD group → clearance rises at the next sync and audit shows it. Remove → drops, and the session's next query is gated. DC offline past the window → AD memberships suspended and local admin still works. Mapping Administrators or All Users → 409. |
| **AD-3** | Compartment-holding mapped groups with second-admin attestation and the UI exposure sentence. | Cassie/Alba hand check with Cassie's compartment coming from AD: Alba still sees nothing, and removing Cassie in AD darkens it. |

Each WP follows the CLAUDE.md §6 rhythm. **AD stays off by default.** An appliance that never enables
it behaves exactly as it does today, and the acceptance suite must prove that unchanged.

---

## 5. Decisions needed from Mub before AD-0

1. **Option A only, or A then B?** If customers mainly want "one password", A carries almost no
   security risk.
2. **May AD ever feed compartments (AD-3)?** This is the highest-risk mapping. The alternative is that
   compartments stay Kuloko-managed and AD feeds only permissions and clearance.
3. **Staleness window default** (proposed 60 min) and whether TOTP stays mandatory for AD users.
4. **New dependency:** `ldap3` in `backend/requirements.txt`. **Test-only container:** Samba AD DC
   for AD-0/1/2 (not in the shipped compose).
