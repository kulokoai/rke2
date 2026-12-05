#Requires -Version 5.1
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('hosts', 'setup', 'up', 'sidecars', 'rebuild', 'bootstrap', 'reset-admin', 'status')]
  [string]$Step
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$ComposeDir = Join-Path $RepoRoot 'compose'
$EnvFile = Join-Path $ComposeDir '.env'
$CertDir = Join-Path $ComposeDir 'caddy\certs'

function New-RandBytes {
  param([int]$Count)
  $bytes = New-Object byte[] $Count
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return ,$bytes
}

function New-RandB64 {
  param([int]$Count)
  return [Convert]::ToBase64String((New-RandBytes -Count $Count))
}

function New-RandHex {
  param([int]$Count)
  $parts = (New-RandBytes -Count $Count) | ForEach-Object { $_.ToString('x2') }
  return (-join $parts)
}

function Invoke-Compose {
  param([string[]]$ComposeArgs)
  $previous = Get-Location
  Set-Location -LiteralPath $ComposeDir
  $env:COMPOSE_PROJECT_NAME = 'kuloko'
  & docker.exe compose -p kuloko -f docker-compose.yml @ComposeArgs
  $code = $LASTEXITCODE
  Set-Location -LiteralPath $previous
  if ($code -ne 0) {
    throw "docker compose failed with exit code $code"
  }
}

if ($Step -eq 'hosts') {
  $hostsPath = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
  $localLine = '127.0.0.1  query.rag.local'
  $raw = Get-Content -Path $hostsPath
  $out = New-Object System.Collections.Generic.List[string]
  $haveLocal = $false
  foreach ($row in $raw) {
    if ($row -match 'query\.rag\.local') {
      if ($row -match '^\s*127\.0\.0\.1\s+query\.rag\.local\s*$') {
        $haveLocal = $true
        $out.Add($row)
      } elseif ($row -match '^\s*#') {
        $out.Add($row)
      } else {
        $out.Add(('# ' + $row + '  # commented by windows-local-up.cmd hosts'))
        Write-Host ('Commented remote hosts line: ' + $row)
      }
    } else {
      $out.Add($row)
    }
  }
  if (-not $haveLocal) {
    $out.Add($localLine)
    Write-Host 'Added 127.0.0.1 query.rag.local'
  } else {
    Write-Host '127.0.0.1 query.rag.local already present'
  }
  Set-Content -Path $hostsPath -Value $out.ToArray() -Encoding ASCII
  Write-Host 'hosts updated. Next: ipconfig /flushdns then open https://query.rag.local/'
  exit 0
}

if ($Step -eq 'setup') {
  $dockerCmd = Get-Command docker.exe -ErrorAction SilentlyContinue
  if (-not $dockerCmd) {
    throw 'docker.exe is not on PATH. Start Docker Desktop first.'
  }
  if (-not (Test-Path -LiteralPath $EnvFile)) {
    $totp = (New-RandB64 -Count 32).Replace('+', '-').Replace('/', '_')
    $envLines = @(
      ('INGESTION_CALLBACK_SECRET=' + (New-RandB64 -Count 48))
      ('NEXTAUTH_SECRET=' + (New-RandB64 -Count 32))
      ('ADMIN_SEED_PASSWORD=' + (New-RandHex -Count 32))
      ('DEVELOPER_API_BOOTSTRAP_KEY=gbox2_' + (New-RandHex -Count 24))
      'POSTGRES_USER=root'
      'POSTGRES_PASSWORD=password'
      'POSTGRES_DB=rag'
      'RAG_PUBLIC_URL=https://query.rag.local'
      'CADDY_HTTP_PORT=80'
      'CADDY_HTTPS_PORT=443'
      'OLLAMA_EMBED_MODEL=nomic-embed-text:137m-v1.5-fp16'
      'OLLAMA_CHAT_MODEL_GENERAL=qwen2.5:14b-instruct-q4_K_M'
      'OLLAMA_CHAT_MODEL_CODE=deepseek-coder-v2:16b-lite-instruct-q4_K_M'
      'DOCLING_CPU_SHARE=50'
      'INGEST_EMBED_BATCH=96'
      'INGEST_MAX_INFLIGHT=160'
      'NODE_RED_HEAP_MB=11264'
      'RAG_UI_HEAP_MB=1536'
      'OLLAMA_KEEP_ALIVE=30m'
      ('KULOKO_PG_SUPER_PASSWORD=' + (New-RandHex -Count 32))
      ('KULOKO_PG_APP_PASSWORD=' + (New-RandHex -Count 32))
      ('KULOKO_REDIS_PASSWORD=' + (New-RandHex -Count 32))
      'KULOKO_MINIO_ROOT_USER=kuloko_minio'
      ('KULOKO_MINIO_ROOT_PASSWORD=' + (New-RandHex -Count 32))
      ('KULOKO_TOTP_ENC_KEY=' + $totp)
    )
    $utf8 = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($EnvFile, (($envLines -join "`n") + "`n"), $utf8)
    Write-Host 'Wrote compose\.env (gitignored, do not commit)'
  } else {
    Write-Host 'compose\.env already exists; leaving it unchanged'
  }

  New-Item -ItemType Directory -Force -Path $CertDir | Out-Null
  $crt = Join-Path $CertDir 'rag.crt'
  if (-not (Test-Path -LiteralPath $crt)) {
    Write-Host 'Generating self-signed TLS cert via Docker...'
    $gen = Join-Path $CertDir 'gen-cert.sh'
    $shLines = @(
      '#!/bin/sh'
      'set -e'
      'apk add --no-cache openssl'
      'openssl req -x509 -newkey rsa:2048 -nodes -days 825 -keyout /certs/rag.key -out /certs/rag.crt -subj /CN=query.rag.local -addext subjectAltName=DNS:query.rag.local,DNS:nodered.rag.local,DNS:qdrant.rag.local,DNS:ollama.rag.local,DNS:docling.rag.local,DNS:files.rag.local'
    )
    $utf8 = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($gen, (($shLines -join "`n") + "`n"), $utf8)
    $volumeArg = $CertDir + ':/certs'
    & docker.exe run --rm -v $volumeArg alpine:3.20 sh /certs/gen-cert.sh
    if ($LASTEXITCODE -ne 0) {
      throw 'cert generation failed'
    }
    Write-Host 'Wrote compose\caddy\certs\rag.crt'
  } else {
    Write-Host 'TLS cert already present'
  }
  Write-Host 'setup done'
  exit 0
}

if ($Step -eq 'up') {
  Write-Host 'Building local images (first time is slow)...'
  Invoke-Compose -ComposeArgs @('build', 'sparse-embed', 'reranker', 'pre-ingest', 'rag-ui', 'kuloko-api')
  Write-Host 'Starting stack...'
  Invoke-Compose -ComposeArgs @('up', '-d', '--no-build')
  Invoke-Compose -ComposeArgs @('ps')
  Write-Host 'Next, run windows-local-up.cmd status'
  Write-Host 'Then open https://query.rag.local/'
  exit 0
}

if ($Step -eq 'sidecars') {
  Write-Host 'Building missing local images: reranker, pre-ingest'
  Invoke-Compose -ComposeArgs @('build', 'reranker', 'pre-ingest')
  Write-Host 'Starting stack...'
  Invoke-Compose -ComposeArgs @('up', '-d', '--no-build')
  Invoke-Compose -ComposeArgs @('ps')
  Write-Host 'sidecars done. Next: windows-local-up.cmd bootstrap (new box) then windows-local-up.cmd rebuild'
  exit 0
}

if ($Step -eq 'rebuild') {
  Write-Host 'Rebuilding rag-ui and kuloko-api...'
  Invoke-Compose -ComposeArgs @('build', 'rag-ui', 'kuloko-api')
  Invoke-Compose -ComposeArgs @('up', '-d', '--force-recreate', '--no-deps', 'rag-ui', 'kuloko-api')
  Invoke-Compose -ComposeArgs @('restart', 'node-red')
  Invoke-Compose -ComposeArgs @('ps')
  Write-Host 'rebuild done. Open https://query.rag.local/chat'
  exit 0
}

if ($Step -eq 'bootstrap') {
  Write-Host 'Creating first admin. A one-time password will print below.'
  Invoke-Compose -ComposeArgs @('run', '--rm', 'kuloko-api', 'python', '-m', 'kuloko_api.bootstrap')
  exit 0
}

if ($Step -eq 'reset-admin') {
  $py = Join-Path $RepoRoot 'backend\kuloko_api\reset_admin_password.py'
  if (-not (Test-Path -LiteralPath $py)) {
    throw "missing $py"
  }
  Write-Host 'Copying reset helper into the running kuloko-api container...'
  & docker.exe cp $py 'kuloko-api:/app/kuloko_api/reset_admin_password.py'
  if ($LASTEXITCODE -ne 0) {
    throw 'docker cp failed — is kuloko-api running? Try windows-local-up.cmd status'
  }
  Write-Host 'Resetting admin password. A one-time password will print below.'
  $execArgs = @('exec')
  if ($env:KULOKO_RESET_PASSWORD) {
    $execArgs += @('-e', ('KULOKO_RESET_PASSWORD=' + $env:KULOKO_RESET_PASSWORD))
  } elseif ($env:KULOKO_BOOTSTRAP_PASSWORD) {
    $execArgs += @('-e', ('KULOKO_BOOTSTRAP_PASSWORD=' + $env:KULOKO_BOOTSTRAP_PASSWORD))
  }
  $execArgs += @('kuloko-api', 'python', '-m', 'kuloko_api.reset_admin_password')
  & docker.exe @execArgs
  if ($LASTEXITCODE -ne 0) {
    throw 'reset-admin failed'
  }
  exit 0
}

if ($Step -eq 'status') {
  Invoke-Compose -ComposeArgs @('ps')
  exit 0
}
