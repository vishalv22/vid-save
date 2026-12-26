# vid-save — Roadmap

| # | Milestone | Status | Summary |
| --- | --- | --- | --- |
| 1 | Foundation + project setup | Complete | Verify Windows toolchain, scaffold Tauri v2 desktop shell + MV3 extension shell, add docs, `.gitignore`, and initialize git repository. |
| 2 | yt-dlp metadata engine | Complete | Integrate `yt-dlp.exe` sidecar in Rust backend to extract thumbnail, title, video/audio formats, and file sizes. |
| 3 | Extension popup | Complete | Build the MV3 popup UI (thumbnail, title, Video/Audio dropdown defaulting to Video, quality dropdown defaulting to best, Download button with file size). |
| 4A | Native Messaging metadata | Complete | Extract shared `vid-save-core` crate, build `vid-save-host` binary, pin extension ID, add install/uninstall scripts, and wire extension popup to fetch real metadata via Native Messaging. |
| 4B | Real download job | Complete | Add `ffmpeg.exe` sidecar, job store, detached worker downloading with `yt-dlp` + `ffmpeg`, best-effort app launch via heartbeat, real popup `Download` click, and live desktop downloads list. |
| 5A | Download controls + combined progress | Complete | Combined two-stream monotonic progress (capped at 99% while downloading), stall detection, Pause/Resume/Retry/Cancel/Remove/Delete file/Clear completed controls, dead-worker recovery, and `HANDLE_FLAG_INHERIT` fix. |
| 5B | Tray, notifications & settings | In Progress | System tray icon/menu, close-to-tray, single-instance focus, completion/failure notifications, configurable download folder & toggles in Settings UI, and app footer. |
| 6 | .exe installer + updater + polish | Not Started | Configure NSIS `.exe` installer with sidecars and native-host registration, prepare Tauri updater for future releases, and finish polish. |
