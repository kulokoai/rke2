# Kuloko QA installer helper - run elevated by the NSIS hooks (hooks.nsh).
#
#   qa-setup.ps1 -Action install   -Url https://query.rag.local:7443 -HostName query.rag.local -Ip 1.2.3.4 -CaFile qa-ca.crt
#   (-Ip none : no hosts entry - the site's DNS resolves the host name)
#   qa-setup.ps1 -Action uninstall -Url https://query.rag.local:7443 -HostName query.rag.local
#
# Points the app at the QA appliance the way the product expects an
# administrator to (api_proxy.rs):
#   %PROGRAMDATA%\Kuloko\Prep\appliance-url.txt   the appliance address
#   %PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem    the CA the app trusts (ONLY this,
#                                                 not the Windows store)
# and makes the QA host name resolve to the QA server (the server's certificate
# is issued for that name, so the IP alone would fail verification).
#
# Reversible: uninstall removes the hosts line it added, re-enables any line it
# disabled, and restores the previous appliance address. The CA is left in the
# bundle (trusting a CA nothing points at is inert) so a developer's existing
# bundle is never damaged.
#
# Windows PowerShell 5.1. ASCII only. Every file write is ASCII: PowerShell's
# default UTF-16 would corrupt the PEM bundle and the hosts file.
param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall')][string]$Action,
    [Parameter(Mandatory = $true)][string]$Url,
    [Parameter(Mandatory = $true)][string]$HostName,
    [string]$Ip,
    [string]$CaFile
)

$ErrorActionPreference = 'Stop'
$dir      = Join-Path $env:ProgramData 'Kuloko\Prep'
$urlFile  = Join-Path $dir 'appliance-url.txt'
$urlPrev  = Join-Path $dir 'appliance-url.txt.before-qa'
$caBundle = Join-Path $dir 'appliance-ca.pem'
$hosts    = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$mark     = '# kuloko-qa'
$disabled = '#kuloko-qa-disabled '

function Write-Ascii($path, $lines) {
    [System.IO.File]::WriteAllLines($path, [string[]]$lines, [System.Text.Encoding]::ASCII)
}

function Read-Lines($path) {
    if (Test-Path $path) { return @([System.IO.File]::ReadAllLines($path)) }
    return @()
}

# A hosts line that maps $HostName (as a whole word) to some address.
function Maps-Host($line) {
    $t = $line.Trim()
    if ($t -eq '' -or $t.StartsWith('#')) { return $false }
    $parts = ($t -split '#')[0] -split '\s+' | Where-Object { $_ -ne '' }
    return ($parts.Count -ge 2) -and (@($parts | Select-Object -Skip 1) -contains $HostName)
}

if ($Action -eq 'install') {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null

    # 1. Appliance address. Keep whatever was there, once, for uninstall.
    if ((Test-Path $urlFile) -and -not (Test-Path $urlPrev)) {
        $current = ([System.IO.File]::ReadAllText($urlFile)).Trim()
        if ($current -ne $Url) { Copy-Item $urlFile $urlPrev }
    }
    Write-Ascii $urlFile @($Url)

    # 2. Trust the QA CA - appended to an existing bundle, never replacing it.
    $pem = ([System.IO.File]::ReadAllText($CaFile)).Trim()
    $body = ($pem -split "`r?`n" | Where-Object { $_ -notmatch '^-----' }) -join ''
    $existing = if (Test-Path $caBundle) { [System.IO.File]::ReadAllText($caBundle) } else { '' }
    if (($existing -replace '\s', '') -notlike "*$body*") {
        $lines = @()
        if ($existing.Trim()) { $lines += $existing.TrimEnd() }
        $lines += $pem
        Write-Ascii $caBundle $lines
    }

    # 3. Name resolution. Disable (not delete) any line already mapping the
    #    host - e.g. a developer's 127.0.0.1 - so uninstall can restore it.
    #    No -Ip (build-qa-installer.ps1 -NoHostsEntry): the site's DNS
    #    resolves the name, so the hosts file is left alone.
    if (-not $Ip -or $Ip -eq 'none') { exit 0 }
    $out = @()
    foreach ($line in (Read-Lines $hosts)) {
        if ($line.EndsWith($mark)) { continue }                 # an earlier QA install
        if (Maps-Host $line) { $out += ($disabled + $line); continue }
        $out += $line
    }
    $out += "$Ip  $HostName  $mark"
    Write-Ascii $hosts $out
    & ipconfig.exe /flushdns | Out-Null
    exit 0
}

# uninstall
$out = @()
foreach ($line in (Read-Lines $hosts)) {
    if ($line.EndsWith($mark)) { continue }
    if ($line.StartsWith($disabled)) { $out += $line.Substring($disabled.Length); continue }
    $out += $line
}
Write-Ascii $hosts $out
& ipconfig.exe /flushdns | Out-Null

if (Test-Path $urlFile) {
    $current = ([System.IO.File]::ReadAllText($urlFile)).Trim()
    if ($current -eq $Url) {
        if (Test-Path $urlPrev) { Move-Item -Force $urlPrev $urlFile } else { Remove-Item $urlFile }
    }
}
exit 0
