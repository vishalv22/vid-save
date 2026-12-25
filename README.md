# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Status:** Milestone 4B (Real download job). Clicking **Download** in the extension popup queues a real background download with `yt-dlp.exe` + `ffmpeg.exe`, saves to `Downloads\vid-save`, and displays live progress in the desktop app. Pause/resume/cancel and tray are planned for Milestone 5. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Tech Stack

- **Shared core:** `crates/vid-save-core` (Rust library: URL validation, `yt-dlp`/`ffmpeg` resolution, metadata normalization, job store, validation, progress parsing)
- **Native host:** `apps/native-host` (`vid-save-host.exe`, Chrome Native Messaging stdio protocol + detached `--run-job` download worker)
- **Desktop app:** Tauri v2 + Rust backend, vanilla TypeScript + Vite frontend (no React)
- **Browser extension:** Plain HTML/CSS/JavaScript, Manifest V3, no build step (pinned ID `nclphdaahecnbcgggmloenilacidajbg`)
- **Download engine:** Bundled `yt-dlp.exe` + `ffmpeg.exe` sidecars ([Third-Party Notices](docs/THIRD_PARTY.md))
- **Installer & updates (planned):** NSIS `.exe` via Tauri bundler + Tauri updater

## Where Downloads Are Saved

All downloads are saved to your user Downloads folder:

```text
%USERPROFILE%\Downloads\vid-save\
```

Job metadata files are stored at `%LOCALAPPDATA%\vid-save\jobs\<id>.json`.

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

Both scripts verify SHA-256 checksums against official GitHub release files and install into gitignored `apps/desktop/src-tauri/binaries/`.

### 2. Build & Install the Native Messaging Host

Copies `vid-save-host.exe`, `yt-dlp.exe`, and `ffmpeg.exe` into `%LOCALAPPDATA%\vid-save\native-host\`, writes `com.vidsave.host.json`, and registers per-user `HKCU` keys for Chrome, Edge, and Brave:

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/install-native-host.ps1
```

To uninstall:

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/uninstall-native-host.ps1
```

### 3. Load / Reload the Browser Extension (Unpacked)

1. Open Chrome, Edge, or Brave → `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode**, click **Load unpacked** → select `extension/` (or click **Reload** on the existing **vid-save** card).
3. Confirm the ID is `nclphdaahecnbcgggmloenilacidajbg`.

### 4. Run the Desktop App (Dev Mode)

```powershell
cd apps/desktop
npm install
npm run tauri dev
```

### 5. Run Tests

```powershell
# Shared core & native host unit tests
cargo test -p vid-save-core -p vid-save-host

# Desktop check & frontend build
cargo check -p vid-save
cd apps/desktop && npm run build

# Extension unit tests
node --test extension/popup-logic.test.mjs

# End-to-end real download test (fetch info -> pick >=360p merge -> download -> ffmpeg verify)
node scripts/test-download-e2e.mjs
```
