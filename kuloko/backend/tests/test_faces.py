"""Pure checks for the face-search filter and image sniffing. No stack."""

import sys
from levels_fixture import upto  # WP-AC3a: a held set, not a rank
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api.faces import (  # noqa: E402
    access_filter,
    attribute_description,
    extract_faces,
    image_file,
    l2_normalize,
    _multipart_body,
    image_matches,
    sniff_face_image,
    text_matches,
    tombstone_from_text,
    tombstone_text,
    vision_caption,
)


def test_access_filter_hides_uncovered_compartments():
    filt = access_filter(upto(1), frozenset())
    assert filt["must"] == [
        {"key": "classification_code", "match": {"any": sorted(upto(1).codes)}}
    ]
    assert filt["min_should"]["min_count"] == 1
    assert filt["min_should"]["conditions"] == [
        {"is_empty": {"key": "compartment_id"}}
    ]

    covered = access_filter(upto(2), frozenset(["comp-b", "comp-a"]))
    assert covered["min_should"]["conditions"][1]["match"]["any"] == ["comp-a", "comp-b"]


def test_sniff_and_normalize():
    assert sniff_face_image(b"\xff\xd8\xff\x00") == "image/jpeg"
    assert sniff_face_image(b"\x89PNG\r\n\x1a\nrest") == "image/png"
    assert sniff_face_image(b"not an image") is None
    unit = l2_normalize([3.0, 4.0])
    assert abs(unit[0] - 0.6) < 1e-9
    assert abs(unit[1] - 0.8) < 1e-9


def test_extract_faces_reads_calculator_plugin():
    body = {"result": [{"plugins": {"calculator": [0.1, 0.2]}, "gender": {"value": "male"}}]}
    faces = extract_faces(body)
    assert faces[0]["embedding"] == [0.1, 0.2]
    assert attribute_description(faces[0]) == "male"


def _point(image_id: str, score: float, description: str, name: str = "") -> dict:
    payload = {"image_id": image_id, "description": description}
    if name:
        payload["name"] = name
    return {"id": image_id, "score": score, "payload": payload}


def test_vision_caption_rejects_question_marks():
    marks = "?" * 31
    assert vision_caption(marks) is None
    assert vision_caption(f"  {marks}\n") is None
    assert vision_caption("") is None
    assert vision_caption("   ") is None
    assert vision_caption("a man with short dark hair") == "a man with short dark hair"


def test_tombstone_keeps_the_printed_fields_only():
    text = """
    some face pixels read as noise
    NAME: GEORGE OCONNELL
    DOB: 1977-11-17
    BOOKING: BK-801160
    CASE: 70-56966
    HEIGHT: 189 CM
    WEIGHT: 104 KG
    EYES: BROWN
    SYNTHETIC TEST RECORD - FOR OCR & RECOGNITION TESTING
    """
    fields = tombstone_from_text(text)
    assert fields["NAME"] == "GEORGE OCONNELL"
    assert fields["DOB"] == "1977-11-17"
    assert fields["BOOKING"] == "BK-801160"
    assert fields["CASE"] == "70-56966"
    assert fields["HEIGHT"] == "189 CM"
    assert fields["WEIGHT"] == "104 KG"
    assert fields["EYES"] == "BROWN"
    assert "SYNTHETIC" not in tombstone_text(fields)
    assert tombstone_text(fields).startswith("NAME: GEORGE OCONNELL")
    assert tombstone_from_text("Aaron_Eckhart_0001.jpg") == {}
    packed = tombstone_from_text(
        "NAME: GEORGE OCONNELL DOB: 1977-11-17 BOOKING: BK-801160"
    )
    assert packed["NAME"] == "GEORGE OCONNELL"
    assert packed["DOB"] == "1977-11-17"
    assert packed["BOOKING"] == "BK-801160"
    table = tombstone_from_text("| NAME | ADA LOVELACE |\n| EYES | BLUE |")
    assert table == {"NAME": "ADA LOVELACE", "EYES": "BLUE"}


def test_face_record_multipart_carries_the_photo_and_the_fields():
    body, mime = _multipart_body(
        [("do_ocr", "true"), ("to_formats", "md")],
        "face.jpg",
        b"\xff\xd8\xffphoto",
        "image/jpeg",
    )
    assert mime.startswith("multipart/form-data; boundary=")
    assert b'name="do_ocr"' in body
    assert b'name="to_formats"' in body
    assert b'filename="face.jpg"' in body
    assert b"\xff\xd8\xffphoto" in body


def test_image_matches_drop_a_different_person():
    same = "11111111-1111-1111-1111-111111111111"
    other = "22222222-2222-2222-2222-222222222222"
    stranger = "33333333-3333-3333-3333-333333333333"
    kept = image_matches(
        [_point(same, 0.81, "same"), _point(other, 0.64, "other"), _point(stranger, 0.42, "stranger")],
        0.60,
        0.10,
    )
    assert [match["id"] for match in kept] == [same]


def test_image_matches_keep_a_second_photo_close_to_the_best():
    first = "11111111-1111-1111-1111-111111111111"
    second = "22222222-2222-2222-2222-222222222222"
    other = "33333333-3333-3333-3333-333333333333"
    kept = image_matches(
        [_point(first, 0.84, "first"), _point(second, 0.76, "second"), _point(other, 0.70, "other")],
        0.60,
        0.10,
    )
    assert [match["id"] for match in kept] == [first, second]


def test_text_matches_keep_the_close_description_only():
    woman = "11111111-1111-1111-1111-111111111111"
    man = "22222222-2222-2222-2222-222222222222"
    kept = text_matches(
        [
            _point(woman, 0.74, "a blond woman with blue eyes"),
            _point(man, 0.51, "a man with brown hair"),
        ],
        0.55,
        0.10,
    )
    assert [match["id"] for match in kept] == [woman]


def test_text_matches_drop_question_marks_and_keep_the_persons_other_photos():
    broken = "11111111-1111-1111-1111-111111111111"
    first = "22222222-2222-2222-2222-222222222222"
    second = "33333333-3333-3333-3333-333333333333"
    other = "44444444-4444-4444-4444-444444444444"
    kept = text_matches(
        [
            _point(broken, 0.93, "???????????????????????????????", "Zinedine Zidane"),
            _point(first, 0.74, "a man with short dark hair", "Zinedine Zidane"),
            _point(second, 0.71, "a man with short brown hair", "Zinedine Zidane"),
            _point(other, 0.63, "???????????????????????????????", "Roberto Carlos"),
        ],
        0.55,
        0.10,
    )
    assert [match["id"] for match in kept] == [first, second]


def test_text_matches_keep_other_photos_of_a_matching_person():
    high = "11111111-1111-1111-1111-111111111111"
    low = "22222222-2222-2222-2222-222222222222"
    other = "33333333-3333-3333-3333-333333333333"
    kept = text_matches(
        [
            _point(high, 0.90, "a man with short dark hair", "Zinedine Zidane"),
            _point(low, 0.72, "a man smiling", "Zinedine Zidane"),
            _point(other, 0.70, "a woman with blonde hair", "Someone Else"),
        ],
        0.55,
        0.10,
    )
    assert [match["id"] for match in kept] == [high, low]


def test_text_matches_keep_two_close_scores():
    first = "11111111-1111-1111-1111-111111111111"
    second = "22222222-2222-2222-2222-222222222222"
    kept = text_matches(
        [_point(first, 0.74, "blond"), _point(second, 0.68, "blonde woman")],
        0.55,
        0.10,
    )
    assert [match["id"] for match in kept] == [first, second]


def test_image_file_refuses_traversal(tmp_path: Path):
    root = tmp_path / "faces"
    root.mkdir()
    ok = "11111111-1111-1111-1111-111111111111.jpg"
    assert image_file(root, ok) == (root / ok).resolve()
    assert image_file(root, "../secret.jpg") is None
    assert image_file(root, "not-a-uuid.jpg") is None


def test_face_queue_survives_a_restart(tmp_path: Path):
    from kuloko_api.face_queue import claim, enqueue, queue_status, recover, requeue

    classification = {"code": "unclassified", "rank": 0, "display_label": "Unclassified"}
    enqueue(
        b"\xff\xd8\xffphoto",
        filename="Claudia_Schiffer_0001.jpg",
        content_type="image/jpeg",
        classification=classification,
        compartment_id=None,
        actor_user_id="user-1",
        ip="127.0.0.1",
        user_agent="test",
        root=tmp_path,
    )
    assert queue_status(tmp_path)["pending"] == 1
    job = claim(tmp_path)
    assert job is not None
    assert job["filename"] == "Claudia_Schiffer_0001.jpg"
    assert queue_status(tmp_path)["pending"] == 0
    assert queue_status(tmp_path)["processing"] == "Claudia_Schiffer_0001.jpg"
    assert recover(tmp_path) == 1
    again = claim(tmp_path)
    assert again is not None
    requeue(again, 2, tmp_path)
    restored = claim(tmp_path)
    assert restored is not None
    assert restored["attempts"] == 2
    assert restored["classification"]["code"] == "unclassified"
