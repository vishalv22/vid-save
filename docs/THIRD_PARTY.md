# Third-Party Components

**vid-save** downloads and bundles the following external command-line tools as sidecars during local build/packaging. They are **not** committed to this git repository.

## yt-dlp

- **Purpose:** Extracts video/audio metadata and downloads media streams.
- **Source:** Official `yt-dlp` GitHub Releases (`https://github.com/yt-dlp/yt-dlp/releases`)
- **Fetch script:** `scripts/fetch-ytdlp.ps1` (verifies SHA-256 against release `SHA2-256SUMS`).
- **License:** The Unlicense (public domain dedication). See `https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE`.

## FFmpeg

- **Purpose:** Muxes separate video and audio streams (e.g., MP4) and performs audio extraction/remuxing (e.g., M4A).
- **Upstream project:** FFmpeg (`https://ffmpeg.org/`)
- **Windows build source:** Official BtbN / FFmpeg-Builds GitHub Releases (`https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases`) — `ffmpeg-master-latest-win64-gpl.zip`.
- **Fetch script:** `scripts/fetch-ffmpeg.ps1` (verifies SHA-256 against release `checksums.sha256` and extracts only `ffmpeg.exe`).
- **License:** GNU General Public License v3.0 or later (GPLv3+) for the `win64-gpl` static build. Notice: if distributing **vid-save** publicly with a GPL FFmpeg build, comply with GPLv3 redistribution terms (or switch to an LGPL build). See `https://www.ffmpeg.org/legal.html`.
