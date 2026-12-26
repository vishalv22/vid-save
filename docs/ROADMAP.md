# vid-save — Roadmap

| # | Milestone | Status | Summary |
| --- | --- | --- | --- |
| 1 | Foundation + project setup | Complete | Verify Windows toolchain, scaffold Tauri v2 desktop shell + MV3 extension shell, add docs, `.gitignore`, and initialize git repository. |
| 2 | yt-dlp metadata engine | Complete | Integrate `yt-dlp.exe` sidecar in Rust backend to extract thumbnail, title, video/audio formats, and file sizes. |
| 3 | Extension popup | Complete | Build the MV3 popup UI (thumbnail, title, Video/Audio dropdown defaulting to Video, quality dropdown defaulting to best, Download button with file size). |
| 4A | Native Messaging metadata | Complete | Extract shared `vid-save-core` crate, build `vid-save-host` binary, pin extension ID, add install/uninstall scripts, and wire extension popup to fetch real metadata via Native Messaging. |
| 4B | Real download job | Complete | Add `ffmpeg.exe` sidecar, job store, detached worker downloading with `yt-dlp` + `ffmpeg`, best-effort app launch via heartbeat, real popup `Download` click, and live desktop downloads list. |
| 5A | Download controls + combined progress | Complete | Combined two-stream monotonic progress (capped at 99% while downloading), stall detection, Pause/Resume/Retry/Cancel/Remove/Delete file/Clear completed controls, dead-worker recovery, and `HANDLE_FLAG_INHERIT` fix. |
| 5B | Tray, notifications & settings | Complete | System tray icon/menu, close-to-tray, single-instance focus, completion/failure notifications, configurable download folder & toggles in Settings UI, and app footer. |
| 6A | Windows .exe installer | Complete | Version `1.0.0`, generated app icons (`.ico` + PNGs), per-user NSIS `.exe` installer bundling app, native host, `yt-dlp`, `ffmpeg`, and runtime `extension/`, NSIS hooks for HKCU registration/clean uninstall, `app-path.txt` discovery, and in-app extension setup guide. |
| 6B | Auto-updater, yt-dlp update & release checklist | Complete | Tauri updater & process plugins configured with `secrets/updater.pub`, Settings About & updates UI with auto-check toggle and gear badge, native-host `yt-dlp -U` button, `make-latest-json.mjs`, and `docs/RELEASE.md` checklist. |
| 7A | Extension popup fixes + exteasy-style header | Complete | URL classification (skip internal/homepages immediately), friendly error mapping (no raw `yt-dlp` errors), `#1E2020` exteasy-style header with Instagram/GitHub/Settings gear (`open_app` native message). |
| 7A2 | Popup Video/Audio selector & custom quality dropdown | Complete | Segmented Video/Audio `radiogroup` selector, custom themed `listbox` quality dropdown with structured chips (`4K`/`2K`, `fps`, `.ext`) and binary 1-decimal sizes, and core audio bucketing to at most 5 sizes (`320`/`192`/`128`/`96`/`64` kbps). |
| 7B | Desktop app shell & Home page | Complete | Sidebar shell (`Home`, `Downloads`, `View Folder`, `Settings`, `About`), standalone Home paste/fetch/quality/download workflow (`start_download` command reusing core job creation), extension promo card, 3-step guide, and update controls moved to About. |
| 7C | Downloads tabs + Settings/About cleanup | In Progress | Three-tab Downloads page (`Downloading`, `Finished`, `Failed`) with live count badges, keyboard `tablist`, clean job cards, and per-tab empty states; sectioned Settings and About cards. |
| 7D | Colors & final UI polish | Not Started | Final color palette and UI polish across popup and desktop app. |
