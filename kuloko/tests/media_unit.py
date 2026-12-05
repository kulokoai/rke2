"""Pure unit tests for WP-V4a photo capture context (no DB, no network).

Run from repo root, or inside the api container:

    python tests/media_unit.py
    docker exec -i kuloko-api python - < tests/media_unit.py

The EXIF blocks are built byte-by-byte here, so the test pins the parser to
the TIFF/EXIF layout itself rather than to whichever library wrote a
sample file.
"""

from __future__ import annotations

import struct
import sys
import zlib
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from kuloko_api.media import (  # noqa: E402
    image_dimensions,
    parse_timezone,
    parse_upload_media,
    read_exif,
    resolve_capture,
)

CHECKS = 0


def check(cond: bool, msg: str) -> None:
    global CHECKS
    CHECKS += 1
    if not cond:
        raise SystemExit(f"FAIL: {msg}")


# ── EXIF builders ─────────────────────────────────────────────────────────

def _ifd(entries: list[tuple[int, int, int, bytes]], start: int, e: str,
         next_ifd: int = 0) -> tuple[bytes, bytes]:
    """(ifd bytes, overflow data) for an IFD placed at `start`."""
    table = struct.pack(e + "H", len(entries))
    data_at = start + 2 + 12 * len(entries) + 4
    overflow = b""
    for tag, typ, count, raw in entries:
        if len(raw) <= 4:
            table += struct.pack(e + "HHI", tag, typ, count) + raw.ljust(4, b"\x00")
        else:
            table += struct.pack(e + "HHII", tag, typ, count, data_at + len(overflow))
            overflow += raw
    table += struct.pack(e + "I", next_ifd)
    return table, overflow


def ascii_(s: str) -> tuple[int, bytes]:
    b = s.encode() + b"\x00"
    return len(b), b


def tiff(*, taken: str | None = "2026:10:18 19:42:10", offset: str | None = None,
         make: str = "Hikvision", model: str = "DS-2CD2143",
         gps: tuple | None = None, big_endian: bool = False,
         ifd_cycle: bool = False) -> bytes:
    e = ">" if big_endian else "<"
    head = (b"MM" if big_endian else b"II") + struct.pack(e + "HI", 42, 8)

    exif_entries = []
    if taken:
        n, raw = ascii_(taken)
        exif_entries.append((0x9003, 2, n, raw))
    if offset:
        n, raw = ascii_(offset)
        exif_entries.append((0x9011, 2, n, raw))
    exif_entries.append((0xA002, 4, 1, struct.pack(e + "I", 1920)))
    exif_entries.append((0xA003, 4, 1, struct.pack(e + "I", 1080)))

    gps_entries = []
    if gps:
        lat, lat_ref, lon, lon_ref = gps
        def rat3(d, m, s):
            return struct.pack(e + "IIIIII", d, 1, m, 1, int(s * 100), 100)
        gps_entries = [(0x0001, 2, 2, lat_ref.encode() + b"\x00"),
                       (0x0002, 5, 3, rat3(*lat)),
                       (0x0003, 2, 2, lon_ref.encode() + b"\x00"),
                       (0x0004, 5, 3, rat3(*lon))]

    mk_n, mk = ascii_(make)
    md_n, md = ascii_(model)
    n0 = 4 if gps else 3
    ifd0_size = 2 + 12 * n0 + 4
    ifd0_overflow = len(mk) + len(md)
    exif_at = 8 + ifd0_size + ifd0_overflow
    exif_size = 2 + 12 * len(exif_entries) + 4
    exif_tbl_probe, exif_over_probe = _ifd(exif_entries, exif_at, e)
    gps_at = exif_at + len(exif_tbl_probe) + len(exif_over_probe)

    ifd0_entries = [(0x010F, 2, mk_n, mk), (0x0110, 2, md_n, md),
                    (0x8769, 4, 1, struct.pack(e + "I", 8 if ifd_cycle else exif_at))]
    if gps:
        ifd0_entries.append((0x8825, 4, 1, struct.pack(e + "I", gps_at)))
    t0, o0 = _ifd(ifd0_entries, 8, e)
    assert len(t0) == ifd0_size and len(o0) == ifd0_overflow
    te, oe = _ifd(exif_entries, exif_at, e)
    assert len(te) == exif_size
    out = head + t0 + o0 + te + oe
    if gps:
        tg, og = _ifd(gps_entries, gps_at, e)
        out += tg + og
    return out


def jpeg(tiff_bytes: bytes | None, w: int = 1920, h: int = 1080) -> bytes:
    out = b"\xff\xd8"
    out += b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00" + b"\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    if tiff_bytes is not None:
        body = b"Exif\x00\x00" + tiff_bytes
        out += b"\xff\xe1" + struct.pack(">H", len(body) + 2) + body
    sof = struct.pack(">BHHB", 8, h, w, 3) + b"\x01\x22\x00\x02\x11\x01\x03\x11\x01"
    out += b"\xff\xc0" + struct.pack(">H", len(sof) + 2) + sof
    out += b"\xff\xda" + struct.pack(">H", 8) + b"\x01\x01\x00\x00\x3f\x00"
    return out + b"\x00" * 32 + b"\xff\xd9"


def png(tiff_bytes: bytes | None, w: int = 640, h: int = 480) -> bytes:
    def chunk(t: bytes, d: bytes) -> bytes:
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    out = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    if tiff_bytes is not None:
        out += chunk(b"eXIf", tiff_bytes)
    return out + chunk(b"IDAT", zlib.compress(b"\x00" * 10)) + chunk(b"IEND", b"")


# ── tests ─────────────────────────────────────────────────────────────────

def test_read_exif() -> None:
    ex = read_exif(jpeg(tiff(offset="-04:00")))
    check(ex.get("taken_at") == datetime(2026, 10, 18, 19, 42, 10), "jpeg taken_at")
    check(ex.get("offset_min") == -240, "jpeg OffsetTimeOriginal")
    check(ex.get("make") == "Hikvision" and ex.get("model") == "DS-2CD2143", "make/model")
    check(ex.get("width") == 1920 and ex.get("height") == 1080, "exif pixel dims")

    ex = read_exif(jpeg(tiff(big_endian=True)))
    check(ex.get("taken_at") == datetime(2026, 10, 18, 19, 42, 10), "big-endian TIFF")
    check("offset_min" not in ex, "no offset tag -> no offset")

    ex = read_exif(png(tiff()))
    check(ex.get("taken_at") == datetime(2026, 10, 18, 19, 42, 10), "png eXIf")

    ex = read_exif(jpeg(tiff(gps=((43, 39, 12.5), "N", (79, 22, 59.0), "W"))))
    check(abs(ex["gps_lat"] - 43.6534722) < 1e-6, f"gps lat {ex.get('gps_lat')}")
    check(abs(ex["gps_lon"] + 79.3830556) < 1e-6, f"gps lon (W negative) {ex.get('gps_lon')}")

    check(read_exif(jpeg(None)) == {}, "jpeg without EXIF -> {}")
    check(read_exif(png(None)) == {}, "png without eXIf -> {}")
    check(read_exif(jpeg(tiff(taken=None))).get("taken_at") is None, "no DateTimeOriginal")
    check(read_exif(jpeg(tiff(taken="0000:00:00 00:00:00"))).get("taken_at") is None,
          "zeroed camera date is not a date")
    check(read_exif(jpeg(tiff(taken="1970:01:01 00:00:00"))).get("taken_at") is None,
          "epoch default is out of range")


def test_hostile_input() -> None:
    check(read_exif(jpeg(tiff(ifd_cycle=True))).get("make") == "Hikvision",
          "IFD cycle: refused, no hang, IFD0 still read")
    good = jpeg(tiff())
    for cut in range(0, len(good), 7):            # every truncation point
        read_exif(good[:cut])
        image_dimensions(good[:cut])
    check(True, "truncated JPEGs never raise")
    garbage = bytes((i * 37) % 256 for i in range(5000))
    check(read_exif(b"\xff\xd8" + garbage) == {}, "garbage after SOI -> {}")
    check(read_exif(b"\x89PNG\r\n\x1a\n" + garbage) == {}, "garbage PNG -> {}")
    bad_tiff = b"Exif\x00\x00II*\x00" + struct.pack("<I", 0xFFFFFFF0)
    hostile = b"\xff\xd8\xff\xe1" + struct.pack(">H", len(bad_tiff) + 2) + bad_tiff
    check(read_exif(hostile) == {}, "IFD offset past the end -> {}")


def test_dimensions() -> None:
    check(image_dimensions(jpeg(None, 4000, 3000)) == (4000, 3000), "jpeg SOF dims")
    check(image_dimensions(png(None, 640, 480)) == (640, 480), "png IHDR dims")
    check(image_dimensions(b"not an image") is None, "unknown -> None")


def test_parse_upload_media() -> None:
    f, ig = parse_upload_media(case_number=" 26-4471 ", camera_label="Elm St gas station",
                               timezone_name="-04:00", clock_offset_s="-600",
                               captured_at=None)
    check(f == {"case_number": "26-4471", "camera_label": "Elm St gas station",
                "timezone": "-04:00", "clock_offset_s": -600}, f"valid fields {f}")
    check(ig == {}, "nothing ignored")

    f, ig = parse_upload_media(case_number="x" * 65, camera_label="cam\x07",
                               timezone_name="Mars/Olympus", clock_offset_s="ten",
                               captured_at="last tuesday")
    check(f == {}, "all invalid -> no fields")
    check(set(ig) == {"case_number", "camera_label", "timezone", "clock_offset_s",
                      "captured_at"}, f"each invalid field named {ig}")

    f, ig = parse_upload_media(case_number="", camera_label=None, timezone_name="  ",
                               clock_offset_s=None, captured_at=None)
    check(f == {} and ig == {}, "blank means absent, not invalid")

    f, ig = parse_upload_media(case_number=None, camera_label=None, timezone_name=None,
                               clock_offset_s=str(8 * 24 * 3600), captured_at="1899-01-01T00:00")
    check(set(ig) == {"clock_offset_s", "captured_at"}, "range limits")

    check(parse_timezone("+0530")[0] == "+05:30", "compact offset normalised")
    check(parse_timezone("+15:00") is None, "offset beyond +14:00 refused")


def test_resolve_capture() -> None:
    taken = datetime(2026, 10, 18, 19, 42, 10)

    r = resolve_capture({"taken_at": taken, "offset_min": -240}, {})
    check(r["capture_time_source"] == "exif" and r["capture_offset_source"] == "exif",
          "time and offset both from the file")
    check(r["capture_ts"] == datetime(2026, 10, 18, 23, 42, 10, tzinfo=timezone.utc),
          f"UTC instant {r['capture_ts']}")

    r = resolve_capture({"taken_at": taken}, {})
    check(r["capture_local"] == taken and r["capture_ts"] is None,
          "no offset anywhere -> local time kept, UTC unknown (never assumed)")
    check(r["capture_offset_source"] is None, "offset source stays NULL")

    r = resolve_capture({"taken_at": taken}, {"timezone": "-04:00", "clock_offset_s": -600})
    check(r["capture_local"] == datetime(2026, 10, 18, 19, 32, 10), "clock correction applied")
    check(r["capture_offset_source"] == "operator", "offset from the operator")
    check(r["capture_ts"] == datetime(2026, 10, 18, 23, 32, 10, tzinfo=timezone.utc),
          "corrected local + operator offset -> UTC")

    r = resolve_capture({"taken_at": taken, "offset_min": 0}, {"timezone": "-04:00"})
    check(r["capture_utc_offset_min"] == 0, "the file's own offset beats the operator's")

    r = resolve_capture({"taken_at": taken},
                        {"captured_at": "2026-10-18T20:05:00-04:00", "clock_offset_s": 999})
    check(r["capture_time_source"] == "operator", "operator time wins over EXIF")
    check(r["capture_local"] == datetime(2026, 10, 18, 20, 5),
          "operator time is NOT clock-corrected")
    check(r["capture_ts"] == datetime(2026, 10, 19, 0, 5, tzinfo=timezone.utc),
          "operator aware time -> UTC")

    r = resolve_capture({}, {})
    check(r["capture_time_source"] == "unknown" and r["capture_local"] is None,
          "no EXIF, no operator time -> unknown")

    if parse_timezone("America/Toronto") is not None:
        r = resolve_capture({"taken_at": taken}, {"timezone": "America/Toronto"})
        check(r["capture_utc_offset_min"] == -240, "Oct 18 in Toronto is EDT (-04:00)")
        r = resolve_capture({"taken_at": datetime(2026, 12, 18, 19, 0)},
                            {"timezone": "America/Toronto"})
        check(r["capture_utc_offset_min"] == -300, "Dec 18 in Toronto is EST (-05:00)")
    else:
        print("NOTE: no IANA zone database here; named-zone checks skipped "
              "(fixed offsets always work)")


def emit_fixture(kind: str) -> None:
    """`--emit-fixture <kind>`: print one fixture photo as base64 and exit —
    docs/checkpoint_wp_v4a.sh uploads these, so the live check and this unit
    test use the very same bytes."""
    import base64
    fixtures = {
        "exif-offset": lambda: jpeg(tiff(offset="-04:00",
                                         gps=((43, 39, 12.5), "N", (79, 22, 59.0), "W"))),
        "exif-local": lambda: jpeg(tiff()),
        "no-exif": lambda: png(None),
    }
    sys.stdout.write(base64.b64encode(fixtures[kind]()).decode())


def main() -> None:
    if len(sys.argv) == 3 and sys.argv[1] == "--emit-fixture":
        emit_fixture(sys.argv[2])
        return
    test_read_exif()
    test_hostile_input()
    test_dimensions()
    test_parse_upload_media()
    test_resolve_capture()
    print(f"PASS: media_unit ({CHECKS} checks)")


if __name__ == "__main__":
    main()
