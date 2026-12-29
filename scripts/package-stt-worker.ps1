<#
.SYNOPSIS
Builds the standalone GPLv3 teza-stt-worker (tinyasr) binary and packages Teza-STT-Worker-x64.zip
for uploading to the `stt-runtime-v1` GitHub Release.
#>
[CmdletBinding()]
param(
  [string]$OutZip = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$workerDir = Join-Path $repoRoot "tools\teza-stt-worker"
if ([string]::IsNullOrWhiteSpace($OutZip)) {
  $OutZip = Join-Path $workerDir "target\release\Teza-STT-Worker-x64.zip"
}

Push-Location $workerDir
try {
  Write-Host "Building teza-stt-worker (release)..."
  cargo build --release
  if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
} finally {
  Pop-Location
}

$exe = Join-Path $workerDir "target\release\teza-stt-worker.exe"
$lic = Join-Path $workerDir "LICENSE"
$exc = Join-Path $workerDir "LICENSE-EXCEPTION.md"

foreach ($f in @($exe, $lic, $exc)) {
  if (-not (Test-Path $f)) { throw "Missing required file: $f" }
}

if (Test-Path $OutZip) { Remove-Item $OutZip -Force }
Compress-Archive -Path $exe, $lic, $exc -DestinationPath $OutZip -CompressionLevel Optimal
$item = Get-Item $OutZip
$hash = (Get-FileHash -Path $OutZip -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host ("Packaged: {0} ({1:N2} MB, SHA256={2})" -f $OutZip, ($item.Length / 1MB), $hash)
