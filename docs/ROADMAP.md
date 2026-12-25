# vid-save — Roadmap

| # | Milestone | Status | Summary |
| --- | --- | --- | --- |
| 1 | Foundation + project setup | In Progress | Verify Windows toolchain, scaffold Tauri v2 desktop shell + MV3 extension shell, add docs, `.gitignore`, and initialize git repository. |
| 2 | yt-dlp metadata engine | Not Started | Integrate `yt-dlp.exe` sidecar in Rust backend to extract thumbnail, title, video/audio formats, and file sizes. |
| 3 | Extension popup | Not Started | Build the MV3 popup UI (thumbnail, title, Video/Audio dropdown defaulting to Video, quality dropdown defaulting to best, Download button with file size). |
| 4 | Native Messaging + download job | Not Started | Add Rust native-host binary, fixed extension ID, host manifest/registry registration, and end-to-end download job handoff to the desktop app. |
| 5 | Download manager app + progress | Not Started | Implement desktop download queue UI, `yt-dlp.exe` + `ffmpeg.exe` execution, live progress reporting, and completion/error handling. |
| 6 | .exe installer + updater + polish | Not Started | Configure NSIS `.exe` installer with sidecars and native-host registration, prepare Tauri updater for future releases, and finish polish. |
