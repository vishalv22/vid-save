# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Version:** `1.0.0` (Milestone 6A — Windows `.exe` installer). Auto-updater is planned for Milestone 6B. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Tech Stack

- **Shared core:** `crates/vid-save-core` (Rust library: URL validation, `yt-dlp`/`ffmpeg` resolution, metadata normalization, job store, settings store, control state, combined progress, stall/notification transition detection)
- **Native host:** `apps/native-host` (`vid-save-host.exe`, Chrome Native Messaging stdio protocol + detached `--run-job` download worker)
- **Desktop app:** Tauri v2 (`tray-icon`, `single-instance`, `dialog`, `notification`, `opener`) + Rust backend, vanilla TypeScript + Vite frontend (no React)
- **Browser extension:** Plain HTML/CSS/JavaScript, Manifest V3, no build step (pinned ID `nclphdaahecnbcgggmloenilacidajbg`)
- **Download engine:** Bundled `yt-dlp.exe` + `ffmpeg.exe` sidecars ([Third-Party Notices](docs/THIRD_PARTY.md))
- **Installer:** Per-user NSIS `.exe` via Tauri bundler (no administrator elevation required)

## Installing vid-save (End Users)

1. Run `vid-save_1.0.0_x64-setup.exe`.
   - **Windows SmartScreen note:** The installer is not code-signed yet, so Windows SmartScreen may warn on first run. Click **More info** → **Run anyway** to proceed.
2. On first launch, **vid-save** shows the **Browser extension setup** guide (also available anytime under **Settings → Browser extension**):
   - Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`.
   - Enable **Developer mode**.
   - Click **Load unpacked** and choose the bundled `extension/` folder (use **Open extension folder** or **Copy path** in the app).
   - Confirm the extension ID is `nclphdaahecnbcgggmloenilacidajbg`.

### What Uninstall Removes & Keeps

- **Removes:** Desktop app, Start menu / desktop shortcuts, `HKCU` Native Messaging registry keys for Chrome/Edge/Brave, `%LOCALAPPDATA%\vid-save\native-host\`, `app-path.txt`, and `app.heartbeat`.
- **Keeps:** All downloaded files, `%LOCALAPPDATA%\vid-save\jobs\`, and `%LOCALAPPDATA%\vid-save\settings.json`.

## Where Files Live

- **Default downloads folder:** `%USERPROFILE%\Downloads\vid-save\` (changeable in Settings)
- **Settings file:** `%LOCALAPPDATA%\vid-save\settings.json`
- **Job store:** `%LOCALAPPDATA%\vid-save\jobs\<id>.json`
- **Heartbeat file:** `%LOCALAPPDATA%\vid-save\app.heartbeat`
- **App path pointer:** `%LOCALAPPDATA%\vid-save\app-path.txt`

## Documentation

- [Product Specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Metadata Contract](docs/METADATA_CONTRACT.md)
- [Native Messaging](docs/NATIVE_MESSAGING.md)
- [Third-Party Components](docs/THIRD_PARTY.md)
- [Roadmap](docs/ROADMAP.md)

## Building From Source (Developers)

```powershell
# One-command installer build (fetches missing sidecars, builds release host, stages, builds NSIS .exe)
pwsh -ExecutionPolicy Bypass -File scripts/build-installer.ps1

# Regenerate app & extension icons
node scripts/generate-extension-icons.mjs
node scripts/generate-app-icons.mjs

# Dev native host install / uninstall
pwsh -ExecutionPolicy Bypass -File scripts/install-native-host.ps1
pwsh -ExecutionPolicy Bypass -File scripts/uninstall-native-host.ps1

# Tests
cargo test -p vid-save-core -p vid-save-host
cargo check -p vid-save
cd apps/desktop && npm run build
node --test extension/popup-logic.test.mjs
```
