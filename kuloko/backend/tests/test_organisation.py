"""WP-AC5F-1 — the organisation profile and the starter packs (no database).

The packs are data an administrator applies through the ordinary admin
endpoints, so every reference in them must resolve: slugs exist and are not
Administrators-only (a pack role could not be granted one), label keys and
role names are defined, levels are the four codes, and a pack that switches
restricted cases off carries no case types and no custodian.
"""

from kuloko_api.profile import DEFAULT_PROFILE, INDUSTRIES, normalise
from kuloko_api.routers.organisation import _packs
from kuloko_api.seeds import PERMISSIONS

SLUGS = {s: admin_only for s, _d, admin_only in PERMISSIONS}
CODES = {"UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B", "PROTECTED_C"}


def test_default_profile_is_todays_behaviour():
    p = normalise(None)
    assert p["industry"] == "police"
    assert p["features"]["restricted_cases"] is True
    assert p["first_run"] == "skipped"
    assert normalise(DEFAULT_PROFILE) == p


def test_normalise_drops_junk_and_keeps_known():
    p = normalise({"industry": "space", "features": {"restricted_cases": False, "x": 1},
                   "first_run": "pending", "organisation_name": "  Northfield PS  ", "evil": 1})
    assert p == {"organisation_name": "Northfield PS", "industry": "police",
                 "features": {"restricted_cases": False}, "first_run": "pending"}


def test_police_and_general_packs_exist():
    packs = _packs()
    assert {"police", "general"} <= set(packs)
    for pid in packs:
        assert pid in INDUSTRIES


def test_every_pack_reference_resolves():
    for pid, pack in _packs().items():
        assert {lv["code"] for lv in pack["levels"]} == CODES, pid
        assert not any(lv["hidden"] for lv in pack["levels"] if lv["code"] == "UNCLASSIFIED"), \
            f"{pid}: the lowest level can't be hidden"
        keys = {lb["key"] for lb in pack["labels"]}
        assert all(lb["visibility"] in ("open", "need_to_know") for lb in pack["labels"])
        names = {r["name"] for r in pack["roles"]}
        hidden = {lv["code"] for lv in pack["levels"] if lv["hidden"]}
        for r in pack["roles"]:
            assert set(r["levels"]) <= CODES - hidden, (pid, r["name"], "hidden level granted")
            assert set(r["labels"]) <= keys, (pid, r["name"])
            for s in r["permissions"]:
                assert s in SLUGS, (pid, r["name"], s)
                assert not SLUGS[s], (pid, r["name"], f"{s} is Administrators-only")
        for ct in pack["case_types"]:
            assert set(ct["roles"]) <= names, (pid, ct["name"])
        if pack["custodian_role"]:
            assert pack["custodian_role"] in names
            role = next(r for r in pack["roles"] if r["name"] == pack["custodian_role"])
            assert "cases.custodian" in role["permissions"]
        if not pack["restricted_cases"]:
            assert pack["case_types"] == [] and pack["custodian_role"] is None, pid
            assert not any(s.startswith("cases.") for r in pack["roles"] for s in r["permissions"])


def test_general_pack_is_simple():
    g = _packs()["general"]
    visible = [lv for lv in g["levels"] if not lv["hidden"]]
    assert len(visible) == 1 and visible[0]["display_label"] == "Internal"
    assert g["labels"] == [] and g["restricted_cases"] is False


def test_every_industry_has_a_pack():
    """WP-AC5F-2: School, Shipping, Law and HR join Police and General."""
    assert set(_packs()) == set(INDUSTRIES)


def test_refusal_sentences_are_fixed_for_every_industry():
    """WP-AC5F-2 decision 3: the server's case sentences never depend on the
    organisation's kind — the UI shows the customer's word in their place.
    They are module constants (not built from the profile), so a missing and
    a forbidden case answer byte-identically on every appliance."""
    from kuloko_api import profile
    from kuloko_api.routers import cases

    assert cases.CASE_NOT_FOUND == "case not found"
    assert cases.NEED_CUSTODIAN == "Restricted cases need a custodian. Ask your administrator."
    assert cases.SUBJECT_REFUSAL == "A subject of a case cannot be one of its members."
    assert profile.CASES_OFF == "Restricted cases are turned off on this appliance."
