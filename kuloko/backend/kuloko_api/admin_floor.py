"""UX5-α — the administrator floor. ONE predicate, ONE guard, four call sites.

WHY THIS EXISTS
===============
On 2026-08-22 a member save on ``Administrators`` left Alba as its sole member
and stripped the ``admin`` account of every administrative capability. The
appliance reported success. ``docs/F8_AdminLockout_Incident.md`` is the record.

The guard that was in place is *"Administrators cannot be emptied"*. **The set
was never empty** — one member was swapped for another — so it was satisfied
throughout. It protects against emptying, not against replacing.

On MUBAI that cost three SQL statements. On a customer appliance with no
database access there is **no supported route back**: ``groups.manage`` is
``admin_only`` and held only by ``Administrators``. On an air-gapped
deployment it means someone physically attending site.

WHAT IT COUNTS, AND WHY NOT MEMBERSHIP OF A NAMED GROUP
=======================================================
Not "how many members does ``Administrators`` have" but **how many active
human principals would still hold ``groups.manage`` after this change**. Three
consequences, each of which a name-based check gets wrong:

* a customer may create their own group holding the slug, and those people are
  administrators;
* a user in two granting groups does not lose the capability by leaving one;
* **agents never count.** An agent cannot log in to recover a lockout.

Agents are excluded structurally rather than by a filter: ``agent_group_members``
is a different table from ``group_members``, so the query below cannot see one.
``users.is_active`` is the liveness test the request path already enforces
(``deps.py:80``, ``auth.py:127``, ``auth.py:171``) — an inactive account cannot
authenticate, so it cannot administer.

THE RULE, AND THE CLAUSE THAT WAS MISSING
=========================================
Let ``B`` be the qualifying principals before a change and ``A`` those after::

    refuse if   |A| < 2  AND  ( |A| < |B|  OR  B ⊄ A )

**At the floor a current holder may never lose capability: keep, or add —
never swap, never remove.**

The brief's first revision said only ``|A| < 2 AND |A| < |B|``, with the row
``| 1 | 1 | allowed |`` written into its decision table. **That would have
permitted the very incident this module exists to prevent**, which was a
``{admin} → {Alba}`` swap: one before, one after, so the count clause is
satisfied. Reconstructed from ``audit_log`` at id 23104 → 25842, both
``member_count: 1``. Amended by Mub 2026-08-24; see the kickoff's §0.

The ``|A| < 2`` guard is what keeps the appliance from bricking itself. At one
administrator you may still add a second — which is also the correct order for
the swap that caused the incident: **add before remove**.

REFUSALS WRITE NO AUDIT ROW
===========================
409, raised before any ``await audit(...)`` — the shape every other refusal in
this API already uses (ruling 2, ``a7f79df``; see ``group_guards.py``'s module
docstring). Whether refusals *should* be audited is a real question, but it is
one uniform decision across every 409 in the API, not a change to make on the
paths this WP happens to touch.
"""

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

ADMIN_SLUG = "groups.manage"

# Deliberately not "you cannot do that". It names the floor, says which way out
# is open, and does not name the principals involved.
#
# USR-13: the way out is said in the screen's own words. The slug
# ("groups.manage") meant nothing to a records officer reading it in a red
# chip on the Users screen; the permission's catalog description and the
# screen it lives on are what they can actually act on.
FLOOR_DETAIL = (
    "This would leave the appliance without a second administrator. "
    "First make a second person an administrator: in Groups & Permissions, "
    "add them to a group that has the \"Manage groups, memberships, "
    "permissions\" permission. Then make this change."
)

_QUERY = text(
    """
    SELECT DISTINCT u.id
      FROM users u
      JOIN group_members gm     ON gm.user_id  = u.id
      JOIN group_permissions gp ON gp.group_id = gm.group_id
     WHERE gp.permission_slug = :slug
       AND u.is_active
    """
)


async def admin_principals(conn: AsyncConnection) -> set[str]:
    """The active human principals holding ``groups.manage``, appliance-wide.

    A SET, not a count, because the rule needs ``B ⊄ A`` — knowing only how
    many there are cannot distinguish "kept the same one" from "swapped for a
    different one", and that distinction is the whole of the 2026-08-22
    incident.

    ``DISTINCT`` is load-bearing: a user in two granting groups counts once and
    must not lose capability by leaving one of them.
    """
    rows = (await conn.execute(_QUERY, {"slug": ADMIN_SLUG})).scalars().all()
    return {str(r) for r in rows}


def floor_violated(before: set[str], after: set[str]) -> bool:
    """The rule itself, as a pure function so it can be tested exhaustively.

    ``refuse iff |A| < 2 and ( |A| < |B| or B ⊄ A )``
    """
    if len(after) >= 2:
        return False
    return len(after) < len(before) or not before.issubset(after)


def enforce_admin_floor(before: set[str], after: set[str]) -> None:
    """409 if the change would breach the floor. No audit row (see module doc)."""
    if floor_violated(before, after):
        raise HTTPException(status_code=409, detail=FLOOR_DETAIL)


async def guard_admin_floor(conn: AsyncConnection, before: set[str]) -> None:
    """Re-read the principals INSIDE the open transaction and enforce.

    Call sites do the write first and this second, inside one transaction, so
    that ``after`` is the real resulting state rather than a prediction of it —
    the same discipline WP-A1 (A1-β) applied to the member counts in the
    response, which are read back rather than computed from the request body.
    A guard that models the write can drift from the write; one that observes
    it cannot. The 409 aborts the transaction, so nothing is committed.
    """
    enforce_admin_floor(before, await admin_principals(conn))
