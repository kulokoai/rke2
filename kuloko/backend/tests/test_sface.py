import asyncio
import hashlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api import faces, reindex_faces
from kuloko_api.config import Settings
from levels_fixture import upto  # WP-AC3a: a held set, not a rank

IMAGE_ID = "11111111-1111-1111-1111-111111111111"
COMPARTMENT = "22222222-2222-2222-2222-222222222222"


def settings(**overrides):
    return Settings(
        pg_app_password="test-only", redis_password="test-only", _env_file=None,
        **overrides,
    )


def test_video_flag_ignores_a_trailing_space(monkeypatch):
    monkeypatch.setenv("KULOKO_VIDEO_INGEST_ENABLED", "true ")
    assert settings().video_ingest_enabled is True


def test_safe_defaults_and_environment_dimension(monkeypatch):
    monkeypatch.setenv("KULOKO_FACE_EMBED_DIM", "128")
    s = settings()
    assert s.face_collection == "faces"
    assert s.face_description_collection == "frdescription"
    assert s.face_embed_dim == 128
    assert s.face_image_min_score == 0.60
    assert s.face_image_score_gap == 0.10


@pytest.mark.parametrize("overrides", [
    {"face_embed_dim": 512},
    {"face_collection": "../faces"},
    {"face_collection": "  "},
    {"face_collection": "same", "face_description_collection": "same"},
])
def test_cannot_override_into_legacy_space(overrides):
    with pytest.raises(ValidationError):
        settings(**overrides)


def response(body):
    return httpx.Response(200, json=body, request=httpx.Request("POST", "http://test/find_faces"))


def model_body(vector=None):
    return {
        "model": faces.FACE_MODEL_ID, "detector": faces.FACE_DETECTOR_ID,
        "embedding_dim": 128,
        "result": [{"embedding": vector if vector is not None else [1.0] * 128}],
    }


@pytest.mark.parametrize("body", [
    {"result": [{"embedding": [1.0] * 512}]},
    {**model_body(), "model": "antelopev2"},
    {**model_body(), "detector": "scrfd"},
    model_body([1.0] * 512),
])
def test_reject_old_or_wrong_model(monkeypatch, body):
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    monkeypatch.setattr(faces, "_post_find_faces", AsyncMock(return_value=response(body)))
    with pytest.raises(HTTPException) as error:
        asyncio.run(faces.detect_faces(b"image", "image/jpeg"))
    assert error.value.status_code == 503


def test_accept_normalized_sface(monkeypatch):
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    monkeypatch.setattr(faces, "_post_find_faces",
                        AsyncMock(return_value=response(model_body())))
    result = asyncio.run(faces.detect_faces(b"image", "image/jpeg"))
    assert len(result[0]["embedding"]) == 128
    assert sum(v * v for v in result[0]["embedding"]) == pytest.approx(1)


def test_model_filter_retains_access_boundaries():
    filt = faces.model_access_filter(upto(2), frozenset([COMPARTMENT]))
    assert {"key": "classification_code", "match": {"any": sorted(upto(2).codes)}} in filt["must"]
    assert {"key": "embedding_model", "match": {"value": faces.FACE_MODEL_ID}} in filt["must"]
    assert filt["min_should"]["min_count"] == 1
    assert filt["min_should"]["conditions"][1]["match"]["any"] == [COMPARTMENT]


def legacy_point(**overrides):
    payload = {
        "image_id": IMAGE_ID, "image_name": IMAGE_ID + ".jpg",
        "source": "Test_Person_0001.jpg",
        "sha256": hashlib.sha256(b"\xff\xd8\xffimage").hexdigest(),
        "classification_rank": 2, "classification_code": "PROTECTED_B",
        "classification_label": "Protected B", "compartment_id": COMPARTMENT,
    }
    payload.update(overrides)
    return {"id": "old-point", "payload": payload}


def test_reindex_preserves_labels_and_deduplicates_images():
    result = reindex_faces.source_images([legacy_point(), legacy_point()])
    assert len(result) == 1
    assert result[0]["classification"] == {
        "code": "PROTECTED_B", "rank": 2, "display_label": "Protected B",
    }
    assert result[0]["compartment_id"] == COMPARTMENT


@pytest.mark.parametrize("overrides", [
    {"classification_rank": None}, {"classification_rank": -1},
    {"classification_rank": True}, {"classification_code": ""},
    {"image_name": "../secret.jpg"}, {"sha256": ""},
    {"compartment_id": "not-a-uuid"},
])
def test_reindex_refuses_bad_metadata(overrides):
    with pytest.raises((ValueError, TypeError)):
        reindex_faces.source_images([legacy_point(**overrides)])


def test_reindex_refuses_conflicting_access_metadata():
    with pytest.raises(ValueError, match="inconsistent"):
        reindex_faces.source_images([
            legacy_point(), legacy_point(compartment_id=None),
        ])


def test_index_retries_are_deterministic_and_do_not_touch_legacy_photo(monkeypatch, tmp_path):
    s = settings(face_store_dir=str(tmp_path))
    monkeypatch.setattr(faces, "get_settings", lambda: s)
    monkeypatch.setattr(faces, "detect_faces", AsyncMock(return_value=[
        {"embedding": [1.0] * 128, "box": {"x_min": 1, "y_min": 1, "x_max": 10, "y_max": 10}},
    ]))
    monkeypatch.setattr(faces, "describe_face",
                        AsyncMock(return_value=("a face with glasses", "vision")))
    monkeypatch.setattr(faces, "read_tombstone", AsyncMock(return_value={}))
    monkeypatch.setattr(faces, "_embed_dense", AsyncMock(return_value=([1.0] * 768, 0)))
    upsert = AsyncMock()
    monkeypatch.setattr(faces, "_upsert", upsert)
    raw = b"\xff\xd8\xffimage"
    legacy = tmp_path / (IMAGE_ID + ".jpg")
    legacy.write_bytes(raw)
    kwargs = {
        "filename": "Test_Person_0001.jpg", "content_type": "image/jpeg",
        "classification": {"code": "PROTECTED_B", "rank": 2, "display_label": "Protected B"},
        "compartment_id": COMPARTMENT, "reindex_source_id": IMAGE_ID,
    }
    first = asyncio.run(faces.index_image(raw, **kwargs))
    second = asyncio.run(faces.index_image(raw, **kwargs))
    assert first == second
    assert first["image_id"] != IMAGE_ID
    assert legacy.read_bytes() == raw
    assert len(list(tmp_path.glob("*.jpg"))) == 2
    for call in upsert.call_args_list:
        collection, _point_id, _vector, payload = call.args
        assert collection in {"faces", "frdescription"}
        assert payload["classification_rank"] == 2
        assert payload["compartment_id"] == COMPARTMENT
        assert payload["embedding_model"] == faces.FACE_MODEL_ID
        assert payload["reindex_source_image_id"] == IMAGE_ID
        assert payload["source"] == "Test_Person_0001.jpg"
        assert "name" not in payload
        assert "tombstone" not in payload


def test_a_video_crop_is_not_read_as_a_booking_record(monkeypatch, tmp_path):
    s = settings(face_store_dir=str(tmp_path))
    monkeypatch.setattr(faces, "get_settings", lambda: s)
    monkeypatch.setattr(faces, "detect_faces", AsyncMock(return_value=[
        {"embedding": [1.0] * 128, "box": {"x_min": 1, "y_min": 1, "x_max": 10, "y_max": 10}},
    ]))
    monkeypatch.setattr(faces, "describe_face",
                        AsyncMock(return_value=("a face in a frame", "vision")))
    ocr = AsyncMock(return_value={"NAME": "SHOULD NOT BE READ"})
    monkeypatch.setattr(faces, "read_tombstone", ocr)
    monkeypatch.setattr(faces, "_embed_dense", AsyncMock(return_value=([1.0] * 768, 0)))
    monkeypatch.setattr(faces, "_upsert", AsyncMock())
    result = asyncio.run(faces.index_image(
        b"\xff\xd8\xffcrop", filename="face_clip.mp4", content_type="image/jpeg",
        classification={"code": "PROTECTED_B", "rank": 2, "display_label": "Protected B"},
        compartment_id=None, subject_from_filename=False,
    ))
    ocr.assert_not_awaited()
    assert result["faces"][0]["name"] == ""


def test_printed_record_is_embedded_in_frdescription_only(monkeypatch, tmp_path):
    s = settings(face_store_dir=str(tmp_path))
    monkeypatch.setattr(faces, "get_settings", lambda: s)
    face_vec = [1.0] * 128
    monkeypatch.setattr(faces, "detect_faces", AsyncMock(return_value=[
        {"embedding": face_vec, "box": {"x_min": 1, "y_min": 1, "x_max": 10, "y_max": 10}},
    ]))
    monkeypatch.setattr(faces, "describe_face",
                        AsyncMock(return_value=("a man with short dark hair", "vision")))
    record = {
        "NAME": "GEORGE OCONNELL", "DOB": "1977-11-17", "BOOKING": "BK-801160",
        "CASE": "70-56966", "HEIGHT": "189 CM", "WEIGHT": "104 KG", "EYES": "BROWN",
    }
    monkeypatch.setattr(faces, "read_tombstone", AsyncMock(return_value=record))
    embedded: list[str] = []

    async def embed(text):
        embedded.append(text)
        return [1.0] * 768, 0

    monkeypatch.setattr(faces, "_embed_dense", embed)
    upsert = AsyncMock()
    monkeypatch.setattr(faces, "_upsert", upsert)
    result = asyncio.run(faces.index_image(
        b"\xff\xd8\xffimage", filename="mugshot_000002.jpg", content_type="image/jpeg",
        classification={"code": "PROTECTED_B", "rank": 2, "display_label": "Protected B"},
        compartment_id=None,
    ))
    assert result["faces"][0]["name"] == "GEORGE OCONNELL"
    assert embedded[0].startswith("NAME: GEORGE OCONNELL")
    assert "BK-801160" in embedded[0]
    assert "a man with short dark hair" in embedded[0]
    assert "mugshot_000002" not in embedded[0]
    face_call, text_call = upsert.await_args_list
    assert face_call.args[0] == "faces"
    assert face_call.args[2] == face_vec
    assert text_call.args[0] == "frdescription"
    assert text_call.args[3]["source"] == "mugshot_000002.jpg"
    assert text_call.args[3]["name"] == "GEORGE OCONNELL"
    assert "BOOKING: BK-801160" in text_call.args[3]["tombstone"]


def test_reindex_dry_run_never_writes(monkeypatch, tmp_path):
    s = settings(
        face_store_dir=str(tmp_path),
        face_collection="faces_out",
        face_description_collection="frdescription_out",
    )
    (tmp_path / (IMAGE_ID + ".jpg")).write_bytes(b"\xff\xd8\xffimage")
    monkeypatch.setattr(reindex_faces, "get_settings", lambda: s)
    monkeypatch.setattr(reindex_faces, "_collection_size", AsyncMock(side_effect=[128, 768]))
    client = SimpleNamespace(post=AsyncMock(return_value=response({
        "result": {"points": [legacy_point()], "next_page_offset": None},
    })))
    monkeypatch.setattr(reindex_faces, "get_retrieval_client", lambda: client)
    index = AsyncMock()
    monkeypatch.setattr(reindex_faces, "index_image", index)
    assert asyncio.run(reindex_faces.run(False)) == {"dry_run": True, "images": 1}
    index.assert_not_called()
    assert len(list(tmp_path.iterdir())) == 1


def test_searches_use_only_new_collections_and_model_filters(monkeypatch):
    s = settings()
    monkeypatch.setattr(faces, "get_settings", lambda: s)
    monkeypatch.setattr(faces, "detect_faces",
                        AsyncMock(return_value=[{"embedding": [1.0] * 128}]))
    monkeypatch.setattr(faces, "_embed_dense", AsyncMock(return_value=([1.0] * 768, 0)))
    search = AsyncMock(return_value=[])
    monkeypatch.setattr(faces, "_search", search)
    asyncio.run(faces.search_by_image(b"image", "image/jpeg",
                                     levels=upto(1), compartment_ids=frozenset()))
    asyncio.run(faces.search_by_text("glasses", levels=upto(1),
                                    compartment_ids=frozenset()))
    assert [call.args[0] for call in search.call_args_list] == [
        "faces", "frdescription",
    ]
    for call in search.call_args_list:
        assert call.args[2] == faces.model_access_filter(upto(1), frozenset())


def test_reindex_checksum_failure_happens_before_writes(monkeypatch, tmp_path):
    s = settings(
        face_store_dir=str(tmp_path),
        face_collection="faces_out",
        face_description_collection="frdescription_out",
    )
    (tmp_path / (IMAGE_ID + ".jpg")).write_bytes(b"modified photo")
    monkeypatch.setattr(reindex_faces, "get_settings", lambda: s)
    monkeypatch.setattr(reindex_faces, "_collection_size", AsyncMock(side_effect=[128, 768]))
    client = SimpleNamespace(post=AsyncMock(return_value=response({
        "result": {"points": [legacy_point()], "next_page_offset": None},
    })))
    monkeypatch.setattr(reindex_faces, "get_retrieval_client", lambda: client)
    index = AsyncMock()
    monkeypatch.setattr(reindex_faces, "index_image", index)
    with pytest.raises(ValueError, match="checksum mismatch"):
        asyncio.run(reindex_faces.run(True))
    index.assert_not_called()


def test_reindex_rejects_bad_destination_before_reading_sources(monkeypatch):
    monkeypatch.setattr(reindex_faces, "get_settings", settings)
    monkeypatch.setattr(reindex_faces, "_collection_size", AsyncMock(return_value=512))
    client = SimpleNamespace(post=AsyncMock())
    monkeypatch.setattr(reindex_faces, "get_retrieval_client", lambda: client)
    with pytest.raises(ValueError, match="wrong dimension"):
        asyncio.run(reindex_faces.run(True))
    client.post.assert_not_called()


class _Chat:
    """Records what describe_face sent to the vision model."""

    def __init__(self):
        self.sent: list[dict] = []

    async def post(self, _url, json=None, **_kwargs):
        self.sent.append(json)
        return httpx.Response(
            200, json={"message": {"content": "a man with short blond hair"}},
            request=httpx.Request("POST", "http://ollama/api/chat"),
        )


def test_a_face_is_described_from_its_own_picture_not_the_group_photo(monkeypatch):
    chat = _Chat()
    monkeypatch.setattr(faces, "get_retrieval_client", lambda: chat)
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    face = {"box": {"x_min": 10, "y_min": 20, "x_max": 110, "y_max": 140}, "crop": "Q1JPUA=="}
    description, source = asyncio.run(faces.describe_face(b"WHOLE-GROUP-PHOTO", face))
    assert (description, source) == ("a man with short blond hair", "vision")
    message = chat.sent[0]["messages"][0]
    assert message["images"] == ["Q1JPUA=="]
    assert message["content"] == faces.FACE_CROP_DESCRIPTION_PROMPT
    assert "10, 20, 110, 140" not in message["content"]


def test_without_a_crop_the_photo_and_box_are_described_as_before(monkeypatch):
    # Positive control for the fallback: an older face service sends no crop.
    import base64
    chat = _Chat()
    monkeypatch.setattr(faces, "get_retrieval_client", lambda: chat)
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    face = {"box": {"x_min": 10, "y_min": 20, "x_max": 110, "y_max": 140}}
    asyncio.run(faces.describe_face(b"WHOLE-GROUP-PHOTO", face))
    message = chat.sent[0]["messages"][0]
    assert message["images"] == [base64.b64encode(b"WHOLE-GROUP-PHOTO").decode("ascii")]
    assert "10, 20, 110, 140" in message["content"]


def test_an_import_asks_for_crops_and_never_stores_them(monkeypatch, tmp_path):
    s = settings(face_store_dir=str(tmp_path))
    monkeypatch.setattr(faces, "get_settings", lambda: s)
    detect = AsyncMock(return_value=[
        {"embedding": [1.0] * 128, "box": {"x_min": 1, "y_min": 1, "x_max": 10, "y_max": 10},
         "crop": "Q1JPUA=="},
    ])
    monkeypatch.setattr(faces, "detect_faces", detect)
    describe = AsyncMock(return_value=("a face", "vision"))
    monkeypatch.setattr(faces, "describe_face", describe)
    monkeypatch.setattr(faces, "read_tombstone", AsyncMock(return_value={}))
    monkeypatch.setattr(faces, "_embed_dense", AsyncMock(return_value=([1.0] * 768, 0)))
    upsert = AsyncMock()
    monkeypatch.setattr(faces, "_upsert", upsert)
    asyncio.run(faces.index_image(
        b"\xff\xd8\xffimage", filename="group.jpg", content_type="image/jpeg",
        classification={"code": "PROTECTED_A", "rank": 1, "display_label": "Protected A"},
        compartment_id=None,
    ))
    assert detect.await_args.kwargs == {"crops": True}
    assert describe.await_args.args[1]["crop"] == "Q1JPUA=="
    for call in upsert.await_args_list:
        assert "crop" not in call.args[3]
    assert len(upsert.await_args_list) == 2


def test_a_search_does_not_ask_for_crops(monkeypatch):
    post = AsyncMock(return_value=response(model_body()))
    monkeypatch.setattr(faces, "_post_find_faces", post)
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    asyncio.run(faces.detect_faces(b"image", "image/jpeg"))
    assert post.await_args.args[3] is False


# ── names: the printed record decides, look-alikes do not ───────────────────

def _named(point_id, name, source, score=0.6, **payload):
    return {"id": point_id, "score": score, "payload": {
        "image_id": IMAGE_ID, "source": source, "face_index": 0, "name": name,
        "tombstone": f"NAME: {name}\nDOB: 1991-05-18", "description": "a face",
        "classification_code": "PROTECTED_A", "classification_rank": 1,
        "classification_label": "Protected A", **payload}}


@pytest.mark.parametrize("query,name,expected", [
    ("Who is Orozco Catherine", "Catherine Orozco", True),
    ("who is catherine orozco?", "CATHERINE OROZCO", True),
    ("Orozco", "Catherine Orozco", True),
    ("Who is Orozco Catherine", "CATHERINE JACKSON", False),
    ("Who is Orozco Catherine", "KRISTINA GONZALEZ", False),
    ("a woman with glasses and a neck tattoo", "KRISTINA GONZALEZ", False),
    ("Who is", "Catherine Orozco", False),
])
def test_a_name_is_named_only_by_its_own_words(query, name, expected):
    assert faces.names_in_query(query, name) is expected


def test_a_named_person_is_the_result_and_look_alike_names_are_not(monkeypatch):
    points = [
        _named("p1", "Catherine Orozco", "mugshot_1.jpg", 0.61),
        _named("p2", "KRISTINA GONZALEZ", "mugshot_2.jpg", 0.60),
        _named("p3", "CATHERINE JACKSON", "mugshot_3.jpg", 0.59),
    ]
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    monkeypatch.setattr(faces, "_embed_dense", AsyncMock(return_value=([1.0] * 768, 0)))
    monkeypatch.setattr(faces, "_search", AsyncMock(return_value=points))
    result = asyncio.run(faces.search_by_text(
        "Who is Orozco Catherine", levels=upto(1), compartment_ids=frozenset()))
    assert result["matched_on"] == "name"
    assert [m["name"] for m in result["matches"]] == ["Catherine Orozco"]
    assert result["matches"][0]["matched_on"] == "name"


def test_without_a_name_the_descriptions_decide(monkeypatch):
    # Positive control: the old path still returns description matches.
    points = [_named("p2", "KRISTINA GONZALEZ", "mugshot_2.jpg", 0.70)]
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    monkeypatch.setattr(faces, "_embed_dense", AsyncMock(return_value=([1.0] * 768, 0)))
    monkeypatch.setattr(faces, "_search", AsyncMock(return_value=points))
    monkeypatch.setattr(faces, "_named_points", AsyncMock(return_value=points))
    result = asyncio.run(faces.search_by_text(
        "young woman with glasses and a neck tattoo",
        levels=upto(1), compartment_ids=frozenset()))
    assert result["matched_on"] == "description"
    assert [m["name"] for m in result["matches"]] == ["KRISTINA GONZALEZ"]


def test_a_name_beyond_the_nearest_faces_is_still_found(monkeypatch):
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    monkeypatch.setattr(faces, "_embed_dense", AsyncMock(return_value=([1.0] * 768, 0)))
    monkeypatch.setattr(faces, "_search", AsyncMock(return_value=[
        _named("p2", "KRISTINA GONZALEZ", "mugshot_2.jpg", 0.70)]))
    scan = AsyncMock(return_value=[_named("p9", "Catherine Orozco", "mugshot_9.jpg", None)])
    monkeypatch.setattr(faces, "_named_points", scan)
    result = asyncio.run(faces.search_by_text(
        "Catherine Orozco", levels=upto(1), compartment_ids=frozenset()))
    assert result["matched_on"] == "name"
    assert [m["source"] for m in result["matches"]] == ["mugshot_9.jpg"]
    # The scan ran under the caller's access filter.
    qfilter = scan.await_args.args[0]
    assert {"key": "classification_code", "match": {"any": sorted(upto(1).codes)}} in qfilter["must"]


def test_the_name_scan_keeps_the_access_filter_and_asks_for_names(monkeypatch):
    sent = []

    class Client:
        async def post(self, _url, json=None, **_kw):
            sent.append(json)
            return httpx.Response(200, json={"result": {"points": [], "next_page_offset": None}},
                                  request=httpx.Request("POST", "http://q"))

    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    monkeypatch.setattr(faces, "get_retrieval_client", lambda: Client())
    qfilter = faces.model_access_filter(upto(2), frozenset({COMPARTMENT}))
    asyncio.run(faces._named_points(qfilter))
    filt = sent[0]["filter"]
    assert filt["must"] == qfilter["must"]
    assert filt["min_should"] == qfilter["min_should"]
    assert {"is_empty": {"key": "name"}} in filt["must_not"]
    assert sent[0]["with_vector"] is False


def test_the_answer_gets_the_named_record_and_nothing_else(monkeypatch):
    monkeypatch.setattr(faces, "get_settings", lambda: settings())
    scan = AsyncMock(return_value=[
        _named("p1", "Catherine Orozco", "mugshot_1.jpg"),
        _named("p3", "CATHERINE JACKSON", "mugshot_3.jpg"),
        _named("v1", "Catherine Orozco", "clip.mp4", media_kind="video"),
    ])
    monkeypatch.setattr(faces, "_named_points", scan)
    records = asyncio.run(faces.face_records_for_answer(
        "Who is Orozco Catherine", levels=upto(1), compartment_ids=frozenset()))
    assert [r["payload"]["source"] for r in records] == ["Face record: mugshot_1.jpg"]
    assert "NAME: Catherine Orozco" in records[0]["payload"]["text"]
    assert records[0]["_classification"]["code"] == "PROTECTED_A"


def test_a_question_without_a_name_reads_no_records(monkeypatch):
    scan = AsyncMock(return_value=[])
    monkeypatch.setattr(faces, "_named_points", scan)
    assert asyncio.run(faces.face_records_for_answer(
        "who is it", levels=upto(1), compartment_ids=frozenset())) == []
    scan.assert_not_awaited()
