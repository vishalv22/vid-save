// Data provider for the vid-save extension popup.
//
// Milestone 3: returns mock data matching docs/METADATA_CONTRACT.md.
// Milestone 4: replace ONLY the bodies of fetchVideoInfo and sendDownloadJob
// with Chrome Native Messaging calls, and set IS_MOCK_PROVIDER = false.

export const IS_MOCK_PROVIDER = true;

// Self-contained SVG thumbnail so the mock works offline with zero network calls.
const MOCK_THUMBNAIL =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#1e1b4b"/>
          <stop offset="55%" stop-color="#312e81"/>
          <stop offset="100%" stop-color="#0f172a"/>
        </linearGradient>
        <radialGradient id="glow" cx="72%" cy="28%" r="55%">
          <stop offset="0%" stop-color="#8b5cf6" stop-opacity="0.55"/>
          <stop offset="100%" stop-color="#8b5cf6" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="320" height="180" fill="url(#bg)"/>
      <rect width="320" height="180" fill="url(#glow)"/>
      <circle cx="160" cy="90" r="28" fill="#111318" fill-opacity="0.72" stroke="#a78bfa" stroke-width="2"/>
      <polygon points="153,77 177,90 153,103" fill="#e9d5ff"/>
    </svg>`
  );

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetches normalized video metadata matching docs/METADATA_CONTRACT.md.
 * Milestone 4 replaces this mock body with Native Messaging.
 */
export async function fetchVideoInfo(url) {
  await delay(450);

  return {
    id: "aqz-KE-bpKQ",
    title: "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film",
    uploader: "Blender",
    duration_seconds: 634,
    thumbnail_url: MOCK_THUMBNAIL,
    webpage_url: url,
    extractor: "youtube",
    video_options: [
      {
        format_id: "401",
        label: "2160p60 MP4",
        height: 2160,
        fps: 60,
        container: "mp4",
        has_audio: false,
        audio_format_id: "140",
        size_bytes: 732311706,
        size_is_estimate: true,
        is_default: true,
      },
      {
        format_id: "299",
        label: "1080p60 MP4",
        height: 1080,
        fps: 60,
        container: "mp4",
        has_audio: false,
        audio_format_id: "140",
        size_bytes: 184500000,
        size_is_estimate: true,
        is_default: false,
      },
      {
        format_id: "22",
        label: "720p MP4",
        height: 720,
        fps: 30,
        container: "mp4",
        has_audio: true,
        audio_format_id: null,
        size_bytes: 64200000,
        size_is_estimate: false,
        is_default: false,
      },
      {
        format_id: "135",
        label: "480p MP4",
        height: 480,
        fps: 30,
        container: "mp4",
        has_audio: false,
        audio_format_id: "140",
        size_bytes: null,
        size_is_estimate: false,
        is_default: false,
      },
      {
        format_id: "18",
        label: "360p MP4",
        height: 360,
        fps: 30,
        container: "mp4",
        has_audio: true,
        audio_format_id: null,
        size_bytes: 21400000,
        size_is_estimate: true,
        is_default: false,
      },
    ],
    audio_options: [
      {
        format_id: "140-high",
        label: "388 kbps M4A",
        bitrate_kbps: 388,
        container: "m4a",
        size_bytes: 30767611,
        size_is_estimate: false,
        is_default: true,
      },
      {
        format_id: "251",
        label: "160 kbps WebM",
        bitrate_kbps: 160,
        container: "webm",
        size_bytes: 12400000,
        size_is_estimate: true,
        is_default: false,
      },
      {
        format_id: "140",
        label: "128 kbps M4A",
        bitrate_kbps: 128,
        container: "m4a",
        size_bytes: 10100000,
        size_is_estimate: false,
        is_default: false,
      },
      {
        format_id: "249",
        label: "64 kbps WebM",
        bitrate_kbps: 64,
        container: "webm",
        size_bytes: null,
        size_is_estimate: false,
        is_default: false,
      },
    ],
  };
}

/**
 * Sends a download job to the desktop app.
 * Milestone 4 replaces this mock body with Native Messaging.
 */
export async function sendDownloadJob(job) {
  await delay(500);
  return { ok: true, job };
}
