# =============================================================================
# GPU-Docling image for the single-card mode-lock (ingest mode).
#
# Same docling-serve app/version as the CPU service (v1.22.0) — we change ONLY
# the torch CUDA backend. The stock image ships torch 2.12.0+cu130 (CUDA 13.0),
# which refuses to run on MUBAI's WSL driver (CUDA 12.8 / "found version 12080").
# We pin torch/torchvision to the cu128 build: same torch minor line, but built
# for CUDA 12.8 so it actually uses the Blackwell card. App behaviour is
# unchanged; only the GPU backend differs.
# =============================================================================
FROM ghcr.io/docling-project/docling-serve:v1.22.0
USER 0:0
RUN PIP_CONFIG_FILE=/dev/null pip install --no-input --no-cache-dir --timeout 180 --retries 8 \
      "torch==2.11.0" "torchvision==0.26.0" \
      --index-url https://download.pytorch.org/whl/cu128 \
 && python -c "import torch; print('baked torch', torch.__version__)"
