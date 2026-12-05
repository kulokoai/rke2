# WP-RT1: test the INSTALLED desktop app's runtime download, end to end,
# without an appliance. Run elevated, via windows-client\test-installed-runtime.bat.
#
# The installed app is a release build, so it talks only HTTPS, and only to an
# appliance whose CA is in %PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem. So for
# the length of the test:
#
#   1. A throwaway test CA and a certificate for localhost are made
#      (C:\kuloko-rt-test\tls, valid 7 days).
#   2. The runtime in build\prep-runtime-pieces is published to the test
#      appliance folder (C:\kuloko-rt-test\installer\runtime) and served over
#      HTTPS on localhost:8443 by the appliance's own router.
#   3. The installed app's appliance address and CA file are BACKED UP, then
#      pointed at localhost (the test CA is appended to the CA file).
#   4. The installed app is started, as you, and its download is watched:
#      %LOCALAPPDATA%\Kuloko\Prep\runtime, the real location.
#   5. Address and CA file are RESTORED (always: try/finally), the server
#      stopped. Close the app when it has finished.
#
#   -Fresh   delete %LOCALAPPDATA%\Kuloko\Prep\runtime first (a first install)
#
# Windows PowerShell 5.1 compatible. Keep this file ASCII.
param([switch]$Fresh)

$ErrorActionPreference = 'Stop'
$tools   = Split-Path -Parent $MyInvocation.MyCommand.Path
$client  = Resolve-Path (Join-Path $tools '..')
$repo    = Resolve-Path (Join-Path $client '..')
$test    = 'C:\kuloko-rt-test'
$tls     = Join-Path $test 'tls'
$serve   = Join-Path $test 'installer\runtime'
$pieces  = Join-Path $client 'build\prep-runtime-pieces'
$pd      = Join-Path $env:ProgramData 'Kuloko\Prep'
$appExe  = Join-Path $env:ProgramFiles 'Kuloko QA\kuloko-prep.exe'
$openssl = Join-Path $env:ProgramFiles 'Git\usr\bin\openssl.exe'
$apiPy   = 'D:\kuloko-spike\venv-api\Scripts\python.exe'
$runtime = Join-Path $env:LOCALAPPDATA 'Kuloko\Prep\runtime'
$logs    = Join-Path $env:LOCALAPPDATA 'Kuloko\Prep\logs'
$port    = 8443

function Step($m) { Write-Host ""; Write-Host "==> $m" -ForegroundColor Cyan }
function Fail($m) { Write-Host ""; Write-Host "FAILED: $m" -ForegroundColor Red; exit 1 }
# Windows PowerShell 5.1 turns ANY stderr from a native program into a
# terminating error under 'Stop' (openssl prints progress dots there), so
# native programs run under 'Continue' and are judged by their exit code.
function Run($exe) {
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $out = & $exe @args 2>&1 } finally { $ErrorActionPreference = $eap }
    if ($LASTEXITCODE) {
        $out | Select-Object -Last 5 | ForEach-Object { Write-Host "  $_" }
        Fail "$(Split-Path -Leaf $exe) exited $LASTEXITCODE."
    }
    $out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }
}
$env:MSYS_NO_PATHCONV = '1'   # Git's openssl must not rewrite -subj "/CN=..." as a path

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Fail "Run as administrator (the app's settings are in $pd)." }
foreach ($need in @($appExe, $openssl, $apiPy, (Join-Path $pieces 'manifest.json'), (Join-Path $pd 'appliance-url.txt'))) {
    if (-not (Test-Path $need)) { Fail "Missing: $need" }
}

# -- 1. Test CA + localhost certificate -----------------------------------------
Step "Test CA and localhost certificate: $tls"
New-Item -ItemType Directory -Force -Path $tls | Out-Null
Push-Location $tls
try {
    Run $openssl req -x509 -newkey rsa:2048 -nodes -days 7 -keyout ca.key -out ca.pem `
        -subj "/CN=Kuloko RT1 Test CA (delete me)" `
        -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" | Out-Null
    Run $openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=localhost" | Out-Null
    Set-Content -Encoding Ascii server.ext @(
        "basicConstraints=CA:FALSE", "keyUsage=critical,digitalSignature,keyEncipherment",
        "extendedKeyUsage=serverAuth", "subjectAltName=DNS:localhost,IP:127.0.0.1")
    Run $openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 7 `
        -extfile server.ext -out server.pem | Out-Null
    if (-not (Test-Path server.pem)) { Fail "openssl did not produce the certificate." }
} finally { Pop-Location }

# -- 2. Publish and serve -------------------------------------------------------
Step "Publishing $pieces to the test appliance folder"
New-Item -ItemType Directory -Force -Path $serve | Out-Null
Remove-Item (Join-Path $serve 'manifest.json') -ErrorAction SilentlyContinue
Copy-Item (Join-Path $pieces '*.zip') $serve -Force
Copy-Item (Join-Path $pieces 'manifest.json') $serve -Force

$urlFile = Join-Path $pd 'appliance-url.txt'
$caFile  = Join-Path $pd 'appliance-ca.pem'
$urlBak  = "$urlFile.rt1-test-bak"
$caBak   = "$caFile.rt1-test-bak"
$server  = $null
try {
    Step "Serving it over HTTPS on localhost:$port (the appliance's own router)"
    $server = Start-Process -FilePath $apiPy -PassThru -WindowStyle Minimized -ArgumentList @(
        "`"$(Join-Path $tools 'serve_prep_runtime.py')`"", "`"$(Join-Path $test 'installer')`"", $port,
        "`"$(Join-Path $tls 'server.pem')`"", "`"$(Join-Path $tls 'server.key')`"")
    $ok = $false
    for ($i = 0; $i -lt 60 -and -not $ok; $i++) {
        Start-Sleep -Seconds 2
        $ErrorActionPreference = 'Continue'
        $body = & curl.exe -s --max-time 300 --ssl-no-revoke --cacert (Join-Path $tls 'ca.pem') "https://localhost:$port/api/prep/runtime/manifest" 2>$null
        $ok = $LASTEXITCODE -eq 0 -and $body
        $ErrorActionPreference = 'Stop'
    }
    if (-not $ok) { Fail "The test appliance did not answer over HTTPS." }
    Write-Host "  $($body.Substring(0, [Math]::Min(160, $body.Length)))..."

    # -- 3. Point the installed app at it (backed up first) ---------------------
    Step "Pointing the installed app at https://localhost:$port (originals backed up)"
    Copy-Item $urlFile $urlBak -Force
    Copy-Item $caFile $caBak -Force
    Set-Content -Path $urlFile -Value "https://localhost:$port" -Encoding Ascii
    Add-Content -Path $caFile -Value ("`r`n" + (Get-Content -Raw (Join-Path $tls 'ca.pem'))) -Encoding Ascii

    if ($Fresh -and (Test-Path $runtime)) {
        Step "Removing $runtime (-Fresh: a first install)"
        Remove-Item $runtime -Recurse -Force
    }

    # -- 4. Start the installed app, as the signed-in user (not elevated) -------
    Step "Starting the installed app: $appExe"
    Get-Process kuloko-prep -ErrorAction SilentlyContinue | Stop-Process -Force
    # Only log lines written from here on count: an earlier run's "Failed" is
    # still in the same day's log and must not end this one.
    $seen = @{}
    Get-ChildItem $logs -File -ErrorAction SilentlyContinue | ForEach-Object {
        $seen[$_.FullName] = @(Get-Content $_.FullName).Count }
    Start-Process explorer.exe -ArgumentList "`"$appExe`""
    $before = (Get-Date)

    Step "Watching $runtime (up to 30 minutes)"
    $done = $false
    for ($i = 0; $i -lt 360 -and -not $done; $i++) {
        Start-Sleep -Seconds 5
        $current = Join-Path $runtime 'current.json'
        $mb = 0
        if (Test-Path $runtime) {
            $mb = [int]((Get-ChildItem $runtime -Recurse -File -ErrorAction SilentlyContinue |
                Measure-Object Length -Sum).Sum / 1MB)
        }
        Write-Host ("`r  {0,5:N0} MB on disk  ({1:mm\:ss})" -f $mb, ((Get-Date) - $before)) -NoNewline
        $log = Get-ChildItem $logs -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        $tail = @()
        if ($log) {
            $skip = if ($seen.ContainsKey($log.FullName)) { $seen[$log.FullName] } else { 0 }
            $tail = @(Get-Content $log.FullName | Select-Object -Skip $skip | Where-Object { $_ -match 'workstation runtime' })
        }
        if ($tail -match 'Ready') { $done = $true }
        if ($tail -match 'Failed|Unavailable') {
            Write-Host ""; $tail | Select-Object -Last 3 | ForEach-Object { Write-Host "  $_" }
            Fail "The installed app could not install the runtime (log: $($log.FullName))."
        }
    }
    Write-Host ""
    if (-not $done) { Fail "No 'Ready' in the app's log within 30 minutes." }

    $c = Get-Content (Join-Path $runtime 'current.json') | ConvertFrom-Json
    $py = Join-Path $runtime "pieces\$($c.python)\python\python.exe"
    Run $py -I -c "import docling, whisper, cv2, importlib.metadata as m; print('  installed: docling', m.version('docling-slim'), '+ whisper + cv2')"
    Write-Host ""
    Write-Host "PASSED: the installed app downloaded and installed its runtime from the (test) appliance." -ForegroundColor Green
    Write-Host "  $runtime"
}
finally {
    # -- 5. Always put the app's real settings back ------------------------------
    if (Test-Path $urlBak) { Move-Item $urlBak $urlFile -Force }
    if (Test-Path $caBak)  { Move-Item $caBak  $caFile  -Force }
    if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
    Write-Host ""
    Write-Host "Restored the app's appliance address and CA file; stopped the test appliance." -ForegroundColor Yellow
    Write-Host "Close Kuloko QA now: restarted, it talks to the real QA appliance again."
}
