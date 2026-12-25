# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Status:** Milestone 3 (Extension popup UI). The extension popup uses **mock data** until Milestone 4 connects it via Chrome Native Messaging. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Tech Stack

- **Desktop app:** Tauri v2 + Rust backend, vanilla TypeScript + Vite frontend (no React)
- **Browser extension:** Plain HTML/CSS/JavaScript, Manifest V3, no build step
- **Download engine:** Bundled `yt-dlp.exe` sidecar (`ffmpeg.exe` planned in later milestone)
- **Extension-to-app bridge (planned):** Chrome Native Messaging via a Rust native-host binary
- **Installer & updates (planned):** NSIS `.exe` via Tauri bundler + Tauri updater

## Project Layout

```text
apps/desktop/   Tauri v2 desktop app (vanilla TypeScript + Rust)
extension/      Manifest V3 Chromium extension (plain HTML/CSS/JS, icons/)
scripts/        Developer helper scripts (yt-dlp fetcher, icon generator)
docs/           Product spec, architecture, metadata contract, and roadmap
```

## Documentation

- [Product Specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Metadata Contract](docs/METADATA_CONTRACT.md)
- [Roadmap](docs/ROADMAP.md)

## Development Setup

### Prerequisites (Windows)

- Git
- Node.js & npm
- Rust (`rustup`, `stable-x86_64-pc-windows-msvc` toolchain)
- Visual Studio Build Tools with C++ & Windows SDK
- Microsoft Edge WebView2 Runtime

### Fetch the `yt-dlp.exe` Sidecar

Downloads the official `yt-dlp.exe` release from GitHub, verifies its SHA-256 against `SHA2-256SUMS`, and installs it into the gitignored `apps/desktop/src-tauri/binaries/` folder:

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/fetch-ytdlp.ps1
```

To pin a specific release tag:

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/fetch-ytdlp.ps1 -Version 2026.12.12
```

### Regenerate Extension Icons

```powershell
node scripts/generate-extension-icons.mjs
```

### Run the Desktop App (Dev Mode)

```powershell
cd apps/desktop
npm install
npm run tauri dev
```

*(If `rustc`/`cargo` are not found in an already-open terminal, restart the terminal or add `%USERPROFILE%\.cargo\bin` to `PATH`.)*

### Load, Reload & Test the Browser Extension (Unpacked)

1. Open Chrome, Edge, or another Chromium browser.
2. Navigate to `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the `extension/` folder in this repository (or click the **Reload** icon on the existing **vid-save** card if already loaded).
5. Open a normal `http://` or `https://` page and click the **vid-save** toolbar icon to preview the popup (currently shows **mock data** with a `Dev mock` badge until Milestone 4).
6. Open an internal page such as `chrome://extensions` or `edge://settings` and click the icon to verify the unsupported-page message.

### Run Tests

```powershell
# Rust metadata unit tests
cd apps/desktop/src-tauri
cargo test

# Extension pure logic unit tests
node --test extension/popup-logic.test.mjs
```
