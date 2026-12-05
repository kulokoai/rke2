"""Local YuNet detection + aligned SFace embeddings, with the existing HTTP API."""

from __future__ import annotations

import base64
import json
import math
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import cv2
import numpy as np
from model_assets import (
    DETECTOR_FILE,
    DETECTOR_ID,
    EMBEDDING_DIM,
    MODEL_ID,
    RECOGNIZER_FILE,
    verify_models,
)

MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 20_000_000
MAX_DETECTION_EDGE = 1280
MAX_FACES = 20
PORT = 3000
# A face's own picture, for the describer: the box plus a margin for the
# hair, small enough that a neighbour in a group photo stays out of it.
CROP_MARGIN = 0.3
CROP_MIN_EDGE = 256
CROP_MAX_EDGE = 640


def face_crop(image: np.ndarray, box: dict) -> str:
    """The face in ``box`` alone, as a base64 JPEG.

    Sent to the vision model in place of the whole photo: asked to describe
    "the face inside this box" in a group photo, the model described whoever
    it liked (Tery, 2026-10-31: a man matched, a woman described).
    """
    height, width = image.shape[:2]
    x1, y1, x2, y2 = box["x_min"], box["y_min"], box["x_max"], box["y_max"]
    mx, my = (x2 - x1) * CROP_MARGIN, (y2 - y1) * CROP_MARGIN
    x1, y1 = max(0, math.floor(x1 - mx)), max(0, math.floor(y1 - my))
    x2, y2 = min(width, math.ceil(x2 + mx)), min(height, math.ceil(y2 + my))
    crop = image[y1:y2, x1:x2]
    edge = max(crop.shape[:2])
    scale = (
        CROP_MIN_EDGE / edge if edge < CROP_MIN_EDGE
        else CROP_MAX_EDGE / edge if edge > CROP_MAX_EDGE
        else 1.0
    )
    if scale != 1.0:
        crop = cv2.resize(
            crop,
            (max(1, round(crop.shape[1] * scale)), max(1, round(crop.shape[0] * scale))),
            interpolation=cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA,
        )
    ok, encoded = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 90])
    if not ok:
        raise RuntimeError("face crop could not be encoded")
    return base64.b64encode(encoded.tobytes()).decode("ascii")


def identity() -> dict:
    return {"model": MODEL_ID, "detector": DETECTOR_ID, "embedding_dim": EMBEDDING_DIM}


class FaceEngine:
    def __init__(self, root: Path):
        verify_models(root)
        require_cuda()
        cv2.setNumThreads(2)
        self.detector = cv2.FaceDetectorYN.create(
            str(root / DETECTOR_FILE), "", (320, 320), 0.5, 0.3, 5000,
            cv2.dnn.DNN_BACKEND_CUDA, cv2.dnn.DNN_TARGET_CUDA,
        )
        self.recognizer = cv2.FaceRecognizerSF.create(
            str(root / RECOGNIZER_FILE), "",
            cv2.dnn.DNN_BACKEND_CUDA, cv2.dnn.DNN_TARGET_CUDA,
        )
        # Force initialization before readiness, rather than on the first upload.
        self.find(np.zeros((320, 320, 3), dtype=np.uint8), 0.5, 1)
        self.recognizer.feature(np.zeros((112, 112, 3), dtype=np.uint8))

    def find(self, image: np.ndarray, threshold: float, limit: int) -> list[dict]:
        height, width = image.shape[:2]
        if height * width > MAX_PIXELS:
            raise ValueError("image exceeds decoded pixel limit")
        scale = min(1.0, MAX_DETECTION_EDGE / max(height, width))
        preview = (
            cv2.resize(image, (max(1, round(width * scale)), max(1, round(height * scale))))
            if scale < 1 else image
        )
        ph, pw = preview.shape[:2]
        self.detector.setInputSize((pw, ph))
        self.detector.setScoreThreshold(threshold)
        _count, found = self.detector.detect(preview)
        if found is None:
            return []
        result = []
        # YuNet rows: x,y,w,h, five x/y landmarks, confidence.
        for row in sorted(found, key=lambda item: float(item[14]), reverse=True):
            face = np.asarray(row, dtype=np.float32).copy()
            if face.shape != (15,) or not np.isfinite(face).all():
                continue
            score = float(face[14])
            if score < threshold:
                continue
            # Account for integer resize rounding independently on each axis.
            face[[0, 2, 4, 6, 8, 10, 12]] *= width / pw
            face[[1, 3, 5, 7, 9, 11, 13]] *= height / ph
            x, y, w, h = (float(v) for v in face[:4])
            x1, y1 = max(0, math.floor(x)), max(0, math.floor(y))
            x2, y2 = min(width, math.ceil(x + w)), min(height, math.ceil(y + h))
            if x2 <= x1 or y2 <= y1:
                continue
            # alignCrop expects YuNet's landmark ordering and BGR source image.
            aligned = self.recognizer.alignCrop(image, face)
            vector = np.asarray(self.recognizer.feature(aligned), dtype=np.float32).reshape(-1)
            norm = float(np.linalg.norm(vector))
            if (
                vector.size != EMBEDDING_DIM or not np.isfinite(vector).all()
                or not math.isfinite(norm) or norm <= 0
            ):
                raise RuntimeError("invalid SFace embedding")
            vector /= norm
            result.append({
                "box": {"probability": score, "x_min": x1, "y_min": y1,
                        "x_max": x2, "y_max": y2},
                "embedding": vector.tolist(),
            })
            if len(result) >= limit:
                break
        return result


def require_cuda() -> None:
    if (
        not re.search(r"NVIDIA CUDA:\s+YES", cv2.getBuildInformation())
        or cv2.cuda.getCudaEnabledDeviceCount() < 1
        or cv2.dnn.DNN_TARGET_CUDA
        not in cv2.dnn.getAvailableTargets(cv2.dnn.DNN_BACKEND_CUDA)
    ):
        raise RuntimeError("CUDA-enabled OpenCV and a visible NVIDIA GPU are required")


def request_options(query: str) -> tuple[float, int]:
    params = parse_qs(query)
    threshold = float((params.get("det_prob_threshold") or ["0.5"])[0])
    requested = int((params.get("limit") or ["0"])[0])
    if not math.isfinite(threshold) or not 0 <= threshold <= 1 or requested < 0:
        raise ValueError("invalid detection threshold or limit")
    return threshold, min(requested or MAX_FACES, MAX_FACES)


def wants_crops(query: str) -> bool:
    """``crops=1``: add each face's own picture. Off unless asked."""
    return (parse_qs(query).get("crops") or ["0"])[0] == "1"


class Handler(BaseHTTPRequestHandler):
    model: FaceEngine

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write(f"{self.address_string()} - {fmt % args}\n")

    def _send(self, code: int, payload: dict) -> None:
        encoded = json.dumps(payload, allow_nan=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self) -> None:
        if urlparse(self.path).path == "/healthcheck":
            self._send(200, {"status": "ok", "backend": "cuda", **identity()})
        else:
            self._send(404, {"message": "not found"})

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/find_faces":
            self._send(404, {"message": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            threshold, limit = request_options(parsed.query)
        except ValueError:
            self._send(422, {"message": "invalid request parameters"})
            return
        if length <= 0:
            self._send(422, {"message": "empty image"})
            return
        if length > MAX_BYTES:
            self._send(413, {"message": "image too large"})
            return
        raw = self.rfile.read(length)
        if len(raw) != length:
            self._send(422, {"message": "incomplete image"})
            return
        try:
            image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
            if image is None:
                raise ValueError("unreadable image")
            found = self.model.find(image, threshold, limit)
            if wants_crops(parsed.query):
                for face in found:
                    face["crop"] = face_crop(image, face["box"])
        except ValueError as exc:
            self._send(422, {"message": str(exc)})
            return
        except Exception as exc:  # noqa: BLE001 -- contain native/model errors at HTTP boundary
            sys.stderr.write(f"inference failed: {exc}\n")
            self._send(500, {"message": "inference failed"})
            return
        self._send(200, {"result": found, **identity()})


def main() -> None:
    root = Path(os.environ.get("FACE_MODEL_ROOT", "/opt/opencv-models"))
    print(f"loading {DETECTOR_ID} + {MODEL_ID} on CUDA", flush=True)
    Handler.model = FaceEngine(root)
    print(f"face-recognition listening on {PORT}", flush=True)
    # One request at a time: detector input size and recognizer are mutable.
    HTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
