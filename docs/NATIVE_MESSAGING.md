# vid-save — Native Messaging

This document describes how the **vid-save** Chromium extension talks to the local Rust native messaging host (`vid-save-host.exe`) introduced in Milestone 4A.

## Identifiers

| Item | Value |
| --- | --- |
| Host name | `com.vidsave.host` |
| Host binary | `vid-save-host.exe` (`apps/native-host`) |
| Pinned extension ID | `nclphdaahecnbcgggmloenilacidajbg` |
| Allowed origin | `chrome-extension://nclphdaahecnbcgggmloenilacidajbg/` |
| Dev install directory | `%LOCALAPPDATA%\vid-save\native-host\` |
| Private key (gitignored!) | `secrets/extension-key.pem` — **back this up securely** |

## Wire Protocol

Standard Chrome Native Messaging over `stdin` / `stdout`:

- Each message is framed as a **4-byte unsigned little-endian length prefix** followed by that many **UTF-8 JSON bytes**.
- Only protocol frames are written to `stdout`. Diagnostics go to `stderr`.
- Incoming request limit: **64 KB**.
- Outgoing response limit: **1 MB** (matching Chrome's host-to-extension limit). If a response exceeds 1 MB, the host substitutes an `ok: false` error frame with the same `id`.
- Loop runs until `stdin` closes cleanly.

### Request Schema (extension → host)

```json
{ "id": "req-1", "type": "ping" }
```

```json
{ "id": "req-2", "type": "get_video_info", "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ" }
```

### Response Schema (host → extension)

Success:

```json
{ "id": "req-1", "ok": true, "result": { "host": "com.vidsave.host", "version": "0.1.0" } }
```

For `get_video_info`, `result` matches [METADATA_CONTRACT.md](METADATA_CONTRACT.md).

Error:

```json
{ "id": "req-2", "ok": false, "error": "Human-readable error message" }
```

## `yt-dlp` Resolution Order (Host & Desktop)

Both `vid-save-host` and the desktop app share `crates/vid-save-core`, which resolves `yt-dlp` in this order:

1. `VID_SAVE_YTDLP` environment variable
2. `yt-dlp.exe` (or `yt-dlp-x86_64-pc-windows-msvc.exe`) next to the running executable
3. Dev sidecar path in this repository (`apps/desktop/src-tauri/binaries/yt-dlp-x86_64-pc-windows-msvc.exe`)
4. System `PATH`

## Registry Keys (`HKCU`)

`scripts/install-native-host.ps1` registers all three per-user keys pointing to `%LOCALAPPDATA%\vid-save\native-host\com.vidsave.host.json`:

- `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.vidsave.host`
- `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.vidsave.host`
- `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.vidsave.host`

**Why all three:** Writing under `HKCU` requires no administrator privileges, is harmless if a browser is not currently installed, and works automatically if the user installs Chrome, Edge, or Brave later without re-running the installer.

## Install / Uninstall (Dev)

```powershell
# 1. Fetch yt-dlp sidecar (if not already present)
pwsh -ExecutionPolicy Bypass -File scripts/fetch-ytdlp.ps1

# 2. Build and install native host + register HKCU keys
pwsh -ExecutionPolicy Bypass -File scripts/install-native-host.ps1

# Uninstall (removes registry keys and %LOCALAPPDATA%\vid-save\native-host\)
pwsh -ExecutionPolicy Bypass -File scripts/uninstall-native-host.ps1
```

## Keeping the Extension ID Pinned

The RSA-2048 public key is embedded in `extension/manifest.json` under `"key"` so Chromium always assigns the ID `nclphdaahecnbcgggmloenilacidajbg`.

The matching private key at `secrets/extension-key.pem` is **gitignored** and must **never** be committed. Store a backup outside this repository (if lost, a new keypair would produce a different extension ID).
