# PyPI OpenCV wheels do NOT include CUDA. Compile the DNN CUDA backend explicitly.
FROM nvidia/cuda:12.8.1-cudnn-devel-ubuntu24.04 AS build
# RTX 3060 (Ampere) and RTX 5060 Ti / RTX PRO Blackwell in one image.
ARG CUDA_ARCH_BIN="8.6;12.0"
ARG BUILD_JOBS=4
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv python3-dev build-essential cmake ninja-build \
    curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:${PATH}"
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt
# Exact commits behind the OpenCV and opencv_contrib 4.12.0 release tags.
RUN mkdir -p /src/opencv /src/contrib \
    && curl -fsSL https://github.com/opencv/opencv/archive/49486f61fb25722cbcf586b7f4320921d46fb38e.tar.gz \
       | tar xz --strip-components=1 -C /src/opencv \
    && curl -fsSL https://github.com/opencv/opencv_contrib/archive/d943e1d61c8bc556a13783e1546ee7c1a9e0b1cf.tar.gz \
       | tar xz --strip-components=1 -C /src/contrib
RUN cmake -S /src/opencv -B /src/build -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/opt/opencv \
    -DOPENCV_EXTRA_MODULES_PATH=/src/contrib/modules \
    -DBUILD_LIST=core,imgproc,imgcodecs,dnn,objdetect,python3,cudev,cudaarithm,cudaimgproc,cudawarping \
    -DWITH_CUDA=ON -DWITH_CUDNN=ON -DOPENCV_DNN_CUDA=ON \
    -DCUDA_ARCH_BIN="${CUDA_ARCH_BIN}" -DCUDA_ARCH_PTX= \
    -DPYTHON3_EXECUTABLE=/opt/venv/bin/python \
    -DOPENCV_PYTHON3_INSTALL_PATH=/opt/venv/lib/python3.12/site-packages \
    -DBUILD_opencv_python2=OFF -DBUILD_TESTS=OFF -DBUILD_PERF_TESTS=OFF \
    -DBUILD_EXAMPLES=OFF -DBUILD_JAVA=OFF -DWITH_GTK=OFF -DWITH_QT=OFF \
    -DWITH_FFMPEG=OFF -DWITH_GSTREAMER=OFF -DWITH_OPENCL=OFF \
    && cmake --build /src/build --parallel "${BUILD_JOBS}" \
    && cmake --install /src/build \
    && mkdir -p /opt/opencv/licenses \
    && cp /src/opencv/LICENSE /opt/opencv/licenses/LICENSE.opencv \
    && cp /src/contrib/LICENSE /opt/opencv/licenses/LICENSE.opencv_contrib
ENV LD_LIBRARY_PATH="/opt/opencv/lib:/usr/local/cuda/lib64:/usr/local/nvidia/lib:/usr/local/nvidia/lib64"
# Check generated configuration without loading driver-linked cv2 on the builder.
# Runtime checks and network warmup run only when the pod has its allocated GPU.
RUN python -c "from pathlib import Path; c=Path('/src/build/cvconfig.h').read_text(); assert '#define HAVE_CUDA' in c and '#define HAVE_CUDNN' in c, 'CUDA/cuDNN were not compiled'"
COPY model_assets.py /app/model_assets.py
RUN python /app/model_assets.py /opt/opencv-models

FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04
ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:${PATH}" \
    LD_LIBRARY_PATH="/opt/opencv/lib:/usr/local/cuda/lib64:/usr/local/nvidia/lib:/usr/local/nvidia/lib64" \
    FACE_MODEL_ROOT=/opt/opencv-models \
    NVIDIA_DRIVER_CAPABILITIES=compute,utility
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 libgomp1 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/venv /opt/venv
COPY --from=build /opt/opencv /opt/opencv
COPY --from=build /opt/opencv-models /opt/opencv-models
WORKDIR /app
COPY model_assets.py server.py ./
EXPOSE 3000
CMD ["python", "server.py"]
