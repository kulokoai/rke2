"""Why a conversion failed, in words safe to show and to log.

A failed conversion used to say only "(1 errors)". Release builds compile the
sidecar's stderr out of the log (process.rs, spawn_stderr_pump), so that count
was all anyone ever saw, on any workstation, and nobody could tell an ffmpeg
problem from a memory problem from a bad file.

What crosses the boundary is held to the rule the sidecar's exception handler
already follows: the failure MODE, never the content.

* Video errors are the pipeline's own: ffmpeg, Whisper, frame extraction, or
  an exception's text. Paths are blanked (they carry a file name and a user
  name), and each message is cut short.
* Document (page) errors can quote what a page held, so only WHERE each one
  happened is reported - Docling's component and module - not its message.
"""

from __future__ import annotations

import re
from typing import Any, Iterable

MAX_MESSAGES = 3
MAX_CHARS = 200

# A Windows drive or UNC path, or a POSIX absolute path, up to whitespace or a
# quote. Over-matching is the safe direction: a blanked word costs nothing.
_PATH = re.compile(r"""(?:[A-Za-z]:[\\/]|\\\\|(?<![\w.])/(?=[^\s/]))[^\s'"<>|]*""")


def blank_paths(text: str, *known: str) -> str:
    """`text` with every path, and any `known` string (a file name), blanked."""
    # Short names are skipped: blanking "a" would shred the message, and a
    # name that short says nothing about anyone.
    for k in sorted({k for k in known if k and len(k) >= 4}, key=len, reverse=True):
        text = text.replace(k, "<file>")
    return _PATH.sub("<path>", text)


def _short(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= MAX_CHARS else text[: MAX_CHARS - 1] + "…"


def _where(err: Any) -> str:
    component = getattr(getattr(err, "component_type", None), "value",
                        getattr(err, "component_type", None))
    module = getattr(err, "module_name", None)
    return ":".join(str(p) for p in (component, module) if p) or "unknown stage"


def video_reasons(errors: Iterable[Any] | None, *known: str) -> str:
    """'; '-joined error messages, paths and `known` names blanked."""
    out = []
    for err in list(errors or [])[:MAX_MESSAGES]:
        msg = getattr(err, "error_message", None) or str(err)
        out.append(_short(blank_paths(str(msg), *known)))
    return "; ".join(out)


def page_reasons(errors: Iterable[Any] | None) -> str:
    """Where each error happened, de-duplicated with a count. No messages."""
    counts: dict[str, int] = {}
    for err in errors or []:
        w = _where(err)
        counts[w] = counts.get(w, 0) + 1
    return ", ".join(f"{w} ×{n}" if n > 1 else w for w, n in counts.items())
