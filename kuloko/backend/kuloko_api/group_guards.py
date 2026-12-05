"""Write guards for the seeded system groups — ONE module, TWO predicates.

WP-UX2.1a-0. Before this module, three writers compared ``group["name"]`` to
the string literals ``"All Users"`` / ``"Administrators"`` and three others
had no check at all — so ``PUT /api/groups/{All Users}/permissions``,
``PUT /api/groups/{All Users}/ceiling`` and
``PUT /api/compartments/{cid}/groups/{All Users}`` all returned 200 and wrote.
Evidence: ``docs/WP-UX2.1a_Assumptions_Confirmed.md`` §8.1 and
``docs/WP-UX2.1a-0_Beta_Enumeration.md``.

WHY THERE ARE TWO PREDICATES AND NOT ONE
========================================
The next reader will see two tests applied to the same two groups and assume
it is an inconsistency someone forgot to clean up. It is not. It is Mub's
ruling of 2026-08-11, and collapsing them into one guard breaks working
practice in one direction or reopens a security hole in the other:

``reject_system_group``  — "this group is seeded and structural"
    Applied to the PERMISSION and CEILING writers. Both system groups are
    refused. A system group's permission set and clearance ceiling are fixed
    by seed; editing either is never legitimate.

``reject_everyone_group`` — "this group is, by construction, everybody"
    Applied to the COMPARTMENT GRANT writer only. ``All Users`` is refused;
    ``Administrators`` is still permitted, deliberately.

The compartment case is the one that differs, and the reason is need-to-know:

  * granting a compartment to ``Administrators`` gives coverage to a small,
    controlled, admin-only group. That is **live working practice** — it holds
    ``cassie``, ``ia-case-heron`` and ``ia-case-kestrel`` today. A blanket
    ``is_system`` guard here would forbid re-creating rows the appliance is
    already using.
  * granting a compartment to ``All Users`` gives it to **every account on the
    box by construction** (``users.py`` inserts every new account into it).
    That is not a wide grant, it is the *abolition* of the compartment — a
    total bypass of the need-to-know model through one routine, audited call.

So the compartment writer does not care whether a group is "system". It cares
whether the group is *everyone*. Those are different questions that happen to
have overlapping answers, which is exactly why they get different names.

REVOKE IS DELIBERATELY UNGUARDED
================================
``DELETE /api/compartments/{cid}/groups/{gid}`` gets no guard. Revoking only
ever narrows coverage, and it is the only route to clean up the existing
``Administrators`` rows or any legacy ``All Users`` row. Asymmetric on purpose.

REFUSALS WRITE NO AUDIT ROW
===========================
These raise before any ``await audit(...)``, matching the three refusals that
already existed (``groups.py`` rename / delete / members). Adding a denial row
on these paths only would create a second refusal shape. Whether refusals
*should* be audited is a real question, but it is one uniform decision across
every 409 in the API — not a change to make on the paths this WP happens to
touch. Logged as a finding instead.
"""

from fastapi import HTTPException

# The "everyone" group is identified BY NAME because the schema gives us
# nothing else: `groups` is (id, name, description, is_system) — there is no
# column marking auto-membership. `users.py` and `bootstrap.py` hardcode the
# same literal for the same reason. Centralised here so the guards share one
# definition instead of three scattered comparisons; a durable fix would be an
# `is_everyone` (or `auto_member`) column, logged as a finding for Mub.
EVERYONE_GROUP_NAME = "All Users"


def is_everyone_group(group) -> bool:
    """True for the baseline group every account belongs to by construction."""
    return group["name"] == EVERYONE_GROUP_NAME


def reject_everyone_group(group, *, detail: str) -> None:
    """409 if this is the everyone group. Used where the danger is BREADTH.

    Leaves other system groups (``Administrators``) permitted — see the module
    docstring before "simplifying" this into ``reject_system_group``.
    """
    if is_everyone_group(group):
        raise HTTPException(status_code=409, detail=detail)


def reject_system_group(group, *, detail: str) -> None:
    """409 if this is a seeded system group. Used where NO edit is legitimate.

    Keys on the authoritative ``is_system`` column, not on the group's name:
    a group renamed to "All Users" must not inherit protection, and the real
    one must not lose it.
    """
    if group["is_system"]:
        raise HTTPException(status_code=409, detail=detail)
