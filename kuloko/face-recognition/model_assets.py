"""Immutable OpenCV Zoo artifacts; shared by image construction and startup."""

import hashlib
from pathlib import Path
from urllib.request import urlopen

ZOO_REVISION = "48b10fa505aeb51fbd127fc60a5c660040e823b7"
MODEL_ID = "opencv-sface-2021dec"
DETECTOR_ID = "opencv-yunet-2023mar"
EMBEDDING_DIM = 128
DETECTOR_FILE = "face_detection_yunet_2023mar.onnx"
RECOGNIZER_FILE = "face_recognition_sface_2021dec.onnx"
ASSETS = (
    ("face_detection_yunet", DETECTOR_FILE,
     "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),
    ("face_recognition_sface", RECOGNIZER_FILE,
     "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79"),
)


def verify_models(root: Path) -> None:
    for _directory, filename, expected in ASSETS:
        actual = hashlib.sha256((root / filename).read_bytes()).hexdigest()
        if actual != expected:
            raise RuntimeError(f"model checksum mismatch: {filename}")


def download_models(root: Path) -> None:
    """Build-time only. Runtime never downloads a missing model."""
    root.mkdir(parents=True, exist_ok=True)
    for directory, filename, _expected in ASSETS:
        url = (
            f"https://media.githubusercontent.com/media/opencv/opencv_zoo/"
            f"{ZOO_REVISION}/models/{directory}/{filename}"
        )
        with urlopen(url, timeout=120) as response:
            (root / filename).write_bytes(response.read())
        license_url = (
            f"https://raw.githubusercontent.com/opencv/opencv_zoo/"
            f"{ZOO_REVISION}/models/{directory}/LICENSE"
        )
        with urlopen(license_url, timeout=30) as response:
            (root / f"LICENSE.{directory}").write_bytes(response.read())
    verify_models(root)


if __name__ == "__main__":
    import sys

    download_models(Path(sys.argv[1]))
