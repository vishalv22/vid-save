// Pure desktop Home / navigation / formatting logic (no DOM or Tauri runtime deps).
// Unit-tested directly via `node --test apps/desktop/src/home-logic.test.mjs`.

export const PAGES = ["home", "downloads", "settings", "about"];
export const DEFAULT_PAGE = "home";

const FORMAT_ID_RE = /^[A-Za-z0-9._-]+$/;

export function normalizePage(page) {
  return PAGES.includes(page) ? page : DEFAULT_PAGE;
}

export function transitionRoute(currentPage, target) {
  if (target === "view-folder") {
    return normalizePage(currentPage);
  }
  return PAGES.includes(target) ? target : normalizePage(currentPage);
}

export function pageTitle(page) {
  switch (normalizePage(page)) {
    case "downloads":
      return "Downloads";
    case "settings":
      return "Settings";
    case "about":
      return "About";
    default:
      return "Home";
  }
}

export function initialFetchState() {
  return {
    status: "idle", // "idle" | "fetching" | "ready" | "error"
    url: "",
    info: null,
    error: null,
  };
}

export function validateHomeUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return { ok: false, url: null, error: "Please paste a video link first." };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, url: null, error: "Please paste a video link first." };
  }
  if (trimmed.startsWith("-")) {
    return {
      ok: false,
      url: null,
      error: "Please enter a valid http or https video link.",
    };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      url: null,
      error: "Please enter a valid http or https video link.",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      url: null,
      error: "Please enter a valid http or https video link.",
    };
  }
  if (!parsed.hostname) {
    return {
      ok: false,
      url: null,
      error: "Please enter a valid http or https video link.",
    };
  }
  return { ok: true, url: parsed.toString(), error: null };
}

export function processClipboardPaste(rawText) {
  if (typeof rawText !== "string") {
    return { ok: false, value: null, error: "Clipboard is empty." };
  }
  const cleaned = rawText.trim();
  if (!cleaned) {
    return { ok: false, value: null, error: "Clipboard is empty." };
  }
  return { ok: true, value: cleaned, error: null };
}

/**
 * Maps raw backend/yt-dlp errors to the same friendly wording style as the popup.
 * Raw yt-dlp output must never appear in the Home page UI.
 */
export function mapHomeFetchError(rawError) {
  const raw = (
    rawError instanceof Error ? rawError.message : String(rawError ?? "")
  ).trim();
  const lower = raw.toLowerCase();

  if (!raw || lower.includes("please enter a video url")) {
    return "Please paste a video link first.";
  }

  if (lower.includes("youtube still blocked this")) {
    return "YouTube still blocked this. Make sure you are signed in to YouTube in your browser, then try again.";
  }

  if (lower.includes("no browser login cookies are available")) {
    return "No browser login cookies are available for this site yet. Open the video in your browser and click the vid-save extension once, then try again.";
  }

  if (
    lower.includes("invalid url") ||
    lower.includes("unsupported url scheme") ||
    lower.includes("missing host")
  ) {
    return "Please enter a valid http or https video link.";
  }

  if (lower.includes("yt-dlp executable not found")) {
    return "vid-save download engine is missing. Re-run the installer or fetch script.";
  }

  if (
    lower.includes("age-restricted") ||
    lower.includes("age restricted") ||
    lower.includes("confirm your age") ||
    lower.includes("inappropriate for some users")
  ) {
    return "This video is age-restricted and cannot be downloaded yet.";
  }

  if (
    lower.includes("private video") ||
    lower.includes("login required") ||
    lower.includes("sign in to confirm") ||
    lower.includes("please sign in") ||
    lower.includes("members-only") ||
    lower.includes("requires authentication") ||
    lower.includes("use --cookies")
  ) {
    return "This video needs a login. vid-save cannot download it yet.";
  }

  if (
    lower.includes("video unavailable") ||
    lower.includes("has been removed") ||
    lower.includes("has been deleted") ||
    lower.includes("no longer available") ||
    lower.includes("this video is not available") ||
    lower.includes("account associated with this video has been terminated") ||
    lower.includes("copyright claim")
  ) {
    return "This video is unavailable or was removed.";
  }

  if (
    lower.includes("unsupported url") ||
    lower.includes("[generic]") ||
    lower.includes("generic extractor") ||
    /http error 4\d\d/.test(lower) ||
    lower.includes("no video formats found") ||
    lower.includes("no video could be found") ||
    lower.includes("unable to extract")
  ) {
    return "No video found on this page.";
  }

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
    return "Could not reach the site. Check your connection and try again.";
  }

  return "Something went wrong while fetching this video. Try again.";
}

export function transitionFetchState(current, event) {
  switch (event.type) {
    case "FETCH_START":
      return {
        status: "fetching",
        url: typeof event.url === "string" ? event.url : "",
        info: null,
        error: null,
      };
    case "FETCH_SUCCESS":
      return {
        status: "ready",
        url: current.url,
        info: event.info ?? null,
        error: null,
      };
    case "FETCH_ERROR":
      return {
        status: "error",
        url: current.url,
        info: null,
        error: mapHomeFetchError(event.error),
      };
    case "CLEAR":
      return initialFetchState();
    default:
      return current;
  }
}

export function isValidFormatId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("-") &&
    FORMAT_ID_RE.test(value)
  );
}

/**
 * Builds and validates a `DownloadRequest` payload matching `vid-save-core`.
 * Never includes output paths or PIDs.
 */
export function buildHomeDownloadPayload(rawUrl, mode, option, meta = {}) {
  const urlCheck = validateHomeUrl(rawUrl);
  if (!urlCheck.ok) {
    return { ok: false, payload: null, error: urlCheck.error };
  }

  const normalizedMode = mode === "audio" ? "audio" : mode === "video" ? "video" : null;
  if (!normalizedMode) {
    return { ok: false, payload: null, error: "Invalid download mode." };
  }

  if (!option || typeof option !== "object") {
    return { ok: false, payload: null, error: "Select a quality option first." };
  }

  const formatId = typeof option.format_id === "string" ? option.format_id.trim() : "";
  if (!isValidFormatId(formatId)) {
    return { ok: false, payload: null, error: "Selected format is invalid." };
  }

  let audioFormatId = null;
  if (normalizedMode === "video" && option.audio_format_id) {
    const trimmedAudio = String(option.audio_format_id).trim();
    if (trimmedAudio) {
      if (!isValidFormatId(trimmedAudio)) {
        return { ok: false, payload: null, error: "Selected audio format is invalid." };
      }
      audioFormatId = trimmedAudio;
    }
  }

  const payload = {
    url: urlCheck.url,
    mode: normalizedMode,
    format_id: formatId,
    audio_format_id: audioFormatId,
    label: typeof option.label === "string" && option.label.trim() ? option.label.trim() : formatId,
    size_bytes:
      typeof option.size_bytes === "number" && Number.isFinite(option.size_bytes) && option.size_bytes >= 0
        ? Math.round(option.size_bytes)
        : null,
    title:
      meta && typeof meta.title === "string" && meta.title.trim()
        ? meta.title.trim()
        : null,
    thumbnail_url:
      meta && typeof meta.thumbnail_url === "string" && meta.thumbnail_url.trim()
        ? meta.thumbnail_url.trim()
        : null,
  };

  return { ok: true, payload, error: null };
}

/**
 * Binary 1024 units matching the popup quality dropdown (1 decimal for MB/GB,
 * switching to GB above 1024 MB).
 */
export function formatBytesBinary(bytes) {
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

export function formatSizeBinary(sizeBytes, sizeIsEstimate) {
  if (
    sizeBytes === null ||
    sizeBytes === undefined ||
    typeof sizeBytes !== "number" ||
    !Number.isFinite(sizeBytes) ||
    sizeBytes < 0
  ) {
    return "size unknown";
  }
  return `${sizeIsEstimate ? "~" : ""}${formatBytesBinary(sizeBytes)}`;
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
    chips.push({ text: rawExt.startsWith(".") ? rawExt : `.${rawExt}`, kind: "ext" });
  }

  return {
    label,
    chips,
    sizeText: formatSizeBinary(option.size_bytes, option.size_is_estimate),
  };
}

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

export function buildDownloadButtonLabel(option) {
  if (!option) {
    return "Download • size unknown";
  }
  return `Download • ${formatSizeBinary(option.size_bytes, option.size_is_estimate)}`;
}
