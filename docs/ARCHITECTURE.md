# vid-save — Architecture

## Locked Technology Decisions

| Layer | Choice |
| --- | --- |
| Desktop app | Tauri v2 + Rust backend, vanilla TypeScript + Vite frontend (no React) |
| Browser extension | Plain HTML/CSS/JavaScript, Manifest V3, no build step (unpacked-loadable) |
| Download engine | Bundled `yt-dlp.exe` + `ffmpeg.exe` as Tauri sidecars |
| Extension → app bridge | Chrome Native Messaging via a small Rust native-host binary |
| Installer & updates | NSIS `.exe` via Tauri bundler, Tauri updater prepared for future releases |
| Excluded | No Electron, no Python |

## High-Level Component Diagram

```text
+----------------------------------+
|   Chromium Browser (MV3 Ext)     |
|   extension/ (HTML/CSS/JS)       |
|   - Detects active tab URL       |
|   - Displays thumbnail, title,   |
|     Video/Audio + Quality menus  |
|   - Sends job on Download click  |
+----------------+-----------------+
                 |
                 | Chrome Native Messaging
                 | (4-byte LE length-prefixed JSON over stdin/stdout)
                 v
+----------------+-----------------+
|   Rust Native Host Binary        |
|   (installed with desktop app)   |
|   - Validates origin & payload   |
|   - Connects to desktop app IPC  |
|     (or launches app if closed)  |
+----------------+-----------------+
                 |
                 | Local IPC (Windows named pipe / loopback)
                 v
+----------------+-----------------+
|   vid-save Desktop App           |
|   Tauri v2 + Rust + Vanilla TS   |
|   - Manages download queue       |
|   - Tracks progress & status     |
|   - Handles app updates (future) |
+--------+---------------+---------+
         |               |
         v               v
   yt-dlp.exe       ffmpeg.exe
   (sidecar)        (sidecar)
```

## Component Responsibilities

### 1. Browser Extension (`extension/`)
- **Milestone 1:** Minimal Manifest V3 shell displaying only `vid-save` with no permissions or runtime logic.
- **Milestone 3:** Adds `activeTab` permission (and popup UI for thumbnail, title, Video/Audio selector, quality selector, and Download button with file size).
- **Milestone 4:** Adds `nativeMessaging` permission to exchange metadata and download requests with the native messaging host.

### 2. Native Messaging Host (planned for Milestone 4)
- A small Rust CLI binary bundled with the desktop installer (not requiring Python or a separate runtime).
- Implements the Chromium Native Messaging stdio protocol:
  - Reads/writes UTF-8 JSON messages prefixed with a 32-bit unsigned integer length in native (little-endian) byte order.
- Handles request types such as `get_metadata` (returning thumbnail, title, video/audio format options, and file sizes) and `enqueue_download` (passing the URL and selected format/quality to the desktop app).
- If the desktop app is not running when a download job arrives, the native host launches it and hands off the job over local IPC.

### 3. Desktop App (`apps/desktop/`)
- **Backend (Rust / Tauri v2):** Coordinates `yt-dlp.exe` metadata extraction, `yt-dlp.exe` + `ffmpeg.exe` download/muxing jobs, download queue persistence/state, and IPC with the native host.
- **Frontend (TypeScript + Vite, vanilla):** Lightweight UI rendered in WebView2. Milestone 1 is a clean dark placeholder window titled `vid-save`.

### 4. Sidecar Binaries (`yt-dlp.exe` & `ffmpeg.exe`, planned for Milestone 2/6)
- Kept out of git (ignored via `.gitignore`).
- Downloaded/staged locally during build/release into `apps/desktop/src-tauri/binaries/` with Tauri's Windows target triple suffix (e.g., `yt-dlp-x86_64-pc-windows-msvc.exe`, `ffmpeg-x86_64-pc-windows-msvc.exe`) and declared under `bundle.externalBin` in `tauri.conf.json`.
- Invoked directly from Rust (with hidden console window flags on Windows) to fetch JSON metadata and run downloads/remuxing.

## Native Messaging Registry & Manifest Plan

Chromium browsers discover native messaging hosts via a host manifest JSON file referenced by a Windows registry key.

### Host Identifier
`com.vidsave.host`

See [NATIVE_MESSAGING.md](NATIVE_MESSAGING.md) for the exact wire protocol, pinned extension ID, and install/uninstall scripts.

### Host Manifest (`com.vidsave.host.json`)
Installed in `%LOCALAPPDATA%\vid-save\native-host\` (dev) or alongside the desktop app (NSIS installer):

```json
{
  "name": "com.vidsave.host",
  "description": "vid-save native messaging host",
  "path": "C:\\Users\\<user>\\AppData\\Local\\vid-save\\native-host\\vid-save-host.exe",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://nclphdaahecnbcgggmloenilacidajbg/"
  ]
}
```

### Windows Registry Keys (Per-User, `HKCU`)
Using `HKCU` avoids requiring administrator elevation during per-user installs:

- Google Chrome: `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.vidsave.host`
- Microsoft Edge: `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.vidsave.host`
- Brave: `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.vidsave.host`

Each key's `(Default)` string value points to the full path of `com.vidsave.host.json`.
`scripts/install-native-host.ps1` registers these for dev; the NSIS installer (Milestone 6) will write them on install and remove them on uninstall.

## Keeping the Extension ID Fixed

Because `allowed_origins` in the native host manifest must match the exact extension ID, the ID must stay constant across developer machines and end-user installs:

1. Generate a dedicated RSA private key (`extension.pem`, **never committed to git** — ignored in `.gitignore`).
2. Derive the base64-encoded DER public key and place it in `extension/manifest.json` under the top-level `"key"` field.
3. Chromium deterministically computes the extension ID from that public key (SHA-256 hash → first 32 hex chars mapped to `a`–`p`).
4. This keeps the unpacked extension ID identical everywhere during development and local installation.
5. If published to the Chrome Web Store in a future release, the store's assigned extension ID will match the uploaded key (or both IDs can be listed in `allowed_origins`).

## Installer & Updater Plan (Milestone 6)

- **Installer:** Tauri bundler configured to produce an NSIS `.exe` installer on Windows (`bundle.targets: ["nsis"]`), installing the desktop app, native messaging host binary, host manifest, registry entries, and bundled `yt-dlp.exe` / `ffmpeg.exe` sidecars.
- **Updater:** Tauri v2 updater plugin (`tauri-plugin-updater`) wired with a public verification key in `tauri.conf.json` and a future release endpoint (e.g., GitHub Releases `latest.json`). Signing private keys are kept strictly outside the repository.
