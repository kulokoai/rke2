"""WP-AC3a: levels are a held SET (Q-3), and the upload rule is Q-25.

No database: the predicate and the rules on the seeded four-level ladder.
"""

from kuloko_api import faces
from kuloko_api.levels import (Levels, default_level, ladder_up_to, needs_downgrade,
                               refusal_for)
from levels_fixture import LADDER, only, upto

A, B, C = LADDER[1], LADDER[2], LADDER[3]


def test_upto_is_todays_ladder():
    lv = upto(2)
    assert lv.codes == {"UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B"}
    assert lv.holds_rank(0) and lv.holds_rank(1) and lv.holds_rank(2)
    assert not lv.holds_rank(3)


def test_tags_b_without_a():
    # T-19's shape: a role holds Protected B but not Protected A.
    lv = only("PROTECTED_B")
    assert lv.holds_code("PROTECTED_B")
    assert not lv.holds_code("PROTECTED_A")
    assert lv.holds_code("UNCLASSIFIED")  # the lowest level is implicit
    assert lv.top["code"] == "PROTECTED_B"


def test_agent_run_is_the_intersection():
    agent, invoker = only("PROTECTED_A", "PROTECTED_B"), only("PROTECTED_B")
    assert agent.intersect(invoker).codes == {"UNCLASSIFIED", "PROTECTED_B"}


def test_brief_reader_must_hold_every_cited_level():
    reader = only("PROTECTED_B")
    assert reader.holds_all_ids([B["id"]])
    assert not reader.holds_all_ids([A["id"], B["id"]])
    assert upto(2).holds_all_ids([A["id"], B["id"]])


def test_upload_rule_q25():
    holder = upto(2)
    perms = set()
    assert default_level(holder) == "PROTECTED_B"
    assert refusal_for(holder, B, perms) is None
    assert refusal_for(holder, A, perms) == "down-classification not permitted"
    assert refusal_for(holder, A, {"classification.downgrade"}) is None
    assert refusal_for(holder, C, {"classification.downgrade"}) == "classification above clearance"
    assert needs_downgrade(holder, A) and not needs_downgrade(holder, B)


def test_a_level_not_held_is_refused_even_below_the_top():
    lv = only("PROTECTED_B")
    assert refusal_for(lv, A, {"classification.downgrade"}) == "classification above clearance"


def test_single_picker_means_this_level_and_below():
    assert [r["code"] for r in ladder_up_to(LADDER, "PROTECTED_B")] == [
        "UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B"]
    assert ladder_up_to(LADDER, "NOPE") == []


def test_face_filter_uses_held_codes():
    filt = faces.access_filter(only("PROTECTED_B"), frozenset())
    clause = filt["must"][0]
    assert clause["key"] == "classification_code"
    assert clause["match"]["any"] == ["PROTECTED_B", "UNCLASSIFIED"]


def test_levels_round_trip_through_the_cache():
    lv = only("PROTECTED_B")
    assert Levels.from_json(lv.to_json()).codes == lv.codes
