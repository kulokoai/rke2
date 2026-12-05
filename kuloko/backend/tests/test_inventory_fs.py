"""Unit tests for filesystem inventory row normalization."""

from kuloko_api.inventory_fs import file_type_for_extension, normalize_row, normalize_tags


def test_file_type_map():
    assert file_type_for_extension("pdf") == "pdf"
    assert file_type_for_extension(".DOCX") == "word"
    assert file_type_for_extension("msg") == "email"
    assert file_type_for_extension("xyz") == "other"


def test_normalize_tags():
    assert normalize_tags("  sps ; q1 , legal  ") == "sps, q1, legal"
    assert normalize_tags("") == ""


def test_normalize_row_defaults():
    row = normalize_row(
        {
            "share_root": r"D:\shares\records",
            "relative_path": "Marketing/q1.pdf",
            "file_name": "q1.pdf",
            "extension": "pdf",
            "size_bytes": 12,
            "tags": "sps, q1",
        },
        default_scanned_at="2026-01-01T00:00:00+00:00",
    )
    assert row["file_type"] == "pdf"
    assert row["folder"] == "Marketing"
    assert row["depth"] == 1
    assert row["full_path"].endswith("Marketing/q1.pdf")
    assert row["tags"] == "sps, q1"
    assert ".." not in row["relative_path"]


def test_normalize_rejects_dotdot():
    try:
        normalize_row(
            {
                "share_root": "x",
                "relative_path": "../secret.txt",
                "file_name": "secret.txt",
            },
            default_scanned_at="t",
        )
    except ValueError as e:
        assert ".." in str(e)
    else:
        raise AssertionError("expected ValueError")
