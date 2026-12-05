# Docling image for the Ubuntu k3s appliance (auto/13-docling.yaml and
# auto/13b-docling-cpu.yaml). Both pods run this tag. deploy.sh builds it
# and imports it into k3s containerd.
#
# Stock ghcr.io/docling-project/docling-serve:v1.33.0 is Docling 2.127.0.
# Video is transcribed on the workstation, so this image does not install
# ffmpeg or Whisper.
#
# The GPU pod is in use (runtimeClass nvidia, one GPU). The stock wheel is
# torch 2.14.0+cu130, which refuses a CUDA 12.8 driver. PyTorch did not
# publish torch 2.14.0 on the cu128 index (that index stops at 2.11). The
# 2.14.0 wheel a 12.8 driver can load is the cu126 build: the driver is newer
# than the toolkit the wheel was built with. The CPU pod hides the card and
# sets DOCLING_DEVICE=cpu; the same wheel still runs there.
#
# The stock wheel is installed by uv, so pip uninstall fails (no RECORD file).
# Delete the packages, then install the cu126 wheels. The +cu126 pin is
# required: pip treats 2.14.0+cu130 as already satisfying torch==2.14.0.
FROM ghcr.io/docling-project/docling-serve:v1.33.0

USER 0

ENV PIP_CONFIG_FILE=/dev/null
RUN python - <<'PY'
import pathlib, shutil, sys
roots = [pathlib.Path(p) for p in sys.path if p.endswith("site-packages") and pathlib.Path(p).is_dir()]
names = ("torch", "torchvision", "torchgen", "functorch")
for root in roots:
    for name in names:
        target = root / name
        if target.exists():
            shutil.rmtree(target)
    for pattern in ("torch-*.dist-info", "torchvision-*.dist-info"):
        for target in root.glob(pattern):
            shutil.rmtree(target)
    print("cleared", root)
PY
RUN python -m pip install --no-input --no-cache-dir --timeout 180 --retries 8 \
      "torch==2.14.0+cu126" "torchvision==0.29.0+cu126" \
      --index-url https://download.pytorch.org/whl/cu126 \
      --extra-index-url https://pypi.org/simple \
 && python -c "import torch; v=torch.__version__; assert v=='2.14.0+cu126', v; print('baked torch', v)"
