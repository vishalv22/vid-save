# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Status:** Milestone 5B (Tray, notifications, settings & polish). Supports system tray, close-to-tray, single-instance focusing, completion/failure Windows notifications, configurable download folder and toggles, plus full download controls. NSIS `.exe` installer and updater are planned for Milestone 6. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Tech Stack

- **Shared core:** `crates/vid-save-core` (Rust library: URL validation, `yt-dlp`/`ffmpeg` resolution, metadata normalization, job store, settings store, control state, combined progress, stall/notification transition detection)
- **Native host:** `apps/native-host` (`vid-save-host.exe`, Chrome Native Messaging stdio protocol + detached `--run-job` download worker)
- **Desktop app:** Tauri v2 (`tray-icon`, `single-instance`, `dialog`, `notification`, `opener`) + Rust backend, vanilla TypeScript + Vite frontend (no React)
- **Browser extension:** Plain HTML/CSS/JavaScript, Manifest V3, no build step (pinned ID `nclphdaahecnbcgggmloenilacidajbg`)
- **Download engine:** Bundled `yt-dlp.exe` + `ffmpeg.exe` sidecars ([Third-Party Notices](docs/THIRD_PARTY.md))
- **Installer & updates (planned):** NSIS `.exe` via Tauri bundler + Tauri updater

## Where Files Live

- **Default downloads folder:** `%USERPROFILE%\Downloads\vid-save\` (changeable in Settings)
- **Settings file:** `%LOCALAPPDATA%\vid-save\settings.json`
- **Job store:** `%LOCALAPPDATA%\vid-save\jobs\<id>.json`
- **Heartbeat file:** `%LOCALAPPDATA%\vid-save\app.heartbeat`

## System Tray & Single Instance

- Closing the main window hides **vid-save** to the system tray when **Minimize to tray** is enabled (default: on). Heartbeat and notifications keep running while hidden.
- Left-clicking the tray icon opens/focuses the window.
- Right-clicking the tray icon provides **Open vid-save**, **Open downloads folder**, and **Quit** (fully exits and stops the heartbeat).
- Launching **vid-save** a second time focuses the existing window (unhiding from tray if needed) instead of opening a duplicate instance.

## Download Controls

| Status | Actions | Notes |
| --- | --- | --- |
| `queued` | Cancel | Marks cancelled before worker finishes. |
| `downloading` / `merging` | Pause, Cancel | Kills only that job's recorded process tree; keeps `.part` files so Resume continues them. |
| `paused` / `cancelled` | Resume, Remove | Resume spawns `vid-save-host.exe --run-job <id>` with `--continue`. Remove deletes only the job entry. |
| `failed` | Retry, Remove | Retry resumes from partial files if present. |
| `completed` | Open folder, Remove, Delete file | Remove keeps the file; Delete file deletes strictly inside the configured download folder or default `Downloads\vid-save`. |

## Documentation

- [Product Specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Metadata Contract](docs/METADATA_CONTRACT.md)
- [Native Messaging](docs/NATIVE_MESSAGING.md)
- [Third-Party Components](docs/THIRD_PARTY.md)
- [Roadmap](docs/ROADMAP.md)

## Development Setup

### 1. Fetch Sidecars (`yt-dlp.exe` & `ffmpeg.exe`)

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/fetch-ytdlp.ps1
pwsh -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1
```

### 2. Build & Install the Native Messaging Host

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/install-native-host.ps1
```

### 3. Load / Reload the Browser Extension (Unpacked)

1. Open Chrome, Edge, or Brave → `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode**, click **Load unpacked** → select `extension/` (or click **Reload** on **vid-save**).
3. Confirm the ID is `nclphdaahecnbcgggmloenilacidajbg`.

### 4. Run the Desktop App (Dev Mode)

```powershell
cd apps/desktop
npm install
npm run tauri dev
```

### 5. Run Tests

```powershell
cargo test -p vid-save-core -p vid-save-host
cargo check -p vid-save
cd apps/desktop && npm run build
node --test extension/popup-logic.test.mjs
node scripts/test-settings-e2e.mjs
```
