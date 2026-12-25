// Pure popup logic with zero DOM or chrome.* dependencies.
// Unit-tested directly in Node via extension/popup-logic.test.mjs.

const UNSUPPORTED_HOSTS = new Set([
  "chromewebstore.google.com",
  "microsoftedge.microsoft.com",
]);

/**
 * Returns true only for normal http/https web pages that can hold a video URL.
 * Rejects chrome://, edge://, about:, extension pages, file://, empty values, etc.
 */
export function isSupportedPageUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  if (!parsed.hostname) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (UNSUPPORTED_HOSTS.has(host)) {
    return false;
  }
  if (host === "chrome.google.com" && parsed.pathname.startsWith("/webstore")) {
    return false;
  }

  return true;
}

/**
 * Formats byte counts using decimal SI units (KB, MB, GB, TB) so values match
 * standard download sizes (e.g. 732,311,706 bytes -> "732 MB").
 */
export function formatBytes(bytes) {
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1000;
  let unitIdx = 0;
  while (value >= 1000 && unitIdx < units.length - 1) {
    value /= 1000;
    unitIdx += 1;
  }
  const formatted = value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return `${formatted} ${units[unitIdx]}`;
}

/**
 * Formats an option's file size with "~" when estimated, or "size unknown" when null.
 */
export function formatSize(sizeBytes, sizeIsEstimate) {
  if (
    sizeBytes === null ||
    sizeBytes === undefined ||
    typeof sizeBytes !== "number" ||
    !Number.isFinite(sizeBytes) ||
    sizeBytes < 0
  ) {
    return "size unknown";
  }
  const prefix = sizeIsEstimate ? "~" : "";
  return `${prefix}${formatBytes(sizeBytes)}`;
}

/**
 * Formats duration in seconds as M:SS or H:MM:SS. Returns empty string if unavailable.
 */
export function formatDuration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "";
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * Returns the option list matching the selected mode ("video" or "audio").
 */
export function getOptionsForMode(videoInfo, mode) {
  if (!videoInfo || typeof videoInfo !== "object") return [];
  const list = mode === "audio" ? videoInfo.audio_options : videoInfo.video_options;
  return Array.isArray(list) ? list : [];
}

/**
 * Returns the index of the default (best) option, falling back to 0, or -1 if empty.
 */
export function getDefaultOptionIndex(options) {
  if (!Array.isArray(options) || options.length === 0) return -1;
  const idx = options.findIndex((item) => Boolean(item && item.is_default));
  return idx >= 0 ? idx : 0;
}

/**
 * Builds the exact Download button label for the selected option.
 * Example: "Download • ~732 MB", "Download • 15.0 MB", "Download • size unknown".
 */
export function buildDownloadLabel(option) {
  if (!option) {
    return "Download • size unknown";
  }
  return `Download • ${formatSize(option.size_bytes, option.size_is_estimate)}`;
}

/**
 * Builds the download job payload passed to sendDownloadJob(job).
 */
export function buildDownloadJob(url, mode, option, meta = {}) {
  const job = {
    url,
    mode: mode === "audio" ? "audio" : "video",
    format_id: option.format_id,
    audio_format_id: mode === "audio" ? null : (option.audio_format_id ?? null),
    label: option.label,
    size_bytes: option.size_bytes ?? null,
    size_is_estimate: Boolean(option.size_is_estimate),
  };
  if (meta && typeof meta === "object") {
    if (typeof meta.title === "string" && meta.title.trim()) {
      job.title = meta.title;
    }
    if (typeof meta.thumbnail_url === "string" && meta.thumbnail_url.trim()) {
      job.thumbnail_url = meta.thumbnail_url;
    }
  }
  return job;
}
