<#
.SYNOPSIS
  Downloads the official BtbN FFmpeg Windows x64 build, verifies SHA-256, and extracts ffmpeg.exe.

.DESCRIPTION
  Downloads exclusively from the official BtbN/FFmpeg-Builds GitHub releases, verifies the
  zip archive's SHA-256 against the release checksums.sha256 file (failing loudly on mismatch),
  extracts only ffmpeg.exe, and installs it at:
    apps/desktop/src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe

.PARAMETER AssetName
  Zip asset to fetch. Defaults to "ffmpeg-master-latest-win64-gpl.zip".
#>
[CmdletBinding()]
param(
  [string]$AssetName = "ffmpeg-master-latest-win64-gpl.zip"
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem

$RepoRoot = Split-Path -Parent $PSScriptRoot
$BinariesDir = Join-Path $RepoRoot "apps\desktop\src-tauri\binaries"
$TargetFileName = "ffmpeg-x86_64-pc-windows-msvc.exe"
$DestinationPath = Join-Path $BinariesDir $TargetFileName
$OfficialRepo = "FFmpeg-Builds/FFmpeg-Builds"
$AllowedDownloadPrefix = "https://github.com/$OfficialRepo/releases/download/"

$Headers = @{
  "User-Agent" = "vid-save-fetch-ffmpeg"
  "Accept"     = "application/vnd.github+json"
}

$ReleaseApiUrl = "https://api.github.com/repos/$OfficialRepo/releases/latest"
Write-Host "Querying official BtbN FFmpeg-Builds release: $ReleaseApiUrl"
$Release = Invoke-RestMethod -Uri $ReleaseApiUrl -Headers $Headers -Method Get
$Tag = $Release.tag_name
if ([string]::IsNullOrWhiteSpace($Tag)) {
  throw "Failed to determine release tag from $ReleaseApiUrl"
}

$ZipAsset = $Release.assets | Where-Object { $_.name -eq $AssetName } | Select-Object -First 1
$SumsAsset = $Release.assets | Where-Object { $_.name -eq "checksums.sha256" } | Select-Object -First 1

if (-not $ZipAsset) {
  throw "Release '$Tag' does not contain asset '$AssetName'."
}
if (-not $SumsAsset) {
  throw "Release '$Tag' does not contain asset 'checksums.sha256'."
}

$ZipUrl = [string]$ZipAsset.browser_download_url
$SumsUrl = [string]$SumsAsset.browser_download_url

if (-not $ZipUrl.StartsWith($AllowedDownloadPrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to download FFmpeg from non-official URL: $ZipUrl"
}
if (-not $SumsUrl.StartsWith($AllowedDownloadPrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to download checksums.sha256 from non-official URL: $SumsUrl"
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vid-save-ffmpeg-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
  $TempZip = Join-Path $TempDir $AssetName
  $TempSums = Join-Path $TempDir "checksums.sha256"
  $TempExe = Join-Path $TempDir "ffmpeg.exe"

  Write-Host "Downloading checksums.sha256 for release $Tag..."
  Invoke-WebRequest -Uri $SumsUrl -OutFile $TempSums -Headers @{ "User-Agent" = "vid-save-fetch-ffmpeg" } -UseBasicParsing

  $EscapedName = [Regex]::Escape($AssetName)
  $ExpectedHash = $null
  foreach ($Line in (Get-Content -Path $TempSums)) {
    if ($Line -match "^([0-9a-fA-F]{64})\s+\*?$EscapedName\s*$") {
      $ExpectedHash = $Matches[1].ToLowerInvariant()
      break
    }
  }
  if (-not $ExpectedHash) {
    throw "Could not find SHA-256 entry for '$AssetName' in checksums.sha256 for release '$Tag'."
  }

  Write-Host "Downloading $AssetName for release $Tag..."
  Invoke-WebRequest -Uri $ZipUrl -OutFile $TempZip -Headers @{ "User-Agent" = "vid-save-fetch-ffmpeg" } -UseBasicParsing

  Write-Host "Verifying SHA-256 checksum..."
  $ActualHash = (Get-FileHash -Path $TempZip -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($ActualHash -ne $ExpectedHash) {
    throw "SHA-256 checksum MISMATCH for $AssetName ($Tag)! Expected: $ExpectedHash, Actual: $ActualHash"
  }

  Write-Host "Extracting ffmpeg.exe only..."
  $Archive = [System.IO.Compression.ZipFile]::OpenRead($TempZip)
  try {
    $Entry = $Archive.Entries | Where-Object { $_.FullName -match '(^|/)bin/ffmpeg\.exe$' } | Select-Object -First 1
    if (-not $Entry) {
      throw "Could not locate bin/ffmpeg.exe inside $AssetName."
    }
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($Entry, $TempExe, $true)
  } finally {
    $Archive.Dispose()
  }

  if (-not (Test-Path $BinariesDir)) {
    New-Item -ItemType Directory -Path $BinariesDir -Force | Out-Null
  }

  Move-Item -Path $TempExe -Destination $DestinationPath -Force
  $VersionLine = (& $DestinationPath -version 2>&1 | Select-Object -First 1).ToString().Trim()

  Write-Host "OK: Verified and installed ffmpeg.exe"
  Write-Host "  Release tag : $Tag"
  Write-Host "  Asset       : $AssetName"
  Write-Host "  SHA-256     : $ActualHash (MATCH)"
  Write-Host "  Version     : $VersionLine"
  Write-Host "  Destination : $DestinationPath"
} finally {
  if (Test-Path $TempDir) {
    Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
