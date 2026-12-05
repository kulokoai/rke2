"""Argument and name rules for the document purge command. No database."""

import pytest

from kuloko_api.purge_documents import (CONFIRM_ALL, group_by_parent, parse_args,
                                        validate_name)


def test_name_must_be_a_file_name():
    assert validate_name(" report__abc.pdf ") == "report__abc.pdf"
    with pytest.raises(ValueError):
        validate_name("../etc/passwd")
    with pytest.raises(ValueError):
        validate_name(".hidden")
    with pytest.raises(ValueError):
        validate_name("")


def test_pages_group_under_their_parent():
    groups = group_by_parent({"statement-page-2.pdf", "statement.pdf", "other.txt"})
    assert groups["statement.pdf"] == ["statement-page-2.pdf", "statement.pdf"]
    assert groups["other.txt"] == ["other.txt"]


def test_all_requires_the_confirm_phrase():
    with pytest.raises(SystemExit):
        parse_args(["--all", "--apply"])
    args = parse_args(["--all", "--confirm", CONFIRM_ALL])
    assert args.all and not args.apply


def test_a_named_run_can_stay_a_plan():
    args = parse_args(["--name", "report__abc.pdf"])
    assert args.name == ["report__abc.pdf"]
    assert args.apply is False
