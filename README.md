# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Status:** Milestone 4A (Native Messaging metadata). The extension popup fetches **real video metadata** through `vid-save-host.exe` and `yt-dlp.exe`. Real downloading is **not wired up yet** (planned for Milestone 4B). See [docs/ROADMAP.md](docs/ROADMAP.md).

## Tech Stack

- **Shared core:** `crates/vid-save-core` (Rust library: URL validation, `yt-dlp` runner, normalization, contract types)
- **Native host:** `apps/native-host` (`vid-save-host.exe`, Chrome Native Messaging stdio protocol)
- **Desktop app:** Tauri v2 + Rust backend, vanilla TypeScript + Vite frontend (no React)
- **Browser extension:** Plain HTML/CSS/JavaScript, Manifest V3, no build step (pinned ID `nclphdaahecnbcgggmloenilacidajbg`)
- **Download engine:** Bundled `yt-dlp.exe` sidecar (`ffmpeg.exe` planned in later milestone)
- **Installer & updates (planned):** NSIS `.exe` via Tauri bundler + Tauri updater

## Project Layout

```text
crates/vid-save-core/  Shared Rust metadata engine & unit tests
apps/native-host/      Rust Chrome Native Messaging host (vid-save-host)
apps/desktop/          Tauri v2 desktop app (vanilla TypeScript + Rust)
extension/             Manifest V3 Chromium extension (plain HTML/CSS/JS, icons/)
scripts/               yt-dlp fetcher, icon/key generators, host install/uninstall & test scripts
docs/                  Product spec, architecture, metadata contract, native messaging, roadmap
```

## Documentation

- [Product Specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Metadata Contract](docs/METADATA_CONTRACT.md)
- [Native Messaging](docs/NATIVE_MESSAGING.md)
- [Roadmap](docs/ROADMAP.md)

## Development Setup

### 1. Prerequisites (Windows)

- Git
- Node.js & npm
- Rust (`rustup`, `stable-x86_64-pc-windows-msvc` toolchain)
- Visual Studio Build Tools with C++ & Windows SDK
- Microsoft Edge WebView2 Runtime

### 2. Fetch the `yt-dlp.exe` Sidecar

Downloads the official `yt-dlp.exe` release from GitHub, verifies its SHA-256 against `SHA2-256SUMS`, and installs it into the gitignored `apps/desktop/src-tauri/binaries/` folder:

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/fetch-ytdlp.ps1
```

### 3. Build & Install the Native Messaging Host (Dev)

Builds `vid-save-host.exe`, copies it and `yt-dlp.exe` into `%LOCALAPPDATA%\vid-save\native-host\`, writes `com.vidsave.host.json`, and registers per-user `HKCU` keys for Chrome, Edge, and Brave:

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/install-native-host.ps1
```

To remove the dev host installation and registry keys:

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/uninstall-native-host.ps1
```

### 4. Load / Reload the Browser Extension (Unpacked)

1. Open Chrome, Edge, or Brave and go to `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `extension/` (or click **Reload** on the existing **vid-save** card).
4. Confirm the extension ID shown is `nclphdaahecnbcgggmloenilacidajbg`.
5. Open a real video page (e.g. `https://www.youtube.com/watch?v=aqz-KE-bpKQ`) and click the **vid-save** icon.

### 5. Run the Desktop App (Dev Mode)

```powershell
cd apps/desktop
npm install
npm run tauri dev
```

### Run Tests

```powershell
# Shared core & native host unit tests
cargo test -p vid-save-core -p vid-save-host

# Desktop check & frontend build
cargo check -p vid-save
cd apps/desktop && npm run build

# Extension pure logic unit tests
node --test extension/popup-logic.test.mjs

# Live native host test (ping + real Big Buck Bunny metadata)
node scripts/test-native-host.mjs
```
