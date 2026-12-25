<#
.SYNOPSIS
  Builds and installs the vid-save Chrome Native Messaging host for local development.

.DESCRIPTION
  1. Reads the pinned extension ID from extension/manifest.json's "key" field.
  2. Builds vid-save-host in release mode.
  3. Copies vid-save-host.exe and the verified yt-dlp sidecar (as yt-dlp.exe)
     into %LOCALAPPDATA%\vid-save\native-host\.
  4. Writes com.vidsave.host.json with allowed_origins restricted to our pinned ID.
  5. Registers the host under HKCU for Chrome, Edge, and Brave (per-user, no admin needed;
     writing all three keys is harmless when a browser isn't installed and works automatically
     if the user installs one later).
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$CargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if ((Test-Path $CargoBin) -and ($env:Path -notlike "*$CargoBin*")) {
  $env:Path = "$CargoBin;$env:Path"
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$HostName = "com.vidsave.host"
$InstallDir = Join-Path $env:LOCALAPPDATA "vid-save\native-host"
$ManifestPath = Join-Path $RepoRoot "extension\manifest.json"
$YtDlpSource = Join-Path $RepoRoot "apps\desktop\src-tauri\binaries\yt-dlp-x86_64-pc-windows-msvc.exe"
$FfmpegSource = Join-Path $RepoRoot "apps\desktop\src-tauri\binaries\ffmpeg-x86_64-pc-windows-msvc.exe"
$BuiltHostExe = Join-Path $RepoRoot "target\release\vid-save-host.exe"
$InstalledHostExe = Join-Path $InstallDir "vid-save-host.exe"
$InstalledYtDlpExe = Join-Path $InstallDir "yt-dlp.exe"
$InstalledFfmpegExe = Join-Path $InstallDir "ffmpeg.exe"
$HostManifestPath = Join-Path $InstallDir "$HostName.json"

if (-not (Test-Path $YtDlpSource)) {
  throw "yt-dlp sidecar not found at $YtDlpSource. Run scripts/fetch-ytdlp.ps1 first."
}
if (-not (Test-Path $FfmpegSource)) {
  throw "ffmpeg sidecar not found at $FfmpegSource. Run scripts/fetch-ffmpeg.ps1 first."
}
if (-not (Test-Path $ManifestPath)) {
  throw "extension/manifest.json not found at $ManifestPath."
}

# Derive pinned Chromium extension ID directly from manifest.json "key"
$ExtManifest = Get-Content -Path $ManifestPath -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($ExtManifest.key)) {
  throw "extension/manifest.json is missing the pinned 'key' field."
}
$PubKeyBytes = [System.Convert]::FromBase64String([string]$ExtManifest.key)
$Sha256 = [System.Security.Cryptography.SHA256]::Create()
try {
  $HashBytes = $Sha256.ComputeHash($PubKeyBytes)
} finally {
  $Sha256.Dispose()
}
$Hex = ([System.BitConverter]::ToString($HashBytes) -replace '-', '').ToLowerInvariant().Substring(0, 32)
$ExtensionId = -join ($Hex.ToCharArray() | ForEach-Object {
  [char]([int][char]'a' + [System.Convert]::ToInt32([string]$_, 16))
})

Write-Host "Pinned Extension ID: $ExtensionId"
Write-Host "Building vid-save-host (release)..."
Push-Location $RepoRoot
try {
  cargo build --release -p vid-save-host
  if ($LASTEXITCODE -ne 0) {
    throw "cargo build --release -p vid-save-host failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

if (-not (Test-Path $BuiltHostExe)) {
  throw "Expected built host binary not found: $BuiltHostExe"
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
Copy-Item -Path $BuiltHostExe -Destination $InstalledHostExe -Force
Copy-Item -Path $YtDlpSource -Destination $InstalledYtDlpExe -Force
Copy-Item -Path $FfmpegSource -Destination $InstalledFfmpegExe -Force

$HostManifest = [ordered]@{
  name            = $HostName
  description     = "vid-save native messaging host"
  path            = $InstalledHostExe
  type            = "stdio"
  allowed_origins = @(
    "chrome-extension://$ExtensionId/"
  )
}
$HostManifest | ConvertTo-Json -Depth 4 | Set-Content -Path $HostManifestPath -Encoding utf8NoBOM

$RegistryKeys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
)

foreach ($RegKey in $RegistryKeys) {
  New-Item -Path $RegKey -Force | Out-Null
  Set-ItemProperty -Path $RegKey -Name "(default)" -Value $HostManifestPath
  Write-Host "Registered: $RegKey -> $HostManifestPath"
}

Write-Host ""
Write-Host "OK: Installed $HostName"
Write-Host "  Host binary : $InstalledHostExe"
Write-Host "  yt-dlp      : $InstalledYtDlpExe"
Write-Host "  ffmpeg      : $InstalledFfmpegExe"
Write-Host "  Manifest    : $HostManifestPath"
Write-Host "  Origin      : chrome-extension://$ExtensionId/"
