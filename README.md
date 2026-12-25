# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Status:** Milestone 1 (Foundation + project setup). The desktop app and browser extension are currently minimal shells. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Tech Stack

- **Desktop app:** Tauri v2 + Rust backend, vanilla TypeScript + Vite frontend (no React)
- **Browser extension:** Plain HTML/CSS/JavaScript, Manifest V3, no build step
- **Download engine (planned):** Bundled `yt-dlp.exe` + `ffmpeg.exe` sidecars
- **Extension-to-app bridge (planned):** Chrome Native Messaging via a Rust native-host binary
- **Installer & updates (planned):** NSIS `.exe` via Tauri bundler + Tauri updater

## Project Layout

```text
apps/desktop/   Tauri v2 desktop app (vanilla TypeScript + Rust)
extension/      Manifest V3 Chromium extension (plain HTML/CSS/JS)
docs/           Product spec, architecture, and roadmap
```

## Documentation

- [Product Specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)

## Development Setup

### Prerequisites (Windows)

- Git
- Node.js & npm
- Rust (`rustup`, `stable-x86_64-pc-windows-msvc` toolchain)
- Visual Studio Build Tools with C++ & Windows SDK
- Microsoft Edge WebView2 Runtime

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
