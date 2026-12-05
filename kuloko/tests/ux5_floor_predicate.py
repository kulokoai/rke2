"""WP-UX5 (UX5-α) — the floor rule, tested as ARITHMETIC.

    docker exec -i kuloko-api python - < tests/ux5_floor_predicate.py

WHY A UNIT TEST AND NOT ONLY AN END-TO-END ONE
==============================================
The rule counts administrators APPLIANCE-WIDE, so whether any given API call
crosses the floor depends on how many administrators the box happens to have
when the test runs. `WP-UX5_Assumptions_Confirmed.md` §0 measured three on this
host — `admin` plus two leftover WP-C4/WP-C5.1 smoke fixtures holding
groups.manage through non-system groups — and that number moves as fixtures are
seeded and swept.

So an end-to-end suite alone cannot pin the rule: with an ambient count of
three, no single removal is refused, every route returns 200, and a checkpoint
that only ever watched for refusals would report "no refusal produced" as a
pass. That is the vacuous-pass shape this project keeps hitting.

This file therefore pins the ARITHMETIC exactly, against injected before/after
sets, with no database and no ambient state. The checkpoint pins the WIRING —
that each of the four routes calls the guard at all.

THE ROW THAT MATTERS is `1 -> 1 swap`. The brief's first revision permitted it,
and it is precisely what happened on 2026-08-22.
"""

import sys

from kuloko_api.admin_floor import enforce_admin_floor, floor_violated

from fastapi import HTTPException

A, B, C = "alice", "bob", "carol"

# (label, before, after, expect_refused)
CASES = [
    # ── the six rows of the kickoff's §3-α table ──────────────────────────
    ("1 -> 0   remove the last administrator",
     {A}, set(), True),
    ("2 -> 1   remove one of two (the 2026-08-17 F3 event)",
     {A, B}, {A}, True),
    ("1 -> 1   SWAP to a different principal (the 2026-08-22 INCIDENT)",
     {A}, {B}, True),
    ("1 -> 1   keep the same principal (the anti-brick case)",
     {A}, {A}, False),
    ("1 -> 2   add a second",
     {A}, {A, B}, False),
    ("3 -> 2   remove one of three",
     {A, B, C}, {A, B}, False),

    # ── the boundary either side of two, and the degenerate cases ────────
    ("2 -> 2   swap one of two (floor not reached: |A| = 2)",
     {A, B}, {A, C}, False),
    ("2 -> 0   remove both",
     {A, B}, set(), True),
    ("0 -> 0   already at zero, change nothing",
     set(), set(), False),
    ("0 -> 1   recover from zero by adding one",
     set(), {A}, False),
    ("1 -> 1   swap AND the set is disjoint (same as the incident)",
     {B}, {C}, True),
    ("3 -> 1   drop from three straight to one",
     {A, B, C}, {A}, True),
]

failures = []


def check(label, got, want):
    if got == want:
        print(f"  PASS  {label}  -> {'refused' if want else 'allowed'}")
    else:
        print(f"  FAIL  {label}  -> got {'refused' if got else 'allowed'}, "
              f"want {'refused' if want else 'allowed'}")
        failures.append(label)


print("UX5-α floor predicate — refuse iff |A| < 2 and ( |A| < |B| or B not subset of A )\n")
for label, before, after, want_refused in CASES:
    check(label, floor_violated(before, after), want_refused)

# The guard must raise 409 exactly when the predicate says refuse, and must be
# silent otherwise — a mismatch between the two would mean the rule is right
# and the enforcement is not.
print("\nenforce_admin_floor raises 409 iff floor_violated:")
for label, before, after, want_refused in CASES:
    raised = None
    try:
        enforce_admin_floor(before, after)
    except HTTPException as exc:
        raised = exc.status_code
    if want_refused and raised != 409:
        print(f"  FAIL  {label}: expected 409, got {raised}")
        failures.append(f"enforce:{label}")
    elif not want_refused and raised is not None:
        print(f"  FAIL  {label}: expected no raise, got {raised}")
        failures.append(f"enforce:{label}")
print(f"  PASS  all {len(CASES)} cases agree with the predicate"
      if not [f for f in failures if f.startswith("enforce:")] else "")

# A guard that always refuses would pass every "refused" row above. Prove the
# suite discriminates: at least one case must be allowed and one refused.
n_ref = sum(1 for _, b, a, w in CASES if w)
n_allow = len(CASES) - n_ref
if n_ref and n_allow:
    print(f"\n  PASS  NON-VACUOUS: {n_ref} refused / {n_allow} allowed — a "
          f"guard stuck in either position fails this file")
else:
    print("\n  FAIL  the case table is one-sided; a stuck guard would pass")
    failures.append("non-vacuous")

print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
