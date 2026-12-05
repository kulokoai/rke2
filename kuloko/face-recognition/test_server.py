"""Local tests. CPU wheel is test-only; the production image requires CUDA."""

import http.client
import importlib.util
import json
import os
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
spec = importlib.util.spec_from_file_location(
    "opencv_face_server", Path(__file__).with_name("server.py")
)
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


def fake_engine(rows=None, vector=None):
    detector = Mock()
    detector.detect.return_value = (None, rows)
    recognizer = Mock()
    recognizer.alignCrop.return_value = np.zeros((112, 112, 3), np.uint8)
    recognizer.feature.return_value = (
        np.ones((1, 128), np.float32) if vector is None else vector
    )
    engine = server.FaceEngine.__new__(server.FaceEngine)
    engine.detector, engine.recognizer = detector, recognizer
    return engine


def row(score=0.9):
    return np.array([10, 20, 100, 100, 30, 40, 70, 40, 50, 60, 35, 90, 65, 90, score],
                    dtype=np.float32)


@pytest.mark.parametrize("query", [
    "det_prob_threshold=nan", "det_prob_threshold=inf", "det_prob_threshold=-1",
    "det_prob_threshold=1.1", "det_prob_threshold=x", "limit=-1", "limit=x",
])
def test_bad_parameters(query):
    with pytest.raises(ValueError):
        server.request_options(query)


def test_limits():
    assert server.request_options("") == (0.5, 20)
    assert server.request_options("limit=100") == (0.5, 20)
    assert server.request_options("limit=1&det_prob_threshold=0.8") == (0.8, 1)


def test_no_faces():
    engine = fake_engine()
    assert engine.find(np.zeros((320, 320, 3), np.uint8), 0.5, 20) == []


def test_model_checksums_fail_closed(monkeypatch, tmp_path):
    import hashlib

    import model_assets

    model = tmp_path / "test.onnx"
    model.write_bytes(b"approved model")
    monkeypatch.setattr(model_assets, "ASSETS", (
        ("test", model.name, hashlib.sha256(b"approved model").hexdigest()),
    ))
    model_assets.verify_models(tmp_path)
    model.write_bytes(b"changed model")
    with pytest.raises(RuntimeError, match="checksum mismatch"):
        model_assets.verify_models(tmp_path)


def test_gpu_image_and_k3s_wiring():
    import yaml

    root = Path(__file__).resolve().parents[1]
    deployment = next(
        doc for doc in yaml.safe_load_all((root / "auto/17c-opencv-face.yaml").read_text())
        if doc and doc["kind"] == "Deployment"
    )
    pod = deployment["spec"]["template"]["spec"]
    assert pod["runtimeClassName"] == "nvidia"
    container = pod["containers"][0]
    for key in ("requests", "limits"):
        assert container["resources"][key]["nvidia.com/gpu"] == "1"
    image = container["image"]
    assert f"face-recognition {image}" in (root / "offline/local-images.list").read_text()
    dockerfile = (root / "face-recognition/Dockerfile").read_text()
    assert "-DOPENCV_DNN_CUDA=ON" in dockerfile
    assert 'ARG CUDA_ARCH_BIN="8.6;12.0"' in dockerfile
    # Preserve the semicolon list as one CMake argument, not separate shell commands.
    assert '-DCUDA_ARCH_BIN="${CUDA_ARCH_BIN}"' in dockerfile
    assert "opencv-python-headless" not in (root / "face-recognition/requirements.txt").read_text()
    inventory = (root / "offline/images.list").read_text()
    assert "nvidia/cuda:12.8.1-cudnn-devel-ubuntu24.04" in inventory
    assert "nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04" in inventory
    init = (root / "compose/init/qdrant-faces-init.sh").read_text()
    assert "ensure_collection faces 128" in init
    assert "ensure_collection frdescription 768" in init
    assert '"size":128' in init
    assert "faces_sface_v1" not in init
    assert "frdescription_sface_v1" not in init


def test_alignment_scaled_to_original_and_normalized():
    engine = fake_engine(np.array([row()]))
    image = np.zeros((1000, 2000, 3), np.uint8)
    found = engine.find(image, 0.5, 20)
    engine.detector.setInputSize.assert_called_once_with((1280, 640))
    aligned_row = engine.recognizer.alignCrop.call_args.args[1]
    np.testing.assert_allclose(aligned_row[:14], row()[:14] * (2000 / 1280))
    assert found[0]["box"]["x_min"] == 15
    assert found[0]["box"]["x_max"] == 172
    assert len(found[0]["embedding"]) == 128
    assert np.linalg.norm(found[0]["embedding"]) == pytest.approx(1)
    assert "gender" not in found[0] and "age" not in found[0]


def test_threshold_limit_and_clipped_box():
    r = row()
    r[0] = -10
    engine = fake_engine(np.array([row(0.2), r, row(0.8)]))
    found = engine.find(np.zeros((120, 120, 3), np.uint8), 0.5, 1)
    assert len(found) == 1
    assert found[0]["box"]["x_min"] == 0
    assert found[0]["box"]["y_max"] == 120


@pytest.mark.parametrize("vector", [
    np.zeros(128), np.ones(512), np.full(128, np.nan), np.full(128, np.inf),
])
def test_invalid_embedding(vector):
    engine = fake_engine(np.array([row()]), vector)
    with pytest.raises(RuntimeError, match="invalid SFace"):
        engine.find(np.zeros((320, 320, 3), np.uint8), 0.5, 20)


def test_decoded_pixel_limit():
    engine = fake_engine()
    # A broadcast view needs no large allocation.
    image = np.broadcast_to(np.zeros((1, 1, 3), np.uint8), (5000, 5000, 3))
    with pytest.raises(ValueError, match="pixel limit"):
        engine.find(image, 0.5, 20)


@pytest.mark.parametrize("build,devices,targets", [
    ("NVIDIA CUDA: NO", 1, [6]),
    ("NVIDIA CUDA: YES", 0, [6]),
    ("NVIDIA CUDA: YES", 1, []),
])
def test_cuda_required(monkeypatch, build, devices, targets):
    monkeypatch.setattr(server.cv2, "getBuildInformation", lambda: build)
    monkeypatch.setattr(server.cv2.cuda, "getCudaEnabledDeviceCount", lambda: devices)
    monkeypatch.setattr(server.cv2.dnn, "getAvailableTargets", lambda _: targets)
    with pytest.raises(RuntimeError, match="CUDA"):
        server.require_cuda()


def test_both_networks_use_cuda_and_warm_up(monkeypatch, tmp_path):
    detector, recognizer = Mock(), Mock()
    detector.detect.return_value = (0, None)
    create_detector, create_recognizer = Mock(return_value=detector), Mock(return_value=recognizer)
    monkeypatch.setattr(server, "verify_models", lambda _: None)
    monkeypatch.setattr(server, "require_cuda", lambda: None)
    monkeypatch.setattr(server.cv2, "FaceDetectorYN", SimpleNamespace(create=create_detector))
    monkeypatch.setattr(server.cv2, "FaceRecognizerSF", SimpleNamespace(create=create_recognizer))
    server.FaceEngine(tmp_path)
    for create in (create_detector, create_recognizer):
        assert create.call_args.args[-2:] == (
            cv2.dnn.DNN_BACKEND_CUDA, cv2.dnn.DNN_TARGET_CUDA,
        )
    detector.detect.assert_called_once()
    recognizer.feature.assert_called_once()


@pytest.fixture
def http_server():
    class TestHandler(server.Handler):
        model = fake_engine()

        def log_message(self, *_args):
            pass

    httpd = server.HTTPServer(("127.0.0.1", 0), TestHandler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield httpd.server_address
    finally:
        httpd.shutdown()
        httpd.server_close()
        thread.join(timeout=5)


def request(address, method, path, body=None, headers=None):
    connection = http.client.HTTPConnection(*address, timeout=10)
    try:
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        return response.status, json.loads(response.read())
    finally:
        connection.close()


def test_health_and_http_contract(http_server):
    code, body = request(http_server, "GET", "/healthcheck")
    assert code == 200
    assert body["model"] == server.MODEL_ID
    assert body["embedding_dim"] == 128
    assert body["backend"] == "cuda"
    ok, encoded = cv2.imencode(".png", np.zeros((32, 32, 3), np.uint8))
    assert ok
    code, body = request(http_server, "POST", "/find_faces", encoded.tobytes())
    assert code == 200
    assert body["result"] == []
    assert body["model"] == server.MODEL_ID


@pytest.mark.parametrize("path,body,expected", [
    ("/missing", b"data", 404),
    ("/find_faces", b"", 422),
    ("/find_faces", b"not an image", 422),
    ("/find_faces?det_prob_threshold=nan", b"data", 422),
])
def test_http_errors(http_server, path, body, expected):
    assert request(http_server, "POST", path, body)[0] == expected


def test_http_size_limit(http_server):
    assert request(http_server, "POST", "/find_faces", b"",
                   {"Content-Length": str(server.MAX_BYTES + 1)})[0] == 413


@pytest.mark.skipif(not os.environ.get("FACE_TEST_MODEL_ROOT"),
                    reason="set FACE_TEST_MODEL_ROOT for real ONNX validation")
def test_real_models_cpu_harness():
    """Validate pinned model/geometry behavior locally, not production GPU speed."""
    from model_assets import DETECTOR_FILE, RECOGNIZER_FILE, verify_models

    root = Path(os.environ["FACE_TEST_MODEL_ROOT"])
    verify_models(root)
    engine = server.FaceEngine.__new__(server.FaceEngine)
    engine.detector = cv2.FaceDetectorYN.create(
        str(root / DETECTOR_FILE), "", (320, 320), 0.5, 0.3, 5000,
    )
    engine.recognizer = cv2.FaceRecognizerSF.create(str(root / RECOGNIZER_FILE), "")
    assert engine.find(np.zeros((320, 320, 3), np.uint8), 0.5, 20) == []
    if os.environ.get("FACE_TEST_IMAGE"):
        image = cv2.imread(os.environ["FACE_TEST_IMAGE"])
        found = engine.find(image, 0.5, 20)
        assert found
        assert len(found[0]["embedding"]) == 128
        assert np.linalg.norm(found[0]["embedding"]) == pytest.approx(1)
        repeated = engine.find(image, 0.5, 20)
        assert np.dot(found[0]["embedding"], repeated[0]["embedding"]) > 0.999


def _decoded(crop):
    import base64
    picture = cv2.imdecode(np.frombuffer(base64.b64decode(crop), np.uint8), cv2.IMREAD_COLOR)
    assert picture is not None
    return picture


def test_a_face_crop_is_that_face_not_its_neighbour():
    # A group photo: a red face on the left, a blue one on the right.
    image = np.zeros((400, 1200, 3), np.uint8)
    image[100:300, 100:300] = (0, 0, 255)
    image[100:300, 900:1100] = (255, 0, 0)
    picture = _decoded(server.face_crop(
        image, {"x_min": 100, "y_min": 100, "x_max": 300, "y_max": 300}))
    blue, green, red = (picture[..., i].astype(int) for i in range(3))
    # Positive control: the face asked for is in the picture.
    assert (red > 200).mean() > 0.3
    # Its neighbour is not.
    assert (blue > 200).sum() == 0
    # The margin is kept (hair), inside the photo's edges.
    assert picture.shape[0] == picture.shape[1] == 320


def test_a_tiny_face_is_enlarged_and_a_huge_one_shrunk():
    image = np.zeros((3000, 3000, 3), np.uint8)
    small = _decoded(server.face_crop(image, {"x_min": 10, "y_min": 10, "x_max": 50, "y_max": 50}))
    assert max(small.shape[:2]) == server.CROP_MIN_EDGE
    large = _decoded(server.face_crop(image, {"x_min": 0, "y_min": 0, "x_max": 2500, "y_max": 2500}))
    assert max(large.shape[:2]) == server.CROP_MAX_EDGE


def test_crops_only_when_asked():
    assert server.wants_crops("crops=1&limit=0") is True
    assert server.wants_crops("limit=0") is False
    assert server.wants_crops("crops=0") is False


@pytest.fixture
def http_server_one_face():
    class TestHandler(server.Handler):
        model = fake_engine(np.array([row()]))

        def log_message(self, *_args):
            pass

    httpd = server.HTTPServer(("127.0.0.1", 0), TestHandler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield httpd.server_address
    finally:
        httpd.shutdown()
        httpd.server_close()
        thread.join(timeout=5)


def test_http_crops_are_added_only_on_request(http_server_one_face):
    ok, encoded = cv2.imencode(".png", np.zeros((200, 200, 3), np.uint8))
    assert ok
    code, body = request(http_server_one_face, "POST", "/find_faces", encoded.tobytes())
    assert code == 200 and len(body["result"]) == 1
    assert "crop" not in body["result"][0]
    code, body = request(http_server_one_face, "POST", "/find_faces?crops=1", encoded.tobytes())
    assert code == 200 and len(body["result"]) == 1
    assert _decoded(body["result"][0]["crop"]).shape[2] == 3
    assert len(body["result"][0]["embedding"]) == 128
