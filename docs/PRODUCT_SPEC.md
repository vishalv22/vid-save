# vid-save — Product Specification

## Overview

**vid-save** is a Windows video downloader for common social platforms such as YouTube, Instagram, and Facebook. It pairs a lightweight Chromium browser extension with a native Windows desktop download manager.

## User Flow

1. **Detect page link:** When the user clicks the **vid-save** extension icon in a Chromium browser, the extension detects the current page URL.
2. **Inspect & choose options in the popup:** The popup displays:
   - A small thumbnail preview
   - The video title
   - A **Video / Audio** dropdown (listed first; **Video** selected by default)
   - A **Quality** dropdown (best quality selected by default; switches to audio qualities when **Audio** is selected)
   - A **Download** button displaying the estimated file size for the selected quality
3. **Send download job:** Clicking **Download** dispatches the download job to the **vid-save** Windows desktop app. The popup then returns to its normal state.
4. **Download in the desktop app:** The desktop app executes and manages the download like a dedicated download manager, showing active jobs, progress, and completed items.
5. **Install & update:** The desktop app is distributed as a Windows `.exe` installer (NSIS) and supports future app updates.

## Non-Goals / Constraints

- Windows desktop target only for the initial product.
- No Electron and no Python runtime dependency.
- No build step required for the browser extension (plain HTML/CSS/JavaScript, Manifest V3, loadable unpacked).
- Do not commit downloaded `yt-dlp.exe` / `ffmpeg.exe` binaries, private signing keys, or `.env` files to source control.
