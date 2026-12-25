# vid-save — Roadmap

| # | Milestone | Status | Summary |
| --- | --- | --- | --- |
| 1 | Foundation + project setup | Complete | Verify Windows toolchain, scaffold Tauri v2 desktop shell + MV3 extension shell, add docs, `.gitignore`, and initialize git repository. |
| 2 | yt-dlp metadata engine | Complete | Integrate `yt-dlp.exe` sidecar in Rust backend to extract thumbnail, title, video/audio formats, and file sizes. |
| 3 | Extension popup | Complete | Build the MV3 popup UI (thumbnail, title, Video/Audio dropdown defaulting to Video, quality dropdown defaulting to best, Download button with file size). |
| 4A | Native Messaging metadata | In Progress | Extract shared `vid-save-core` crate, build `vid-save-host` binary, pin extension ID, add install/uninstall scripts, and wire extension popup to fetch real metadata via Native Messaging (download button stays an honest stub). |
| 4B | Real download job | Not Started | Wire download job handoff from extension → native host → desktop app and begin real downloads. |
| 5 | Download manager app + progress | Not Started | Implement desktop download queue UI, `yt-dlp.exe` + `ffmpeg.exe` execution, live progress reporting, and completion/error handling. |
| 6 | .exe installer + updater + polish | Not Started | Configure NSIS `.exe` installer with sidecars and native-host registration, prepare Tauri updater for future releases, and finish polish. |
