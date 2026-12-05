"""WPA-2 exit test — the freshness function's full colour/sentence matrix.

Run inside kuloko-api (no DB, no network — the function is pure):

    docker exec -i kuloko-api python - < tests/wpa2_freshness_matrix.py

Asserts every colour transition of the locked D2 rules AND the exact
one-sentence explanations (the sentence is the score's audit trail — a
wording drift is a real regression, not cosmetics). Exits nonzero on any
mismatch.
"""

from datetime import date

from kuloko_api.governance import freshness

TODAY = date(2026, 7, 17)


def row(**kw):
    base = {"review_date": None, "review_interval_days": None,
            "expiry_date": None}
    base.update(kw)
    return base


CASES = [
    # ── no basis: honestly Amber, precise wording ────────────────────────────
    (None, "amber", "Amber: unreviewed (no governance metadata)"),
    (row(), "amber", "Amber: unreviewed (no review schedule or expiry set)"),
    (row(review_date=date(2026, 7, 1)), "amber",
     "Amber: reviewed 2026-07-01 but no review interval set"),
    (row(review_interval_days=90), "amber",
     "Amber: unreviewed (review interval 90d set, never reviewed)"),

    # ── review basis alone ───────────────────────────────────────────────────
    (row(review_date=date(2026, 7, 1), review_interval_days=90), "green",
     "Green: reviewed 2026-07-01, next review due 2026-09-29"),
    # due 2026-07-16 (interval 15): 1 day overdue -> Amber
    (row(review_date=date(2026, 7, 1), review_interval_days=15), "amber",
     "Amber: review overdue since 2026-07-16 (interval 15d, last reviewed 2026-07-01)"),
    # boundary: due exactly today is NOT overdue
    (row(review_date=date(2026, 7, 1), review_interval_days=16), "green",
     "Green: reviewed 2026-07-01, next review due 2026-07-17"),
    # long-overdue: due 2026-03-01 (interval 90 from 2025-12-01), 2x passed
    (row(review_date=date(2025, 12, 1), review_interval_days=90), "red",
     "Red: review overdue since 2026-03-01 (interval 90d, last reviewed 2025-12-01)"),
    # boundary: exactly 2x interval is still Amber, one day past is Red
    (row(review_date=date(2026, 5, 18), review_interval_days=30), "amber",
     "Amber: review overdue since 2026-06-17 (interval 30d, last reviewed 2026-05-18)"),
    (row(review_date=date(2026, 5, 17), review_interval_days=30), "red",
     "Red: review overdue since 2026-06-16 (interval 30d, last reviewed 2026-05-17)"),

    # ── expiry basis alone ───────────────────────────────────────────────────
    (row(expiry_date=date(2026, 6, 1)), "red", "Red: expired 2026-06-01"),
    # boundary: expiring today is not yet expired -> Amber warning window
    (row(expiry_date=date(2026, 7, 17)), "amber", "Amber: expires 2026-07-17"),
    (row(expiry_date=date(2026, 8, 16)), "amber", "Amber: expires 2026-08-16"),
    # boundary: 31 days out is beyond the 30-day window
    (row(expiry_date=date(2026, 8, 17)), "green", "Green: valid until 2026-08-17"),

    # ── both bases: worst colour wins, its sentence is the reason ────────────
    (row(review_date=date(2026, 7, 1), review_interval_days=90,
         expiry_date=date(2026, 6, 1)), "red", "Red: expired 2026-06-01"),
    (row(review_date=date(2025, 12, 1), review_interval_days=90,
         expiry_date=date(2030, 1, 1)), "red",
     "Red: review overdue since 2026-03-01 (interval 90d, last reviewed 2025-12-01)"),
    (row(review_date=date(2026, 7, 1), review_interval_days=90,
         expiry_date=date(2026, 8, 1)), "amber", "Amber: expires 2026-08-01"),
    (row(review_date=date(2026, 7, 1), review_interval_days=90,
         expiry_date=date(2030, 1, 1)), "green",
     "Green: reviewed 2026-07-01, next review due 2026-09-29"),

    # ── the live hand-check fixture shape (wcglp_E.pdf after WPA-1) ─────────
    (row(review_interval_days=90, owner_user_id="alba"), "amber",
     "Amber: unreviewed (review interval 90d set, never reviewed)"),
]

failures = 0
for i, (r, want_colour, want_reason) in enumerate(CASES):
    got = freshness(r, TODAY)
    ok = got["colour"] == want_colour and got["reason"] == want_reason
    if not ok:
        failures += 1
        print(f"FAIL case {i}: {r}")
        print(f"  want: {want_colour} | {want_reason}")
        print(f"  got:  {got['colour']} | {got['reason']}")

print(f"freshness matrix: {len(CASES) - failures}/{len(CASES)} cases pass")
raise SystemExit(1 if failures else 0)
