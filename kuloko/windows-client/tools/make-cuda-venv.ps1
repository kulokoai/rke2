# WP-GPU1: build the CUDA twin of the Prep runtime's venv.
#
# Same Python, same packages, same versions as the CPU venv (-From) - except
# torch and torchvision, which come from PyTorch's CUDA index. The CUDA
# libraries ship inside those wheels, so a workstation needs only a current
# NVIDIA driver, never a CUDA toolkit.
#
# Then build the GPU runtime from it:
#   .\make-cuda-venv.ps1
#   .\build-prep-runtime.ps1 -Gpu -Pieces -Venv D:\kuloko-spike\venv-2127-cuda -FFmpeg <folder>
#
# Downloads about 3 GB (torch with CUDA) on the BUILD machine. Nothing here
# runs on the appliance or a workstation.
#
# Windows PowerShell 5.1 compatible. Keep this file ASCII.
param(
    [string]$From = 'D:\kuloko-spike\venv-2127',
    [string]$To   = 'D:\kuloko-spike\venv-2127-cuda',
    # PyTorch's wheel index for one CUDA version. cu126 (2026-11-06): the
    # torch 2.14 Windows wheels exist for cu126, cu130, cu132 (no cu128), and
    # CUDA 12.6 keeps older drivers and GPU generations that CUDA 13 drops.
    # It must carry the SAME torch version as -From; check
    # https://pytorch.org/get-started/locally/ for the torch you ship.
    [string]$CudaIndex = 'cu126'
)

$ErrorActionPreference = 'Stop'
function Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host ""; Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

$fromPy = Join-Path $From 'Scripts\python.exe'
if (-not (Test-Path $fromPy)) { Fail "$From is not a venv (no Scripts\python.exe)." }
if (Test-Path $To) { Fail "$To already exists. Remove it first, or pass another -To." }

$cfg = Join-Path $From 'pyvenv.cfg'
$baseDir = (((Get-Content $cfg) | Where-Object { $_ -match '^\s*home\s*=' } | Select-Object -First 1) -replace '^\s*home\s*=\s*', '').Trim()
$basePy = Join-Path $baseDir 'python.exe'
if (-not (Test-Path $basePy)) { Fail "The CPU venv's base interpreter is missing: $baseDir" }

Step "Reading the CPU venv"
$torchVer = (& $fromPy -c "import torch; print(torch.__version__.split('+')[0])").Trim()
$visionVer = (& $fromPy -c "import torchvision; print(torchvision.__version__.split('+')[0])").Trim()
if ($LASTEXITCODE -or -not $torchVer) { Fail "Could not read torch/torchvision from $From." }
Write-Host "  torch $torchVer, torchvision $visionVer (will be the $CudaIndex builds)"
$freeze = Join-Path $env:TEMP "kuloko-cuda-venv-freeze.txt"
# Everything but torch/torchvision, pinned exactly as the CPU venv has them.
& $fromPy -m pip freeze --exclude torch --exclude torchvision |
    Where-Object { $_ -and $_ -notmatch '^\s*#' -and $_ -notmatch '^-e ' } |
    Set-Content -Path $freeze -Encoding Ascii
if ($LASTEXITCODE) { Fail "pip freeze failed in $From." }

Step "Creating $To from $basePy"
& $basePy -m venv $To
if ($LASTEXITCODE) { Fail "python -m venv failed." }
$toPy = Join-Path $To 'Scripts\python.exe'

Step "Installing torch $torchVer + torchvision $visionVer from the $CudaIndex index"
& $toPy -m pip install --no-cache-dir "torch==$torchVer" "torchvision==$visionVer" `
    --index-url "https://download.pytorch.org/whl/$CudaIndex"
if ($LASTEXITCODE) { Fail "No $CudaIndex build of torch $torchVer. Try another -CudaIndex (see pytorch.org)." }

Step "Installing the rest, pinned to the CPU venv's versions"
& $toPy -m pip install --no-cache-dir -r $freeze
if ($LASTEXITCODE) { Fail "pip install -r failed." }

Step "Checking"
$cuda = (& $toPy -c "import torch; print(torch.version.cuda or '')").Trim()
if (-not $cuda) { Fail "torch in $To is not a CUDA build (pip replaced it?)." }
$same = (& $toPy -c "import torch; print(torch.__version__.split('+')[0])").Trim()
if ($same -ne $torchVer) { Fail "torch in $To is $same, expected $torchVer." }
$seen = (& $toPy -c "import torch; print(torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'no GPU on this machine')").Trim()
Write-Host "  torch $same, CUDA $cuda - $seen" -ForegroundColor Green
Write-Host ""
Write-Host "CUDA venv ready: $To" -ForegroundColor Green
Write-Host "  Next: .\build-prep-runtime.ps1 -Gpu -Pieces -Venv $To -FFmpeg <folder>"
