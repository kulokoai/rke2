#Requires -Version 5.1
<#
.SYNOPSIS
  Diagnose and trust the TLS cert presented on https://query.rag.local:7443 (or custom host/port).

.EXAMPLE
  # Inspect only (no admin)
  .\scripts\windows-trust-rag-tls.ps1 -HostName query.rag.local -Port 7443

.EXAMPLE
  # Install the live server cert into Trusted Root (admin PowerShell)
  .\scripts\windows-trust-rag-tls.ps1 -HostName query.rag.local -Port 7443 -Install

.EXAMPLE
  # Trust a .crt copied from the Ubuntu server (auto/tls.crt or kubectl secret rag-tls)
  .\scripts\windows-trust-rag-tls.ps1 -CertPath C:\kuloko\gbox2\certs\query.rag.local.crt -Install
#>
param(
  [string]$HostName = "query.rag.local",
  [int]$Port = 7443,
  [string]$CertPath = "",
  [switch]$Install,
  [switch]$TestApi
)

$ErrorActionPreference = "Stop"

function Get-ServerCertificate {
  param([string]$TargetHost, [int]$TcpPort)
  $tcp = New-Object System.Net.Sockets.TcpClient($TargetHost, $TcpPort)
  try {
    $ssl = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false, ({ $true }))
    $ssl.AuthenticateAsClient($TargetHost)
    return New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ssl.RemoteCertificate)
  } finally {
    $tcp.Close()
  }
}

function Find-CertInStore {
  param([string]$Thumbprint)
  $stores = @(
    "Cert:\LocalMachine\Root",
    "Cert:\CurrentUser\Root",
    "Cert:\LocalMachine\CA",
    "Cert:\CurrentUser\CA"
  )
  foreach ($store in $stores) {
    $hit = Get-ChildItem $store -ErrorAction SilentlyContinue | Where-Object { $_.Thumbprint -eq $Thumbprint }
    if ($hit) {
      return @{ Store = $store; Cert = $hit }
    }
  }
  return $null
}

function Install-CertToRoot {
  param([System.Security.Cryptography.X509Certificates.X509Certificate2]$Cert)
  $temp = Join-Path $env:TEMP "rag-trust-$($Cert.Thumbprint).cer"
  Export-Certificate -Cert $Cert -FilePath $temp -Force | Out-Null
  certutil -addstore -f "Root" $temp | Out-Host
  Remove-Item $temp -Force -ErrorAction SilentlyContinue
}

Write-Host "=== RAG TLS trust helper ===" -ForegroundColor Cyan
Write-Host "Target: https://${HostName}:${Port}`n"

$serverCert = $null
try {
  $serverCert = Get-ServerCertificate -TargetHost $HostName -TcpPort $Port
  Write-Host "Certificate from server (port $Port):" -ForegroundColor Green
  Write-Host "  Subject:     $($serverCert.Subject)"
  Write-Host "  Issuer:      $($serverCert.Issuer)"
  Write-Host "  Thumbprint:  $($serverCert.Thumbprint)"
  Write-Host "  NotAfter:    $($serverCert.NotAfter)"
  if ($serverCert.DnsNameList) {
    Write-Host "  DNS names:   $(($serverCert.DnsNameList | ForEach-Object { $_.Unicode }) -join ', ')"
  }
} catch {
  Write-Host "FAILED to read TLS from ${HostName}:${Port}" -ForegroundColor Red
  Write-Host $_.Exception.Message
  Write-Host "`nCheck: hosts file, router port-forward, firewall."
  exit 1
}

if ($CertPath) {
  if (-not (Test-Path $CertPath)) {
    Write-Host "CertPath not found: $CertPath" -ForegroundColor Red
    exit 1
  }
  $fileCert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertPath)
  Write-Host "`nCertificate from file:" -ForegroundColor Green
  Write-Host "  Path:        $CertPath"
  Write-Host "  Subject:     $($fileCert.Subject)"
  Write-Host "  Thumbprint:  $($fileCert.Thumbprint)"
  if ($fileCert.Thumbprint -ne $serverCert.Thumbprint) {
    Write-Host "`nMISMATCH: The file is NOT the cert the server sends on :$Port." -ForegroundColor Red
    Write-Host "  If a router terminates HTTPS, trust THIS server cert (use -Install without -CertPath),"
    Write-Host "  or switch the router to TCP passthrough (7443 -> appliance:443)."
    exit 2
  }
  Write-Host "`nFile matches live server certificate." -ForegroundColor Green
}

$found = Find-CertInStore -Thumbprint $serverCert.Thumbprint
$inRoot = Get-ChildItem "Cert:\LocalMachine\Root", "Cert:\CurrentUser\Root" -ErrorAction SilentlyContinue |
  Where-Object { $_.Thumbprint -eq $serverCert.Thumbprint }
$isSelfSigned = $serverCert.Subject -eq $serverCert.Issuer

if ($inRoot) {
  Write-Host "`nTrusted Root store: yes ($($inRoot.PSParentPath -replace '.*::'))" -ForegroundColor Green
} elseif ($found) {
  Write-Host "`nFound in $($found.Store) but NOT in Trusted Root." -ForegroundColor Yellow
  if ($isSelfSigned) {
    Write-Host "  This cert is self-signed (Issuer = Subject). PowerShell needs it in" -ForegroundColor Yellow
    Write-Host "  Trusted Root Certification Authorities — CA/Intermediate alone is not enough." -ForegroundColor Yellow
    Write-Host "  Re-run with -Install as Administrator." -ForegroundColor Yellow
  }
} else {
  Write-Host "`nNOT found in Trusted Root (or CA) stores." -ForegroundColor Yellow
}

if ($Install) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
  )
  if (-not $isAdmin) {
    Write-Host "Re-run PowerShell as Administrator to install into Local Machine\Root." -ForegroundColor Red
    exit 3
  }
  $toInstall = if ($CertPath) {
    New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertPath)
  } else {
    $serverCert
  }
  Write-Host "`nInstalling thumbprint $($toInstall.Thumbprint) into Local Machine\Root ..."
  Install-CertToRoot -Cert $toInstall
  $found = Find-CertInStore -Thumbprint $toInstall.Thumbprint
  if ($found) {
    Write-Host "Installed OK: $($found.Store)" -ForegroundColor Green
  } else {
    Write-Host "Install reported done but cert not found in Root — check Group Policy / corporate CA lockdown." -ForegroundColor Red
    exit 4
  }
}

if ($TestApi) {
  $base = "https://${HostName}:${Port}"
  $key = $env:GBOX_API_KEY
  if (-not $key) {
    Write-Host "`nSet GBOX_API_KEY to test /api/v1/rag/code/health, or run Invoke-RestMethod yourself."
    exit 0
  }
  Write-Host "`nTesting $base/api/v1/rag/code/health ..."
  $headers = @{ Authorization = "Bearer $key" }
  try {
    $r = Invoke-RestMethod -Uri "$base/api/v1/rag/code/health" -Headers $headers
    $r | ConvertTo-Json -Depth 5
  } catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    if ($_.ErrorDetails.Message) { Write-Host $_.ErrorDetails.Message -ForegroundColor Red }
    exit 5
  }
}

Write-Host "`nNext: close PowerShell, open a new window, then:"
Write-Host "  Invoke-RestMethod -Uri `"https://${HostName}:${Port}/api/v1/rag/code/health`" -Headers @{ Authorization = `"Bearer gbox2_...`" }"
