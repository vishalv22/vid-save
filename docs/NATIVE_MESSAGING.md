# vid-save — Native Messaging

This document describes how the **vid-save** Chromium extension talks to the local Rust native messaging host (`vid-save-host.exe`).

## Identifiers

| Item | Value |
| --- | --- |
| Host name | `com.vidsave.host` |
| Host binary | `vid-save-host.exe` (`apps/native-host`) |
| Pinned extension ID | `nclphdaahecnbcgggmloenilacidajbg` |
| Allowed origin | `chrome-extension://nclphdaahecnbcgggmloenilacidajbg/` |
| Dev install directory | `%LOCALAPPDATA%\vid-save\native-host\` |
| Jobs store directory | `%LOCALAPPDATA%\vid-save\jobs\<id>.json` |
| App heartbeat file | `%LOCALAPPDATA%\vid-save\app.heartbeat` |
| Desktop app path file | `%LOCALAPPDATA%\vid-save\app-path.txt` |
| Output downloads folder | `%USERPROFILE%\Downloads\vid-save\` (default; configurable in Settings) |
| Private key (gitignored!) | `secrets/extension-key.pem` — **back this up securely** |

## Wire Protocol

Standard Chrome Native Messaging over `stdin` / `stdout`:

- Each message is framed as a **4-byte unsigned little-endian length prefix** followed by that many **UTF-8 JSON bytes**.
- Only protocol frames are written to `stdout`. Diagnostics go to `stderr`.
- Incoming request limit: **512 KB** (supports per-site cookie jars when browser login is enabled).
- Outgoing response limit: **1 MB** (matching Chrome's host-to-extension limit). If a response exceeds 1 MB, the host substitutes an `ok: false` error frame with the same `id`.
- Loop runs until `stdin` closes cleanly.

### Request Schema (extension → host)

```json
{ "id": "req-1", "type": "ping" }
```

```json
{ "id": "req-open", "type": "open_app" }
```

```json
{ "id": "req-2", "type": "get_video_info", "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ" }
```

```json
{
  "id": "req-3",
  "type": "download",
  "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  "title": "Big Buck Bunny",
  "thumbnail_url": "https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg",
  "mode": "video",
  "format_id": "134",
  "audio_format_id": "140",
  "label": "360p MP4",
  "size_bytes": 12345678
}
```

### Response Schema (host → extension)

- `ping`: `{ "id": "req-1", "ok": true, "result": { "host": "com.vidsave.host", "version": "1.0.1", "use_browser_cookies": false } }`
- `open_app`: `{ "id": "req-open", "ok": true, "result": { "launched": true } }` (launches the desktop app using `app-path.txt` / fallback paths; single-instance focuses it if already running)
- `get_video_info`: `{ "id": "req-2", "ok": true, "result": <VideoInfo from METADATA_CONTRACT.md> }`
- `download`: `{ "id": "req-3", "ok": true, "result": { "job_id": "...", "status": "queued" } }`
- Optional `cookies` array on `get_video_info` / `download`: sent ONLY when `ping` reports `use_browser_cookies: true` and scoped strictly to that site's domains. Written to restricted-permission temporary Netscape files under `%LOCALAPPDATA%\vid-save\cache\cookies\` (`fetch-*.txt` / `job-*.txt` deleted automatically when done/failed; `session.txt` reused by Home paste-link during the current session and wiped on app exit or when the toggle is turned OFF). Never logged or saved in settings or job JSON.
- Error: `{ "id": "...", "ok": false, "error": "Human-readable error message" }`

## Download Job Flow (Milestone 4B)

1. Extension sends `download` with URL, title, thumbnail URL, mode (`video`/`audio`), `format_id`, optional `audio_format_id`, label, and size.
2. Host validates strictly: `http`/`https` URL, `mode` enum, `format_id` and `audio_format_id` matching `^[A-Za-z0-9._-]+$`.
3. Host writes `%LOCALAPPDATA%\vid-save\jobs\<id>.json` atomically (temp file → sync → rename) with status `queued`.
4. Host spawns a detached worker copy of itself (`vid-save-host.exe --run-job <id>`) with no console window so the download survives popup/browser closing.
5. Host performs a best-effort launch of the desktop app only if `%LOCALAPPDATA%\vid-save\app.heartbeat` is missing or older than 5 seconds. The job never fails if the desktop exe is not found.
6. Host replies immediately with `{ "job_id", "status": "queued" }`.
7. Worker runs `yt-dlp.exe` (with `--ffmpeg-location` pointing to `ffmpeg.exe`), parses structured progress lines, updates the job JSON at most ~2×/second (`downloading` → `merging` → `completed` / `failed`).
8. Desktop app writes `app.heartbeat` every 2 seconds and refreshes the downloads list via `list_jobs` every 1 second.

## Sidecar Resolution Order

Both `vid-save-host` and the desktop app share `crates/vid-save-core`, resolving `yt-dlp.exe` and `ffmpeg.exe` in this order:

1. `VID_SAVE_YTDLP` / `VID_SAVE_FFMPEG` environment variable
2. Next to the running executable
3. Dev sidecar path in this repository (`apps/desktop/src-tauri/binaries/`)
4. System `PATH`

## Registry Keys (`HKCU`)

Both the NSIS installer (`apps/desktop/src-tauri/nsis/hooks.nsh`) and `scripts/install-native-host.ps1` register all three per-user keys pointing to `%LOCALAPPDATA%\vid-save\native-host\com.vidsave.host.json`:

- `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.vidsave.host`
- `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.vidsave.host`
- `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.vidsave.host`

**App relaunch discovery:** On startup the desktop app writes its executable path to `%LOCALAPPDATA%\vid-save\app-path.txt`. When a download arrives and `app.heartbeat` is missing or stale, `vid-save-host.exe` reads that file (validating it exists and ends with `vid-save.exe`), falling back to side-by-side / dev `target\` paths if absent.

**Uninstall:** Uninstalling via Windows removes those three `HKCU` keys, `%LOCALAPPDATA%\vid-save\native-host\`, `app-path.txt`, and `app.heartbeat`, while preserving `%LOCALAPPDATA%\vid-save\jobs`, `settings.json`, and all user downloads.

**Why all three:** Writing under `HKCU` requires no administrator privileges, is harmless if a browser is not currently installed, and works automatically if the user installs Chrome, Edge, or Brave later without re-running the installer.

## Install / Uninstall (Dev)

```powershell
# 1. Fetch yt-dlp and ffmpeg sidecars (if not already present)
pwsh -ExecutionPolicy Bypass -File scripts/fetch-ytdlp.ps1
pwsh -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1

# 2. Build and install native host + sidecars + register HKCU keys
pwsh -ExecutionPolicy Bypass -File scripts/install-native-host.ps1

# Uninstall (removes registry keys and %LOCALAPPDATA%\vid-save\native-host\)
pwsh -ExecutionPolicy Bypass -File scripts/uninstall-native-host.ps1
```

## Keeping the Extension ID Pinned

The RSA-2048 public key is embedded in `extension/manifest.json` under `"key"` so Chromium always assigns the ID `nclphdaahecnbcgggmloenilacidajbg`.

The matching private key at `secrets/extension-key.pem` is **gitignored** and must **never** be committed. Store a backup outside this repository.
