"""WP-V5 (V5-β) — a video as timed text, for the existing chunker.

The appliance's hand-off is Markdown into the flow's `extract + chunk`, and
Markdown drops every time a Docling document holds. So the times go into the
text itself: one entry per moment, each starting with its time from the start
of the video, separated by blank lines (the chunker's block boundary). The
chunker, embeddings, BM25, the compartment predicate and citations then work
unchanged, and an answer can quote "00:01:14". Playback (WP-F3M) reads the
same ``[HH:MM:SS]`` marks back out of a cited chunk.

Every entry is kept under ``MAX_ENTRY`` characters - inside the chunker's
1800-character chunk - so no chunk ever starts mid-entry without its time.
Deterministic: the same items and descriptions give the same text, byte for
byte, which is what lets the desktop path and the container path be compared.
"""

from __future__ import annotations

import re

from .video_profile import VideoItem

MAX_ENTRY = 1500
SCENE_LABEL = "Scene (AI-written description, verify against the video)"
MOTION_LABEL = "Movement (AI-written description, verify against the video)"
NO_DESCRIPTION = "(no description available)"
FACE_ENTRY = "A face is visible."

_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def clock(seconds: float) -> str:
    whole = int(seconds)
    return f"{whole // 3600:02d}:{whole % 3600 // 60:02d}:{whole % 60:02d}"


def _split(text: str, room: int) -> list[str]:
    """Text in parts of at most ``room`` characters: at sentence ends where it
    can, at spaces where a sentence is too long, hard only for a single word."""
    text = " ".join(text.split())
    if len(text) <= room:
        return [text] if text else []
    parts: list[str] = []
    current = ""
    for piece in _SENTENCE.split(text):
        while len(piece) > room:
            cut = piece.rfind(" ", 0, room)
            cut = cut if cut > 0 else room
            head, piece = piece[:cut].strip(), piece[cut:].strip()
            if current:
                parts.append(current)
                current = ""
            parts.append(head)
        joined = f"{current} {piece}".strip()
        if len(joined) <= room:
            current = joined
        else:
            parts.append(current)
            current = piece
    if current:
        parts.append(current)
    return parts


def _entries(mark: str, label: str, text: str) -> list[str]:
    prefix = f"{mark} {label}: " if label else f"{mark} "
    return [prefix + part for part in _split(text, MAX_ENTRY - len(prefix))]


def render(name: str, items: list[VideoItem], descriptions: dict[int, str | None]) -> str:
    """The video's timed text. ``descriptions`` maps an item's index in
    ``items`` to its frame's description (None when it could not be made)."""
    # No length: the document knows only its last moment, not where the
    # video ends, and a wrong length would be worse than none.
    out = [f"Video: {name}"]
    last_screen_text = None
    for n, item in enumerate(items):
        at = f"[{clock(item.start)}]"
        if item.kind == "speech":
            text = item.text.strip()
            if text:
                out += _entries(f"[{clock(item.start)}-{clock(item.end)}]", "Speech", text)
        elif item.kind == "text":
            text = " ".join(item.text.split())
            # A sign in shot for an hour is read off every frame: say it when
            # it changes, not 120 times.
            if text and text != last_screen_text:
                out += _entries(at, "Text on screen", text)
                last_screen_text = text
        elif item.kind == "face":
            out.append(f"{at} {FACE_ENTRY}")
        else:
            label = MOTION_LABEL if item.kind == "motion" else SCENE_LABEL
            description = (descriptions.get(n) or "").strip()
            if description:
                out += _entries(at, label, description)
            else:
                out.append(f"{at} {label.split(' (')[0]} {NO_DESCRIPTION}")
    return "\n\n".join(out) + "\n"
