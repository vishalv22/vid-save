<#
.SYNOPSIS
  Removes the vid-save Chrome Native Messaging host dev installation and HKCU registry entries.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$HostName = "com.vidsave.host"
$AppDataDir = Join-Path $env:LOCALAPPDATA "vid-save"
$InstallDir = Join-Path $AppDataDir "native-host"

$RegistryKeys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
)

foreach ($RegKey in $RegistryKeys) {
  if (Test-Path $RegKey) {
    Remove-Item -Path $RegKey -Recurse -Force
    Write-Host "Removed registry key: $RegKey"
  } else {
    Write-Host "Registry key not present: $RegKey"
  }
}

if (Test-Path $InstallDir) {
  Remove-Item -Path $InstallDir -Recurse -Force
  Write-Host "Removed directory: $InstallDir"
} else {
  Write-Host "Directory not present: $InstallDir"
}

if ((Test-Path $AppDataDir) -and ((Get-ChildItem -Path $AppDataDir -Force | Measure-Object).Count -eq 0)) {
  Remove-Item -Path $AppDataDir -Force
  Write-Host "Removed empty parent directory: $AppDataDir"
}

Write-Host "OK: Uninstalled $HostName"
