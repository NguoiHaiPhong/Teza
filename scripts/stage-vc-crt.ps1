<#
.SYNOPSIS
Stages the newest Microsoft Visual C++ 2015-2022 (x64) App-Local CRT DLLs for Teza Windows installers.
.DESCRIPTION
Scans all installed Visual Studio / Build Tools Redist\MSVC directories and %SystemRoot%\System32,
picks the highest FileVersion of msvcp140.dll (requiring >= 14.38 for ONNX Runtime 1.22+), and
copies the 6 Microsoft redistributable CRT DLLs into apps/desktop/src-tauri/vc_crt so Tauri
bundles them next to Teza.exe.
#>
[CmdletBinding()]
param(
  [string]$OutDir = "",
  [version]$MinVersion = [version]"14.38.0.0"
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($OutDir)) {
  $OutDir = Join-Path $repoRoot "apps\desktop\src-tauri\vc_crt"
}

$requiredDlls = @(
  "msvcp140.dll",
  "msvcp140_1.dll",
  "msvcp140_2.dll",
  "vcruntime140.dll",
  "vcruntime140_1.dll",
  "concrt140.dll"
)

function Get-DllVersionSafe([string]$Path) {
  if (-not (Test-Path $Path)) { return $null }
  try {
    $raw = (Get-Item $Path).VersionInfo.FileVersion
    if ($raw -match '(\d+\.\d+\.\d+\.\d+)') {
      return [version]$Matches[1]
    }
  } catch {}
  return $null
}

function Find-BestMsvcCrtDir {
  $candidates = New-Object System.Collections.Generic.List[object]

  $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
  if (Test-Path $vswhere) {
    $installPaths = @(& $vswhere -all -products * -property installationPath 2>$null)
    foreach ($vsPath in $installPaths) {
      if ([string]::IsNullOrWhiteSpace($vsPath)) { continue }
      $redistRoot = Join-Path $vsPath "VC\Redist\MSVC"
      if (-not (Test-Path $redistRoot)) { continue }
      $verDirs = Get-ChildItem -Path $redistRoot -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\d+\.\d+' }
      foreach ($verDir in $verDirs) {
        foreach ($crtSub in @("x64\Microsoft.VC143.CRT", "x64\Microsoft.VC142.CRT", "x64\Microsoft.VC141.CRT")) {
          $cand = Join-Path $verDir.FullName $crtSub
          $allPresent = $true
          foreach ($d in $requiredDlls) {
            if (-not (Test-Path (Join-Path $cand $d))) { $allPresent = $false; break }
          }
          if ($allPresent) {
            $v = Get-DllVersionSafe (Join-Path $cand "msvcp140.dll")
            if ($v) {
              $candidates.Add([PSCustomObject]@{ Dir = $cand; Version = $v; Source = "vs-redist" })
            }
          }
        }
      }
    }
  }

  $sys32 = Join-Path $env:SystemRoot "System32"
  $sysAllPresent = $true
  foreach ($d in $requiredDlls) {
    if (-not (Test-Path (Join-Path $sys32 $d))) { $sysAllPresent = $false; break }
  }
  if ($sysAllPresent) {
    $v = Get-DllVersionSafe (Join-Path $sys32 "msvcp140.dll")
    if ($v) {
      $candidates.Add([PSCustomObject]@{ Dir = $sys32; Version = $v; Source = "system32" })
    }
  }

  if ($candidates.Count -eq 0) { return $null }
  return $candidates | Sort-Object Version -Descending | Select-Object -First 1
}

$best = Find-BestMsvcCrtDir
if (-not $best) {
  throw "Could not locate Microsoft Visual C++ Redistributable x64 CRT DLLs."
}
if ($best.Version -lt $MinVersion) {
  throw "Newest msvcp140.dll found is $($best.Version) at $($best.Dir), which is older than required $MinVersion."
}

New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
Write-Host "Staging MSVC x64 App-Local CRT DLLs (v$($best.Version), $($best.Source)) from: $($best.Dir)"

$totalBytes = 0L
foreach ($dll in $requiredDlls) {
  $src = Join-Path $best.Dir $dll
  $dst = Join-Path $OutDir $dll
  Copy-Item -Path $src -Destination $dst -Force
  $item = Get-Item $dst
  if ($item.Length -le 0) {
    throw "Copied CRT DLL is empty: $dst"
  }
  $sig = Get-AuthenticodeSignature -FilePath $dst -ErrorAction SilentlyContinue
  if ($sig -and $sig.Status -ne "Valid") {
    Write-Warning "Authenticode status for $dll is $($sig.Status)"
  }
  $totalBytes += $item.Length
  Write-Host ("  + {0,-20} {1,8:N1} KB  ({2})" -f $dll, ($item.Length / 1KB), $item.VersionInfo.FileVersion)
}

Write-Host ("Staged {0} CRT DLLs ({1:N2} MB uncompressed) -> {2}" -f $requiredDlls.Count, ($totalBytes / 1MB), $OutDir)
