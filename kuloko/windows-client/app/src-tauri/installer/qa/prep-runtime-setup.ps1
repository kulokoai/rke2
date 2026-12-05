# Kuloko QA installer helper - unpacks the bundled Kuloko Prep runtime
# (Python + the appliance-matched Docling + its models) next to the app, where
# the app looks for it (commands/mod.rs, configured_sidecar). Run elevated by
# the NSIS hooks (hooks.nsh).
#
#   prep-runtime-setup.ps1 -Action install   -InstallDir "C:\Program Files\Kuloko QA"
#   prep-runtime-setup.ps1 -Action uninstall -InstallDir "C:\Program Files\Kuloko QA"
#
# The archive arrives as <InstallDir>\prep-runtime.zip and is deleted once
# unpacked, so the runtime exists exactly once on disk. A previous runtime is
# replaced, never merged: an upgrade must not leave the old Docling's files
# importable beside the new one.
#
# Windows PowerShell 5.1. ASCII only.
param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall')][string]$Action,
    [Parameter(Mandatory = $true)][string]$InstallDir
)
$ErrorActionPreference = 'Stop'
$dest = Join-Path $InstallDir 'prep-runtime'
$zip  = Join-Path $InstallDir 'prep-runtime.zip'
$tmp  = Join-Path $InstallDir 'prep-runtime.unpacking'

if ($Action -eq 'uninstall') {
    foreach ($d in $dest, $tmp) { if (Test-Path $d) { Remove-Item $d -Recurse -Force } }
    if (Test-Path $zip) { Remove-Item $zip -Force }
    exit 0
}

if (-not (Test-Path $zip)) { Write-Error "prep-runtime.zip is missing from $InstallDir"; exit 2 }

# Unpack beside, then swap: a failure part-way never leaves a half runtime
# where the app would find it.
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)

$python = Join-Path $tmp 'python\python.exe'
$script = Join-Path $tmp 'sidecar\kuloko_prep_sidecar.py'
if (-not (Test-Path $python) -or -not (Test-Path $script)) {
    Write-Error "The unpacked runtime is incomplete (no python.exe or sidecar script)."
    exit 3
}

if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
Rename-Item $tmp $dest
Remove-Item $zip -Force

# Smoke check: the interpreter starts from this folder alone.
$out = & (Join-Path $dest 'python\python.exe') -I -c "import sys; print(sys.prefix)" 2>&1
if ($LASTEXITCODE -ne 0) { Write-Error "The bundled Python does not start: $out"; exit 4 }
Write-Output "Kuloko Prep runtime installed at $dest"
exit 0
