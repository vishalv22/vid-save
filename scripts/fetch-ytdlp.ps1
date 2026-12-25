<#
.SYNOPSIS
  Downloads the official yt-dlp.exe sidecar for vid-save and verifies its SHA-256 checksum.

.DESCRIPTION
  Fetches yt-dlp.exe and SHA2-256SUMS exclusively from the official yt-dlp/yt-dlp
  GitHub releases, verifies the SHA-256 digest before installing, and places the
  verified binary at:
    apps/desktop/src-tauri/binaries/yt-dlp-x86_64-pc-windows-msvc.exe

.PARAMETER Version
  Release tag to download (e.g. "2026.12.01"). Defaults to "latest".
#>
[CmdletBinding()]
param(
  [string]$Version = "latest"
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

# Ensure TLS 1.2+ on older PowerShell configurations
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RepoRoot = Split-Path -Parent $PSScriptRoot
$BinariesDir = Join-Path $RepoRoot "apps\desktop\src-tauri\binaries"
$TargetFileName = "yt-dlp-x86_64-pc-windows-msvc.exe"
$DestinationPath = Join-Path $BinariesDir $TargetFileName
$OfficialRepo = "yt-dlp/yt-dlp"
$AllowedDownloadPrefix = "https://github.com/$OfficialRepo/releases/download/"

$Headers = @{
  "User-Agent" = "vid-save-fetch-ytdlp"
  "Accept"     = "application/vnd.github+json"
}

if ($Version -eq "latest") {
  $ReleaseApiUrl = "https://api.github.com/repos/$OfficialRepo/releases/latest"
} else {
  $ReleaseApiUrl = "https://api.github.com/repos/$OfficialRepo/releases/tags/$Version"
}

Write-Host "Querying official yt-dlp release metadata: $ReleaseApiUrl"
$Release = Invoke-RestMethod -Uri $ReleaseApiUrl -Headers $Headers -Method Get
$Tag = $Release.tag_name
if ([string]::IsNullOrWhiteSpace($Tag)) {
  throw "Failed to determine release tag from $ReleaseApiUrl"
}

$ExeAsset = $Release.assets | Where-Object { $_.name -eq "yt-dlp.exe" } | Select-Object -First 1
$SumsAsset = $Release.assets | Where-Object { $_.name -eq "SHA2-256SUMS" } | Select-Object -First 1

if (-not $ExeAsset) {
  throw "Release '$Tag' does not contain asset 'yt-dlp.exe'."
}
if (-not $SumsAsset) {
  throw "Release '$Tag' does not contain asset 'SHA2-256SUMS'."
}

$ExeUrl = [string]$ExeAsset.browser_download_url
$SumsUrl = [string]$SumsAsset.browser_download_url

if (-not $ExeUrl.StartsWith($AllowedDownloadPrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to download yt-dlp.exe from non-official URL: $ExeUrl"
}
if (-not $SumsUrl.StartsWith($AllowedDownloadPrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to download SHA2-256SUMS from non-official URL: $SumsUrl"
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vid-save-ytdlp-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
  $TempExe = Join-Path $TempDir "yt-dlp.exe"
  $TempSums = Join-Path $TempDir "SHA2-256SUMS"

  Write-Host "Downloading SHA2-256SUMS for release $Tag..."
  Invoke-WebRequest -Uri $SumsUrl -OutFile $TempSums -Headers @{ "User-Agent" = "vid-save-fetch-ytdlp" } -UseBasicParsing

  $ExpectedHash = $null
  foreach ($Line in (Get-Content -Path $TempSums)) {
    if ($Line -match '^([0-9a-fA-F]{64})\s+\*?yt-dlp\.exe\s*$') {
      $ExpectedHash = $Matches[1].ToLowerInvariant()
      break
    }
  }
  if (-not $ExpectedHash) {
    throw "Could not find SHA-256 entry for 'yt-dlp.exe' in SHA2-256SUMS for release '$Tag'."
  }

  Write-Host "Downloading yt-dlp.exe for release $Tag..."
  Invoke-WebRequest -Uri $ExeUrl -OutFile $TempExe -Headers @{ "User-Agent" = "vid-save-fetch-ytdlp" } -UseBasicParsing

  Write-Host "Verifying SHA-256 checksum..."
  $ActualHash = (Get-FileHash -Path $TempExe -Algorithm SHA256).Hash.ToLowerInvariant()

  if ($ActualHash -ne $ExpectedHash) {
    throw "SHA-256 checksum MISMATCH for yt-dlp.exe ($Tag)! Expected: $ExpectedHash, Actual: $ActualHash"
  }

  if (-not (Test-Path $BinariesDir)) {
    New-Item -ItemType Directory -Path $BinariesDir -Force | Out-Null
  }

  Move-Item -Path $TempExe -Destination $DestinationPath -Force
  $InstalledVersion = (& $DestinationPath --version 2>&1 | Select-Object -First 1).ToString().Trim()

  Write-Host "OK: Verified and installed yt-dlp $InstalledVersion"
  Write-Host "  Release tag : $Tag"
  Write-Host "  SHA-256     : $ActualHash (MATCH)"
  Write-Host "  Destination : $DestinationPath"
} finally {
  if (Test-Path $TempDir) {
    Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
