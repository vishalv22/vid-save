<#
.SYNOPSIS
  Builds the complete vid-save Windows per-user NSIS installer (.exe) in one command.

.DESCRIPTION
  1. Reports whether TAURI_SIGNING_PRIVATE_KEY / TAURI_SIGNING_PRIVATE_KEY_PASSWORD are set
     (never prints their values).
  2. Ensures verified yt-dlp and ffmpeg sidecars are present (fetches them unless -SkipFetch).
  3. Builds vid-save-host.exe in release mode and stages it for Tauri bundling.
  4. Runs `npm run tauri build` end to end (NOT standalone `tauri bundle`) so
     __TAURI_BUNDLE_TYPE is properly embedded for updater support.
  5. Reports installer path, file size, SHA-256, and whether the .sig artifact was produced.

.PARAMETER SkipFetch
  Fail immediately instead of downloading if sidecar binaries are missing.
#>
[CmdletBinding()]
param(
  [switch]$SkipFetch
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$CargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if ((Test-Path $CargoBin) -and ($env:Path -notlike "*$CargoBin*")) {
  $env:Path = "$CargoBin;$env:Path"
}

$HasSigningKey = -not [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)
$HasSigningPass = -not [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD)
Write-Host "Signing env vars:"
Write-Host "  TAURI_SIGNING_PRIVATE_KEY          : $(if ($HasSigningKey) { 'SET' } else { 'NOT SET' })"
Write-Host "  TAURI_SIGNING_PRIVATE_KEY_PASSWORD : $(if ($HasSigningPass) { 'SET' } else { 'NOT SET' })"
if (-not $HasSigningKey) {
  Write-Host "  (Building unsigned — updater .sig file will NOT be produced unless TAURI_SIGNING_PRIVATE_KEY is set.)"
}
Write-Host ""

$RepoRoot = Split-Path -Parent $PSScriptRoot
$BinariesDir = Join-Path $RepoRoot "apps\desktop\src-tauri\binaries"
$YtDlpPath = Join-Path $BinariesDir "yt-dlp-x86_64-pc-windows-msvc.exe"
$FfmpegPath = Join-Path $BinariesDir "ffmpeg-x86_64-pc-windows-msvc.exe"
$BuiltHostExe = Join-Path $RepoRoot "target\release\vid-save-host.exe"
$StagedHostExe = Join-Path $BinariesDir "vid-save-host.exe"
$NsisBundleDir = Join-Path $RepoRoot "target\release\bundle\nsis"

# 1. Ensure yt-dlp sidecar exists
if (-not (Test-Path $YtDlpPath)) {
  if ($SkipFetch) {
    throw "Missing yt-dlp sidecar at $YtDlpPath. Run scripts/fetch-ytdlp.ps1 first."
  }
  Write-Host "Fetching yt-dlp sidecar..."
  & pwsh -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "fetch-ytdlp.ps1")
  if ($LASTEXITCODE -ne 0) { throw "fetch-ytdlp.ps1 failed with exit code $LASTEXITCODE" }
}
if (-not (Test-Path $YtDlpPath)) {
  throw "yt-dlp sidecar is still missing at $YtDlpPath."
}

# 2. Ensure ffmpeg sidecar exists
if (-not (Test-Path $FfmpegPath)) {
  if ($SkipFetch) {
    throw "Missing ffmpeg sidecar at $FfmpegPath. Run scripts/fetch-ffmpeg.ps1 first."
  }
  Write-Host "Fetching ffmpeg sidecar..."
  & pwsh -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "fetch-ffmpeg.ps1")
  if ($LASTEXITCODE -ne 0) { throw "fetch-ffmpeg.ps1 failed with exit code $LASTEXITCODE" }
}
if (-not (Test-Path $FfmpegPath)) {
  throw "ffmpeg sidecar is still missing at $FfmpegPath."
}

# 3. Build native host release binary
Write-Host "Building vid-save-host (release)..."
Push-Location $RepoRoot
try {
  cargo build --release -p vid-save-host
  if ($LASTEXITCODE -ne 0) { throw "cargo build --release -p vid-save-host failed with exit code $LASTEXITCODE" }
} finally {
  Pop-Location
}
if (-not (Test-Path $BuiltHostExe)) {
  throw "Built native host binary missing at $BuiltHostExe."
}

# 4. Stage vid-save-host.exe where Tauri bundle.resources expects it
New-Item -ItemType Directory -Path $BinariesDir -Force | Out-Null
Copy-Item -Path $BuiltHostExe -Destination $StagedHostExe -Force
Write-Host "Staged vid-save-host.exe -> $StagedHostExe"

# 5. Run full `npm run tauri build` end to end (NOT standalone `tauri bundle`)
Write-Host "Building Tauri desktop app and NSIS installer..."
Push-Location (Join-Path $RepoRoot "apps\desktop")
try {
  npm run tauri build
  if ($LASTEXITCODE -ne 0) { throw "npm run tauri build failed with exit code $LASTEXITCODE" }
} finally {
  Pop-Location
}

# 6. Locate and report produced installer and signature
if (-not (Test-Path $NsisBundleDir)) {
  throw "NSIS bundle directory not found: $NsisBundleDir"
}
$Installer = Get-ChildItem -Path $NsisBundleDir -Filter "*setup.exe" -File |
  Sort-Object LastWriteTimeUtc -Descending |
  Select-Object -First 1
if (-not $Installer) {
  throw "No NSIS *setup.exe installer found in $NsisBundleDir"
}

$SigPath = "$($Installer.FullName).sig"
$HasSig = Test-Path $SigPath
$Hash = (Get-FileHash -Path $Installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()

Write-Host ""
Write-Host "OK: Built NSIS installer"
Write-Host "  Path      : $($Installer.FullName)"
Write-Host "  Size      : $($Installer.Length) bytes ($([Math]::Round($Installer.Length / 1MB, 2)) MB)"
Write-Host "  SHA-256   : $Hash"
if ($HasSig) {
  $SigLen = (Get-Item $SigPath).Length
  Write-Host "  Signature : $SigPath ($SigLen bytes)"
} else {
  Write-Host "  Signature : NOT PRODUCED (TAURI_SIGNING_PRIVATE_KEY was not set)"
}
