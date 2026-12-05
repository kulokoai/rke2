<#
.SYNOPSIS
  WP-F0D spike S1: does VIEWING evidence in the desktop app leave it on disk?

.DESCRIPTION
  ADR-001 says no document content on the workstation disk; the Prep tests
  prove it for parsing. This proves it for looking at photos.

    make  Writes a JPEG whose comment segment carries a unique marker
          (KULOKOCANARY-VIEW-<stamp>). Upload it to the appliance as a normal
          document. The inline route serves the original bytes, so the marker
          travels with every view.
    scan  Searches the places a WebView2 app can leave bytes behind for that
          marker: the app's WebView2 profile (HTTP cache, blob storage,
          Code Cache), the client's logs, %TEMP%, and Downloads.

  Downloads is the POSITIVE CONTROL: after an explicit Download the marker
  must be found there (that is the allowed, audited exit). If it is not, the
  marker didn't survive the round trip and a clean scan proves nothing.

.EXAMPLE
  pwsh windows-client\tools\evidence_canary.ps1 make
  pwsh windows-client\tools\evidence_canary.ps1 scan -Marker KULOKOCANARY-VIEW-20261026-153000
#>
param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet("make", "scan")]
  [string]$Mode,
  [string]$Marker,
  [string]$OutDir = (Get-Location).Path,
  # Only files written since this time are read (default: the last 24 hours).
  [datetime]$Since = (Get-Date).AddHours(-24),
  # Override the scanned folders (used to test this script).
  [string[]]$Roots
)

$ErrorActionPreference = "Stop"
$MaxBytes = 512MB

function New-CanaryJpeg {
  Add-Type -AssemblyName System.Drawing
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $mark = "KULOKOCANARY-VIEW-$stamp"
  $bmp = New-Object System.Drawing.Bitmap 640, 480
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::FromArgb(40, 70, 110))
  $font = New-Object System.Drawing.Font "Segoe UI", 28
  $g.DrawString("KULOKO VIEW CANARY", $font, [System.Drawing.Brushes]::White, 40, 180)
  $g.DrawString($stamp, $font, [System.Drawing.Brushes]::White, 40, 240)
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $bmp.Dispose()
  $jpeg = $ms.ToArray()

  # A COM (FF FE) segment right after SOI: length is big-endian and counts itself.
  $text = [System.Text.Encoding]::ASCII.GetBytes($mark)
  $len = $text.Length + 2
  $com = [byte[]](0xFF, 0xFE, (($len -shr 8) -band 0xFF), ($len -band 0xFF)) + $text
  $out = [byte[]]($jpeg[0..1]) + $com + [byte[]]($jpeg[2..($jpeg.Length - 1)])

  $path = Join-Path $OutDir "canary-$stamp.jpg"
  [System.IO.File]::WriteAllBytes($path, $out)
  Write-Host "Wrote $path"
  Write-Host "Marker: $mark"
  Write-Host "Next: upload it, view it in the app every way the app allows, Download it once, then:"
  Write-Host "  pwsh $PSCommandPath scan -Marker $mark"
}

function Test-FileForMarker([string]$file, [byte[]]$needle) {
  $fs = [System.IO.File]::Open($file, "Open", "Read", "ReadWrite, Delete")
  try {
    $buf = New-Object byte[] (4MB + $needle.Length)
    $carry = 0
    while ($true) {
      $read = $fs.Read($buf, $carry, 4MB)
      if ($read -le 0) { return $false }
      $span = $carry + $read
      $hay = [System.Text.Encoding]::Latin1.GetString($buf, 0, $span)
      if ($hay.IndexOf([System.Text.Encoding]::Latin1.GetString($needle), [System.StringComparison]::Ordinal) -ge 0) {
        return $true
      }
      # Keep the tail so a marker split across two reads is still found.
      $carry = [Math]::Min($needle.Length - 1, $span)
      [Array]::Copy($buf, $span - $carry, $buf, 0, $carry)
    }
  } finally {
    $fs.Dispose()
  }
}

function Invoke-Scan {
  if (-not $Marker) { throw "scan needs -Marker (printed by 'make')" }
  $needle = [System.Text.Encoding]::ASCII.GetBytes($Marker)
  $local = $env:LOCALAPPDATA
  $groups = if ($Roots) {
    @(@{ Name = "custom"; Paths = $Roots; Expected = $false })
  } else {
    @(
      @{ Name = "App WebView2 profile"; Expected = $false; Paths = @(
          (Join-Path $local "ai.kuloko.prep"), (Join-Path $local "ai.kuloko.prep.qa")) },
      @{ Name = "Client logs"; Expected = $false; Paths = @((Join-Path $local "Kuloko")) },
      @{ Name = "Temp"; Expected = $false; Paths = @($env:TEMP) },
      @{ Name = "Downloads (positive control: expected after an explicit Download)"; Expected = $true;
         Paths = @((Join-Path $env:USERPROFILE "Downloads")) }
    )
  }

  $leak = $false
  $control = $false
  foreach ($group in $groups) {
    $hits = @()
    $unreadable = 0
    $scanned = 0
    foreach ($root in $group.Paths) {
      if (-not (Test-Path -LiteralPath $root)) { continue }
      Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -ge $Since -and $_.Length -le $MaxBytes -and
                       -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
        ForEach-Object {
          $scanned++
          try {
            if (Test-FileForMarker $_.FullName $needle) { $hits += $_.FullName }
          } catch {
            $unreadable++
          }
        }
    }
    Write-Host ""
    Write-Host "== $($group.Name): $scanned files read, $unreadable unreadable"
    if ($hits.Count -eq 0) { Write-Host "   marker not found" }
    foreach ($hit in $hits) { Write-Host "   FOUND: $hit" }
    if ($group.Expected) { $control = $hits.Count -gt 0 }
    elseif ($hits.Count -gt 0) { $leak = $true }
  }

  Write-Host ""
  if ($Roots) {
    if ($leak) { Write-Host "RESULT: marker found"; exit 1 } else { Write-Host "RESULT: marker not found"; exit 0 }
  }
  if (-not $control) {
    Write-Host "RESULT: INCONCLUSIVE - the positive control failed (marker not in Downloads). Download the canary once and re-scan."
    exit 2
  }
  if ($leak) { Write-Host "RESULT: FAIL - evidence bytes found outside Downloads (see FOUND above)"; exit 1 }
  Write-Host "RESULT: PASS - marker only where an explicit Download put it"
  exit 0
}

if ($Mode -eq "make") { New-CanaryJpeg } else { Invoke-Scan }
