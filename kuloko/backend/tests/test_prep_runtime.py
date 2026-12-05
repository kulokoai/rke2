"""WP-RT1 — the Prep runtime is advertised only when every piece checks out,
and only advertised names are served. No stack: the router on its own."""

import hashlib
import json
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kuloko_api.routers import prep_runtime  # noqa: E402
from kuloko_api.routers.prep import DOCLING_VERSION  # noqa: E402


def piece(d: Path, role: str, body: bytes) -> dict:
    sha = hashlib.sha256(body).hexdigest()
    name = f"{role}-{sha[:16]}.zip"
    (d / name).write_bytes(body)
    return {"role": role, "name": name, "bytes": len(body), "sha256": sha}


@pytest.fixture
def published(tmp_path, monkeypatch):
    d = tmp_path / "runtime"
    d.mkdir()
    monkeypatch.setattr(prep_runtime, "_dir", lambda: d)
    prep_runtime._hashes.clear()
    pieces = [piece(d, r, f"{r} bytes".encode() * 100) for r in prep_runtime.ROLES]
    manifest = {"schema": 1, "runtime_id": "test-1", "docling_version": DOCLING_VERSION,
                "pieces": pieces}
    (d / "manifest.json").write_text(json.dumps(manifest))
    app = FastAPI()
    app.include_router(prep_runtime.router)
    return d, manifest, TestClient(app)


def write(d: Path, manifest: dict) -> None:
    (d / "manifest.json").write_text(json.dumps(manifest))


def test_a_complete_runtime_is_advertised_with_every_piece(published):
    _, manifest, client = published
    body = client.get("/api/prep/runtime/manifest").json()
    assert body["available"] is True
    assert body["runtime_id"] == "test-1"
    assert body["docling_version"] == DOCLING_VERSION
    assert {p["name"] for p in body["pieces"]} == {p["name"] for p in manifest["pieces"]}


def test_nothing_published_says_so(published):
    d, _, client = published
    (d / "manifest.json").unlink()
    body = client.get("/api/prep/runtime/manifest").json()
    assert body == {"available": False,
                    "reason": "No workstation runtime has been published on this appliance."}


def test_a_half_copied_piece_is_not_advertised(published):
    d, manifest, client = published
    p = manifest["pieces"][1]
    (d / p["name"]).write_bytes(b"short")
    body = client.get("/api/prep/runtime/manifest").json()
    assert body["available"] is False
    assert "still being published" in body["reason"]


def test_a_piece_whose_bytes_changed_is_not_advertised(published):
    d, manifest, client = published
    p = manifest["pieces"][0]
    (d / p["name"]).write_bytes(b"x" * p["bytes"])  # same size, other bytes
    body = client.get("/api/prep/runtime/manifest").json()
    assert body["available"] is False
    assert "does not match" in body["reason"]


def test_a_runtime_for_another_docling_is_refused(published):
    d, manifest, client = published
    write(d, {**manifest, "docling_version": "0.0.1"})
    body = client.get("/api/prep/runtime/manifest").json()
    assert body["available"] is False
    assert DOCLING_VERSION in body["reason"]


def test_a_missing_role_is_refused(published):
    d, manifest, client = published
    write(d, {**manifest, "pieces": manifest["pieces"][:2]})
    assert client.get("/api/prep/runtime/manifest").json()["available"] is False


def test_the_vision_piece_is_optional_served_when_published_and_never_twice(published):
    """Video profile v3: the frame-caption model rides as a fourth piece."""
    d, manifest, client = published
    vision = piece(d, "vision", b"vision bytes" * 100)
    write(d, {**manifest, "pieces": manifest["pieces"] + [vision]})
    body = client.get("/api/prep/runtime/manifest").json()
    assert body["available"] is True
    assert vision["name"] in {p["name"] for p in body["pieces"]}
    resp = client.get(f"/api/prep/runtime/files/{vision['name']}")
    assert resp.status_code == 200 and resp.content == b"vision bytes" * 100
    # Not instead of a required piece, and not twice.
    write(d, {**manifest, "pieces": manifest["pieces"][:2] + [vision]})
    assert client.get("/api/prep/runtime/manifest").json()["available"] is False
    write(d, {**manifest, "pieces": manifest["pieces"] + [vision, vision]})
    assert client.get("/api/prep/runtime/manifest").json()["available"] is False


def test_a_name_that_is_not_its_hash_is_refused(published):
    d, manifest, client = published
    bad = [dict(p) for p in manifest["pieces"]]
    bad[0]["name"] = "python-0000000000000000.zip"
    write(d, {**manifest, "pieces": bad})
    assert client.get("/api/prep/runtime/manifest").json()["available"] is False


def test_an_advertised_piece_downloads_and_resumes(published):
    _, manifest, client = published
    p = manifest["pieces"][2]
    full = client.get(f"/api/prep/runtime/files/{p['name']}")
    assert full.status_code == 200
    assert hashlib.sha256(full.content).hexdigest() == p["sha256"]
    tail = client.get(f"/api/prep/runtime/files/{p['name']}", headers={"Range": "bytes=10-"})
    assert tail.status_code == 206
    assert tail.content == full.content[10:]


@pytest.mark.parametrize("name", ["manifest.json", "..%2Fmanifest.json",
                                  "python-0123456789abcdef.zip", "other.zip"])
def test_only_advertised_names_are_served(published, name):
    _, _, client = published
    assert client.get(f"/api/prep/runtime/files/{name}").status_code == 404


def test_nothing_is_served_while_the_runtime_is_incomplete(published):
    d, manifest, client = published
    good = manifest["pieces"][0]["name"]
    (d / manifest["pieces"][1]["name"]).unlink()
    assert client.get(f"/api/prep/runtime/files/{good}").status_code == 404


# ── Publishing (models.manage): pieces first, manifest last ────────────────

class _Admin:
    user = {"id": "00000000-0000-0000-0000-000000000001"}
    ip = "127.0.0.1"
    user_agent = "test"


@pytest.fixture
def admin(published, monkeypatch):
    d, manifest, client = published
    app = client.app
    # The routes' own permission dependency, stood in for: what is under test
    # here is what an administrator may publish, not require() itself.
    for route in prep_runtime.router.routes:
        if getattr(route, "methods", None) == {"PUT"}:
            for dep in route.dependant.dependencies:
                app.dependency_overrides[dep.call] = lambda: _Admin()

    async def no_audit(*a, **k):
        return None
    monkeypatch.setattr(prep_runtime, "audit", no_audit)
    return d, manifest, client


def built(role: str, body: bytes) -> tuple[str, dict]:
    sha = hashlib.sha256(body).hexdigest()
    name = f"{role}-{sha[:16]}.zip"
    return name, {"role": role, "name": name, "bytes": len(body), "sha256": sha}


def test_an_administrator_publishes_pieces_then_the_manifest(admin):
    d, old, client = admin
    new_pieces = []
    for role in prep_runtime.ROLES:
        body = f"new {role}".encode() * 50
        name, entry = built(role, body)
        r = client.put(f"/api/prep/runtime/files/{name}", content=body)
        assert r.status_code == 200, r.text
        new_pieces.append(entry)
    manifest = {"schema": 1, "runtime_id": "test-2", "docling_version": DOCLING_VERSION,
                "pieces": new_pieces}
    r = client.put("/api/prep/runtime/manifest", content=json.dumps(manifest))
    assert r.status_code == 200, r.text

    served = client.get("/api/prep/runtime/manifest").json()
    assert served["available"] and served["runtime_id"] == "test-2"
    # The superseded runtime's pieces are gone; the new ones are served.
    for p in old["pieces"]:
        assert not (d / p["name"]).exists()
    for p in new_pieces:
        assert client.get(f"/api/prep/runtime/files/{p['name']}").status_code == 200


def test_a_piece_whose_bytes_do_not_match_its_name_is_refused(admin):
    d, _, client = admin
    name, _ = built("media", b"what the name promises")
    r = client.put(f"/api/prep/runtime/files/{name}", content=b"something else")
    assert r.status_code == 400
    assert not (d / name).exists()
    assert not list(d.glob("*.upload"))


def test_an_unnamed_upload_is_refused(admin):
    _, _, client = admin
    assert client.put("/api/prep/runtime/files/manifest.json", content=b"{}").status_code in (400, 404)
    assert client.put("/api/prep/runtime/files/runtime.zip", content=b"x").status_code == 400


def test_a_manifest_naming_a_piece_not_uploaded_is_refused_and_changes_nothing(admin):
    d, old, client = admin
    _, missing = built("python", b"never uploaded")
    manifest = {"schema": 1, "runtime_id": "test-3", "docling_version": DOCLING_VERSION,
                "pieces": [missing] + old["pieces"][1:]}
    r = client.put("/api/prep/runtime/manifest", content=json.dumps(manifest))
    assert r.status_code == 400
    served = client.get("/api/prep/runtime/manifest").json()
    assert served["available"] and served["runtime_id"] == "test-1"


def test_a_manifest_for_another_docling_cannot_be_published(admin):
    _, old, client = admin
    r = client.put("/api/prep/runtime/manifest",
                   content=json.dumps({**old, "docling_version": "0.0.1"}))
    assert r.status_code == 400
    assert DOCLING_VERSION in r.json()["detail"]


def test_anyone_may_download_but_nobody_signed_out_may_publish(published):
    # No stand-in: the real permission dependency. The paired positive is
    # test_an_administrator_publishes_pieces_then_the_manifest.
    _, manifest, client = published
    name, _ = built("media", b"x")
    assert client.put(f"/api/prep/runtime/files/{name}", content=b"x").status_code == 401
    assert client.put("/api/prep/runtime/manifest", content=json.dumps(manifest)).status_code == 401
    assert client.get("/api/prep/runtime/manifest").json()["available"] is True
