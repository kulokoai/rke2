"""Frame captions on the workstation (video profile v3).

Until v3 every frame of a video was described on the appliance, one at a time
through pre-ingest's /v1/describe-image, after the workstation had done
everything else: about 2.6 s a frame on the lab appliance, so minutes per
video with the workstation's GPU idle. Now a workstation whose runtime carries
the vision model, and which has a usable NVIDIA GPU, describes each frame
itself and writes the text into the frame's ``meta.description``; the
appliance skips those frames (backend/kuloko_api/video_queue.py).

The caption must be the one the appliance would have written, so everything
that shapes it comes from the published profile: the model
(``caption_model``), the prompt, ``caption_max_edge``, ``caption_num_ctx``,
``caption_num_predict``, temperature 0, and the same response checks as
pre-ingest/images.py. The image is the frame's own JPEG - the bytes the
appliance would have received - turned into a PNG, as pre-ingest does.

The model runs in the runtime's own Ollama (the ``vision`` piece:
``ollama\\ollama.exe`` and ``models\\``, the same weights the appliance pulls),
started on demand on 127.0.0.1 at a free port, never reachable from another
computer, with no pull and no prune. It is tied to this process with a Windows
job object, so a sidecar that is stopped or killed takes it along, GPU memory
included.

Captions are optional by design. No vision piece, another model, no GPU, a
model that fails or is too slow: the frames without a caption are described
on the appliance, as they always were, and the reason is reported
(``LAST``, carried in the response by compute.runtime_info). Never a failure
of the video.
"""

from __future__ import annotations

import base64
import io
import json
import os
import socket
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

VISION_ENV_VAR = "KULOKO_PREP_VISION"

#: pre-ingest's own per-image limit (IMAGE_INGEST_TIMEOUT_SECONDS).
PER_FRAME_TIMEOUT_S = 120.0
#: A frame that fails is skipped and left to the appliance. This many in a
#: row means the model, not the frame, is the problem: the rest go too.
MAX_FAILURES_IN_A_ROW = 3
#: There is no fixed budget for a video: every frame is described here, so the
#: appliance stays lean. The only stop in time is the caller's ``deadline``
#: (kuloko_video.caption_deadline), set inside the desktop app's own limit
#: for the video, which would otherwise kill the sidecar and send the whole
#: video to the appliance.
#: The model stays loaded between one video's frames, and is unloaded after.
_KEEP_ALIVE = "5m"
#: Ollama's own GPU discovery can take a minute on a busy machine.
_START_TIMEOUT_S = 120.0
#: Loading the model from disk onto the GPU, before the first frame: measured
#: at 62 s on a laptop short of free memory (2026-11-08), so the per-frame
#: limit must not include it.
_LOAD_TIMEOUT_S = 600.0

#: What the last video's captioning did, for the response (compute.py).
LAST: dict[str, Any] | None = None

_server: "_Server | None" = None
_job_handle = None


def _root() -> Path | None:
    root = os.environ.get(VISION_ENV_VAR, "")
    return Path(root) if root else None


def _exe(root: Path) -> Path:
    return root / "ollama" / ("ollama.exe" if os.name == "nt" else "ollama")


def _manifest(root: Path, model: str) -> Path:
    name, _, tag = model.partition(":")
    return (root / "models" / "manifests" / "registry.ollama.ai" / "library"
            / name / (tag or "latest"))


def unavailable_reason(s: dict[str, Any]) -> str | None:
    """Why this computer will not caption frames, or None. Words for a log."""
    root = _root()
    if root is None:
        return "this runtime has no vision model"
    if not _exe(root).is_file():
        return "the runtime's vision piece has no Ollama"
    if not _manifest(root, s["caption_model"]).is_file():
        return f"the runtime's vision piece does not hold {s['caption_model']}"
    try:
        import torch

        if not (torch.backends.cuda.is_built() and torch.cuda.is_available()):
            return "no usable NVIDIA GPU"
    except Exception:  # noqa: BLE001
        return "no usable NVIDIA GPU"
    return None


# --------------------------------------------------------------------------
# The private Ollama
# --------------------------------------------------------------------------

def _kill_with_this_process(proc: subprocess.Popen) -> None:
    """Put ``proc`` in a job object that dies with this process. Windows
    only; elsewhere (tests) the atexit hook is all there is."""
    global _job_handle
    if os.name != "nt":
        return
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateJobObjectW.restype = wintypes.HANDLE
    k32.CreateJobObjectW.argtypes = (ctypes.c_void_p, wintypes.LPCWSTR)
    k32.SetInformationJobObject.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p,
                                            wintypes.DWORD)
    k32.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)

    class _Basic(ctypes.Structure):
        _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64),
                    ("PerJobUserTimeLimit", ctypes.c_int64),
                    ("LimitFlags", wintypes.DWORD),
                    ("MinimumWorkingSetSize", ctypes.c_size_t),
                    ("MaximumWorkingSetSize", ctypes.c_size_t),
                    ("ActiveProcessLimit", wintypes.DWORD),
                    ("Affinity", ctypes.c_size_t),
                    ("PriorityClass", wintypes.DWORD),
                    ("SchedulingClass", wintypes.DWORD)]

    class _Io(ctypes.Structure):
        _fields_ = [(n, ctypes.c_ulonglong) for n in (
            "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
            "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]

    class _Extended(ctypes.Structure):
        _fields_ = [("BasicLimitInformation", _Basic), ("IoInfo", _Io),
                    ("ProcessMemoryLimit", ctypes.c_size_t),
                    ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t),
                    ("PeakJobMemoryUsed", ctypes.c_size_t)]

    if _job_handle is None:
        job = k32.CreateJobObjectW(None, None)
        if not job:
            return
        info = _Extended()
        info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not k32.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info)):
            return
        # Never closed: the handle closing at this process's exit is the point.
        _job_handle = job
    k32.AssignProcessToJobObject(_job_handle, wintypes.HANDLE(int(proc._handle)))


def _terminate_job() -> None:
    """End every process in the job (Ollama and its runners); a later start
    makes a new one."""
    global _job_handle
    if os.name != "nt" or _job_handle is None:
        return
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.TerminateJobObject.argtypes = (wintypes.HANDLE, wintypes.UINT)
    k32.CloseHandle.argtypes = (wintypes.HANDLE,)
    k32.TerminateJobObject(_job_handle, 1)
    k32.CloseHandle(_job_handle)
    _job_handle = None


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


#: No proxy, ever: the model is on this computer.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class _Server:
    def __init__(self, root: Path) -> None:
        self.port = _free_port()
        self.base = f"http://127.0.0.1:{self.port}"
        env = {k: v for k, v in os.environ.items() if not k.startswith("OLLAMA_")}
        env.update({
            "OLLAMA_HOST": f"127.0.0.1:{self.port}",
            "OLLAMA_MODELS": str(root / "models"),
            "OLLAMA_NOPRUNE": "1",
            # One frame at a time: Ollama runs this model no other way ("model
            # architecture does not currently support parallel requests",
            # qwen3vl). IN_FLIGHT keeps the next frame queued instead.
            "OLLAMA_NUM_PARALLEL": "1",
            # Same captions (12 of 12 measured), the picture read 17% faster.
            "OLLAMA_FLASH_ATTENTION": "1",
            # No prompt cache in system memory. Ollama's runner (llama.cpp's
            # llama-server, which reads LLAMA_ARG_* settings from the
            # environment Ollama passes it) otherwise keeps every finished
            # frame's state - ~200 MB each, the picture's ~1,250 tokens - and
            # grew to 13.9 GB mid-video, until Windows ran short of memory.
            # Every frame is a new picture, so the cache never helps: off, the
            # same captions (24 of 24) and no slower.
            "LLAMA_ARG_CACHE_RAM": "0",
            "OLLAMA_MAX_LOADED_MODELS": "1",
            "OLLAMA_KEEP_ALIVE": _KEEP_ALIVE,
            "OLLAMA_NO_CLOUD": "1",
        })
        # Ollama keeps a key pair under the user's home; give it the private
        # temp directory (swept), not the user's profile or the piece folder.
        if os.environ.get("KULOKO_PREP_TEMP"):
            env["USERPROFILE"] = env["HOME"] = os.environ["KULOKO_PREP_TEMP"]
        flags = 0x0800_0000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
        # Never this process's stdout: that is the app's protocol channel.
        self.proc = subprocess.Popen([str(_exe(root)), "serve"], env=env,
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL, creationflags=flags)
        _kill_with_this_process(self.proc)
        deadline = time.monotonic() + _START_TIMEOUT_S
        while True:
            if self.proc.poll() is not None:
                raise RuntimeError(f"the vision model's server exited ({self.proc.returncode})")
            try:
                self.call("GET", "/api/version", None, 2.0)
                return
            except (OSError, ValueError):
                if time.monotonic() > deadline:
                    self.stop()
                    raise RuntimeError("the vision model's server did not start") from None
                time.sleep(0.25)

    def alive(self) -> bool:
        return self.proc.poll() is None

    def call(self, method: str, path: str, body: dict | None, timeout: float) -> dict:
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"})
        with _OPENER.open(req, timeout=timeout) as resp:
            raw = resp.read(64 * 1024 + 1)
        if len(raw) > 64 * 1024:
            raise ValueError("response too large")
        result = json.loads(raw)
        if not isinstance(result, dict):
            raise ValueError("response is not an object")
        return result

    def stop(self) -> None:
        # The whole tree: ollama.exe's own llama-server children outlive a
        # kill of ollama.exe alone, holding gigabytes of memory.
        _terminate_job()
        if self.proc.poll() is None:
            self.proc.kill()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            pass


def _get_server(root: Path) -> _Server:
    global _server
    if _server is None or not _server.alive():
        _server = _Server(root)
    return _server


def stop() -> None:
    global _server
    if _server is not None:
        _server.stop()
        _server = None


import atexit  # noqa: E402

atexit.register(stop)


# --------------------------------------------------------------------------
# One frame
# --------------------------------------------------------------------------

def _png_b64(jpeg: bytes, max_edge: int) -> str:
    """pre-ingest's prepare_image: RGB, no alpha, no metadata, at most
    ``max_edge`` on the long side, PNG."""
    from PIL import Image

    with Image.open(io.BytesIO(jpeg)) as im:
        im = im.convert("RGB")
        scale = min(1.0, max_edge / max(im.width, im.height))
        if scale < 1:
            im = im.resize((max(1, int(im.width * scale)), max(1, int(im.height * scale))))
        buf = io.BytesIO()
        im.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _options(s: dict[str, Any]) -> dict[str, Any]:
    return {"temperature": 0, "num_predict": s["caption_num_predict"],
            "num_ctx": s["caption_num_ctx"]}


def _caption(server: _Server, s: dict[str, Any], jpeg: bytes) -> str | None:
    """One frame's description, or None. The checks are pre-ingest's."""
    payload = {
        "model": s["caption_model"], "stream": False, "keep_alive": _KEEP_ALIVE,
        "messages": [{"role": "user", "content": s["caption_prompt"],
                      "images": [_png_b64(jpeg, s["caption_max_edge"])]}],
        "options": _options(s),
    }
    result = server.call("POST", "/api/chat", payload, PER_FRAME_TIMEOUT_S)
    message = result.get("message")
    text = message.get("content") if isinstance(message, dict) else None
    if result.get("done") is not True or not isinstance(text, str) or not text.strip() \
            or len(text) > s["caption_max_chars"]:
        return None
    return text.strip()


def _vram_mb(server: _Server, model: str) -> int | None:
    """How much of the model Ollama put on the GPU - the line that says
    whether captioning really ran there."""
    try:
        for m in server.call("GET", "/api/ps", None, 5.0).get("models") or []:
            if isinstance(m, dict) and m.get("name") == model:
                return int(m.get("size_vram") or 0) // (1024 * 1024)
    except (OSError, ValueError, TypeError):
        pass
    return None


def gpu_total_mb() -> int:
    """The first GPU's memory, or 0. Decides how much runs at once."""
    try:
        import torch

        if torch.cuda.is_available():
            return int(torch.cuda.get_device_properties(0).total_memory // 2**20)
    except Exception:  # noqa: BLE001
        pass
    return 0


#: A GPU this large holds Whisper and the vision model at once: the model
#: loads while Whisper transcribes (loading is mostly reading the file; no
#: frame is described beside Whisper) and stays loaded from one video to the
#: next. On a smaller card the model loads once Whisper's weights have left it
#: (kuloko_video.whisper_rest) and is unloaded after each video.
#: Measured: docs/WP-VPERF_VideoSpeed_Notes.md.
BIG_GPU_MB = 10 * 1024

#: Requests kept in flight. Ollama answers one at a time; a second one waiting
#: has its picture decoded and prepared while the first is answered (11%
#: faster measured; a third adds nothing).
IN_FLIGHT = 2


class CaptionStream:
    """Frames described as they arrive, while the rest of the video is still
    being prepared (WP-VPERF). ``submit`` queues a JPEG under a key; ``close``
    waits for the queue and returns ``{key: caption or None}``. Never raises:
    whatever goes wrong, the uncaptioned frames are the appliance's.

    Every frame is tried. One that fails is skipped (``failed``); only
    ``MAX_FAILURES_IN_A_ROW`` in a row (in the order they finish), a server
    that has died, or passing ``deadline`` (a ``time.monotonic()`` value)
    stop the rest.

    ``begin``: when given, no frame is described until it is set (the caller
    sets it once Whisper has finished: two processes on one GPU take turns,
    slowly). On a GPU of ``BIG_GPU_MB`` the model loads in the meantime; on a
    smaller one it waits for ``begin`` too.
    """

    def __init__(self, s: dict[str, Any], deadline: float | None = None,
                 begin: "threading.Event | None" = None, workers: int | None = None) -> None:
        global LAST
        import queue
        import threading

        self.s = s
        self.deadline = deadline
        self.begin = begin
        self.results: dict[Any, str | None] = {}
        self.queue: "queue.Queue[tuple[Any, bytes] | None]" = queue.Queue()
        self.lock = threading.Lock()
        self.stop_reason: str | None = None
        self.in_a_row = 0
        self.submitted = 0
        self.started = time.monotonic()
        self.first_at: float | None = None
        self.last_at: float | None = None
        self.server: _Server | None = None
        self.loaded = threading.Event()
        LAST = {"model": s["caption_model"], "frames": 0, "described": 0, "failed": 0}
        why = unavailable_reason(s)
        self.workers: list[threading.Thread] = []
        if why:
            LAST["skipped"] = why
            self.stop_reason = why
            return
        self.big_gpu = gpu_total_mb() >= BIG_GPU_MB
        n = workers or IN_FLIGHT
        LAST["in_flight"] = n
        self.workers = [threading.Thread(target=self._work, args=(i,), daemon=True,
                                         name=f"caption-{i}") for i in range(n)]
        for w in self.workers:
            w.start()

    # -- the model --------------------------------------------------------
    def abort(self) -> None:
        """The conversion is over without these frames: describe nothing
        more, and do not load the model if it is not loaded yet."""
        self._stop("the conversion ended")
        if self.begin is not None:
            self.begin.set()

    def _load(self) -> None:
        """Start the server and load the model, once, by the first worker."""
        try:
            if self.begin is not None and not self.big_gpu:
                self.begin.wait()
            if self.stop_reason is not None:
                return
            # GPU memory Docling and Whisper cached but no longer use.
            try:
                import torch

                torch.cuda.empty_cache()
            except Exception:  # noqa: BLE001
                pass
            t = time.monotonic()
            self.server = _get_server(_root())
            # Load the model (no prompt): the one slow call, on its own limit.
            # With the frames' own num_ctx, or the first frame reloads it.
            self.server.call("POST", "/api/generate",
                             {"model": self.s["caption_model"], "keep_alive": _KEEP_ALIVE,
                              "options": _options(self.s)}, _LOAD_TIMEOUT_S)
            LAST["load_seconds"] = round(time.monotonic() - t, 1)
        except (OSError, ValueError, RuntimeError, urllib.error.URLError) as e:
            self._stop(f"{type(e).__name__}: {str(e)[:120]}")
        finally:
            self.loaded.set()

    def _stop(self, why: str) -> None:
        with self.lock:
            if self.stop_reason is None:
                self.stop_reason = why
                LAST["stopped"] = why

    def _work(self, index: int) -> None:
        if index == 0:
            self._load()
        self.loaded.wait()
        if self.begin is not None:
            self.begin.wait()
        while True:
            item = self.queue.get()
            if item is None:
                return
            key, jpeg = item
            if self.stop_reason is not None:
                continue
            if self.deadline is not None and time.monotonic() > self.deadline:
                self._stop("near the desktop app's time limit for this video")
                continue
            server = self.server
            if server is None:
                continue
            text: str | None = None
            began = time.monotonic()
            try:
                text = _caption(server, self.s, jpeg)
            except (OSError, ValueError, urllib.error.URLError) as e:
                # One frame's error (a timeout, a bad reply). A server that
                # has died ends the run; anything else is that frame's.
                if not server.alive():
                    self._stop(f"{type(e).__name__}: {str(e)[:120]}")
                    continue
                LAST["last_error"] = f"{type(e).__name__}: {str(e)[:120]}"
            ended = time.monotonic()
            with self.lock:
                self.first_at = began if self.first_at is None else min(self.first_at, began)
                self.last_at = ended if self.last_at is None else max(self.last_at, ended)
                self.results[key] = text
                if text is None:
                    LAST["failed"] += 1
                    self.in_a_row += 1
                    if self.in_a_row >= MAX_FAILURES_IN_A_ROW and self.stop_reason is None:
                        self.stop_reason = LAST["stopped"] = (
                            f"{MAX_FAILURES_IN_A_ROW} frames in a row got no usable description")
                    continue
                self.in_a_row = 0
                need_vram = "vram_mb" not in LAST
            if need_vram:
                LAST["vram_mb"] = _vram_mb(server, self.s["caption_model"])

    # -- the caller -------------------------------------------------------
    def submit(self, key: Any, jpeg: bytes) -> None:
        self.submitted += 1
        LAST["frames"] = self.submitted
        if self.workers:
            self.queue.put((key, jpeg))

    def busy_seconds(self) -> float | None:
        """From the first frame sent to the model to the last answer."""
        if self.first_at is None or self.last_at is None:
            return None
        return self.last_at - self.first_at

    def close(self) -> dict[Any, str | None]:
        for _ in self.workers:
            self.queue.put(None)
        for w in self.workers:
            w.join()
        server = self.server
        if server is not None and server.alive() and not self.big_gpu:
            # Unload now: the small GPU goes back to Whisper and to the user.
            # On a big one the model stays for the next video (and Ollama
            # unloads it after _KEEP_ALIVE idle).
            try:
                server.call("POST", "/api/generate",
                            {"model": self.s["caption_model"], "keep_alive": 0}, 30.0)
            except (OSError, ValueError):
                pass
        LAST["described"] = sum(1 for c in self.results.values() if c)
        LAST["seconds"] = round(time.monotonic() - self.started, 1)
        return self.results


def caption_frames(frames: list[bytes], s: dict[str, Any],
                   deadline: float | None = None, workers: int | None = None
                   ) -> list[str | None]:
    """A caption (or None) for each JPEG in ``frames``, in order: a
    CaptionStream fed all at once. Never raises."""
    stream = CaptionStream(s, deadline=deadline, workers=workers or 1)
    if not frames:
        return []
    for n, jpeg in enumerate(frames):
        stream.submit(n, jpeg)
    results = stream.close()
    return [results.get(n) for n in range(len(frames))]
