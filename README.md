# vid-save

A Windows video downloader for common social platforms (YouTube, Instagram, Facebook) combining a lightweight Chromium extension with a native Windows desktop download manager.

> **Status:** Milestone 5A (Download controls + honest combined progress). The desktop app supports **Pause**, **Resume / Retry**, **Cancel**, **Remove**, **Delete file**, and **Clear completed**, plus combined two-stream progress and stall detection. System tray, notifications, and settings are planned for Milestone 5B. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Tech Stack

- **Shared core:** `crates/vid-save-core` (Rust library: URL validation, `yt-dlp`/`ffmpeg` resolution, metadata normalization, job store, control state, combined progress, stall detection)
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

## Download Controls

| Status | Actions | Notes |
| --- | --- | --- |
| `queued` | Cancel | Marks cancelled before worker finishes. |
| `downloading` / `merging` | Pause, Cancel | Kills only that job's recorded process tree; keeps `.part` files so Resume continues them. |
| `paused` / `cancelled` | Resume, Remove | Resume spawns `vid-save-host.exe --run-job <id>` with `--continue`. Remove deletes only the job entry. |
| `failed` | Retry, Remove | Retry resumes from partial files if present. |
| `completed` | Open folder, Remove, Delete file | Remove keeps the file; Delete file deletes strictly inside `Downloads\vid-save` after inline confirmation. |

Header also provides **Clear completed** (when completed jobs exist) and **Open folder**.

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

To uninstall:

```powershell
pwsh -ExecutionPolicy Bypass -File scripts/uninstall-native-host.ps1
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
node scripts/test-controls-e2e.mjs
```
