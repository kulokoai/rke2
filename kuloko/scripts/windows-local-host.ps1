#Requires -Version 5.1
<#
.SYNOPSIS
  Give the LOCAL appliance stack a second hostname, so this workstation can
  reach it while query.rag.local resolves to a remote QA server.

.DESCRIPTION
  Dev-workstation only. Nothing here ships: every file it writes is
  gitignored (compose\caddy\certs\*, compose\.env).

    1. Reissues compose\caddy\certs\rag.crt with the extra name added to its
       SANs, signed by the EXISTING local CA (local-ca.crt / local-ca.key) and
       reusing the existing rag.key. The CA is untouched, so Kuloko Prep's
       trusted %PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem keeps working.
       The old rag.crt is kept as rag.crt.bak-<timestamp>.
    2. Writes compose\caddy\certs\local-host.caddy, which the Caddyfile's
       `import /etc/caddy/certs/*.caddy` picks up: the extra name gets the
       same TLS, headers and two routes as query.rag.local, nothing more.
    3. Records KULOKO_LOCAL_HOST=<name> in compose\.env. local\start-kuloko.ps1
       and windows-client\dev-appliance.bat read it to target the local stack.
    4. Reloads Caddy and checks the name answers on 127.0.0.1.
    5. With -UpdateHosts (elevated), adds "127.0.0.1  <name>" to the hosts
       file. It never touches any query.rag.local line.

.EXAMPLE
  scripts\windows-local-host.cmd
  scripts\windows-local-host.cmd local-query.rag.local -UpdateHosts
#>
param(
  [string]$HostName = 'local-query.rag.local',
  [switch]$UpdateHosts
)

# Continue, as in localstart-kuloko.ps1: Windows PowerShell 5.1 turns native
# stderr into terminating errors under Stop. Failures are checked explicitly
# ($LASTEXITCODE, Fail), and file operations that must not half-happen pass
# -ErrorAction Stop themselves.
$ErrorActionPreference = 'Continue'
$RepoRoot   = Split-Path -Parent $PSScriptRoot
$ComposeDir = Join-Path $RepoRoot 'compose'
$EnvFile    = Join-Path $ComposeDir '.env'
$CertDir    = Join-Path $ComposeDir 'caddy\certs'
$Utf8       = New-Object System.Text.UTF8Encoding $false

# The names rag.crt has always carried (compose\caddy\certs\gen-ca-leaf.sh).
$BaseSans = @('query.rag.local', 'nodered.rag.local', 'qdrant.rag.local',
              'ollama.rag.local', 'docling.rag.local', 'files.rag.local')

function Step($msg) { Write-Host ''; Write-Host "==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host ''; Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

$HostName = $HostName.Trim().ToLowerInvariant()
if ($HostName -notmatch '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$') {
  Fail "'$HostName' is not a valid hostname."
}
if ($BaseSans -contains $HostName) {
  Fail "'$HostName' is already one of the appliance's own names. Pick a different one (e.g. local-query.rag.local)."
}

$caCrt  = Join-Path $CertDir 'local-ca.crt'
$caKey  = Join-Path $CertDir 'local-ca.key'
$leafKey = Join-Path $CertDir 'rag.key'
$leafCrt = Join-Path $CertDir 'rag.crt'
foreach ($f in @($caCrt, $caKey, $leafKey, $leafCrt)) {
  if (-not (Test-Path -LiteralPath $f)) {
    Fail "$f is missing. This needs the local CA set up by compose\caddy\certs\gen-ca-leaf.sh."
  }
}

# openssl: Git for Windows' copy first (known-good), else whatever is on PATH.
# Other builds on PATH (e.g. Strawberry Perl's) can point at a config file
# that does not exist, so every call gets a minimal config of our own below.
$openssl = $null
foreach ($p in @("$env:ProgramFiles\Git\usr\bin\openssl.exe", "$env:ProgramFiles\Git\mingw64\bin\openssl.exe")) {
  if (Test-Path -LiteralPath $p) { $openssl = $p; break }
}
if (-not $openssl) { $openssl = (Get-Command openssl -ErrorAction SilentlyContinue).Source }
if (-not $openssl) { Fail 'openssl not found (install Git for Windows, or put openssl on PATH).' }

$sslConf = Join-Path ([System.IO.Path]::GetTempPath()) 'kuloko-openssl-min.cnf'
[System.IO.File]::WriteAllText($sslConf, "[req]`ndistinguished_name = dn`n[dn]`n", $Utf8)

# Windows PowerShell 5.1 turns native stderr into a terminating error under
# ErrorActionPreference=Stop; judge openssl by its exit code instead.
function Invoke-OpenSsl {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $env:OPENSSL_CONF = $sslConf
  try { & $openssl @args 2>$null } finally { $ErrorActionPreference = $prev }
}

# ── 1. Certificate ───────────────────────────────────────────────────────────
Step "Certificate: adding $HostName to rag.crt"
$current = Invoke-OpenSsl x509 -in $leafCrt -noout -ext subjectAltName | Out-String
if ($current -match [regex]::Escape("DNS:$HostName")) {
  Write-Host "rag.crt already covers $HostName - left as is."
} else {
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("kuloko-leaf-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $csr = Join-Path $tmp 'rag.csr'
    $ext = Join-Path $tmp 'leaf.ext'
    $newCrt = Join-Path $tmp 'rag.crt'
    $sans = ($BaseSans + $HostName | ForEach-Object { "DNS:$_" }) -join ','
    $extText = "basicConstraints=critical,CA:FALSE`nkeyUsage=critical,digitalSignature,keyEncipherment`nextendedKeyUsage=serverAuth`nsubjectAltName=$sans`n"
    [System.IO.File]::WriteAllText($ext, $extText, $Utf8)

    Invoke-OpenSsl req -new -key $leafKey -subj "/CN=query.rag.local" -out $csr
    if ($LASTEXITCODE -ne 0) { Fail 'openssl could not build the certificate request.' }
    Invoke-OpenSsl x509 -req -in $csr -CA $caCrt -CAkey $caKey -CAcreateserial -days 825 -extfile $ext -out $newCrt
    if ($LASTEXITCODE -ne 0) { Fail 'openssl could not sign the certificate with the local CA.' }
    Invoke-OpenSsl verify -CAfile $caCrt $newCrt | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail 'the new certificate does not verify against local-ca.crt - nothing was replaced.' }

    $backup = "$leafCrt.bak-" + (Get-Date -Format 'yyyyMMddHHmmss')
    Copy-Item -LiteralPath $leafCrt -Destination $backup -ErrorAction Stop
    Copy-Item -LiteralPath $newCrt -Destination $leafCrt -Force -ErrorAction Stop
    Write-Host "Reissued rag.crt (previous kept as $(Split-Path -Leaf $backup))."
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# ── 2. Caddy site file ───────────────────────────────────────────────────────
Step 'Caddy: writing local-host.caddy'
$site = @(
  "# Written by scripts\windows-local-host.ps1 - dev workstation only, gitignored."
  "# The local stack under a second name. Same TLS, headers and routes as"
  "# query.rag.local (the edge + front-door snippets in compose\Caddyfile)."
  "http://$HostName {"
  "`tredir https://$HostName{uri} 301"
  "}"
  ""
  "https://$HostName {"
  "`timport edge"
  "`timport front-door"
  "}"
) -join "`n"
[System.IO.File]::WriteAllText((Join-Path $CertDir 'local-host.caddy'), $site + "`n", $Utf8)
Write-Host 'Wrote compose\caddy\certs\local-host.caddy'

# ── 3. compose\.env ──────────────────────────────────────────────────────────
Step 'Recording KULOKO_LOCAL_HOST in compose\.env'
if (-not (Test-Path -LiteralPath $EnvFile)) { Fail 'compose\.env missing. Run: scripts\windows-local-up.cmd setup' }
$lines = [System.IO.File]::ReadAllLines($EnvFile)
$found = $false
$out = foreach ($l in $lines) {
  if ($l -match '^\s*KULOKO_LOCAL_HOST=') { $found = $true; "KULOKO_LOCAL_HOST=$HostName" } else { $l }
}
if (-not $found) { $out = @($out) + "KULOKO_LOCAL_HOST=$HostName" }
[System.IO.File]::WriteAllText($EnvFile, ((@($out) -join "`n") + "`n"), $Utf8)
Write-Host "KULOKO_LOCAL_HOST=$HostName"

# ── 4. Reload Caddy and check ────────────────────────────────────────────────
Step 'Reloading Caddy'
$caddyUp = (docker ps -q --filter name=^kuloko-caddy$ 2>$null | Out-String).Trim()
if (-not $caddyUp) {
  Write-Host 'kuloko-caddy is not running; the new name takes effect on the next start.' -ForegroundColor Yellow
} else {
  # --force: the Caddyfile text may be unchanged, but the cert file is new.
  docker exec kuloko-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --force *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'caddy reload failed; restarting the container instead.' -ForegroundColor Yellow
    docker restart kuloko-caddy *> $null
    Start-Sleep 3
  }
  $ca = Join-Path $env:ProgramData 'Kuloko\Prep\appliance-ca.pem'
  if (-not (Test-Path -LiteralPath $ca)) { $ca = $caCrt }
  $code = & curl.exe -s -o NUL -w '%{http_code}' --max-time 10 --ssl-no-revoke --cacert $ca --resolve "${HostName}:443:127.0.0.1" "https://$HostName/"
  if ($code -match '^[23]\d\d$') {
    Write-Host "https://$HostName answers on 127.0.0.1 (HTTP $code), certificate verified." -ForegroundColor Green
  } else {
    Fail "https://$HostName did not answer on 127.0.0.1 (HTTP $code). Check: docker logs kuloko-caddy"
  }
}

# ── 5. Hosts file ────────────────────────────────────────────────────────────
$hostsPath = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$hostRe = '^\s*127\.0\.0\.1\s+(.*\s)?' + [regex]::Escape($HostName) + '(\s|$)'
$present = [bool](Get-Content -LiteralPath $hostsPath | Where-Object { $_ -match $hostRe })
Step 'Hosts file'
if ($present) {
  Write-Host "127.0.0.1  $HostName is already in the hosts file."
} elseif ($UpdateHosts) {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $admin) { Fail '-UpdateHosts needs an elevated (Run as administrator) prompt.' }
  Copy-Item -LiteralPath $hostsPath -Destination ("$hostsPath.bak-" + (Get-Date -Format 'yyyyMMddHHmmss'))
  # Add-Content does not start a new line: if the file lacks a trailing
  # newline the entry is glued onto the last line - which, here, is likely
  # the QA server's line, silently remapping both names to it.
  $rawHosts = [System.IO.File]::ReadAllText($hostsPath)
  $lead = if ($rawHosts.Length -gt 0 -and -not $rawHosts.EndsWith("`n")) { "`r`n" } else { '' }
  [System.IO.File]::AppendAllText($hostsPath, "${lead}127.0.0.1  ${HostName}`r`n", [System.Text.Encoding]::ASCII)
  ipconfig /flushdns | Out-Null
  Write-Host "Added 127.0.0.1  $HostName (backup written next to the hosts file)."
} else {
  Write-Host "Add this line to $hostsPath (admin), then run ipconfig /flushdns:" -ForegroundColor Yellow
  Write-Host "    127.0.0.1  $HostName" -ForegroundColor Yellow
  Write-Host '  or re-run this script elevated with -UpdateHosts.'
}

Write-Host ''
Write-Host "Local stack:  https://$HostName" -ForegroundColor Green
Write-Host 'query.rag.local is left alone (your QA server).'
