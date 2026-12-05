# =============================================================================
# kuloko-video — Kuloko's video profile on the appliance (WP-V5 V5-ε).
#
# Build context is the REPO ROOT (compose: context: .., dockerfile:
# video-worker/Dockerfile), so the desktop app's own video code is copied in
# from the same commit: a fallback makes the document the desktop would have.
#
# The base is the docling-serve image the appliance runs (Docling 2.127.0,
# torch 2.14.0, opencv 5.0.0.93, rapidocr 3.9.2 and its RapidOCR models -
# the versions the desktop runtime is built from). It lacks two things video
# needs, added here:
#   * ffmpeg/ffprobe, from RPM Fusion (CentOS Stream 9 has no ffmpeg with the
#     H.264 decoder most .mp4 files need). GPL-licensed build: see
#     docs/WP-V5_Assumptions_Confirmed.md for the licence note for Mub.
#   * openai-whisper 20250625 (the desktop's) and the large-v3-turbo
#     checkpoint, pre-seeded at build: never downloaded at run time.
# Plus the face detector the face service pins (YuNet 2023mar, MIT), from the
# same OpenCV Zoo revision, checked against the same SHA-256.
# =============================================================================
FROM ghcr.io/docling-project/docling-serve:v1.33.0

USER 0:0
RUN dnf install -y --nogpgcheck \
        https://mirrors.rpmfusion.org/free/el/rpmfusion-free-release-9.noarch.rpm \
 && dnf install -y epel-release \
 && dnf config-manager --set-enabled crb \
 && dnf install -y ffmpeg \
 && dnf clean all \
 && ffmpeg -hide_banner -decoders 2>/dev/null | grep -q " h264 " \
 && ffprobe -version | head -1

RUN PIP_CONFIG_FILE=/dev/null pip install --no-input --no-cache-dir "openai-whisper==20250625"

ENV KULOKO_PREP_MODELS=/opt/kuloko/models \
    KULOKO_PREP_DOCLING_ARTIFACTS=/opt/app-root/src/.cache/docling/models \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_DATASETS_OFFLINE=1 \
    PYTHONUNBUFFERED=1

# Whisper large-v3-turbo: whisper's own downloader checks the SHA-256 that is
# part of its URL. YuNet: the face service's pinned asset, checked the same way.
COPY face-recognition/model_assets.py /tmp/model_assets.py
RUN mkdir -p /opt/kuloko/models/opencv \
 && python -c "import whisper; whisper._download(whisper._MODELS['large-v3-turbo'], '/opt/kuloko/models', False)" \
 && python -c "\
import hashlib, sys; sys.path.insert(0, '/tmp'); \
from urllib.request import urlopen; import model_assets as m; \
d, f, sha = next(a for a in m.ASSETS if a[1] == m.DETECTOR_FILE); \
base = f'https://media.githubusercontent.com/media/opencv/opencv_zoo/{m.ZOO_REVISION}/models/{d}/'; \
data = urlopen(base + f, timeout=120).read(); \
assert hashlib.sha256(data).hexdigest() == sha, 'YuNet checksum mismatch'; \
open(f'/opt/kuloko/models/opencv/{f}', 'wb').write(data); \
lic = urlopen(f'https://raw.githubusercontent.com/opencv/opencv_zoo/{m.ZOO_REVISION}/models/{d}/LICENSE', timeout=30).read(); \
open(f'/opt/kuloko/models/opencv/LICENSE.{d}', 'wb').write(lic)" \
 && rm /tmp/model_assets.py \
 && chmod -R a+rX /opt/kuloko

WORKDIR /opt/kuloko/app
COPY windows-client/sidecar/kuloko_video.py \
     windows-client/sidecar/memory_video.py \
     windows-client/sidecar/ffmpeg_hwaccel.py \
     windows-client/sidecar/compute.py \
     windows-client/sidecar/frame_captions.py \
     windows-client/sidecar/extraction_profile.py \
     windows-client/sidecar/serve_profile.py \
     windows-client/sidecar/failure_reason.py \
     video-worker/server.py \
     ./

USER 1001
# Fails the build if the profile cannot run here (models, memory-only
# pipeline, OCR models), rather than at the first video.
# Every copied module is imported here too: kuloko_video imports some of them
# only mid-conversion, and a missing one then failed every video
# (frame_captions, failure_reason, compute; test_video_worker_image.py).
RUN python -c "import kuloko_video, memory_video, frame_captions, failure_reason, compute, ffmpeg_hwaccel, extraction_profile, serve_profile; kuloko_video.check({}); print('kuloko-video', kuloko_video.VERSION, 'ready')"

EXPOSE 8095
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8095", "--workers", "1"]
