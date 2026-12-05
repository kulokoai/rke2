"""Test support: run the sidecar with every file-WRITE open recorded.

CONFIDENTIAL. Patent application in preparation.

Not shipped (the runtime build skips ``test_*``) and collects no tests: it is
the program the suite launches in place of the sidecar when it needs to know
what the sidecar WROTE, not just what was left behind.

The leftover check (`temp_dir.rglob("*")` after a conversion) cannot see a
file that was written and then deleted. That is exactly the shape of the
hazard this client exists to avoid: Docling's ASR path spools a BytesIO to
``NamedTemporaryFile(delete=False)``, transcribes it, and unlinks it in a
``finally`` — gone before anyone looks, on disk while it runs, and orphaned
for good if the parent kills the child mid-transcription.

So this installs a Python audit hook before the sidecar's first line runs.
The ``open`` audit event fires for ``open()``, ``io.open()`` and ``os.open()``
alike (``tempfile`` uses ``os.open``), with the mode or flags, so every open
for writing in the sidecar's own process is appended to a log the test reads
afterwards. Child processes (ffmpeg, ffprobe) are not seen; the tests that
care confirm they write only to pipes.

    python test_support_write_audit.py <kuloko_prep_sidecar.py> <log path>
"""

import os
import runpy
import sys

if __name__ == "__main__":
    sidecar, log_path = sys.argv[1], sys.argv[2]
    _WRITE_FLAGS = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC
    _log = open(log_path, "a", buffering=1, encoding="utf-8")  # opened before the hook

    def _hook(event, args):
        if event != "open" or not args:
            return
        path = args[0]
        mode = args[1] if len(args) > 1 else None
        flags = args[2] if len(args) > 2 else None
        if isinstance(mode, str):
            writing = any(c in mode for c in "wax+")
        else:
            writing = isinstance(flags, int) and bool(flags & _WRITE_FLAGS)
        if writing and not isinstance(path, int):
            _log.write(f"{os.fsdecode(path)}\n")

    sys.addaudithook(_hook)
    sys.argv = [sidecar]
    sys.path.insert(0, os.path.dirname(os.path.abspath(sidecar)))
    runpy.run_path(sidecar, run_name="__main__")
