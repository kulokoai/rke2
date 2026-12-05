# Emergency compartment access procedure

**Status:** the supported, documented replacement for break-glass functionality — ratified
2026-08-01 (Mub, with Mike) as part of `docs/WP-C6_CompartmentLifecycle_Kickoff.md` (C6-ζ, §3a).
**There is no bypass mechanism in Kuloko.** This document is the mechanism: every emergency access
scenario resolves through an ordinary, audited, reversible administrative action — never a
privileged path that defeats compartment enforcement.

## Why this document exists instead of a break-glass feature

A break-glass slug would be, by construction, a supported way to *defeat* compartment enforcement —
the single most dangerous surface this product could carry, and the first thing an insider or an
adversary would reach for. C6 closed the two situations that used to make a bypass look necessary:

- **Dormancy is reversible** (C6-α/β) — a deactivated compartment can always be reactivated by a
  `compartments.manage` holder, restoring exactly the coverage it had before.
- **Retirement requires emptying first** (C6-γ) — a compartment cannot be retired while it still
  holds documents, so there is no terminal state in which a document becomes permanently
  unreachable.

Combined, **no document is ever unreachable from every account.** Every scenario break-glass was
proposed to solve is answered below by granting membership through the normal, audited path —
faster than a break-glass workflow would be, and with better attribution.

**The governing distinction (§3a):** Kuloko holds *copies* of source documents — the authoritative
record lives in the agency's evidence, exhibit, or records system, outside Kuloko. Kuloko is never
the only path to the original. An "emergency" that truly cannot wait for an ordinary grant is, by
that fact, not actually blocked — the source evidence is available elsewhere.

## The procedure

There is exactly one mechanism, used for every scenario below: **a `compartments.manage` holder
grants the requesting principal's group membership in the compartment**, the grant is live on that
principal's next query, and the grant is **revoked** the moment the need ends.

### Step by step

1. **Identify the compartment and the principal who needs access.** The requester states which
   compartment and why (court order, orphaned-compartment recovery, an active investigation need).
   This justification is not stored by the system — it belongs in the agency's own case-management
   or legal-hold records; Kuloko's job is the access grant and its audit trail, not the legal
   reasoning.
2. **A `compartments.manage` holder grants membership** to the requester's group:
   ```
   PUT /api/compartments/{compartment_id}/groups/{group_id}
   ```
   This is the same endpoint used for ordinary compartment administration — nothing new, nothing
   privileged beyond the `compartments.manage` slug the granting officer already holds. The action
   is audited as `compartment.membership.granted`.
3. **If the compartment is dormant, reactivate it first** (β):
   ```
   POST /api/compartments/{compartment_id}/reactivate   {"confirm": false}   # preview: who regains access
   POST /api/compartments/{compartment_id}/reactivate   {"confirm": true}    # commits
   ```
   The dry run (`confirm: false`) names every group that will regain coverage, so nobody restores
   access blind. Audited as `compartment.reactivated`.
4. **The requester's group membership is live on their next query** — no cache to wait on, no
   restart, no ticket to a second system (the C1 resolver reads `group_compartments` fresh on every
   request, the same property `checkpoint_wp_c3.sh` §5 proves for the ordinary grant/revoke cycle).
5. **When the need ends, revoke the grant:**
   ```
   DELETE /api/compartments/{compartment_id}/groups/{group_id}
   ```
   Audited as `compartment.membership.revoked`. If the compartment was reactivated solely for this
   purpose and holds no other active need, it may be left active (dormancy is a policy choice, not
   mandatory) or deactivated again once appropriate.

### Scenario → path

| Scenario | Path |
|---|---|
| Court production order; the records officer is not a member | Step 2 (grant), step 5 (revoke when satisfied) |
| Orphaned compartment: every prior member has left the agency | Step 2, granting to a new group — managing a compartment was never the same as being a member of it, so a `compartments.manage` holder can always do this |
| Dormant compartment holds needed material | Step 3 (reactivate) then step 2 if the requester isn't already a covering member |
| Exigent circumstances, needed "now" | Kuloko is never the only path to the source evidence (§3a) — the derivative works this appliance holds are not, by nature, emergency-only material; use step 2 |

## The audit query that evidences a full grant/revoke cycle

Every step above writes an `audit_log` row. To evidence that an emergency access was granted,
used appropriately, and revoked — for a records officer, an accreditation review, or a disclosure
proceeding — query the compartment's full lifecycle trail:

```sql
SELECT al.id, al.ts, al.action, u.username AS actor, al.success, al.detail
FROM audit_log al
LEFT JOIN users u ON u.id = al.actor_user_id
WHERE al.target_type = 'compartment'
  AND al.target_id = '<compartment_id>'
ORDER BY al.ts;
```

A complete emergency-access cycle shows, in order: `compartment.reactivated` (if the compartment
was dormant — `detail->>'groups_regaining_access'` lists who was about to regain coverage),
`compartment.membership.granted` (`detail->>'group_id'`/`group_name` — who was granted, by whom,
when), and later `compartment.membership.revoked` for the same group. The absence of a matching
`revoked` row after a reasonable window is itself the signal a records officer would look for —
Kuloko does not auto-expire grants (an explicit, attributable revoke is the honest action, never a
silent timeout standing in for one).

To check a *specific* group's membership window in one compartment:

```sql
SELECT al.ts, al.action, u.username AS actor,
       al.detail->>'group_name' AS group_name
FROM audit_log al
LEFT JOIN users u ON u.id = al.actor_user_id
WHERE al.target_type = 'compartment'
  AND al.target_id = '<compartment_id>'
  AND al.action IN ('compartment.membership.granted', 'compartment.membership.revoked')
  AND al.detail->>'group_id' = '<group_id>'
ORDER BY al.ts;
```

## When to revisit this decision

This procedure is deliberately not a permanent architectural commitment. Re-open the break-glass
question only if:

- Kuloko becomes a system of record rather than holding copies of documents whose originals live
  elsewhere (the governing §3a distinction would no longer hold);
- a specific accreditation or regulatory regime names an explicit bypass-mechanism requirement,
  as distinct from a documented emergency *procedure* (most accreditations ask for the latter, which
  this document already satisfies); or
- audit evidence shows this procedure repeatedly causing legitimate access delays in practice.

Any resulting work package needs Mike's explicit sign-off, two-person control on the mechanism
itself, and per-access auditing at least as strong as what this procedure already provides.
