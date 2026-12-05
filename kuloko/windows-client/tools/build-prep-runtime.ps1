# Build the self-contained Kuloko Prep runtime: everything workstation document
# preparation needs, in one folder that runs on a machine with nothing
# installed - no Python, no venv, no C:\Projects, no D:\kuloko-spike.
#
#   powershell -ExecutionPolicy Bypass -File windows-client\tools\build-prep-runtime.ps1
#   ... -Venv D:\kuloko-spike\venv-2127-cuda -Models D:\kuloko-spike\models\docling-2127
#
# Output (gitignored):
#   windows-client\build\prep-runtime\        the runtime, laid out as installed
#       python\                                a relocatable CPython (the venv's own
#                                              base interpreter, same version) with
#                                              the venv's packages in Lib\site-packages
#                                              and the Visual C++ runtime DLLs app-local
#       sidecar\                               kuloko_prep_sidecar.py and its modules
#       models\docling\                        the appliance-matched Docling weights
#                                              (a version-neutral name since WP-V5)
#   windows-client\build\prep-runtime.zip      the same, as the installer ships it
#
# The app finds it at <install dir>\prep-runtime (commands/mod.rs,
# configured_sidecar) when the developer environment variables are unset.
#
# WHY A COPIED BASE INSTALL, NOT THE VENV: a venv is not relocatable - its
# python.exe is a launcher that runs the interpreter named in pyvenv.cfg
# (C:\Python312 here). A full CPython install IS relocatable on Windows: it
# finds its standard library next to its own python.exe. So the runtime is the
# venv's base interpreter with the venv's site-packages poured into it.
#
# The self-test at the end runs the sidecar exactly as the app does - clean
# environment, no other Python on PATH, offline flags - and converts a scanned
# page through the appliance's own extraction profile, which loads the layout,
# table and OCR models, then a short video made by the runtime's own ffmpeg
# (Whisper, scenes, face detector, frame OCR). A runtime that fails it is not
# zipped. The video step exists because a runtime whose sidecar could not find
# its bundled ffmpeg passed the page test, was published, and fell back to the
# appliance for every video on every clean workstation (2026-11-06).
#
# Windows PowerShell 5.1 compatible. Keep this file ASCII.
param(
    # Docling 2.127 (docling-serve v1.33.0) since WP-D127 / WP-V5. Pass the
    # 2.99 pair only for an appliance still on docling-serve v1.22.0.
    # The CUDA build of torch (+cu126): Whisper then runs on a workstation's
    # NVIDIA GPU, and on the CPU where there is none. The CPU-only venv-2127
    # shipped until 2026-11-06 and transcribed on the CPU everywhere, GPU or
    # not; the self-test now fails a build that does that on a GPU machine.
    [string]$Venv   = 'D:\kuloko-spike\venv-2127-cuda',
    [string]$Models = 'D:\kuloko-spike\models\docling-2127',
    [switch]$SkipZip,
    # WP-RT1: write the runtime as the pieces the appliance serves
    # (build\prep-runtime-pieces\: python/docling/media zips + manifest.json)
    # instead of one installer zip. Copy that folder's contents to the
    # appliance - auto/DEPLOY.md, "Workstation runtime".
    [switch]$Pieces,
    # Whisper weights, with the face models in its opencv\ subfolder: the
    # layout the sidecar reads (KULOKO_PREP_MODELS). The media piece, and the
    # self-test's video step.
    [string]$Media  = 'D:\kuloko-spike\models\whisper',
    # A folder holding ffmpeg.exe and ffprobe.exe (static Windows build).
    # Copied beside python.exe; the sidecar puts that folder on PATH, so a
    # workstation needs no ffmpeg of its own for video and audio.
    [string]$FFmpeg = '',
    # WP-GPU1: a CUDA runtime, so Whisper transcribes on the workstation's
    # NVIDIA GPU (and falls back to the CPU without one). Needs a venv whose
    # torch is a CUDA build (tools\make-cuda-venv.ps1) and -Pieces: CUDA torch
    # is far past the installer's 2 GB limit, so it is served by the appliance.
    [switch]$Gpu,
    # Video profile v3: a folder holding ollama\ (ollama.exe and its lib\,
    # NVIDIA and CPU libraries; the ROCm ones are not needed) and models\ (an
    # OLLAMA_MODELS folder holding only the profile's caption_model). Written
    # as the optional vision piece; the self-test then captions the test
    # video's frames on this machine's GPU. Omitted: no vision piece, and
    # workstations leave frame descriptions to the appliance, as before.
    [string]$Vision = '',
    # Where the runtime and its pieces are written. The GPU build needs ~15 GB
    # free (the unpacked runtime plus ~5 GB of zips); point this at a roomier
    # drive than the checkout's when that one is short.
    [string]$BuildDir = ''
)

$ErrorActionPreference = 'Stop'
$tools   = Split-Path -Parent $MyInvocation.MyCommand.Path
$client  = Resolve-Path (Join-Path $tools '..')
$repo    = Resolve-Path (Join-Path $client '..')
$build   = if ($BuildDir) { $BuildDir } else { Join-Path $client 'build' }
$out     = Join-Path $build 'prep-runtime'
$zip     = Join-Path $build 'prep-runtime.zip'

function Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host ""; Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

# robocopy exit codes 0-7 are success (8+ is failure).
function Mirror($from, $to, [string[]]$extra) {
    $rcArgs = @($from, $to, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1') + $extra
    & robocopy @rcArgs | Out-Null
    if ($LASTEXITCODE -ge 8) { Fail "robocopy $from -> $to failed (exit $LASTEXITCODE)" }
}

# -- 1. Inputs ----------------------------------------------------------------
Step "Inputs"
$cfg = Join-Path $Venv 'pyvenv.cfg'
if (-not (Test-Path $cfg)) { Fail "$Venv is not a venv (no pyvenv.cfg)." }
$baseDir = ((Get-Content $cfg) | Where-Object { $_ -match '^\s*home\s*=' } | Select-Object -First 1) -replace '^\s*home\s*=\s*', ''
$baseDir = $baseDir.Trim()
if (-not (Test-Path (Join-Path $baseDir 'python.exe'))) { Fail "The venv's base interpreter is missing: $baseDir" }
$siteSrc = Join-Path $Venv 'Lib\site-packages'
if (-not (Test-Path $siteSrc)) { Fail "No site-packages in $Venv" }
if (-not (Test-Path (Join-Path $Models 'RapidOcr'))) { Fail "$Models does not look like Docling weights (no RapidOcr folder)." }
$baseVer = & (Join-Path $baseDir 'python.exe') -c "import sys; print('%d.%d.%d' % sys.version_info[:3])"
$venvVer = ((Get-Content $cfg) | Where-Object { $_ -match '^\s*version\s*=' }) -replace '^\s*version\s*=\s*', ''
if ($baseVer.Trim() -ne $venvVer.Trim()) { Fail "Base Python is $baseVer but the venv was built with $venvVer - rebuild the venv." }
$docling = & (Join-Path $Venv 'Scripts\python.exe') -c "import importlib.metadata as m; print(m.version('docling-slim'))"
Write-Host "  venv      $Venv (docling-slim $docling)"
# WP-GPU1: the venv's torch must match the flavour asked for, so a CPU build
# never ships as "GPU" and a 3 GB CUDA torch never slips into the installer.
$torchCuda = (& (Join-Path $Venv 'Scripts\python.exe') -c "import torch; print(torch.version.cuda or '')").Trim()
if ($LASTEXITCODE) { Fail "Could not import torch from $Venv." }
if ($Gpu) {
    if (-not $Pieces) { Fail "-Gpu needs -Pieces: a CUDA runtime is too large for the installer, the appliance serves it." }
    if (-not $torchCuda) { Fail "-Gpu, but $Venv has a CPU-only torch. Build a CUDA venv first (tools\make-cuda-venv.ps1) and pass it as -Venv." }
    Write-Host "  torch     CUDA $torchCuda (GPU runtime)"
} else {
    if ($torchCuda) { Fail "$Venv has a CUDA torch ($torchCuda). Pass -Gpu -Pieces for a GPU runtime, or use the CPU venv." }
    Write-Host "  torch     CPU"
}
Write-Host "  base      $baseDir (Python $baseVer)"
Write-Host "  models    $Models"
# The self-test prepares a video, so Whisper and the face models are needed
# for every build, not only -Pieces.
if (-not (Test-Path (Join-Path $Media 'large-v3-turbo.pt'))) { Fail "$Media has no large-v3-turbo.pt." }
if (-not (Test-Path (Join-Path $Media 'opencv\face_detection_yunet_2023mar.onnx'))) { Fail "$Media has no opencv\face_detection_yunet_2023mar.onnx." }
Write-Host "  media     $Media"
if ($Vision) {
    if (-not (Test-Path (Join-Path $Vision 'ollama\ollama.exe'))) { Fail "$Vision has no ollama\ollama.exe." }
    # The caption model the appliance publishes (backend video_profile.py).
    $captionModel = (Select-String -Path (Join-Path $repo 'backend\kuloko_api\video_profile.py') -Pattern '"caption_model":\s*"([^"]+)"').Matches[0].Groups[1].Value
    $mName, $mTag = $captionModel.Split(':')
    if (-not $mTag) { $mTag = 'latest' }
    $mManifest = Join-Path $Vision "models\manifests\registry.ollama.ai\library\$mName\$mTag"
    if (-not (Test-Path $mManifest)) { Fail "$Vision\models does not hold $captionModel (no $mManifest)." }
    $others = Get-ChildItem (Join-Path $Vision 'models\manifests') -Recurse -File | Where-Object { $_.FullName -ne (Resolve-Path $mManifest).Path }
    if ($others) { Fail "$Vision\models holds other models too ($($others[0].FullName)); it must hold only $captionModel." }
    if (Test-Path (Join-Path $Vision 'ollama\lib\ollama\rocm_v7_1')) { Write-Host "  note: ollama\lib\ollama\rocm_* is AMD-only and could be removed to save space" }
    Write-Host "  vision    $Vision ($captionModel)"
}
# A published runtime must be traceable to the sidecar code it carries:
# deploy.sh compares this tree with the code it deploys and warns when the
# runtime is stale (a stale runtime once failed every video on every clean
# workstation, silently). Git's tree id is the same on Windows and Linux,
# whatever the checkout's line endings. Uncommitted changes have no id.
if ($Pieces) {
    $dirty = & git -C $repo status --porcelain -- windows-client/sidecar
    if ($dirty) { Fail "windows-client\sidecar has uncommitted changes. Commit them first, so the published runtime can be traced to its code." }
    $sidecarTree = (& git -C $repo rev-parse HEAD:windows-client/sidecar).Trim()
    if ($LASTEXITCODE -or -not $sidecarTree) { Fail "Could not read the sidecar's git tree (git rev-parse HEAD:windows-client/sidecar)." }
    Write-Host "  sidecar   tree $sidecarTree"
}

# -- 2. Lay out the runtime ---------------------------------------------------
Step "Copying the interpreter, packages, sidecar and models into $out"
New-Item -ItemType Directory -Force -Path $out | Out-Null
$py = Join-Path $out 'python'

# The base install minus what a headless sidecar never uses (docs, tests,
# Tk, IDLE, headers, import libs, the base install's own site-packages and
# Scripts - the venv's packages replace them).
Mirror $baseDir $py @('/XD', (Join-Path $baseDir 'Lib\site-packages'), (Join-Path $baseDir 'Scripts'),
    (Join-Path $baseDir 'Doc'), (Join-Path $baseDir 'include'), (Join-Path $baseDir 'libs'), (Join-Path $baseDir 'tcl'),
    (Join-Path $baseDir 'Tools'), (Join-Path $baseDir 'Lib\test'), (Join-Path $baseDir 'Lib\idlelib'),
    (Join-Path $baseDir 'Lib\tkinter'), (Join-Path $baseDir 'Lib\turtledemo'), '__pycache__',
    '/XF', 'NEWS.txt', '*.pdb')
# The 2.127 venv is the server image's pip freeze, so it carries server-only
# packages the sidecar never imports: ray and googleapiclient are reached only
# through jobkit's Ray orchestrator and Google Drive connector, kubernetes and
# gradio not at all, pyarrow only as pandas' optional backend, grpc only by the
# remote KServe engine, cuda only by rapidocr's TensorRT engine; cloud SDKs,
# Jupyter/test tooling and packaging tools; plus torch's C++ build files.
# Without dropping them the zip passes NSIS's 2 GB limit.
$serverOnly = 'ray', 'googleapiclient', 'kubernetes', 'gradio', 'pyarrow', 'IPython', 'torch\include',
    'grpc', 'cuda', 'botocore', 'boto3', 's3transfer', 'azure', 'sentry_sdk', 'redis', 'opentelemetry',
    'faker', 'jedi', 'ipywidgets', 'widgetsnbextension', 'prompt_toolkit', '_pytest', 'pytest',
    'pip', 'virtualenv'
# NOT torchgen: torch.utils._python_dispatch imports it at runtime.
Mirror $siteSrc (Join-Path $py 'Lib\site-packages') (@('/XD', '__pycache__') +
    ($serverOnly | ForEach-Object { Join-Path $siteSrc $_ }) + @('/XF', '*.lib'))
# /MIR never purges what /XD excludes: clear copies left by an earlier build.
foreach ($p in $serverOnly) {
    $stale = Join-Path $py "Lib\site-packages\$p"
    if (Test-Path $stale) { Remove-Item $stale -Recurse -Force }
}
Get-ChildItem (Join-Path $py 'Lib\site-packages') -Recurse -Filter *.lib -File | Remove-Item -Force

# The Visual C++ runtime, app-local. PyTorch, OpenCV and onnxruntime need
# msvcp140/vcruntime140_1/vcomp140, which a clean machine may not have.
# Microsoft permits app-local deployment of these redistributable DLLs; the
# System32 copies are used because they are newer than the ones Python ships.
# torch_cpu.dll (2.14) also imports vcruntime140_threads.dll; without it a
# machine with no VC++ redistributable fails to load torch\lib\shm.dll.
$vc = 'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll',
      'msvcp140_codecvt_ids.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'vcruntime140_threads.dll',
      'concrt140.dll', 'vcomp140.dll'
foreach ($dll in $vc) {
    $src = Join-Path $env:SystemRoot "System32\$dll"
    if (-not (Test-Path $src)) { Fail "$src missing - install the Visual C++ 2015-2022 x64 redistributable on the BUILD machine." }
    Copy-Item $src (Join-Path $py $dll) -Force
}

foreach ($exe in 'ffmpeg.exe', 'ffprobe.exe') {
    $src = if ($FFmpeg) { Join-Path $FFmpeg $exe } else { '' }
    if (-not $src -or -not (Test-Path $src)) { Fail "No $exe - pass -FFmpeg <folder holding ffmpeg.exe and ffprobe.exe>." }
    Copy-Item $src (Join-Path $py $exe) -Force
}
# Ship an LGPL build only; its licence travels with it.
$ffLicence = @((Join-Path $FFmpeg 'LICENSE.txt'), (Join-Path (Split-Path -Parent $FFmpeg) 'LICENSE.txt')) |
    Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $ffLicence) { Fail "No LICENSE.txt beside or above $FFmpeg - ship the ffmpeg build's licence with it." }
Copy-Item $ffLicence (Join-Path $py 'ffmpeg-LICENSE.txt') -Force

$sidecar = Join-Path $out 'sidecar'
New-Item -ItemType Directory -Force -Path $sidecar | Out-Null
Get-ChildItem $sidecar -Filter *.py | Remove-Item -Force
Get-ChildItem (Join-Path $client 'sidecar') -Filter *.py | Where-Object { $_.Name -notlike 'test_*' } |
    ForEach-Object { Copy-Item $_.FullName $sidecar }

Mirror $Models (Join-Path $out 'models\docling') @()

# -- 3. Nothing may point back at the build machine --------------------------
Step "Checking for absolute paths back to the build machine"
$leaks = Get-ChildItem (Join-Path $py 'Lib\site-packages') -Recurse -Include *.pth, *.cfg, direct_url.json -File |
    Select-String -SimpleMatch -Pattern $Venv, $baseDir, 'C:\Projects', 'kuloko-spike' -List |
    Where-Object { $_.Path -notlike '*direct_url.json' }
if ($leaks) {
    $leaks | ForEach-Object { Write-Host "  $($_.Path): $($_.Line)" }
    Fail "Files in the runtime refer to the build machine."
}
Write-Host "  none" -ForegroundColor Green

# -- 3b. Precompile ------------------------------------------------------------
# The runtime is installed under Program Files, which ordinary users can't
# write to, so Python could never cache bytecode there and would recompile
# torch/docling on EVERY start. Ship the bytecode, in unchecked-hash mode:
# never re-validated against source timestamps (which a zip round-trip
# rounds to 2 seconds), so it is always used. The sources never change after
# the build, so there is nothing to invalidate.
Step "Precompiling bytecode (unchecked-hash)"
& (Join-Path $py 'python.exe') -m compileall -q -f -j 0 --invalidation-mode unchecked-hash `
    (Join-Path $py 'Lib') $sidecar | Out-Null
# compileall exits 1 when any file fails to compile (some packages ship
# deliberately-invalid test files); that is tolerated - the self-test below
# is what proves the runtime works.
Write-Host "  done (exit $LASTEXITCODE)"

# -- 4. Self-test: run it the way the app does -------------------------------
Step "Self-test: probe + a scanned page + a short video, clean environment"
# WP-GPU1: a GPU runtime built on a machine with an NVIDIA GPU must actually
# transcribe on it; without a GPU here it can only prove the CPU fallback.
$expect = @()
if ($Gpu -and (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) { $expect = @('--expect-device', 'cuda') }
elseif (-not $Gpu) { $expect = @('--expect-device', 'cpu') }
$visionArgs = if ($Vision) { @('--vision', $Vision) } else { @() }
& (Join-Path $Venv 'Scripts\python.exe') (Join-Path $tools 'selftest_prep_runtime.py') `
    --runtime $out --prep-py (Join-Path $repo 'backend\kuloko_api\routers\prep.py') --models $Media @expect @visionArgs
if ($LASTEXITCODE) { Fail "Self-test failed - the runtime was not zipped." }

# -- 5a. Pieces (WP-RT1) -------------------------------------------------------
if ($Pieces) {
    Step "Writing the appliance-served pieces"
    $pieceDir = Join-Path $build 'prep-runtime-pieces'
    if (Test-Path $pieceDir) { Remove-Item $pieceDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $pieceDir | Out-Null
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    # One zip from several folders, each under its own top-level name, with
    # forward-slash entry names (what bsdtar on the workstation expects).
    function Write-Piece($role, [hashtable]$folders) {
        $tmp = Join-Path $pieceDir "$role.zip"
        $zipStream = [System.IO.File]::Open($tmp, [System.IO.FileMode]::CreateNew)
        $archive = New-Object System.IO.Compression.ZipArchive($zipStream, [System.IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($top in $folders.Keys) {
                $base = (Resolve-Path $folders[$top]).Path.TrimEnd('\')
                Get-ChildItem $base -Recurse -File | ForEach-Object {
                    $entry = $top + '/' + $_.FullName.Substring($base.Length + 1).Replace('\', '/')
                    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                        $archive, $_.FullName, $entry, [System.IO.Compression.CompressionLevel]::Optimal)
                }
            }
        } finally { $archive.Dispose(); $zipStream.Dispose() }
        $sha = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
        $name = "$role-$($sha.Substring(0, 16)).zip"
        Move-Item $tmp (Join-Path $pieceDir $name)
        $bytes = (Get-Item (Join-Path $pieceDir $name)).Length
        Write-Host ("  {0,-34} {1,8:N0} MB" -f $name, ($bytes / 1MB))
        # The appliance refuses a piece over 4 GiB (routers/prep_runtime.py).
        if ($bytes -ge 4GB) { Fail ("$name is {0:N0} MB - over the appliance's 4 GiB piece limit." -f ($bytes / 1MB)) }
        return [ordered]@{ role = $role; name = $name; bytes = $bytes; sha256 = $sha }
    }

    $list = @(
        (Write-Piece 'python'  @{ python = $py; sidecar = $sidecar }),
        (Write-Piece 'docling' @{ docling = (Join-Path $out 'models\docling') }),
        (Write-Piece 'media'   @{ whisper = $Media })
    )
    if ($Vision) { $list += (Write-Piece 'vision' @{ vision = $Vision }) }
    $manifest = [ordered]@{
        schema          = 1
        # "-cuda" marks a GPU runtime wherever the id is shown (the
        # appliance's Prep runtime card, the workstation's runtime line).
        runtime_id      = "$($docling.Trim())-$(Get-Date -Format 'yyyyMMdd-HHmm')$(if ($Gpu) { '-cuda' } else { '' })"
        docling_version = $docling.Trim()
        # WP-GPU1: informational; the appliance ignores it.
        accelerator     = $(if ($Gpu) { "cuda$torchCuda" } else { 'cpu' })
        # The sidecar code inside the python piece (see Inputs). The
        # appliance ignores it; auto/deploy.sh reads it.
        sidecar_tree    = $sidecarTree
        pieces          = $list
    }
    # manifest.json is written LAST on the appliance too: copying it is what
    # switches workstations over.
    [System.IO.File]::WriteAllText((Join-Path $pieceDir 'manifest.json'),
        ($manifest | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ""
    Write-Host "Pieces ready: $pieceDir" -ForegroundColor Green
    Write-Host "  Copy the .zip files to the appliance first, manifest.json last (auto/DEPLOY.md)."
    exit 0
}

# -- 5. Zip --------------------------------------------------------------------
if ($SkipZip) { Write-Host ""; Write-Host "Runtime ready (zip skipped): $out" -ForegroundColor Green; exit 0 }
Step "Zipping (this takes a few minutes)"
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($out, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
$mb = (Get-Item $zip).Length / 1MB
# NSIS cannot embed a single file of 2 GiB or more.
if ($mb -ge 1900) { Fail ("prep-runtime.zip is {0:N0} MB - too large for the NSIS installer (limit ~2 GB)." -f $mb) }
$sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
Set-Content -Path "$zip.sha256" -Value "$sha  prep-runtime.zip" -Encoding Ascii
Write-Host ""
Write-Host ("Runtime ready: {0}  ({1:N0} MB, sha256 {2})" -f $zip, $mb, $sha) -ForegroundColor Green
