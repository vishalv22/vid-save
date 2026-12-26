# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Version:** `1.0.1` (optional one-time browser login cookies for downloads). See [docs/ROADMAP.md](docs/ROADMAP.md) and [docs/RELEASE.md](docs/RELEASE.md).

## Tech Stack

- **Shared core:** `crates/vid-save-core` (Rust library: URL validation, `yt-dlp`/`ffmpeg` resolution & self-update, metadata normalization, job store, settings store, control state, combined progress, stall/notification transition detection)
- **Native host:** `apps/native-host` (`vid-save-host.exe`, Chrome Native Messaging stdio protocol + detached `--run-job` download worker)
- **Desktop app:** Tauri v2 (`tray-icon`, `single-instance`, `dialog`, `notification`, `opener`, `updater`, `process`) + Rust backend, vanilla TypeScript + Vite frontend (no React)
- **Browser extension:** Plain HTML/CSS/JavaScript, Manifest V3, no build step (pinned ID `nclphdaahecnbcgggmloenilacidajbg`)
- **Download engine:** Bundled `yt-dlp.exe` + `ffmpeg.exe` sidecars ([Third-Party Notices](docs/THIRD_PARTY.md))
- **Installer & updates:** Per-user NSIS `.exe` via Tauri bundler + signed Tauri updater (`latest.json` on GitHub Releases)

## Installing vid-save (End Users)

1. Run `vid-save_1.0.1_x64-setup.exe`.
   - **Windows SmartScreen note:** The installer is not Authenticode code-signed yet, so Windows SmartScreen may warn on first run. Click **More info** → **Run anyway** to proceed.
2. On first launch, **vid-save** shows the **Browser extension setup** guide (also available anytime under **Settings → Browser extension**):
   - Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`.
   - Enable **Developer mode**, click **Load unpacked**, and select the bundled `extension/` folder.
   - Confirm the extension ID is `nclphdaahecnbcgggmloenilacidajbg`.

### Desktop App & Updates / `yt-dlp` Maintenance

- **Standalone Home page:** Paste or click **Paste** to insert a video URL, click **Fetch Video File**, choose **Video / Audio** and quality (same segmented selector and chip dropdown as the popup), and click **Download** directly from the desktop app — no browser extension required.
- **Downloads page tabs:** Organizes jobs newest-first into **Downloading** (`queued`, `downloading`, `merging`, `paused`), **Finished** (`completed`), and **Failed** (`failed`, `cancelled`) with live count badges, keyboard-accessible tabs, inline speed/ETA/progress bars, per-tab empty states, and **Clear completed** when finished jobs exist.
- **Sidebar navigation:** **Home** and **Downloads** at top; **View Folder** (action), **Settings** (sectioned cards), and **About** (app info, credits, links, and **Updates**) pinned at the bottom (`1100×760` default, `900×620` min).
- **UI & theme:** Native Windows title bar only, shared dark design tokens (`#1e2020` family, `#131313` dividers, violet accent, green fetch action, `prefers-reduced-motion` support) across both the desktop app and extension popup.
- **App updates:** **About → Updates** checks `https://github.com/vishalv22/vid-save/releases/latest/download/latest.json` (requires a published GitHub release). Auto-check on startup is enabled by default and shows a subtle dot on **About** in the sidebar when an update is available.
- **Updating `yt-dlp`:** **Settings → yt-dlp download engine → Update yt-dlp** runs `-U` on the writable `%LOCALAPPDATA%\vid-save\native-host\yt-dlp.exe` copy only (disabled while downloads are active). Never modifies the app install directory.
- **Extension updates:** Reload the unpacked extension from `chrome://extensions` after an app upgrade that changes `extension/`.
- **Extension popup header:** Includes Instagram and GitHub links plus a gear button that opens (or focuses) the desktop app via the `open_app` native message. Non-video pages and homepages show a clean friendly state without calling `yt-dlp`, and raw `yt-dlp` errors are logged to console only.

### What Uninstall Removes & Keeps

- **Removes:** Desktop app, shortcuts, `HKCU` Native Messaging registry keys for Chrome/Edge/Brave, `%LOCALAPPDATA%\vid-save\native-host\`, `app-path.txt`, and `app.heartbeat`.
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
- [Release Checklist](docs/RELEASE.md)
- [Roadmap](docs/ROADMAP.md)

## Building From Source (Developers)

```powershell
# Build installer (unsigned unless TAURI_SIGNING_PRIVATE_KEY is set)
pwsh -ExecutionPolicy Bypass -File scripts/build-installer.ps1 -SkipFetch

# Tests
cargo test -p vid-save-core -p vid-save-host
cargo check -p vid-save
cd apps/desktop && npm run build
node --test extension/popup-logic.test.mjs
node --test apps/desktop/src/updater-logic.test.mjs
node --test scripts/make-latest-json.test.mjs
```
