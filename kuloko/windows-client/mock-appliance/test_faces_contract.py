"""Conformance tests for faces-contract/1
(docs/Kuloko_Faces_API_Contract_PROPOSED.md).

Run against the mock while the UI is built; run against kuloko-api to prove
it conforms. Everything asserted here is contract, not mock detail: if a test
fails against the real appliance, the appliance is wrong (or the contract
changed and this file must change with it).

    .venv\\Scripts\\python -m pytest test_faces_contract.py -v
    set KPREP_BASE=https://query.rag.local
    set KPREP_FACE_INSIDE=user:pass     (face.search, full clearance)
    set KPREP_FACE_OUTSIDE=user:pass    (face.search, lower clearance, no compartments)
    set KPREP_FACE_NONE=user:pass       (no face.search)
    .venv\\Scripts\\python -m pytest test_faces_contract.py -v

Tests marked `mock_only` need faces at known places in known photos. The
mock's are drawn; no real detector finds them (contract §8).

Every no-oracle (D4) assertion is paired with a positive control: a refusal
that "passes" because nothing works proves nothing.
"""

from __future__ import annotations

import base64
import os
import struct
import zlib
from datetime import datetime, timezone

import pytest
import requests

BASE = os.environ.get("KPREP_BASE", "http://127.0.0.1:8787")
IS_MOCK = "127.0.0.1" in BASE or "localhost" in BASE

mock_only = pytest.mark.skipif(not IS_MOCK, reason="needs the mock's known faces (contract §8)")
real_only = pytest.mark.skipif(IS_MOCK, reason="the mock has no query pipeline")

ACCOUNTS = {
    "inside": ("KPREP_FACE_INSIDE", "analyst:prep"),
    "outside": ("KPREP_FACE_OUTSIDE", "constable:prep"),
    "none": ("KPREP_FACE_NONE", "clerk:prep"),
}

META = {"case_number": "TEST-0001", "purpose": "faces-contract conformance"}
NOT_FOUND = {"detail": "not found"}
CANDIDATE_KEYS = {
    "face_id", "rank", "band", "box", "landmarks", "quality", "faces_in_photo",
    "document", "description", "reference_label", "crop_url",
}
SEARCH_KEYS = {"search_id", "matched_on", "model", "candidates", "next_cursor"}


def _session(role: str) -> requests.Session:
    env, mock_default = ACCOUNTS[role]
    cred = mock_default if IS_MOCK else os.environ.get(env)
    if not cred:
        pytest.skip(f"set {env}=user:password to run against a real appliance")
    username, password = cred.split(":", 1)
    s = requests.Session()
    s.headers["X-Kuloko-CSRF"] = "1"
    r = s.post(f"{BASE}/api/auth/login", json={"username": username, "password": password})
    r.raise_for_status()
    return s


@pytest.fixture(autouse=True)
def _reset():
    if IS_MOCK:
        requests.post(f"{BASE}/api/mock/reset")
    yield


def _png(width: int, height: int, rgb=(205, 210, 218)) -> bytes:
    """A plain picture with nothing in it, for the tests any appliance can run."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def _fixture_image(name: str) -> bytes:
    r = requests.get(f"{BASE}/api/mock/faces/probe-image/{name}")
    r.raise_for_status()
    return r.content


def _probe(s: requests.Session, image: bytes, filename: str = "probe.png") -> requests.Response:
    return s.post(f"{BASE}/api/faces/probes", files={"file": (filename, image, "application/octet-stream")})


def _search(s: requests.Session, query: dict, **extra) -> requests.Response:
    return s.post(f"{BASE}/api/faces/searches", json={"query": query, **META, **extra})


def _read(s: requests.Session, search_id: str, cursor: str | None = None) -> requests.Response:
    params = {"cursor": cursor} if cursor else None
    return s.get(f"{BASE}/api/faces/searches/{search_id}", params=params)


def _truth() -> dict[str, dict]:
    """Mock ground truth: face_id -> {person, filename}."""
    rows = requests.get(f"{BASE}/api/mock/faces/fixture").json()["faces"]
    return {r["face_id"]: r for r in rows}


def _faces_of(person: str, filename: str | None = None) -> list[str]:
    return [fid for fid, r in _truth().items()
            if r["person"] == person and (filename is None or r["filename"] == filename)]


def _p1_search(s: requests.Session, **extra) -> dict:
    probe = _probe(s, _fixture_image("single_p1")).json()
    r = _search(s, {"probe_id": probe["probe_id"], "face_index": 0}, **extra)
    assert r.status_code == 201, r.text
    return r.json()


def _all_pages(s: requests.Session, first: dict) -> list[dict]:
    seen = list(first["candidates"])
    cursor = first["next_cursor"]
    while cursor:
        page = _read(s, first["search_id"], cursor).json()
        seen += page["candidates"]
        cursor = page["next_cursor"]
    return seen


def _without_id(body: dict) -> dict:
    return {k: v for k, v in body.items() if k != "search_id"}


# =============================================================================
# Any appliance: shape, auth and refusals (no fixtures needed)
# =============================================================================

def test_every_faces_endpoint_requires_a_session():
    anon = requests.Session()
    anon.headers["X-Kuloko-CSRF"] = "1"
    assert _probe(anon, _png(8, 8)).status_code == 401
    assert _search(anon, {"face_id": "fc_x"}).status_code == 401
    assert _read(anon, "srh_x").status_code == 401
    assert anon.get(f"{BASE}/api/faces/points/fc_x/crop").status_code == 401


def test_without_face_search_every_endpoint_is_403():
    inside = _session("inside")
    # Positive control: the same request succeeds for a holder.
    assert _probe(inside, _png(64, 48)).status_code == 201
    none = _session("none")
    for r in (
        _probe(none, _png(64, 48)),
        _search(none, {"face_id": "fc_x"}),
        _read(none, "srh_x"),
        none.get(f"{BASE}/api/faces/points/fc_x/crop"),
    ):
        assert r.status_code == 403
        assert r.json() == {"detail": "forbidden"}


def test_a_probe_is_sniffed_by_content_not_by_name():
    s = _session("inside")
    r = _probe(s, b"<html><body>not a picture</body></html>", filename="evidence.png")
    assert r.status_code == 422
    assert r.json() == {"detail": "not an image"}


def test_a_picture_with_no_faces_is_201_with_an_empty_list():
    s = _session("inside")
    r = _probe(s, _png(64, 48))
    assert r.status_code == 201
    body = r.json()
    assert set(body) == {"probe_id", "expires_at", "image", "faces"}
    assert body["probe_id"]
    assert body["image"] == {"width": 64, "height": 48}
    assert body["faces"] == []
    expires = datetime.fromisoformat(body["expires_at"].replace("Z", "+00:00"))
    assert expires > datetime.now(timezone.utc)


def test_unknown_probe_and_out_of_range_face_are_the_same_404():
    s = _session("inside")
    unknown = _search(s, {"probe_id": "prb_doesnotexist", "face_index": 0})
    empty_probe = _probe(s, _png(64, 48)).json()
    out_of_range = _search(s, {"probe_id": empty_probe["probe_id"], "face_index": 0})
    for r in (unknown, out_of_range):
        assert r.status_code == 404
        assert r.json() == NOT_FOUND


def test_another_users_probe_is_the_same_404():
    inside = _session("inside")
    probe = _probe(inside, _png(64, 48)).json()
    outside = _session("outside")
    r = _search(outside, {"probe_id": probe["probe_id"], "face_index": 0})
    assert r.status_code == 404
    assert r.json() == NOT_FOUND


def test_case_number_and_purpose_are_required():
    s = _session("inside")
    url = f"{BASE}/api/faces/searches"
    q = {"face_id": "fc_x"}
    # Positive control: complete, it is accepted.
    assert s.post(url, json={"query": q, **META}).status_code == 201
    assert s.post(url, json={"query": q, "purpose": "p"}).status_code == 422
    assert s.post(url, json={"query": q, "case_number": "c"}).status_code == 422
    assert s.post(url, json={"query": q, "case_number": "   ", "purpose": "p"}).status_code == 422
    assert s.post(url, json={"query": q, "case_number": "c", "purpose": ""}).status_code == 422


def test_a_search_has_exactly_one_query_form():
    s = _session("inside")
    assert _search(s, {}).status_code == 422
    assert _search(s, {"face_id": "fc_x", "description": "glasses"}).status_code == 422
    assert _search(s, {"face_index": 0}).status_code == 422  # no probe
    assert _search(s, {"probe_id": "prb_x", "face_id": "fc_x"}).status_code == 422


def test_page_size_is_bounded():
    s = _session("inside")
    assert _search(s, {"face_id": "fc_x"}, page_size=50).status_code == 201
    assert _search(s, {"face_id": "fc_x"}, page_size=0).status_code == 422
    assert _search(s, {"face_id": "fc_x"}, page_size=51).status_code == 422


def test_an_unknown_face_id_pivot_is_an_ordinary_empty_search():
    s = _session("inside")
    r = _search(s, {"face_id": "fc_00000000000000000000"})
    assert r.status_code == 201
    body = r.json()
    assert set(body) == SEARCH_KEYS
    assert body["matched_on"] == "face"
    assert body["candidates"] == []
    assert body["next_cursor"] is None


def test_unknown_search_and_unknown_face_crop_are_404_not_found():
    s = _session("inside")
    r = _read(s, "srh_doesnotexist")
    assert (r.status_code, r.json()) == (404, NOT_FOUND)
    r = s.get(f"{BASE}/api/faces/points/fc_00000000000000000000/crop")
    assert (r.status_code, r.json()) == (404, NOT_FOUND)


@real_only
def test_query_generate_false_returns_retrieval_without_an_answer():
    s = _session("inside")
    r = s.post(f"{BASE}/api/query", json={"query": "photo", "generate": False},
               headers={"Accept": "application/json"})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/json")
    body = r.json()
    assert body["answer"] is None
    assert isinstance(body["sources"], list)


# =============================================================================
# Mock fixtures: detection, ranking, bands, D4, re-checks, crops, audit
# =============================================================================

@mock_only
def test_faces_are_listed_left_to_right_with_quality():
    s = _session("inside")
    body = _probe(s, _fixture_image("crowd")).json()
    assert body["image"] == {"width": 480, "height": 320}
    faces = body["faces"]
    assert [f["index"] for f in faces] == [0, 1, 2, 3]
    xs = [f["box"]["x"] for f in faces]
    assert xs == sorted(xs)
    assert [f["quality"] for f in faces] == ["ok", "ok", "ok", "low"]  # the 22 px face
    assert all(set(f) == {"index", "box", "quality"} for f in faces)  # no embedding leaks


@mock_only
def test_a_face_search_ranks_best_first_with_contiguous_ranks_and_bands():
    s = _session("inside")
    body = _p1_search(s)
    assert set(body) == SEARCH_KEYS
    assert body["matched_on"] == "face"
    assert body["model"]["id"] and body["model"]["calibration_id"]
    cands = body["candidates"]
    assert cands, "positive control: p1 is in several visible photos"
    assert all(set(c) == CANDIDATE_KEYS | {"score"} for c in cands)
    assert [c["rank"] for c in cands] == list(range(1, len(cands) + 1))
    scores = [c["score"] for c in cands]
    assert scores == sorted(scores, reverse=True)
    order = {"strong": 0, "possible": 1, "weak": 2}
    bands = [order[c["band"]] for c in cands]
    assert bands == sorted(bands)
    truth = _truth()
    assert truth[cands[0]["face_id"]]["person"] == "p1"
    for c in cands:
        b, img = c["box"], c["document"]["image"]
        assert 0 <= b["x"] and b["x"] + b["w"] <= img["width"]
        assert 0 <= b["y"] and b["y"] + b["h"] <= img["height"]
        assert len(c["landmarks"]) == 5
        assert c["crop_url"] == f"/api/faces/points/{c['face_id']}/crop"
        assert c["description"]["ai_written"] is True
        assert set(c["document"]["classification"]) == {"code", "rank", "display_label"}


@mock_only
def test_d4_each_user_sees_only_photos_their_clearance_and_compartments_allow():
    inside = {c["document"]["filename"]: c for c in _all_pages(_session("inside"), _p1_search(_session("inside")))}
    outside_session = _session("outside")
    outside_cands = _all_pages(outside_session, _p1_search(outside_session))
    outside = {c["document"]["filename"] for c in outside_cands}

    # Positive control: the inside user sees the compartmented, higher photo.
    assert "northfield_surveillance_07.png" in inside
    assert inside["northfield_surveillance_07.png"]["document"]["compartment"] == {
        "key": "op-northfield", "label": "Operation Northfield"}
    # The outside user does not, and gets no hint of it.
    assert "northfield_surveillance_07.png" not in outside
    assert outside <= {"cctv_0412.png", "booking_ref_a.png", "parking_far.png"}
    assert outside, "positive control: the outside user sees p1 somewhere"
    assert all("compartment" not in c["document"] for c in outside_cands)
    assert [c["rank"] for c in outside_cands] == list(range(1, len(outside_cands) + 1))
    # A compartment nobody here covers never surfaces for anyone.
    assert "selkirk_photo_02.png" not in inside and "selkirk_photo_02.png" not in outside


@mock_only
def test_d4_pivot_on_an_invisible_face_equals_pivot_on_a_nonexistent_one():
    hidden = _faces_of("p1", "northfield_surveillance_07.png")[0]
    # Positive control: the inside user's pivot on that face finds p1 elsewhere.
    inside = _search(_session("inside"), {"face_id": hidden}).json()
    assert inside["candidates"]
    outside = _session("outside")
    invisible = _search(outside, {"face_id": hidden})
    nonexistent = _search(outside, {"face_id": "fc_00000000000000000000"})
    assert invisible.status_code == nonexistent.status_code == 201
    assert _without_id(invisible.json()) == _without_id(nonexistent.json())


@mock_only
def test_a_pivot_never_returns_the_face_it_started_from():
    s = _session("inside")
    start = _faces_of("p1", "cctv_0412.png")[0]
    cands = _all_pages(s, _search(s, {"face_id": start}).json())
    ids = [c["face_id"] for c in cands]
    assert start not in ids
    assert set(_faces_of("p1", "booking_ref_a.png")) <= set(ids)


@mock_only
def test_d4_crop_of_an_invisible_face_equals_crop_of_a_nonexistent_one():
    hidden = _faces_of("p1", "northfield_surveillance_07.png")[0]
    assert _session("inside").get(f"{BASE}/api/faces/points/{hidden}/crop").status_code == 200
    outside = _session("outside")
    invisible = outside.get(f"{BASE}/api/faces/points/{hidden}/crop")
    nonexistent = outside.get(f"{BASE}/api/faces/points/fc_00000000000000000000/crop")
    assert (invisible.status_code, invisible.json()) == (nonexistent.status_code, nonexistent.json()) == (404, NOT_FOUND)


def _png_chunks(data: bytes) -> list[bytes]:
    kinds, i = [], 8
    while i < len(data):
        length = struct.unpack(">I", data[i:i + 4])[0]
        kinds.append(data[i + 4:i + 8])
        i += 12 + length
    return kinds


@mock_only
def test_a_crop_is_reencoded_without_metadata_and_never_cached():
    s = _session("inside")
    face = _faces_of("p1", "cctv_0412.png")[0]
    r = s.get(f"{BASE}/api/faces/points/{face}/crop", params={"size": 128, "aligned": 1})
    assert r.status_code == 200
    assert r.headers["content-type"] in ("image/png", "image/jpeg")
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["x-content-type-options"] == "nosniff"
    if r.headers["content-type"] == "image/png":
        assert set(_png_chunks(r.content)) <= {b"IHDR", b"PLTE", b"IDAT", b"IEND"}
        assert struct.unpack(">II", r.content[16:24]) == (128, 128)
    else:
        assert b"Exif" not in r.content[:4096]
    assert s.get(f"{BASE}/api/faces/points/{face}/crop", params={"size": 100}).status_code == 422


@mock_only
def test_visibility_is_rechecked_on_every_read():
    s = _session("inside")
    first = _p1_search(s, page_size=50)
    names = [c["document"]["filename"] for c in first["candidates"]]
    assert "northfield_surveillance_07.png" in names  # positive control
    requests.post(f"{BASE}/api/mock/faces/reclassify",
                  json={"filename": "northfield_surveillance_07.png", "compartment": "op-selkirk"}).raise_for_status()
    again = _read(s, first["search_id"]).json()
    after = [c["document"]["filename"] for c in again["candidates"]]
    assert "northfield_surveillance_07.png" not in after
    assert len(after) == len(names) - names.count("northfield_surveillance_07.png")
    assert [c["rank"] for c in again["candidates"]] == list(range(1, len(after) + 1))


@mock_only
def test_paging_follows_the_cursor_and_stays_contiguous_through_a_reclassification():
    s = _session("inside")
    whole = _p1_search(s, page_size=50)["candidates"]
    assert len(whole) >= 4  # positive control: enough to page
    first = _p1_search(s, page_size=2)
    assert len(first["candidates"]) == 2 and first["next_cursor"]
    assert first["next_cursor"] not in {str(n) for n in range(100)}  # not a bare offset
    # Hide a photo that sorts AFTER the first page, between reads.
    later = {c["document"]["filename"] for c in whole[2:]} - {c["document"]["filename"] for c in whole[:2]}
    hidden = sorted(later)[0]
    requests.post(f"{BASE}/api/mock/faces/reclassify", json={"filename": hidden, "rank": 60}).raise_for_status()
    rest = _all_pages(s, first)
    ids = [c["face_id"] for c in rest]
    assert len(ids) == len(set(ids))
    assert [c["rank"] for c in rest] == list(range(1, len(rest) + 1))
    assert hidden not in {c["document"]["filename"] for c in rest}
    expected = [c["face_id"] for c in whole if c["document"]["filename"] != hidden]
    assert ids == expected


@mock_only
def test_another_users_search_is_404():
    inside = _session("inside")
    search = _p1_search(inside)
    assert _read(inside, search["search_id"]).status_code == 200  # positive control
    r = _read(_session("outside"), search["search_id"])
    assert (r.status_code, r.json()) == (404, NOT_FOUND)


@mock_only
def test_an_expired_probe_is_the_same_404():
    s = _session("inside")
    probe = _probe(s, _fixture_image("single_p1")).json()
    assert _search(s, {"probe_id": probe["probe_id"], "face_index": 0}).status_code == 201
    requests.post(f"{BASE}/api/mock/faces/expire-probes").raise_for_status()
    r = _search(s, {"probe_id": probe["probe_id"], "face_index": 0})
    assert (r.status_code, r.json()) == (404, NOT_FOUND)


@mock_only
def test_a_manual_box_searches_the_face_inside_it_or_says_there_is_none():
    s = _session("inside")
    probe = _probe(s, _fixture_image("crowd")).json()
    p6 = probe["faces"][2]["box"]  # third from the left
    r = _search(s, {"probe_id": probe["probe_id"], "box": p6})
    assert r.status_code == 201 and r.json()["candidates"]
    empty = {"x": 5, "y": 5, "w": 20, "h": 20}
    r = _search(s, {"probe_id": probe["probe_id"], "box": empty})
    assert (r.status_code, r.json()) == (422, {"detail": "no face in box"})


@mock_only
def test_a_description_search_is_labelled_and_carries_no_face_similarity():
    s = _session("inside")
    r = _search(s, {"description": "rose tattoo on the neck"})
    assert r.status_code == 201
    body = r.json()
    assert body["matched_on"] == "description"
    cands = body["candidates"]
    assert cands
    assert all(c["band"] is None and "score" not in c for c in cands)
    assert all(c["description"]["ai_written"] is True for c in cands)
    assert {_truth()[c["face_id"]]["person"] for c in cands} == {"p1"}
    outside = _search(_session("outside"), {"description": "rose tattoo on the neck"}).json()
    assert "northfield_surveillance_07.png" not in {c["document"]["filename"] for c in outside["candidates"]}


@mock_only
def test_uncalibrated_bands_are_null_and_scores_still_present():
    requests.post(f"{BASE}/api/mock/faces/calibration", json={"calibrated": False}).raise_for_status()
    body = _p1_search(_session("inside"))
    assert body["model"]["calibration_id"] is None
    assert body["candidates"]
    assert all(c["band"] is None and isinstance(c["score"], float) for c in body["candidates"])


@mock_only
def test_a_reference_label_has_provenance_and_is_never_verified():
    cands = _all_pages(_session("inside"), _p1_search(_session("inside")))
    labelled = [c for c in cands if c["document"]["filename"] == "booking_ref_a.png"]
    assert labelled, "positive control: the booking photo matches p1"
    assert labelled[0]["reference_label"] == {
        "text": "Example Person A", "provenance": "operator", "verified": False}
    assert all(c["reference_label"] is None for c in cands if c["document"]["filename"] != "booking_ref_a.png")


@mock_only
def test_every_probe_search_read_and_view_is_audited():
    s = _session("inside")
    search = _p1_search(s)
    _read(s, search["search_id"])
    s.get(f"{BASE}/api/faces/points/{search['candidates'][0]['face_id']}/crop")
    rows = requests.get(f"{BASE}/api/mock/faces/audit").json()["rows"]
    actions = [r["action"] for r in rows]
    assert actions == ["face.probe", "face.search", "face.search.read", "face.view"]
    searched = rows[1]["detail"]
    assert searched["case_number"] == META["case_number"]
    assert searched["purpose"] == META["purpose"]
    assert searched["search_id"] == search["search_id"]
    assert all(r["user"] == "analyst" for r in rows)


@mock_only
def test_the_cursor_names_only_a_face_the_caller_was_shown():
    s = _session("outside")
    first = _p1_search(s, page_size=1)
    assert first["next_cursor"]
    raw = base64.urlsafe_b64decode(first["next_cursor"] + "=" * (-len(first["next_cursor"]) % 4)).decode()
    shown = {c["face_id"] for c in first["candidates"]}
    assert any(fid in raw for fid in shown)
