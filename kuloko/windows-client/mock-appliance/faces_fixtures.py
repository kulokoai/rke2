"""Synthetic fixture data for the faces mock (faces-contract/1).

Every picture here is DRAWN: flat-coloured ovals with two eyes on a plain
background. No real person, no photograph, no consent question, no model
licence. A real face detector will not find these "faces"; only the mock knows
where they are, which is why the fixture-dependent conformance tests are
mock-only (contract §8).

Throw-away data, like fixtures.py. The behaviour lives in faces_mock.py.

The colours are arbitrary pastels and carry no meaning. The descriptions
describe marks and features only, never race or sex (UX plan §2 #6), because
that is what the appliance is allowed to index.
"""

from __future__ import annotations

import math
import random
import struct
import zlib

DIMS = 8

# --- People -----------------------------------------------------------------
#
# Each person's face vector is one axis of an 8-d space (plus small per-photo
# noise), so the same person scores ~0.95 and different people ~0. p6 is
# built partly along p1's axis: a deliberate lookalike, so a p1 search
# exercises the "weak" band honestly.

PEOPLE = {
    "p1": {"colour": (152, 196, 160), "description": "rose tattoo on the left side of the neck, round glasses, short dark hair"},
    "p2": {"colour": (226, 180, 140), "description": "full beard, flat cap"},
    "p3": {"colour": (170, 170, 220), "description": "shaved head, small scar above the right eyebrow"},
    "p4": {"colour": (220, 200, 120), "description": "long hair tied back, hoop earrings"},
    "p5": {"colour": (200, 150, 200), "description": "moustache, wire-rimmed glasses"},
    "p6": {"colour": (140, 200, 210), "description": "curly hair, hooded jacket, round glasses"},
}

_AXIS = {"p1": 0, "p2": 1, "p3": 2, "p4": 3, "p5": 4, "p6": 5}


def _normalise(v: list[float]) -> list[float]:
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


def base_vector(person: str) -> list[float]:
    v = [0.0] * DIMS
    v[_AXIS[person]] = 1.0
    if person == "p6":
        v[_AXIS["p1"]] = 0.5  # the lookalike: cos(p1, p6) ~ 0.45 -> "weak"
    return _normalise(v)


def face_vector(person: str, seed: str, noise: float) -> list[float]:
    """The person's vector as seen in one picture: base plus seeded noise.
    Low-quality faces get more noise, so they match less confidently."""
    rng = random.Random(seed)
    v = [b + rng.gauss(0.0, noise) for b in base_vector(person)]
    return _normalise(v)


# --- Pictures ---------------------------------------------------------------

BACKGROUND = (214, 220, 228)
EYE = (40, 40, 48)


class Picture:
    """An RGB raster plus its PNG encoding. PNG with no ancillary chunks: no
    text, no EXIF, no timestamps. The only bytes are pixels."""

    def __init__(self, width: int, height: int, faces: list[tuple[str, dict]]):
        self.width = width
        self.height = height
        self.rows = [bytearray(bytes(BACKGROUND) * width) for _ in range(height)]
        for person, box in faces:
            self._oval(box, PEOPLE[person]["colour"])
        self.png = encode_png(self.rows, width, height)

    def _oval(self, box: dict, colour: tuple[int, int, int]) -> None:
        cx, cy = box["x"] + box["w"] / 2, box["y"] + box["h"] / 2
        rx, ry = box["w"] / 2, box["h"] / 2
        ex1, ex2, ey = cx - rx * 0.35, cx + rx * 0.35, cy - ry * 0.2
        er2 = max(1.0, rx * 0.12) ** 2
        for y in range(max(0, box["y"]), min(self.height, box["y"] + box["h"])):
            row = self.rows[y]
            for x in range(max(0, box["x"]), min(self.width, box["x"] + box["w"])):
                dx, dy = (x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry
                if dx * dx + dy * dy > 1.0:
                    continue
                eye = (x - ex1) ** 2 + (y - ey) ** 2 <= er2 or (x - ex2) ** 2 + (y - ey) ** 2 <= er2
                row[x * 3:x * 3 + 3] = bytes(EYE if eye else colour)

    def crop(self, box: dict, size: int) -> bytes:
        """A square around the face (20% margin), nearest-neighbour scaled."""
        side = max(box["w"], box["h"]) * 1.4
        cx, cy = box["x"] + box["w"] / 2, box["y"] + box["h"] / 2
        x0, y0 = cx - side / 2, cy - side / 2
        out = []
        for j in range(size):
            sy = min(self.height - 1, max(0, int(y0 + (j + 0.5) * side / size)))
            src = self.rows[sy]
            row = bytearray()
            for i in range(size):
                sx = min(self.width - 1, max(0, int(x0 + (i + 0.5) * side / size)))
                row += src[sx * 3:sx * 3 + 3]
            out.append(row)
        return encode_png(out, size, size)


def encode_png(rows: list[bytearray], width: int, height: int) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    raw = b"".join(b"\x00" + bytes(r) for r in rows)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 6))
        + chunk(b"IEND", b"")
    )


def box(x: int, y: int, w: int, h: int) -> dict:
    return {"x": x, "y": y, "w": w, "h": h}


# --- Documents with faces ---------------------------------------------------
#
# Ranks and compartments come from fixtures.py's ladder and compartments.
# Who sees what (clearance, then compartment scope):
#
#   analyst   (50; op-northfield, op-quarry)  sees every photo except Selkirk
#   constable (30; no compartments)           sees cctv, booking, parking
#   clerk                                      no face.search at all
#
# op-selkirk is in nobody's scope: its photo of p1 must never surface.

PHOTOS = [
    {
        "filename": "cctv_0412.png",
        "rank": 30,
        "compartment": None,
        "capture": {"local": "2026-10-18T19:42:10", "source": "exif", "camera": "Elm St gas station"},
        "size": (480, 360),
        "faces": [("p2", box(40, 90, 70, 88)), ("p1", box(150, 80, 72, 90)),
                  ("p3", box(270, 96, 66, 84)), ("p4", box(380, 88, 70, 88))],
    },
    {
        "filename": "booking_ref_a.png",
        "rank": 20,
        "compartment": None,
        "capture": None,
        "reference_label": {"text": "Example Person A", "provenance": "operator", "verified": False},
        "size": (240, 300),
        "faces": [("p1", box(50, 60, 140, 175))],
    },
    {
        "filename": "northfield_surveillance_07.png",
        "rank": 50,
        "compartment": "op-northfield",
        "capture": {"local": "2026-10-17T08:15:00", "source": "operator"},
        "size": (480, 360),
        "faces": [("p1", box(90, 120, 60, 76)), ("p5", box(300, 110, 64, 80))],
    },
    {
        "filename": "selkirk_photo_02.png",
        "rank": 30,
        "compartment": "op-selkirk",
        "capture": None,
        "size": (320, 240),
        "faces": [("p1", box(120, 60, 70, 88))],
    },
    {
        "filename": "restricted_lobby.png",
        "rank": 50,
        "compartment": None,
        "capture": None,
        "size": (400, 300),
        "faces": [("p6", box(60, 80, 70, 88)), ("p2", box(250, 84, 66, 84))],
    },
    {
        "filename": "parking_far.png",
        "rank": 10,
        "compartment": None,
        "capture": {"local": "2026-10-18T21:05:00", "source": "exif"},
        "size": (480, 360),
        "faces": [("p1", box(330, 200, 18, 22))],  # 18 px wide: "low"
    },
]

# --- Probe pictures (what an investigator drops in) -------------------------
#
# Deliberately listed out of left-to-right order: the contract says the
# appliance sorts faces by box.x, and the tests check that it does.

PROBES = {
    "crowd": {
        "size": (480, 320),
        "faces": [("p1", box(150, 70, 74, 92)), ("p3", box(30, 80, 70, 88)),
                  ("p2", box(400, 120, 22, 28)), ("p6", box(270, 76, 72, 90))],
    },
    "single_p1": {"size": (240, 240), "faces": [("p1", box(70, 50, 100, 125))]},
    "no_face": {"size": (200, 150), "faces": []},
}

LOW_QUALITY_MIN_SIDE = 32  # a face narrower than this is "low"
SAME_FACE_NOISE = 0.08
LOW_QUALITY_NOISE = 0.55

# Calibration for the mock's synthetic vectors. A real appliance derives its
# bands from an eval set (UX plan §8.6); these are just plausible cut points.
CALIBRATION_ID = "cal-mock-1"
BANDS = [("strong", 0.85), ("possible", 0.60), ("weak", 0.35)]
MATCH_FLOOR = 0.35  # below this a face is not a candidate at all

FACE_PERMISSIONS = {
    "analyst": {"face.search"},
    "constable": {"face.search"},
    "clerk": set(),
}

MODEL_ID = "mock-drawn-faces"
