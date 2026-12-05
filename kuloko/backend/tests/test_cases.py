"""WP-AC5a — the pure rules of restricted cases (kuloko_api.case_rules).

No database: handle format and spread, the subject guard, the label-gap
warning (Q-17) and the custodian's audit mask (Q-15).
"""

from kuloko_api.case_rules import (HANDLE_ALPHABET, HANDLE_RE, is_handle, label_gap,
                                   mask_scoped_row, new_handle, subject_conflicts)


# ── handles ──────────────────────────────────────────────────────────────

def test_handle_format():
    for _ in range(200):
        h = new_handle()
        assert HANDLE_RE.match(h), h
        assert h.startswith("RC-") and len(h) == 8
        assert is_handle(h)


def test_handle_alphabet_has_no_lookalikes():
    for ch in "0O1IL":
        assert ch not in HANDLE_ALPHABET


def test_handles_are_random_not_sequential():
    hs = [new_handle() for _ in range(2000)]
    # 31^5 ≈ 28.6M: 2000 draws should essentially never collide.
    assert len(set(hs)) >= 1998
    # Not sorted / not monotonic: consecutive handles are unrelated.
    assert hs != sorted(hs)


def test_is_handle_rejects_malformed():
    for bad in (None, "", "rc-7F3KQ", "RC-", "RC-0O1IL", "RC-7F3", "RC-7F3KQ99",
                "RC-7F3K/..", "mine", "RC-7f3kq"):
        assert not is_handle(bad), bad
    assert is_handle("RC-7F3K")   # 4..6 accepted (AC0's example)


# ── subject guard (Q-18) ─────────────────────────────────────────────────

def test_subject_conflicts():
    assert subject_conflicts(["a", "b"], ["c"]) == set()
    assert subject_conflicts(["a", "b"], ["b", "c"]) == {"b"}


# ── label gap (Q-17, AC0 §5 g) ───────────────────────────────────────────

PB = {"code": "PROTECTED_B", "label": "Protected B"}
HR = {"id": "hr-id", "label": "HR"}
FIN = {"id": "fin-id", "label": "Finance"}


def _m(name, levels, labels):
    return {"name": name, "levels": set(levels), "labels": set(labels)}


def test_gap_names_members_and_what_they_lack():
    members = [
        _m("Hana", {"UNCLASSIFIED", "PROTECTED_B"}, {"hr-id", "fin-id"}),
        _m("Ines", {"UNCLASSIFIED"}, {"hr-id"}),          # lacks the level
        _m("Jo", {"UNCLASSIFIED", "PROTECTED_B"}, set()),  # lacks HR
    ]
    gap = label_gap(members, PB, [HR])
    assert gap == [{"user": "Ines", "lacks": ["Protected B"]},
                   {"user": "Jo", "lacks": ["HR"]}]


def test_gap_level_first_then_labels_in_order():
    gap = label_gap([_m("X", {"UNCLASSIFIED"}, set())], PB, [HR, FIN])
    assert gap == [{"user": "X", "lacks": ["Protected B", "HR", "Finance"]}]


def test_gap_empty_when_everyone_sees_it():
    members = [_m("A", {"PROTECTED_B"}, {"hr-id"})]
    assert label_gap(members, PB, [HR]) == []
    assert label_gap([], PB, [HR]) == []


# ── custodian audit mask (Q-15) ──────────────────────────────────────────

def test_mask_replaces_document_names_with_handle():
    row = {
        "id": 1, "action": "ingest.upload", "target_type": "document",
        "target_id": "smith_interview__a1b2c3d4e5f6.docx",
        "target_display_name": "Smith_interview.docx",
        "detail": {"filename": "smith_interview__a1b2c3d4e5f6.docx",
                   "display_name": "Smith_interview.docx",
                   "sha256": "ab" * 32, "replace": True,
                   "note": "uploaded smith_interview__a1b2c3d4e5f6.docx today",
                   "case_handle": "RC-7F3KQ"},
    }
    out = mask_scoped_row(row, "RC-7F3KQ")
    assert out["target_id"] == "RC-7F3KQ"
    assert out["target_display_name"] == "RC-7F3KQ"
    d = out["detail"]
    assert d["filename"] == "RC-7F3KQ" and d["display_name"] == "RC-7F3KQ"
    assert d["replace"] is True              # booleans are not names
    assert d["sha256"] == "ab" * 32          # non-name facts survive
    assert "smith_interview" not in d["note"]
    blob = repr(out)
    assert "Smith_interview" not in blob and "smith_interview" not in blob
    # The input row is not mutated.
    assert row["target_id"].startswith("smith_interview")


def test_mask_leaves_case_target_ids_and_nested_names():
    row = {"target_type": "case", "target_id": "0b3c-case-uuid",
           "detail": {"handle": "RC-ABCDE", "document": "x__0123456789ab.pdf",
                      "source_document_name": "orig__0123456789ab.pdf",
                      "nested": [{"filename": "y.pdf"}]}}
    out = mask_scoped_row(row, "RC-ABCDE")
    assert out["target_id"] == "0b3c-case-uuid"
    assert out["detail"]["document"] == "RC-ABCDE"
    assert out["detail"]["source_document_name"] == "RC-ABCDE"
    assert out["detail"]["nested"][0]["filename"] == "RC-ABCDE"


def test_mask_string_detail():
    row = {"target_type": "document", "target_id": "doc__0123456789ab.pdf",
           "detail": '{"filename": "doc__0123456789ab.pdf"}'}
    out = mask_scoped_row(row, "RC-ABCDE")
    assert "doc__0123456789ab" not in out["detail"]
