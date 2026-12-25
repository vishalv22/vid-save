# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Status:** Milestone 2 (yt-dlp metadata engine). The desktop app includes a temporary URL metadata test panel (no downloading yet). See [docs/ROADMAP.md](docs/ROADMAP.md).

## Tech Stack

- **Desktop app:** Tauri v2 + Rust backend, vanilla TypeScript + Vite frontend (no React)
- **Browser extension:** Plain HTML/CSS/JavaScript, Manifest V3, no build step
- **Download engine:** Bundled `yt-dlp.exe` sidecar (`ffmpeg.exe` planned in later milestone)
- **Extension-to-app bridge (planned):** Chrome Native Messaging via a Rust native-host binary
- **Installer & updates (planned):** NSIS `.exe` via Tauri bundler + Tauri updater

## Project Layout

```text
apps/desktop/   Tauri v2 desktop app (vanilla TypeScript + Rust)
extension/      Manifest V3 Chromium extension (plain HTML/CSS/JS)
scripts/        Developer helper scripts (sidecar fetcher)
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

### Run the Desktop App (Dev Mode)

```powershell
cd apps/desktop
npm install
npm run tauri dev
```

*(If `rustc`/`cargo` are not found in an already-open terminal, restart the terminal or add `%USERPROFILE%\.cargo\bin` to `PATH`.)*

### Load the Browser Extension (Unpacked)

1. Open Chrome, Edge, or another Chromium browser.
2. Navigate to `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the `extension/` folder in this repository.
5. Click the **vid-save** extension icon to open the popup shell.
