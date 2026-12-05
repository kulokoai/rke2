# Build the Kuloko QA installer: the Windows app, pre-pointed at the QA
# appliance, as one setup .exe to hand to someone who has no dev tools.
#
#   powershell -ExecutionPolicy Bypass -File windows-client\build-qa-installer.ps1
#   ... -Url https://query.rag.local:7443 -Ip 38.141.211.183 -CaFile local\qa-ca.crt
#
# The defaults are the QA box seen from OUTSIDE its network (router 7443 ->
# appliance 443). A workstation ON the appliance's LAN uses the ingress on 443
# directly - no port in the address:
#   ... -Url https://query.rag.local -Ip <appliance LAN IP> -SkipReachabilityCheck
#   ... -Url https://query.rag.local -NoHostsEntry -SkipReachabilityCheck   (site DNS resolves it)
#
# What the installer does on the target machine (installer\qa\qa-setup.ps1 and
# installer\qa\prep-runtime-setup.ps1):
#   - installs "Kuloko QA" for all users (one admin prompt)
#   - carries NO document-preparation runtime (WP-RT1): the app downloads
#     Python + Docling + the models from the appliance on first start and
#     keeps them matched to it. Publish them there first (auto/DEPLOY.md,
#     "Workstation runtime"); until then the app offers "Send directly"
#   - writes %PROGRAMDATA%\Kuloko\Prep\appliance-url.txt   -> the QA address
#   - adds the QA CA to %PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem
#   - maps the QA host name to the QA server in the hosts file
# Uninstall reverses the hosts change and the address.
#
# The CA certificate is the QA box's own CA, from its administrator - never
# fetched from the network. It is public (a CA certificate, no key), but it is
# copied in at build time rather than committed, like local\qa-ca.crt itself.
#
# Windows PowerShell 5.1 compatible. Keep this file ASCII.
param(
    [string]$Url    = 'https://query.rag.local',
    [string]$Ip     = '192.168.50.201',
    [string]$CaFile = '',
    # Skip step 2 when the target is NOT reachable from this build machine -
    # e.g. an installer for a PC inside the QA network, where -Ip is a private
    # LAN address this machine cannot route to. The CA checks still run; the
    # first sign-in on the target machine is then the reachability test.
    [switch]$SkipReachabilityCheck,
    # Leave the target's hosts file alone: its DNS already resolves the host
    # name (a real site). -Ip is then ignored.
    [switch]$NoHostsEntry
)

$ErrorActionPreference = 'Stop'
$root     = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo     = Resolve-Path (Join-Path $root '..')
$app      = Join-Path $root 'app'
$qaDir    = Join-Path $app 'src-tauri\installer\qa'
if (-not $CaFile) { $CaFile = Join-Path $repo 'local\qa-ca.crt' }

function Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host ""; Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

$uri = [Uri]$Url
if ($uri.Scheme -ne 'https') { Fail "The app only talks to an https appliance: $Url" }
$hostName = $uri.Host
if ($NoHostsEntry) { $Ip = '' }
elseif (-not ($Ip -as [System.Net.IPAddress])) { Fail "-Ip is not an IP address: $Ip" }
$via = if ($Ip) { "via $Ip" } else { 'via DNS, no hosts entry' }

# -- 1. The QA CA ------------------------------------------------------------
Step "QA CA certificate: $CaFile"
if (-not (Test-Path $CaFile)) { Fail "Not found. Get the QA box's CA certificate from its administrator." }
$pem = Get-Content -Raw $CaFile
if ($pem -notmatch '-----BEGIN CERTIFICATE-----') { Fail "$CaFile is not a PEM certificate." }
if ($pem -match 'PRIVATE KEY') { Fail "$CaFile contains a private key. Never ship a key - use the CA certificate only." }
[System.IO.File]::WriteAllText((Join-Path $qaDir 'qa-ca.crt'), $pem.Trim() + "`r`n", [System.Text.Encoding]::ASCII)

# -- 2. Check the target answers, trusting ONLY that CA (what the app will do).
if ($SkipReachabilityCheck) {
    Step "Skipping the reachability check (-SkipReachabilityCheck): $Url $via is not tested from here"
    Write-Host "  Test it on the target machine: the app's first sign-in." -ForegroundColor Yellow
} else {
    Step "Checking $Url ($via) with only the QA CA trusted"
    $resolve = if ($Ip) { @('--resolve', "$($hostName):$($uri.Port):$Ip") } else { @() }
    $code = & curl.exe -s -o NUL -w '%{http_code}' --max-time 15 --ssl-no-revoke --cacert $CaFile `
        @resolve "$Url/api/auth/me"
    if ($LASTEXITCODE -ne 0) { Fail "curl exit $LASTEXITCODE - the QA server did not answer, or its certificate is not signed by $CaFile. Building for a machine inside the QA network? Use -SkipReachabilityCheck." }
    if ($code -ne '401' -and $code -ne '200') { Fail "Unexpected HTTP $code from $Url/api/auth/me (expected 401 before sign-in)." }
    Write-Host "  OK - HTTP $code, certificate trusted." -ForegroundColor Green
}

# -- 3. Where the installer points the app ----------------------------------
# Tauri copies the hooks file into target\ before makensis runs, so the hooks
# can't find their neighbours by relative path: KQA_SRC is this folder,
# absolute, prepended to the template.
$target = @(
    "; Generated by build-qa-installer.ps1 from hooks.template.nsh - do not edit, do not commit.",
    "!define KQA_URL `"$Url`"",
    "!define KQA_HOST `"$hostName`"",
    "!define KQA_IP `"$(if ($Ip) { $Ip } else { 'none' })`"",
    "!define KQA_SRC `"$((Resolve-Path $qaDir).Path)`"",
    ""
) + [System.IO.File]::ReadAllLines((Join-Path $qaDir 'hooks.template.nsh'))
[System.IO.File]::WriteAllLines((Join-Path $qaDir 'hooks.generated.nsh'), [string[]]$target, [System.Text.Encoding]::ASCII)

# -- 4. Build -----------------------------------------------------------------
# One build id for both the app inside (ui/build-stamp.cjs reads
# RAG_UI_BUILD_ID) and the installer's file name ("..._b<id>.exe"). The
# appliance reads the id from the uploaded file's name and a running app
# compares it with its own, to tell its user a newer version is here
# (app/src/shell/updates.ts, backend routers/installer.py).
$build = (& git -C $repo rev-parse --short HEAD).Trim()
if ($LASTEXITCODE -or -not $build) { Fail 'Could not read this checkout''s commit (git rev-parse).' }
& git -C $repo diff --quiet
if ($LASTEXITCODE) { $build = "$build-dirty" }
$env:RAG_UI_BUILD_ID = $build
Step "Building $build (release; the first build takes several minutes)"
Push-Location $app
try {
    if (-not (Test-Path 'node_modules')) { & pnpm install --frozen-lockfile; if ($LASTEXITCODE) { Fail 'pnpm install failed.' } }
    & pnpm tauri build --config src-tauri/tauri.qa.conf.json
    if ($LASTEXITCODE) { Fail 'tauri build failed - see the output above.' }
} finally {
    Pop-Location
}

$exe = Get-ChildItem (Join-Path $app 'src-tauri\target\release\bundle\nsis') -Filter '*.exe' |
    Where-Object { $_.BaseName -notmatch '_b[0-9a-f]{7,}(-dirty)?$' } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $exe) { Fail 'Build finished but no installer was found under target\release\bundle\nsis.' }
$named = Join-Path $exe.DirectoryName ("{0}_b{1}{2}" -f $exe.BaseName, $build, $exe.Extension)
Move-Item -Force $exe.FullName $named
$exe = Get-Item $named

Step "Installer ready"
Write-Host "  $($exe.FullName)" -ForegroundColor Green
Write-Host ("  {0:N0} MB - points at {1} ({2})" -f ($exe.Length / 1MB), $Url, $via)
Write-Host "  Unsigned: Windows SmartScreen will warn. 'More info' -> 'Run anyway'."
