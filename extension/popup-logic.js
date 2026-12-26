// Pure popup logic with zero DOM or chrome.* dependencies.
// Unit-tested directly in Node via extension/popup-logic.test.mjs.

export const HOST_NOT_INSTALLED_MSG =
  "vid-save app is not installed yet. Run the installer, then try again.";

export const YOUTUBE_COOKIES_BLOCKED_MSG =
  "YouTube still blocked this. Make sure you are signed in to YouTube in your browser, then try again.";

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
 * Returns the cookie domains to read for a supported site URL.
 * Returns [] for unsupported/arbitrary sites so cookies are never over-collected.
 */
export function getCookieDomainsForUrl(rawUrl) {
  if (typeof rawUrl !== "string") return [];
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return [];
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [];
  const host = parsed.hostname.toLowerCase();

  if (matchesHost(host, "youtube.com") || host === "youtu.be") {
    return ["youtube.com", "google.com"];
  }
  if (matchesHost(host, "instagram.com")) return ["instagram.com"];
  if (matchesHost(host, "facebook.com") || host === "fb.watch") {
    return ["facebook.com", "fb.watch"];
  }
  if (matchesHost(host, "x.com") || matchesHost(host, "twitter.com")) {
    return ["x.com", "twitter.com"];
  }
  if (matchesHost(host, "tiktok.com")) return ["tiktok.com"];
  if (matchesHost(host, "twitch.tv")) return ["twitch.tv"];
  if (matchesHost(host, "vimeo.com")) return ["vimeo.com"];
  if (matchesHost(host, "reddit.com")) return ["reddit.com"];
  if (matchesHost(host, "dailymotion.com") || host === "dai.ly") {
    return ["dailymotion.com", "dai.ly"];
  }
  return [];
}

/**
 * Strips extra fields from chrome.cookies.getAll() results and deduplicates by domain|path|name.
 */
export function extractNetscapeCookies(chromeCookies) {
  if (!Array.isArray(chromeCookies)) return [];
  const byKey = new Map();
  for (const c of chromeCookies) {
    if (!c || typeof c !== "object") continue;
    const domain = typeof c.domain === "string" ? c.domain : "";
    const name = typeof c.name === "string" ? c.name : "";
    const value = typeof c.value === "string" ? c.value : "";
    const path = typeof c.path === "string" && c.path ? c.path : "/";
    if (!domain || !name) continue;
    const key = `${domain.toLowerCase()}|${path}|${name}`;
    byKey.set(key, {
      domain,
      host_only: Boolean(c.hostOnly),
      path,
      secure: Boolean(c.secure),
      expiration_date:
        typeof c.expirationDate === "number" && Number.isFinite(c.expirationDate)
          ? c.expirationDate
          : null,
      name,
      value,
    });
  }
  return Array.from(byKey.values());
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

  // Exact message passed through when YouTube still blocks a cookied request
  if (lower.includes("youtube still blocked this")) {
    return { message: YOUTUBE_COOKIES_BLOCKED_MSG, isNoVideo: false };
  }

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
 * Formats byte counts using binary 1024 units (KB, MB, GB) with one decimal
 * for MB and GB (switching to GB above 1024 MB).
 */
export function formatBytes(bytes) {
  const KB = 1024;
  const MB = KB * 1024;
  const GB = MB * 1024;

  if (bytes < KB) return `${Math.round(bytes)} B`;
  if (bytes < MB) {
    const kb = bytes / KB;
    return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  }
  const mb = bytes / MB;
  if (mb <= 1024) {
    return `${mb.toFixed(1)} MB`;
  }
  return `${(bytes / GB).toFixed(1)} GB`;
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

/**
 * Derives structured display parts for a quality row directly from contract
 * fields (`height`, `fps`, `bitrate_kbps`, `container`, `size_bytes`,
 * `size_is_estimate`) without parsing `option.label`.
 */
export function getOptionDisplayParts(option, mode) {
  if (!option || typeof option !== "object") {
    return { label: "Unavailable", chips: [], sizeText: "size unknown" };
  }

  const chips = [];
  let label;

  if (mode === "audio") {
    const bitrate =
      typeof option.bitrate_kbps === "number" && Number.isFinite(option.bitrate_kbps)
        ? Math.round(option.bitrate_kbps)
        : 0;
    label = bitrate > 0 ? `${bitrate} kbps` : "Audio";
  } else {
    const height =
      typeof option.height === "number" && Number.isFinite(option.height)
        ? Math.round(option.height)
        : 0;
    label = height > 0 ? `${height}p` : "Video";
    if (height === 2160) {
      chips.push({ text: "4K", kind: "res" });
    } else if (height === 1440) {
      chips.push({ text: "2K", kind: "res" });
    }
    if (typeof option.fps === "number" && Number.isFinite(option.fps) && option.fps > 30) {
      chips.push({ text: `${Math.round(option.fps)}fps`, kind: "fps" });
    }
  }

  const rawExt =
    typeof option.container === "string" ? option.container.trim().toLowerCase() : "";
  if (rawExt && rawExt !== "unknown") {
    const ext = rawExt.startsWith(".") ? rawExt : `.${rawExt}`;
    chips.push({ text: ext, kind: "ext" });
  }

  return {
    label,
    chips,
    sizeText: formatSize(option.size_bytes, option.size_is_estimate),
  };
}

/**
 * Pure keyboard helper for the Video/Audio segmented radiogroup.
 * Returns the next mode ("video" | "audio") or null for unhandled keys.
 */
export function getNextModeForKey(currentMode, key) {
  if (key === "Home") return "video";
  if (key === "End") return "audio";
  if (
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown"
  ) {
    return currentMode === "video" ? "audio" : "video";
  }
  return null;
}

/**
 * Pure keyboard navigation helper for the custom quality listbox.
 * Returns the clamped target index, -1 if empty, or null for unhandled keys.
 */
export function getOptionIndexForKey(currentIndex, count, key) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") {
    if (currentIndex < 0) return 0;
    return Math.min(count - 1, currentIndex + 1);
  }
  if (key === "ArrowUp") {
    if (currentIndex < 0) return count - 1;
    return Math.max(0, currentIndex - 1);
  }
  return null;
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
