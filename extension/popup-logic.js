// Pure popup logic with zero DOM or chrome.* dependencies.
// Unit-tested directly in Node via extension/popup-logic.test.mjs.

export const HOST_NOT_INSTALLED_MSG =
  "vid-save app is not installed yet. Run the installer, then try again.";

const UNSUPPORTED_HOSTS = new Set([
  "chromewebstore.google.com",
  "microsoftedge.microsoft.com",
]);

function matchesHost(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

function normalizePathname(pathname) {
  if (!pathname || pathname === "/") return "/";
  return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

/**
 * Classifies a tab URL before calling the native host:
 *   - "unsupported": internal browser pages, new-tab, empty, homepages/feeds with no video ID
 *   - "video": known single-video URL shapes
 *   - "try": any other http/https page (still try yt-dlp, map failures cleanly)
 */
export function classifyPageUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "unsupported";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "unsupported";

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "unsupported";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "unsupported";
  }
  if (!parsed.hostname) {
    return "unsupported";
  }

  const host = parsed.hostname.toLowerCase();
  const path = normalizePathname(parsed.pathname);
  const segments = path === "/" ? [] : path.slice(1).split("/");

  // Browser web stores
  if (UNSUPPORTED_HOSTS.has(host)) return "unsupported";
  if (host === "chrome.google.com" && path.startsWith("/webstore")) {
    return "unsupported";
  }

  // YouTube short links
  if (host === "youtu.be") {
    return segments.length >= 1 && segments[0] ? "video" : "unsupported";
  }

  // YouTube
  if (matchesHost(host, "youtube.com")) {
    if (path === "/watch" && parsed.searchParams.get("v")) return "video";
    if (
      segments.length >= 2 &&
      (segments[0] === "shorts" ||
        segments[0] === "live" ||
        segments[0] === "embed")
    ) {
      return "video";
    }
    if (
      path === "/" ||
      path.startsWith("/feed") ||
      path.startsWith("/results") ||
      path.startsWith("/subscriptions") ||
      path.startsWith("/explore") ||
      path.startsWith("/gaming") ||
      path.startsWith("/music") ||
      path.startsWith("/history") ||
      (segments.length >= 1 && segments[0].startsWith("@"))
    ) {
      return "unsupported";
    }
    return "try";
  }

  // Instagram
  if (matchesHost(host, "instagram.com")) {
    if (
      segments.length >= 2 &&
      (segments[0] === "reel" ||
        segments[0] === "reels" ||
        segments[0] === "p" ||
        segments[0] === "tv")
    ) {
      return "video";
    }
    if (
      path === "/" ||
      path === "/reels" ||
      path.startsWith("/explore") ||
      path.startsWith("/direct") ||
      path.startsWith("/accounts")
    ) {
      return "unsupported";
    }
    return "try";
  }

  // Facebook / fb.watch
  if (host === "fb.watch") {
    return segments.length >= 1 && segments[0] ? "video" : "unsupported";
  }
  if (matchesHost(host, "facebook.com")) {
    if (path === "/watch" && parsed.searchParams.get("v")) return "video";
    if (segments.length >= 2 && (segments[0] === "reel" || segments[0] === "reels")) {
      return "video";
    }
    if (segments.includes("videos") && segments.length >= 2) {
      return "video";
    }
    if (
      path === "/" ||
      path === "/watch" ||
      path === "/reel" ||
      path === "/reels" ||
      path === "/home.php" ||
      path.startsWith("/marketplace") ||
      path.startsWith("/groups") ||
      path.startsWith("/notifications") ||
      path.startsWith("/messages") ||
      path.startsWith("/friends") ||
      path.startsWith("/gaming") ||
      path.startsWith("/bookmarks")
    ) {
      return "unsupported";
    }
    return "try";
  }

  // X / Twitter
  if (matchesHost(host, "x.com") || matchesHost(host, "twitter.com")) {
    if (segments.length >= 3 && segments.includes("status")) return "video";
    if (
      path === "/" ||
      path === "/home" ||
      path === "/explore" ||
      path === "/notifications" ||
      path === "/messages" ||
      path.startsWith("/search")
    ) {
      return "unsupported";
    }
    return "try";
  }

  // TikTok
  if (matchesHost(host, "tiktok.com")) {
    if (segments.includes("video") && segments.length >= 2) return "video";
    if (
      path === "/" ||
      path === "/explore" ||
      path === "/following" ||
      path === "/foryou" ||
      path === "/live"
    ) {
      return "unsupported";
    }
    return "try";
  }

  // Twitch
  if (host === "clips.twitch.tv") {
    return segments.length >= 1 && segments[0] ? "video" : "unsupported";
  }
  if (matchesHost(host, "twitch.tv")) {
    if (segments.length >= 2 && segments[0] === "videos") return "video";
    if (segments.length >= 3 && segments[1] === "clip") return "video";
    if (
      path === "/" ||
      path.startsWith("/directory") ||
      path.startsWith("/following")
    ) {
      return "unsupported";
    }
    return "try";
  }

  // Vimeo
  if (matchesHost(host, "vimeo.com")) {
    if (segments.length >= 1 && /^\d+$/.test(segments[0])) return "video";
    if (path === "/" || path === "/watch" || path.startsWith("/categories")) {
      return "unsupported";
    }
    return "try";
  }

  // Reddit
  if (matchesHost(host, "reddit.com")) {
    if (segments.includes("comments") && segments.length >= 2) return "video";
    if (
      path === "/" ||
      path.startsWith("/popular") ||
      (segments.length === 2 && segments[0] === "r")
    ) {
      return "unsupported";
    }
    return "try";
  }

  // Dailymotion
  if (host === "dai.ly") {
    return segments.length >= 1 && segments[0] ? "video" : "unsupported";
  }
  if (matchesHost(host, "dailymotion.com")) {
    if (segments.length >= 2 && segments[0] === "video") return "video";
    if (path === "/") return "unsupported";
    return "try";
  }

  return "try";
}

/**
 * Returns true if the URL should be attempted against the native host.
 */
export function isSupportedPageUrl(rawUrl) {
  return classifyPageUrl(rawUrl) !== "unsupported";
}

/**
 * Maps any raw native-host / yt-dlp error into a human-friendly popup error.
 * Raw yt-dlp output must never be shown directly in the popup.
 * Returns `{ message, isNoVideo }`.
 */
export function mapFetchError(rawError) {
  const raw = (
    rawError instanceof Error ? rawError.message : String(rawError ?? "")
  ).trim();
  const lower = raw.toLowerCase();

  // Host missing / forbidden
  if (
    lower.includes("app is not installed") ||
    lower.includes("host not found") ||
    lower.includes("specified native messaging host not found") ||
    lower.includes("no such native") ||
    lower.includes("failed to start native messaging host")
  ) {
    return { message: HOST_NOT_INSTALLED_MSG, isNoVideo: false };
  }
  if (
    lower.includes("rejected this extension id") ||
    lower.includes("native messaging host is forbidden")
  ) {
    return {
      message:
        "vid-save native host rejected this extension ID. Re-run the installer, then try again.",
      isNoVideo: false,
    };
  }

  // Age-restricted (check before generic sign-in / unavailable)
  if (
    lower.includes("age-restricted") ||
    lower.includes("age restricted") ||
    lower.includes("confirm your age") ||
    lower.includes("inappropriate for some users")
  ) {
    return {
      message: "This video is age-restricted and cannot be downloaded yet.",
      isNoVideo: false,
    };
  }

  // Private / login required
  if (
    lower.includes("private video") ||
    lower.includes("login required") ||
    lower.includes("sign in to confirm") ||
    lower.includes("please sign in") ||
    lower.includes("members-only") ||
    lower.includes("requires authentication") ||
    lower.includes("use --cookies")
  ) {
    return {
      message: "This video needs a login. vid-save cannot download it yet.",
      isNoVideo: false,
    };
  }

  // Unavailable / removed / deleted
  if (
    lower.includes("video unavailable") ||
    lower.includes("has been removed") ||
    lower.includes("has been deleted") ||
    lower.includes("no longer available") ||
    lower.includes("this video is not available") ||
    lower.includes("account associated with this video has been terminated") ||
    lower.includes("copyright claim")
  ) {
    return {
      message: "This video is unavailable or was removed.",
      isNoVideo: false,
    };
  }

  // Unsupported URL / generic extractor failure / HTTP 4xx webpage errors
  if (
    lower.includes("unsupported url") ||
    lower.includes("[generic]") ||
    lower.includes("generic extractor") ||
    /http error 4\d\d/.test(lower) ||
    lower.includes("no video formats found") ||
    lower.includes("no video could be found") ||
    lower.includes("unable to extract")
  ) {
    return {
      message: "No video found on this page.",
      isNoVideo: true,
    };
  }

  // Network / timeout / DNS / 5xx
  if (
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("getaddrinfo") ||
    lower.includes("dns") ||
    lower.includes("name or service not known") ||
    lower.includes("connection") ||
    lower.includes("network") ||
    lower.includes("unreachable") ||
    lower.includes("offline") ||
    /http error 5\d\d/.test(lower) ||
    lower.includes("unable to download webpage")
  ) {
    return {
      message: "Could not reach the site. Check your connection and try again.",
      isNoVideo: false,
    };
  }

  return {
    message: "Something went wrong while fetching this video. Try again.",
    isNoVideo: false,
  };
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

export function getOptionsForMode(videoInfo, mode) {
  if (!videoInfo || typeof videoInfo !== "object") return [];
  const list = mode === "audio" ? videoInfo.audio_options : videoInfo.video_options;
  return Array.isArray(list) ? list : [];
}

export function getDefaultOptionIndex(options) {
  if (!Array.isArray(options) || options.length === 0) return -1;
  const idx = options.findIndex((item) => Boolean(item && item.is_default));
  return idx >= 0 ? idx : 0;
}

export function buildDownloadLabel(option) {
  if (!option) {
    return "Download • size unknown";
  }
  return `Download • ${formatSize(option.size_bytes, option.size_is_estimate)}`;
}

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
