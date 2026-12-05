"""WP-AC2: the identity rules, without a database.

docs/WP-AC2_DocumentIdentity_Kickoff.md §3 α (identity format), γ (answer
text names documents by display name, only for the response's own sources),
§6 line 10 (split pages map back to the identity), line 14 (O-1).
"""

import json

from kuloko_api.document_identity import (IDENTITY_RE, _page_display, display_basename,
                                          mint, rewrite_answer_text)
from kuloko_api.governance import parent_of
from kuloko_api.routers.gateway import _apply_display_names, _rewrite_sse_frame


def test_mint_has_the_locked_shape():
    ident = mint("zz-ac2-a.txt")
    m = IDENTITY_RE.match(ident)
    assert m, ident
    assert m.group("stem") == "zz-ac2-a"
    assert m.group("ext") == ".txt"
    assert len(m.group("hex")) == 12


def test_mint_is_random_not_derived():
    assert len({mint("report.pdf") for _ in range(200)}) == 200


def test_display_name_is_the_basename_only():
    # Q-24: no folder path from either separator; O-1: no traversal.
    assert display_basename("../../etc/passwd.txt") == "passwd.txt"
    assert display_basename("C:\\Users\\x\\report.pdf") == "report.pdf"
    assert display_basename("") == "upload.bin"
    assert display_basename(None) == "upload.bin"


def test_traversal_name_mints_inside_landing():
    ident = mint("../../../tmp/evil.txt")
    assert "/" not in ident and "\\" not in ident and ".." not in ident.split("__")[0]
    assert ident.startswith("evil__")


def test_long_stem_is_cut_to_255_bytes_at_a_character_boundary():
    name = ("é" * 300) + ".pdf"           # 2 bytes per character
    ident = mint(name)
    assert len(ident.encode("utf-8")) <= 255
    ident.encode("utf-8").decode("utf-8")  # still valid UTF-8
    assert ident.endswith(".pdf")
    assert IDENTITY_RE.match(ident)


def test_hidden_file_stem_is_not_a_dotfile():
    assert not mint(".hidden.txt").startswith(".")


def test_split_pages_map_back_to_the_identity():
    ident = "x__a1b2c3d4e5f6.pdf"
    page = "x__a1b2c3d4e5f6-page-3.pdf"
    assert parent_of(page) == ident
    assert _page_display(page, "Report Q3.pdf") == "Report Q3-page-3.pdf"


def test_answer_rewrite_names_only_given_sources():
    names = {"report__a1b2c3d4e5f6.pdf": "report.pdf"}
    answer = ("Per report__a1b2c3d4e5f6.pdf, the van left. "
              "Sources: report__a1b2c3d4e5f6.pdf, other__ffffffffffff.pdf")
    out = rewrite_answer_text(answer, names)
    assert out == ("Per report.pdf, the van left. "
                   "Sources: report.pdf, other__ffffffffffff.pdf")


def test_answer_rewrite_does_pages_before_their_parent():
    names = {"x__a1b2c3d4e5f6.pdf": "x.pdf",
             "x__a1b2c3d4e5f6-page-2.pdf": "x-page-2.pdf"}
    assert rewrite_answer_text("see x__a1b2c3d4e5f6-page-2.pdf", names) == "see x-page-2.pdf"


def test_json_answer_and_sources_gain_display_names():
    data = {"answer": "From a__0123456789ab.txt.",
            "sources": [{"source": "a__0123456789ab.txt"}, {"source": "legacy.txt"}]}
    _apply_display_names(data, {"a__0123456789ab.txt": "a.txt", "legacy.txt": "legacy.txt"})
    assert data["answer"] == "From a.txt."
    assert data["sources"][0]["display_name"] == "a.txt"
    assert data["sources"][1]["display_name"] == "legacy.txt"


def test_sse_only_the_answer_frame_changes():
    names = {"a__0123456789ab.txt": "a.txt"}
    stage = b'data: {"type":"stage","name":"generating"}'
    assert _rewrite_sse_frame(stage, names) == stage
    answer = ('data: ' + json.dumps({"type": "answer", "answer": "a__0123456789ab.txt says",
                                     "sources": [{"source": "a__0123456789ab.txt"}]})).encode()
    out = json.loads(_rewrite_sse_frame(answer, names).decode()[len("data: "):])
    assert out["answer"] == "a.txt says"
    assert out["sources"][0]["display_name"] == "a.txt"
    junk = b": heartbeat"
    assert _rewrite_sse_frame(junk, names) == junk
