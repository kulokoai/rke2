"""WP-AC4a: a document may carry many labels; it is visible only to someone
holding EVERY label (own and parent's). No database: the one predicate."""

from kuloko_api.compartments import covered

HR, PAY = "hr-id", "payroll-id"


def test_unlabelled_is_visible():
    assert covered("plain.pdf", {}, frozenset())


def test_two_labels_need_both():
    tags = {"dispute.pdf": frozenset({HR, PAY})}
    assert covered("dispute.pdf", tags, frozenset({HR, PAY}))
    assert not covered("dispute.pdf", tags, frozenset({HR}))
    assert not covered("dispute.pdf", tags, frozenset({PAY}))


def test_adding_a_label_only_narrows():
    viewer = frozenset({HR})
    assert covered("a.pdf", {"a.pdf": frozenset({HR})}, viewer)
    assert not covered("a.pdf", {"a.pdf": frozenset({HR, PAY})}, viewer)


def test_split_pages_need_the_parents_labels_too():
    parent = "big__a1b2c3d4e5f6.pdf"
    page = "big__a1b2c3d4e5f6-page-3.pdf"
    tags = {parent: frozenset({HR, PAY})}
    assert not covered(page, tags, frozenset({HR}))
    assert covered(page, tags, frozenset({HR, PAY}))
