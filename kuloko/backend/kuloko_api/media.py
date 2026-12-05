"""WP-V4a — capture context for uploaded photos (Visual Media Search plan).

"Show me the yellow van on the evening of October 18" needs a real capture
time, and today the only timestamp the appliance stores is the upload time.
This module supplies it, and nothing else: no vision, no search.

Two inputs, one rule about which wins:

- **EXIF, read by the appliance from the bytes it received.** The appliance
  never takes a client's word for when a photo was taken — the desktop app
  may preview EXIF, but this parse of the received bytes is the authority
  (the same stance as the prep bypass re-hashing the source).
- **Operator context from the upload form** — case number, camera/location
  label, timezone, camera-clock correction, and an explicit capture time
  for files with no usable EXIF. Parsed FAIL-OPEN exactly like governance
  (governance.parse_upload_governance): an invalid value is ignored and
  surfaced in the audit row; ingestion never blocks on metadata.

Honesty rules (plan §3.3):
- every stored capture time records WHERE it came from (time and offset
  separately — "time from the camera, timezone from the operator");
- a camera time with no known offset is stored as local time with a NULL
  capture_ts. It is never silently assumed to be UTC or server time;
- no GPS coordinates or camera serials go into the audit log.

The EXIF reader is a bounded, dependency-free TIFF/IFD walk (JPEG APP1 and
PNG eXIf). It reads only the handful of tags below, caps entry counts, and
refuses IFD cycles; any malformation yields "no EXIF", never an exception.
"""

from __future__ import annotations

import re
import struct
from datetime import datetime, timedelta, timezone

from sqlalchemy import text

MEDIA_IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg")
# EXIF sits in the first APP1 segment of a JPEG (<= 64 KB) and before IDAT
# in a sane PNG; 4 MB of head covers both with room, without reading a
# multi-hundred-MB file into memory.
MEDIA_HEAD_BYTES = 4 * 1024 * 1024

MAX_CASE_LEN = 64
MAX_LABEL_LEN = 128
MAX_CLOCK_OFFSET_S = 7 * 24 * 3600   # a camera a week out is a data problem
_MAX_IFD_ENTRIES = 512
_MIN_YEAR, _MAX_YEAR = 1990, 2100

_OFFSET_RE = re.compile(r"^([+-])(\d{2}):?(\d{2})$")
_EXIF_DT_RE = re.compile(r"^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})")
_PRINTABLE_RE = re.compile(r"^[^\x00-\x1f\x7f]*$")


# ══════════════════════════════════════════════════════════════════════════
# EXIF
# ══════════════════════════════════════════════════════════════════════════

def _tiff_from_jpeg(data: bytes) -> bytes | None:
    if not data.startswith(b"\xff\xd8"):
        return None
    pos = 2
    while pos + 4 <= len(data):
        if data[pos] != 0xFF:
            return None
        marker = data[pos + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            pos += 2
            continue
        if marker in (0xDA, 0xD9):          # start of scan / end: no more metadata
            return None
        seg_len = struct.unpack(">H", data[pos + 2:pos + 4])[0]
        if seg_len < 2:
            return None
        body = data[pos + 4:pos + 2 + seg_len]
        if marker == 0xE1 and body.startswith(b"Exif\x00\x00"):
            return body[6:]
        pos += 2 + seg_len
    return None


def _tiff_from_png(data: bytes) -> bytes | None:
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return None
    pos = 8
    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        ctype = data[pos + 4:pos + 8]
        if ctype == b"eXIf":
            body = data[pos + 8:pos + 8 + length]
            return body[6:] if body.startswith(b"Exif\x00\x00") else body
        if ctype == b"IEND":
            return None
        pos += 12 + length
    return None


class _Tiff:
    _SIZES = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8}

    def __init__(self, buf: bytes):
        if buf[:2] == b"II":
            self.e = "<"
        elif buf[:2] == b"MM":
            self.e = ">"
        else:
            raise ValueError("not TIFF")
        if struct.unpack(self.e + "H", buf[2:4])[0] != 42:
            raise ValueError("bad TIFF magic")
        self.buf = buf
        self.ifd0 = struct.unpack(self.e + "I", buf[4:8])[0]
        self.seen: set[int] = set()

    def ifd(self, offset: int) -> dict[int, object]:
        """tag -> decoded value for one IFD. Bounded; cycles refused."""
        if offset in self.seen or offset <= 0 or offset + 2 > len(self.buf):
            return {}
        self.seen.add(offset)
        count = struct.unpack(self.e + "H", self.buf[offset:offset + 2])[0]
        out: dict[int, object] = {}
        for i in range(min(count, _MAX_IFD_ENTRIES)):
            at = offset + 2 + 12 * i
            if at + 12 > len(self.buf):
                break
            tag, typ, n = struct.unpack(self.e + "HHI", self.buf[at:at + 8])
            size = self._SIZES.get(typ)
            if size is None or n == 0 or n > 4096:
                continue
            total = size * n
            if total <= 4:
                raw = self.buf[at + 8:at + 8 + total]
            else:
                ptr = struct.unpack(self.e + "I", self.buf[at + 8:at + 12])[0]
                if ptr + total > len(self.buf):
                    continue
                raw = self.buf[ptr:ptr + total]
            out[tag] = self._decode(typ, n, raw)
        return out

    def _decode(self, typ: int, n: int, raw: bytes) -> object:
        if typ == 2:
            return raw.split(b"\x00", 1)[0].decode("latin-1").strip()
        if typ == 3:
            return list(struct.unpack(self.e + "H" * n, raw))
        if typ in (4, 9):
            return list(struct.unpack(self.e + ("I" if typ == 4 else "i") * n, raw))
        if typ in (5, 10):
            vals = struct.unpack(self.e + ("I" if typ == 5 else "i") * (2 * n), raw)
            return [vals[i] / vals[i + 1] if vals[i + 1] else None
                    for i in range(0, len(vals), 2)]
        return raw


def _exif_datetime(value: object) -> datetime | None:
    m = _EXIF_DT_RE.match(value) if isinstance(value, str) else None
    if not m:
        return None
    try:
        dt = datetime(*(int(g) for g in m.groups()))
    except ValueError:
        return None
    return dt if _MIN_YEAR <= dt.year <= _MAX_YEAR else None


def _offset_minutes(value: object) -> int | None:
    m = _OFFSET_RE.match(value.strip()) if isinstance(value, str) else None
    if not m:
        return None
    sign, hh, mm = m.groups()
    minutes = int(hh) * 60 + int(mm)
    if minutes > 14 * 60 or int(mm) >= 60:
        return None
    return -minutes if sign == "-" else minutes


def _gps_coord(values: object, ref: object) -> float | None:
    if not isinstance(values, list) or len(values) != 3 or None in values:
        return None
    deg = values[0] + values[1] / 60 + values[2] / 3600
    if isinstance(ref, str) and ref.upper() in ("S", "W"):
        deg = -deg
    return round(deg, 7)


def _clean_text(value: object, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not value or not _PRINTABLE_RE.match(value):
        return None
    return value[:limit]


def read_exif(data: bytes) -> dict:
    """The capture facts EXIF holds, or {} when there are none (or the block
    is malformed). Keys: taken_at (naive datetime), offset_min, make, model,
    gps_lat, gps_lon, width, height — each only when present and sane."""
    tiff = _tiff_from_jpeg(data) or _tiff_from_png(data)
    if not tiff:
        return {}
    try:
        t = _Tiff(tiff)
        ifd0 = t.ifd(t.ifd0)
        exif = t.ifd(ifd0[0x8769][0]) if isinstance(ifd0.get(0x8769), list) else {}
        gps = t.ifd(ifd0[0x8825][0]) if isinstance(ifd0.get(0x8825), list) else {}
    except (ValueError, struct.error, IndexError):
        return {}

    out: dict = {}
    # DateTimeOriginal, else DateTimeDigitized. IFD0 DateTime (0x0132) is the
    # last-MODIFIED time and is deliberately not a capture time.
    for tag, off_tag in ((0x9003, 0x9011), (0x9004, 0x9012)):
        taken = _exif_datetime(exif.get(tag))
        if taken is not None:
            out["taken_at"] = taken
            offset = _offset_minutes(exif.get(off_tag))
            if offset is None:
                offset = _offset_minutes(exif.get(0x9010))   # OffsetTime
            if offset is not None:
                out["offset_min"] = offset
            break
    for key, tag in (("make", 0x010F), ("model", 0x0110)):
        val = _clean_text(ifd0.get(tag), MAX_LABEL_LEN)
        if val:
            out[key] = val
    lat = _gps_coord(gps.get(0x0002), gps.get(0x0001))
    lon = _gps_coord(gps.get(0x0004), gps.get(0x0003))
    if lat is not None and lon is not None and abs(lat) <= 90 and abs(lon) <= 180:
        out["gps_lat"], out["gps_lon"] = lat, lon
    for key, tag in (("width", 0xA002), ("height", 0xA003)):
        val = exif.get(tag)
        if isinstance(val, list) and val and isinstance(val[0], int) and val[0] > 0:
            out[key] = val[0]
    return out


def image_dimensions(data: bytes) -> tuple[int, int] | None:
    """Pixel size from the PNG IHDR / JPEG SOF header; None if unreadable."""
    if data.startswith(b"\x89PNG\r\n\x1a\n") and data[12:16] == b"IHDR":
        w, h = struct.unpack(">II", data[16:24])
        return (w, h) if w and h else None
    if not data.startswith(b"\xff\xd8"):
        return None
    pos = 2
    while pos + 9 <= len(data):
        if data[pos] != 0xFF:
            return None
        marker = data[pos + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            pos += 2
            continue
        if marker in (0xDA, 0xD9):
            return None
        seg_len = struct.unpack(">H", data[pos + 2:pos + 4])[0]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                      0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            h, w = struct.unpack(">HH", data[pos + 5:pos + 9])
            return (w, h) if w and h else None
        if seg_len < 2:
            return None
        pos += 2 + seg_len
    return None


# ══════════════════════════════════════════════════════════════════════════
# Operator context (fail-open, the governance idiom)
# ══════════════════════════════════════════════════════════════════════════

def parse_timezone(value: str) -> tuple[str, object] | None:
    """('America/Toronto', tzinfo) or ('-04:00', tzinfo), else None.
    IANA names need the zone database in the image; a fixed offset never
    does, so it is the always-available fallback."""
    value = value.strip()
    m = _OFFSET_RE.match(value)
    if m:
        minutes = _offset_minutes(value)
        if minutes is None:
            return None
        sign = "-" if minutes < 0 else "+"
        label = f"{sign}{abs(minutes) // 60:02d}:{abs(minutes) % 60:02d}"
        return label, timezone(timedelta(minutes=minutes))
    if not re.fullmatch(r"[A-Za-z_]+(/[A-Za-z0-9_+\-]+){0,2}", value):
        return None
    try:
        from zoneinfo import ZoneInfo
        return value, ZoneInfo(value)
    except Exception:  # noqa: BLE001 — unknown name OR no zone database
        return None


def parse_upload_media(*, case_number: str | None, camera_label: str | None,
                       timezone_name: str | None, clock_offset_s: str | None,
                       captured_at: str | None) -> tuple[dict, dict]:
    """(fields, ignored). Only PROVIDED, valid fields appear in `fields`;
    each rejected one is named in `ignored` with a reason (audit detail)."""
    fields: dict = {}
    ignored: dict = {}

    def provided(v: str | None) -> bool:
        return v is not None and v.strip() != ""

    for key, raw, limit in (("case_number", case_number, MAX_CASE_LEN),
                            ("camera_label", camera_label, MAX_LABEL_LEN)):
        if not provided(raw):
            continue
        val = raw.strip()
        if len(val) > limit:
            ignored[key] = f"longer than {limit} characters"
        elif not _PRINTABLE_RE.match(val):
            ignored[key] = "control characters"
        else:
            fields[key] = val

    if provided(timezone_name):
        tz = parse_timezone(timezone_name)
        if tz is None:
            ignored["timezone"] = "unknown timezone"
        else:
            fields["timezone"] = tz[0]

    if provided(clock_offset_s):
        try:
            secs = int(clock_offset_s.strip())
        except ValueError:
            ignored["clock_offset_s"] = "not a whole number of seconds"
        else:
            if abs(secs) > MAX_CLOCK_OFFSET_S:
                ignored["clock_offset_s"] = "more than 7 days"
            else:
                fields["clock_offset_s"] = secs

    if provided(captured_at):
        try:
            dt = datetime.fromisoformat(captured_at.strip())
        except ValueError:
            ignored["captured_at"] = "not an ISO 8601 date-time"
        else:
            if not (_MIN_YEAR <= dt.year <= _MAX_YEAR):
                ignored["captured_at"] = "year out of range"
            else:
                fields["captured_at"] = dt.isoformat()
    return fields, ignored


def resolve_capture(exif: dict, ctx: dict) -> dict:
    """Decide the stored capture time. `ctx` is the MERGED operator context
    (stored row + this upload's fields). Returns the capture_* columns.

    Precedence: an operator-entered capture time, else the camera's EXIF
    time (corrected by the operator's clock offset). The UTC offset comes
    from the file when EXIF carries one, else from the operator's timezone,
    else it stays unknown and capture_ts stays NULL."""
    tz = parse_timezone(ctx["timezone"]) if ctx.get("timezone") else None

    def offset_for(local: datetime) -> int | None:
        if tz is None:
            return None
        delta = local.replace(tzinfo=tz[1]).utcoffset()
        return int(delta.total_seconds() // 60) if delta is not None else None

    local: datetime | None = None
    offset: int | None = None
    time_source = offset_source = None

    if ctx.get("captured_at"):
        dt = datetime.fromisoformat(ctx["captured_at"])
        time_source = "operator"
        if dt.tzinfo is not None:
            offset = int(dt.utcoffset().total_seconds() // 60)
            local, offset_source = dt.replace(tzinfo=None), "operator"
        else:
            local = dt
            offset = offset_for(local)
            offset_source = "operator" if offset is not None else None
    elif exif.get("taken_at"):
        local = exif["taken_at"] + timedelta(seconds=ctx.get("clock_offset_s") or 0)
        time_source = "exif"
        if "offset_min" in exif:
            offset, offset_source = exif["offset_min"], "exif"
        else:
            offset = offset_for(local)
            offset_source = "operator" if offset is not None else None

    capture_ts = None
    if local is not None and offset is not None:
        capture_ts = (local - timedelta(minutes=offset)).replace(tzinfo=timezone.utc)
    return {
        "capture_local": local,
        "capture_utc_offset_min": offset,
        "capture_ts": capture_ts,
        "capture_time_source": time_source or "unknown",
        "capture_offset_source": offset_source,
    }


# ══════════════════════════════════════════════════════════════════════════
# Persistence
# ══════════════════════════════════════════════════════════════════════════

_OPERATOR_KEYS = ("case_number", "camera_label", "timezone", "clock_offset_s",
                  "captured_at")


async def media_row(conn, document_name: str) -> dict | None:
    row = (
        await conn.execute(
            text("SELECT * FROM media_assets WHERE document_name = :n"),
            {"n": document_name},
        )
    ).mappings().first()
    return dict(row) if row else None


async def media_upsert(conn, *, document_name: str, sha256: str, data: bytes,
                       fields: dict, actor_id) -> dict:
    """Write the media row for one uploaded photo; returns an audit summary.

    EXIF-derived columns describe THESE bytes and are rewritten on every
    upload. Operator columns follow the governance idiom: only provided
    fields are written; a re-upload without them keeps what was stored,
    and the capture time is re-resolved against the merged context."""
    prev = await media_row(conn, document_name) or {}
    ctx = {k: prev.get(k) for k in _OPERATOR_KEYS}
    ctx.update(fields)

    exif = read_exif(data)
    dims = image_dimensions(data)
    cap = resolve_capture(exif, ctx)

    await conn.execute(
        text(
            "INSERT INTO media_assets (document_name, sha256, media_kind, "
            "width, height, capture_local, capture_utc_offset_min, capture_ts, "
            "capture_time_source, capture_offset_source, camera_make, "
            "camera_model, gps_lat, gps_lon, case_number, camera_label, "
            "timezone, clock_offset_s, captured_at, updated_by) "
            "VALUES (:n, :sha, 'image', :w, :h, :local, :off, :ts, :tsrc, "
            ":osrc, :make, :model, :lat, :lon, :case, :label, :tz, :clock, "
            ":cap, :uid) "
            "ON CONFLICT (document_name) DO UPDATE SET "
            "sha256 = EXCLUDED.sha256, media_kind = EXCLUDED.media_kind, "
            "width = EXCLUDED.width, height = EXCLUDED.height, "
            "capture_local = EXCLUDED.capture_local, "
            "capture_utc_offset_min = EXCLUDED.capture_utc_offset_min, "
            "capture_ts = EXCLUDED.capture_ts, "
            "capture_time_source = EXCLUDED.capture_time_source, "
            "capture_offset_source = EXCLUDED.capture_offset_source, "
            "camera_make = EXCLUDED.camera_make, "
            "camera_model = EXCLUDED.camera_model, "
            "gps_lat = EXCLUDED.gps_lat, gps_lon = EXCLUDED.gps_lon, "
            "case_number = EXCLUDED.case_number, "
            "camera_label = EXCLUDED.camera_label, "
            "timezone = EXCLUDED.timezone, "
            "clock_offset_s = EXCLUDED.clock_offset_s, "
            "captured_at = EXCLUDED.captured_at, "
            "updated_by = EXCLUDED.updated_by, updated_at = now()"
        ),
        {"n": document_name, "sha": sha256,
         "w": dims[0] if dims else exif.get("width"),
         "h": dims[1] if dims else exif.get("height"),
         "local": cap["capture_local"], "off": cap["capture_utc_offset_min"],
         "ts": cap["capture_ts"], "tsrc": cap["capture_time_source"],
         "osrc": cap["capture_offset_source"],
         "make": exif.get("make"), "model": exif.get("model"),
         "lat": exif.get("gps_lat"), "lon": exif.get("gps_lon"),
         "case": ctx.get("case_number"), "label": ctx.get("camera_label"),
         "tz": ctx.get("timezone"), "clock": ctx.get("clock_offset_s"),
         "cap": ctx.get("captured_at"), "uid": str(actor_id)},
    )
    # Audit summary: provenance only — no coordinates, no camera identity.
    return {"capture_time_source": cap["capture_time_source"],
            "capture_offset_source": cap["capture_offset_source"],
            "capture_ts_known": cap["capture_ts"] is not None,
            "gps_present": "gps_lat" in exif,
            "operator_fields": sorted(fields)}
