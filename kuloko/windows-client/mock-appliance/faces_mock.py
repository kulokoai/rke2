"""faces-contract/1: the executable version of
docs/Kuloko_Faces_API_Contract_PROPOSED.md.

Mounted into the Prep mock (same sessions, same users) by `install()`. Where
this file and the contract document disagree, the document is the intent and
this file has a bug.

What is contract here and what is mock:

  CONTRACT  status codes and bodies; the shapes; that faces are sorted left
            to right; that visibility is the DOCUMENT's (clearance, then
            compartment scope) and is re-checked on every read; contiguous
            ranks; cursors that never reveal hidden items; one 404 body for
            unknown / expired / someone else's / not visible; empty results
            for an invisible face id; crops re-encoded with no metadata.
  MOCK      the drawn fixtures, the 8-d vectors, the band cut points, the
            description matcher, and every /api/mock/faces/* control.
"""

from __future__ import annotations

import base64
import hashlib
import re
import secrets
import struct
import time
from typing import Any, Callable

from fastapi import APIRouter, Cookie, FastAPI, File, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field

import faces_fixtures as fx
import fixtures

router = APIRouter()

PROBE_TTL_SECONDS = 30 * 60
MAX_IMAGE_BYTES = 20 * 1024 * 1024
CROP_SIZES = {64, 128, 256, 512}
NOT_FOUND = {"detail": "not found"}

_require_session: Callable[[str | None], dict[str, Any]] = lambda _s: {}

# --- State (cleared by reset) -----------------------------------------------

_probes: dict[str, dict[str, Any]] = {}
_searches: dict[str, dict[str, Any]] = {}
_overrides: dict[str, dict[str, Any]] = {}
_audit: list[dict[str, Any]] = []
_state = {"calibrated": True}

# --- Fixture index (built once) ----------------------------------------------

_PICTURES: dict[str, fx.Picture] = {}
_FACES: dict[str, dict[str, Any]] = {}  # face_id -> face record
_PROBE_IMAGES: dict[str, bytes] = {}  # probe name -> PNG
_PROBE_BY_SHA: dict[str, dict[str, Any]] = {}  # sha256 -> probe fixture


def _face_id(filename: str, index: int) -> str:
    return "fc_" + hashlib.sha256(f"{filename}#{index}".encode()).hexdigest()[:20]


def _quality(b: dict) -> str:
    return "low" if min(b["w"], b["h"]) < fx.LOW_QUALITY_MIN_SIDE else "ok"


def _landmarks(b: dict) -> list[list[int]]:
    """Eyes, nose, mouth corners: where the drawing puts them."""
    cx, cy, rx, ry = b["x"] + b["w"] / 2, b["y"] + b["h"] / 2, b["w"] / 2, b["h"] / 2
    pts = [(cx - rx * 0.35, cy - ry * 0.2), (cx + rx * 0.35, cy - ry * 0.2), (cx, cy + ry * 0.1),
           (cx - rx * 0.3, cy + ry * 0.45), (cx + rx * 0.3, cy + ry * 0.45)]
    return [[round(x), round(y)] for x, y in pts]


def _build_index() -> None:
    for photo in fx.PHOTOS:
        w, h = photo["size"]
        pic = fx.Picture(w, h, photo["faces"])
        _PICTURES[photo["filename"]] = pic
        for i, (person, b) in enumerate(photo["faces"]):
            quality = _quality(b)
            noise = fx.LOW_QUALITY_NOISE if quality == "low" else fx.SAME_FACE_NOISE
            fid = _face_id(photo["filename"], i)
            _FACES[fid] = {
                "face_id": fid, "person": person, "box": b, "quality": quality,
                "photo": photo, "vector": fx.face_vector(person, fid, noise),
            }
    for name, probe in fx.PROBES.items():
        w, h = probe["size"]
        png = fx.Picture(w, h, probe["faces"]).png
        _PROBE_IMAGES[name] = png
        _PROBE_BY_SHA[hashlib.sha256(png).hexdigest()] = probe


_build_index()


def install(app: FastAPI, require_session: Callable[[str | None], dict[str, Any]]) -> None:
    global _require_session
    _require_session = require_session
    app.include_router(router)


def reset() -> None:
    _probes.clear()
    _searches.clear()
    _overrides.clear()
    _audit.clear()
    _state["calibrated"] = True


# --- Access ------------------------------------------------------------------

def _caller(session: str | None) -> dict[str, Any]:
    user = _require_session(session)  # 401 first
    if "face.search" not in fx.FACE_PERMISSIONS.get(user["username"], set()):
        raise HTTPException(status_code=403, detail="forbidden")
    return user


def _doc_state(photo: dict) -> tuple[int, str | None]:
    o = _overrides.get(photo["filename"], {})
    return o.get("rank", photo["rank"]), o.get("compartment", photo["compartment"])


def _visible(user: dict, photo: dict) -> bool:
    """The DOCUMENT's predicate: clearance, then compartment scope. The one
    rule every face read goes through (contract rule 3)."""
    rank, comp = _doc_state(photo)
    if rank > user["clearance_rank"]:
        return False
    return comp is None or comp in user["assignable_compartment_keys"]


def _audit_row(action: str, user: dict, **detail: Any) -> None:
    _audit.append({"action": action, "user": user["username"], "detail": detail})


# --- Shapes ------------------------------------------------------------------

def _classification(rank: int) -> dict[str, Any]:
    label = next((l["label"] for l in fixtures.LABELS if l["rank"] == rank), str(rank))
    return {"code": f"L{rank}", "rank": rank, "display_label": label}


def _band(score: float) -> str | None:
    if not _state["calibrated"]:
        return None
    return next((name for name, floor in fx.BANDS if score >= floor), None)


def _model() -> dict[str, Any]:
    return {"id": fx.MODEL_ID, "calibration_id": fx.CALIBRATION_ID if _state["calibrated"] else None}


def _candidate(user: dict, face: dict, rank: int, score: float | None, matched_on: str) -> dict[str, Any]:
    photo = face["photo"]
    doc_rank, comp = _doc_state(photo)
    w, h = photo["size"]
    document: dict[str, Any] = {
        "filename": photo["filename"],
        "image": {"width": w, "height": h},
        "classification": _classification(doc_rank),
        "capture": photo["capture"],
    }
    if comp is not None and comp in user["assignable_compartment_keys"]:
        # faces-contract/1 names {key, label} only; the Prep contract v3
        # `visibility` field stays out of the faces wire shape.
        c = fixtures.COMPARTMENTS[comp]
        document["compartment"] = {"key": c["key"], "label": c["label"]}
    out: dict[str, Any] = {
        "face_id": face["face_id"],
        "rank": rank,
        "band": _band(score) if matched_on == "face" and score is not None else None,
        "box": dict(face["box"]),
        "landmarks": _landmarks(face["box"]),
        "quality": face["quality"],
        "faces_in_photo": len(photo["faces"]),
        "document": document,
        "description": {"text": fx.PEOPLE[face["person"]]["description"], "ai_written": True},
        "reference_label": photo.get("reference_label"),
        "crop_url": f"/api/faces/points/{face['face_id']}/crop",
    }
    if matched_on == "face":
        out["score"] = round(score or 0.0, 4)
    return out


def _cursor(face_id: str) -> str:
    # The last face the caller was SHOWN: carries nothing about hidden items.
    return base64.urlsafe_b64encode(f"after:{face_id}".encode()).decode().rstrip("=")


def _uncursor(cursor: str) -> str | None:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
    except Exception:
        return None
    return raw[6:] if raw.startswith("after:") else None


def _page(user: dict, search: dict, cursor: str | None) -> dict[str, Any]:
    """Visibility re-checked NOW; ranks renumbered over what this caller sees."""
    order: list[tuple[str, float | None]] = search["order"]
    visible = [(i, fid, s) for i, (fid, s) in enumerate(order) if _visible(user, _FACES[fid]["photo"])]
    start_after = -1
    if cursor:
        after = _uncursor(cursor)
        positions = {fid: i for i, (fid, _s) in enumerate(order)}
        if after is None or after not in positions:
            raise HTTPException(status_code=422, detail="bad cursor")
        start_after = positions[after]
    ranked = [(rank, fid, s) for rank, (i, fid, s) in enumerate(visible, start=1) if i > start_after]
    page = ranked[: search["page_size"]]
    more = len(ranked) > len(page)
    return {
        "search_id": search["search_id"],
        "matched_on": search["matched_on"],
        "model": _model(),
        "candidates": [_candidate(user, _FACES[fid], rank, s, search["matched_on"]) for rank, fid, s in page],
        "next_cursor": _cursor(page[-1][1]) if more and page else None,
    }


# --- Images ------------------------------------------------------------------

def _sniff(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data.startswith(b"BM"):
        return "bmp"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _image_size(kind: str, data: bytes) -> tuple[int, int]:
    try:
        if kind == "png":
            return struct.unpack(">II", data[16:24])
        if kind == "gif":
            return struct.unpack("<HH", data[6:10])
        if kind == "bmp":
            w, h = struct.unpack("<ii", data[18:26])
            return w, abs(h)
        if kind == "webp":
            if data[12:16] == b"VP8X":
                return 1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little")
            if data[12:16] == b"VP8L":
                bits = int.from_bytes(data[21:25], "little")
                return 1 + (bits & 0x3FFF), 1 + ((bits >> 14) & 0x3FFF)
            return struct.unpack("<HH", data[26:30])
        if kind == "jpeg":
            i = 2
            while i < len(data) - 9:
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h, w = struct.unpack(">HH", data[i + 5:i + 9])
                    return w, h
                i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
    except (struct.error, IndexError):
        pass
    return 0, 0


def _overlap(a: dict, b: dict) -> float:
    x1, y1 = max(a["x"], b["x"]), max(a["y"], b["y"])
    x2, y2 = min(a["x"] + a["w"], b["x"] + b["w"]), min(a["y"] + a["h"], b["y"] + b["h"])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    union = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / union if union else 0.0


# --- 4.1 Probes --------------------------------------------------------------

@router.post("/api/faces/probes", status_code=201)
async def create_probe(file: UploadFile = File(...), kuloko_session: str | None = Cookie(default=None)):
    user = _caller(kuloko_session)
    data = await file.read()
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="image too large")
    kind = _sniff(data)
    if kind is None:
        raise HTTPException(status_code=422, detail="not an image")
    width, height = _image_size(kind, data)
    sha = hashlib.sha256(data).hexdigest()
    known = _PROBE_BY_SHA.get(sha)  # MOCK-ONLY: a real appliance detects
    detected = sorted(known["faces"], key=lambda f: f[1]["x"]) if known else []
    faces = []
    for index, (person, b) in enumerate(detected):
        quality = _quality(b)
        noise = fx.LOW_QUALITY_NOISE if quality == "low" else fx.SAME_FACE_NOISE
        faces.append({"index": index, "box": dict(b), "quality": quality,
                      "vector": fx.face_vector(person, f"{sha}#{index}", noise)})
    probe_id = "prb_" + secrets.token_hex(12)
    expires = time.time() + PROBE_TTL_SECONDS
    _probes[probe_id] = {"owner": user["username"], "expires_at": expires, "faces": faces}
    _audit_row("face.probe", user, probe_id=probe_id, image_sha256=sha, faces=len(faces))
    return {
        "probe_id": probe_id,
        "expires_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(expires)),
        "image": {"width": width, "height": height},
        "faces": [{"index": f["index"], "box": f["box"], "quality": f["quality"]} for f in faces],
    }


def _live_probe(user: dict, probe_id: str) -> dict[str, Any]:
    probe = _probes.get(probe_id)
    if not probe or probe["owner"] != user["username"] or time.time() > probe["expires_at"]:
        raise HTTPException(status_code=404, detail=NOT_FOUND["detail"])
    return probe


# --- 4.2 / 4.3 Searches ------------------------------------------------------

class SearchBody(BaseModel):
    query: dict[str, Any]
    case_number: str = Field(min_length=1, max_length=64)
    purpose: str = Field(min_length=1, max_length=500)
    page_size: int = Field(default=20, ge=1, le=50)


_STOPWORDS = {"the", "and", "with", "side", "left", "right", "small", "short", "long", "on", "of", "a"}


def _terms(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z]+", text.lower()) if len(t) >= 3 and t not in _STOPWORDS}


@router.post("/api/faces/searches", status_code=201)
def create_search(body: SearchBody, kuloko_session: str | None = Cookie(default=None)):
    user = _caller(kuloko_session)
    if not body.case_number.strip() or not body.purpose.strip():
        raise HTTPException(status_code=422, detail="case number and purpose are required")
    q = body.query
    forms = [k for k in ("face_index", "box", "face_id", "description") if k in q]
    if len(forms) != 1 or (forms[0] in ("face_index", "box")) != ("probe_id" in q):
        raise HTTPException(status_code=422, detail="exactly one query form")
    kind = forms[0]

    order: list[tuple[str, float | None]] = []
    matched_on = "face"
    exclude: str | None = None
    qvec: list[float] | None = None

    if kind == "face_index":
        probe = _live_probe(user, str(q["probe_id"]))
        idx = q["face_index"]
        if not isinstance(idx, int) or not 0 <= idx < len(probe["faces"]):
            raise HTTPException(status_code=404, detail=NOT_FOUND["detail"])
        qvec = probe["faces"][idx]["vector"]
    elif kind == "box":
        probe = _live_probe(user, str(q["probe_id"]))
        b = q["box"]
        if not isinstance(b, dict) or any(not isinstance(b.get(k), int) for k in ("x", "y", "w", "h")):
            raise HTTPException(status_code=422, detail="box needs integer x, y, w, h")
        best = max(probe["faces"], key=lambda f: _overlap(f["box"], b), default=None)
        if best is None or _overlap(best["box"], b) < 0.3:
            raise HTTPException(status_code=422, detail="no face in box")
        qvec = best["vector"]
    elif kind == "face_id":
        face = _FACES.get(str(q["face_id"]))
        # Invisible or unknown: the same empty result as a real empty search.
        if face and _visible(user, face["photo"]):
            qvec, exclude = face["vector"], face["face_id"]
    else:
        matched_on = "description"
        wanted = _terms(str(q["description"]))
        if not wanted:
            raise HTTPException(status_code=422, detail="description has no searchable words")
        scored = []
        for fid, face in _FACES.items():
            have = _terms(fx.PEOPLE[face["person"]]["description"])
            hit = len(wanted & have) / len(wanted)
            if hit > 0:
                scored.append((fid, hit))
        scored.sort(key=lambda p: (-p[1], p[0]))
        order = [(fid, None) for fid, _ in scored]

    if qvec is not None:
        scored = []
        for fid, face in _FACES.items():
            if fid == exclude:
                continue
            score = sum(a * b for a, b in zip(qvec, face["vector"]))
            if score >= fx.MATCH_FLOOR:
                scored.append((fid, score))
        scored.sort(key=lambda p: (-p[1], p[0]))
        order = scored

    search_id = "srh_" + secrets.token_hex(12)
    search = {"search_id": search_id, "owner": user["username"], "matched_on": matched_on,
              "order": order, "page_size": body.page_size}
    _searches[search_id] = search
    result = _page(user, search, None)
    _audit_row("face.search", user, search_id=search_id, query_kind=kind,
               probe_id=q.get("probe_id"), face_id=q.get("face_id"),
               case_number=body.case_number, purpose=body.purpose,
               returned=len(result["candidates"]))
    return result


@router.get("/api/faces/searches/{search_id}")
def read_search(search_id: str, cursor: str | None = Query(default=None),
                kuloko_session: str | None = Cookie(default=None)):
    user = _caller(kuloko_session)
    search = _searches.get(search_id)
    if not search or search["owner"] != user["username"]:
        raise HTTPException(status_code=404, detail=NOT_FOUND["detail"])
    result = _page(user, search, cursor)
    _audit_row("face.search.read", user, search_id=search_id, returned=len(result["candidates"]))
    return result


# --- 4.4 Crops ---------------------------------------------------------------

@router.get("/api/faces/points/{face_id}/crop")
def crop(face_id: str, size: int = Query(default=256), aligned: int = Query(default=0),
         kuloko_session: str | None = Cookie(default=None)):
    user = _caller(kuloko_session)
    if size not in CROP_SIZES or aligned not in (0, 1):
        raise HTTPException(status_code=422, detail="size must be 64, 128, 256 or 512; aligned 0 or 1")
    face = _FACES.get(face_id)
    if not face or not _visible(user, face["photo"]):
        raise HTTPException(status_code=404, detail=NOT_FOUND["detail"])
    # MOCK: the drawn faces are upright, so aligned=1 changes nothing here.
    png = _PICTURES[face["photo"]["filename"]].crop(face["box"], size)
    _audit_row("face.view", user, face_id=face_id, document=face["photo"]["filename"])
    return Response(content=png, media_type="image/png",
                    headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


# --- MOCK-ONLY controls ------------------------------------------------------

class Reclassify(BaseModel):
    filename: str
    rank: int | None = None
    compartment: str | None = None


@router.post("/api/mock/faces/reclassify", include_in_schema=False)
def mock_reclassify(body: Reclassify):
    if not any(p["filename"] == body.filename for p in fx.PHOTOS):
        raise HTTPException(status_code=404, detail="no such fixture photo")
    change = body.model_dump(exclude_unset=True)
    change.pop("filename")
    _overrides.setdefault(body.filename, {}).update(change)
    return {"ok": True, "overrides": _overrides}


@router.post("/api/mock/faces/expire-probes", include_in_schema=False)
def mock_expire_probes():
    for probe in _probes.values():
        probe["expires_at"] = 0
    return {"ok": True}


class Calibration(BaseModel):
    calibrated: bool


@router.post("/api/mock/faces/calibration", include_in_schema=False)
def mock_calibration(body: Calibration):
    _state["calibrated"] = body.calibrated
    return {"ok": True}


@router.get("/api/mock/faces/probe-image/{name}", include_in_schema=False)
def mock_probe_image(name: str):
    if name not in _PROBE_IMAGES:
        raise HTTPException(status_code=404, detail="no such probe fixture")
    return Response(content=_PROBE_IMAGES[name], media_type="image/png")


@router.get("/api/mock/faces/audit", include_in_schema=False)
def mock_audit():
    return {"rows": _audit}


@router.get("/api/mock/faces/fixture", include_in_schema=False)
def mock_fixture():
    """Ground truth for tests: which person each face id is, and where."""
    return {"faces": [{"face_id": f["face_id"], "person": f["person"],
                       "filename": f["photo"]["filename"]} for f in _FACES.values()]}
