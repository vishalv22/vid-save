import test from "node:test";
import assert from "node:assert/strict";
import {
  HOST_NOT_INSTALLED_MSG,
  YOUTUBE_COOKIES_BLOCKED_MSG,
  buildDownloadJob,
  buildDownloadLabel,
  classifyPageUrl,
  extractNetscapeCookies,
  formatBytes,
  formatDuration,
  formatSize,
  getCookieDomainsForUrl,
  getDefaultOptionIndex,
  getNextModeForKey,
  getOptionDisplayParts,
  getOptionIndexForKey,
  getOptionsForMode,
  isSupportedPageUrl,
  mapFetchError,
} from "./popup-logic.js";

test("classifyPageUrl rejects internal, empty, and extension pages", () => {
  for (const url of [
    "",
    null,
    "not a url",
    "chrome://extensions",
    "chrome://newtab",
    "edge://settings",
    "brave://flags",
    "about:blank",
    "chrome-extension://abcdefghijklmnop/popup.html",
    "edge-extension://abcdefghijklmnop/popup.html",
    "view-source:https://example.com",
    "file:///C:/Videos/clip.mp4",
    "https://chromewebstore.google.com/detail/foo/bar",
    "https://microsoftedge.microsoft.com/addons/detail/foo",
  ]) {
    assert.equal(classifyPageUrl(url), "unsupported", `expected unsupported for ${url}`);
    assert.equal(isSupportedPageUrl(url), false);
  }
});

test("classifyPageUrl rejects homepages and feeds with no video id", () => {
  for (const url of [
    "https://www.youtube.com/",
    "https://www.youtube.com/feed/subscriptions",
    "https://www.youtube.com/results?search_query=music",
    "https://www.youtube.com/@BlenderOfficial",
    "https://www.instagram.com/",
    "https://www.instagram.com/explore/",
    "https://www.instagram.com/reels/",
    "https://www.facebook.com/",
    "https://www.facebook.com/watch/",
    "https://www.facebook.com/marketplace",
    "https://x.com/home",
    "https://twitter.com/",
    "https://www.tiktok.com/",
    "https://www.twitch.tv/",
    "https://vimeo.com/",
    "https://www.reddit.com/",
    "https://www.reddit.com/r/videos/",
    "https://www.dailymotion.com/",
  ]) {
    assert.equal(classifyPageUrl(url), "unsupported", `expected unsupported for ${url}`);
  }
});

test("classifyPageUrl identifies known video URL shapes", () => {
  for (const url of [
    "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    "https://www.youtube.com/shorts/abc123",
    "https://www.youtube.com/live/xyz789",
    "https://youtu.be/aqz-KE-bpKQ",
    "https://www.instagram.com/reel/abc123/",
    "https://www.instagram.com/p/abc123/",
    "https://www.instagram.com/tv/abc123/",
    "https://www.facebook.com/watch/?v=12345",
    "https://www.facebook.com/reel/98765/",
    "https://www.facebook.com/blender/videos/12345/",
    "https://fb.watch/abc123/",
    "https://x.com/user/status/1234567890",
    "https://twitter.com/user/status/1234567890",
    "https://www.tiktok.com/@user/video/1234567890",
    "https://www.twitch.tv/videos/123456789",
    "https://www.twitch.tv/chan/clip/CoolClip",
    "https://vimeo.com/123456789",
    "https://www.reddit.com/r/videos/comments/abc123/cool_clip/",
    "https://www.dailymotion.com/video/x8abcde",
  ]) {
    assert.equal(classifyPageUrl(url), "video", `expected video for ${url}`);
    assert.equal(isSupportedPageUrl(url), true);
  }
});

test("classifyPageUrl returns 'try' for unknown http/https sites", () => {
  assert.equal(classifyPageUrl("https://example.com/some-video-page"), "try");
  assert.equal(classifyPageUrl("http://localhost:8080/watch"), "try");
  assert.equal(isSupportedPageUrl("https://example.com/some-video-page"), true);
});

test("mapFetchError maps every required failure category to friendly text", () => {
  // Host not installed
  assert.deepEqual(mapFetchError("Specified native messaging host not found."), {
    message: HOST_NOT_INSTALLED_MSG,
    isNoVideo: false,
  });

  // Unsupported / generic / HTTP 4xx
  for (const raw of [
    "Unsupported URL: https://example.com/",
    "[generic] example: Unable to extract webpage video data",
    "ERROR: Unable to download webpage: HTTP Error 404: Not Found",
    "HTTP Error 403: Forbidden",
  ]) {
    assert.deepEqual(mapFetchError(raw), {
      message: "No video found on this page.",
      isNoVideo: true,
    });
  }

  // Private / login required
  for (const raw of [
    "Private video. Sign in if you've been granted access",
    "Sign in to confirm you're not a bot",
    "Login required for this post",
  ]) {
    assert.deepEqual(mapFetchError(raw), {
      message: "This video needs a login. vid-save cannot download it yet.",
      isNoVideo: false,
    });
  }

  // Age-restricted
  assert.deepEqual(
    mapFetchError("Sign in to confirm your age. This video is age-restricted."),
    {
      message: "This video is age-restricted and cannot be downloaded yet.",
      isNoVideo: false,
    }
  );

  // Unavailable / removed / deleted
  assert.deepEqual(mapFetchError("[youtube] abc: Video unavailable"), {
    message: "This video is unavailable or was removed.",
    isNoVideo: false,
  });
  assert.deepEqual(mapFetchError("This video has been removed by the uploader"), {
    message: "This video is unavailable or was removed.",
    isNoVideo: false,
  });

  // Network / timeout / DNS
  for (const raw of [
    "yt-dlp timed out after 60 seconds while fetching video info.",
    "getaddrinfo failed",
    "HTTP Error 503: Service Unavailable",
  ]) {
    assert.deepEqual(mapFetchError(raw), {
      message: "Could not reach the site. Check your connection and try again.",
      isNoVideo: false,
    });
  }

  // Fallback — never leaks raw yt-dlp error
  assert.deepEqual(mapFetchError("Traceback: weird internal yt-dlp failure xyz"), {
    message: "Something went wrong while fetching this video. Try again.",
    isNoVideo: false,
  });

  // Exact YouTube still-blocked message passed through
  assert.deepEqual(mapFetchError(YOUTUBE_COOKIES_BLOCKED_MSG), {
    message: YOUTUBE_COOKIES_BLOCKED_MSG,
    isNoVideo: false,
  });
});

test("getCookieDomainsForUrl scopes cookies to supported sites only", () => {
  assert.deepEqual(getCookieDomainsForUrl("https://www.youtube.com/watch?v=abc"), [
    "youtube.com",
    "google.com",
  ]);
  assert.deepEqual(getCookieDomainsForUrl("https://youtu.be/abc"), [
    "youtube.com",
    "google.com",
  ]);
  assert.deepEqual(getCookieDomainsForUrl("https://www.instagram.com/reel/abc/"), [
    "instagram.com",
  ]);
  assert.deepEqual(getCookieDomainsForUrl("https://www.facebook.com/watch/?v=1"), [
    "facebook.com",
    "fb.watch",
  ]);
  assert.deepEqual(getCookieDomainsForUrl("https://example.com/video"), []);
});

test("extractNetscapeCookies strips extra fields and deduplicates", () => {
  const out = extractNetscapeCookies([
    {
      domain: ".youtube.com",
      hostOnly: false,
      path: "/",
      secure: true,
      expirationDate: 1900000000,
      name: "SID",
      value: "v1",
      sameSite: "no_restriction",
      storeId: "0",
    },
    {
      domain: ".youtube.com",
      hostOnly: false,
      path: "/",
      secure: true,
      expirationDate: 1900000001,
      name: "SID",
      value: "v2",
    },
    { domain: "", name: "skip", value: "x" },
  ]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    domain: ".youtube.com",
    host_only: false,
    path: "/",
    secure: true,
    expiration_date: 1900000001,
    name: "SID",
    value: "v2",
  });
  assert.equal("sameSite" in out[0], false);
  assert.equal("storeId" in out[0], false);
});

test("formatBytes handles B, KB, MB (1 decimal), and GB above 1024 MB", () => {
  const MB = 1024 * 1024;
  const GB = MB * 1024;

  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(128 * 1024), "128 KB");
  assert.equal(formatBytes(64.2 * MB), "64.2 MB");
  assert.equal(formatBytes(960.2 * MB), "960.2 MB");
  assert.equal(formatBytes(1024 * MB), "1024.0 MB");
  assert.equal(formatBytes(1024 * MB + 1024), "1.0 GB");
  assert.equal(formatBytes(2.45 * GB), "2.5 GB");
});

test("formatSize handles exact, estimate, and null values", () => {
  const MB = 1024 * 1024;
  assert.equal(formatSize(960.2 * MB, true), "~960.2 MB");
  assert.equal(formatSize(64.2 * MB, false), "64.2 MB");
  assert.equal(formatSize(null, false), "size unknown");
  assert.equal(formatSize(undefined, false), "size unknown");
});

test("buildDownloadLabel formats exact, estimate, and unknown sizes", () => {
  const MB = 1024 * 1024;
  assert.equal(
    buildDownloadLabel({ size_bytes: 960.2 * MB, size_is_estimate: true }),
    "Download • ~960.2 MB"
  );
  assert.equal(
    buildDownloadLabel({ size_bytes: 64.2 * MB, size_is_estimate: false }),
    "Download • 64.2 MB"
  );
  assert.equal(
    buildDownloadLabel({ size_bytes: null, size_is_estimate: false }),
    "Download • size unknown"
  );
});

test("getOptionDisplayParts derives video/audio labels and chips from structured fields", () => {
  const MB = 1024 * 1024;

  assert.deepEqual(
    getOptionDisplayParts(
      {
        height: 2160,
        fps: 60,
        container: "mp4",
        size_bytes: 960.2 * MB,
        size_is_estimate: true,
        label: "ignored legacy label",
      },
      "video"
    ),
    {
      label: "2160p",
      chips: [
        { text: "4K", kind: "res" },
        { text: "60fps", kind: "fps" },
        { text: ".mp4", kind: "ext" },
      ],
      sizeText: "~960.2 MB",
    }
  );

  assert.deepEqual(
    getOptionDisplayParts(
      {
        height: 1440,
        fps: 30,
        container: "WebM",
        size_bytes: 64.2 * MB,
        size_is_estimate: false,
      },
      "video"
    ),
    {
      label: "1440p",
      chips: [
        { text: "2K", kind: "res" },
        { text: ".webm", kind: "ext" },
      ],
      sizeText: "64.2 MB",
    }
  );

  assert.deepEqual(
    getOptionDisplayParts(
      {
        height: 1080,
        fps: 60,
        container: "mp4",
        size_bytes: null,
        size_is_estimate: false,
      },
      "video"
    ),
    {
      label: "1080p",
      chips: [
        { text: "60fps", kind: "fps" },
        { text: ".mp4", kind: "ext" },
      ],
      sizeText: "size unknown",
    }
  );

  assert.deepEqual(
    getOptionDisplayParts(
      {
        height: 480,
        fps: null,
        container: "mp4",
        size_bytes: 12.4 * MB,
        size_is_estimate: false,
      },
      "video"
    ),
    {
      label: "480p",
      chips: [{ text: ".mp4", kind: "ext" }],
      sizeText: "12.4 MB",
    }
  );

  assert.deepEqual(
    getOptionDisplayParts(
      {
        bitrate_kbps: 129,
        container: "m4a",
        size_bytes: 9.8 * MB,
        size_is_estimate: false,
      },
      "audio"
    ),
    {
      label: "129 kbps",
      chips: [{ text: ".m4a", kind: "ext" }],
      sizeText: "9.8 MB",
    }
  );

  assert.deepEqual(
    getOptionDisplayParts({ bitrate_kbps: 0, container: "unknown", size_bytes: null }, "audio"),
    {
      label: "Audio",
      chips: [],
      sizeText: "size unknown",
    }
  );
});

test("segmented selector and dropdown keyboard helpers handle navigation cleanly", () => {
  assert.equal(getNextModeForKey("video", "ArrowRight"), "audio");
  assert.equal(getNextModeForKey("audio", "ArrowLeft"), "video");
  assert.equal(getNextModeForKey("video", "ArrowDown"), "audio");
  assert.equal(getNextModeForKey("audio", "ArrowUp"), "video");
  assert.equal(getNextModeForKey("audio", "Home"), "video");
  assert.equal(getNextModeForKey("video", "End"), "audio");
  assert.equal(getNextModeForKey("video", "Enter"), null);

  assert.equal(getOptionIndexForKey(0, 0, "ArrowDown"), -1);
  assert.equal(getOptionIndexForKey(-1, 4, "ArrowDown"), 0);
  assert.equal(getOptionIndexForKey(-1, 4, "ArrowUp"), 3);
  assert.equal(getOptionIndexForKey(0, 4, "ArrowUp"), 0);
  assert.equal(getOptionIndexForKey(1, 4, "ArrowDown"), 2);
  assert.equal(getOptionIndexForKey(3, 4, "ArrowDown"), 3);
  assert.equal(getOptionIndexForKey(2, 4, "Home"), 0);
  assert.equal(getOptionIndexForKey(1, 4, "End"), 3);
  assert.equal(getOptionIndexForKey(1, 4, "Escape"), null);
});

test("mode switching selects matching options and default index", () => {
  const sampleInfo = {
    video_options: [
      { format_id: "299", label: "1080p60 MP4", is_default: false },
      { format_id: "401", label: "2160p60 MP4", is_default: true },
    ],
    audio_options: [
      { format_id: "140", label: "128 kbps M4A", is_default: true },
      { format_id: "251", label: "160 kbps WebM", is_default: false },
    ],
  };

  assert.equal(getDefaultOptionIndex(getOptionsForMode(sampleInfo, "video")), 1);
  assert.equal(getDefaultOptionIndex(getOptionsForMode(sampleInfo, "audio")), 0);
});

test("buildDownloadJob produces expected payload shape", () => {
  const job = buildDownloadJob(
    "https://example.com/v",
    "video",
    {
      format_id: "401",
      audio_format_id: "140",
      label: "2160p60 MP4",
      size_bytes: 732311706,
      size_is_estimate: true,
    },
    { title: "Clip", thumbnail_url: "https://example.com/t.jpg" }
  );
  assert.deepEqual(job, {
    url: "https://example.com/v",
    mode: "video",
    format_id: "401",
    audio_format_id: "140",
    label: "2160p60 MP4",
    size_bytes: 732311706,
    size_is_estimate: true,
    title: "Clip",
    thumbnail_url: "https://example.com/t.jpg",
  });
});

test("formatDuration formats minutes, hours, and handles missing values", () => {
  assert.equal(formatDuration(65), "1:05");
  assert.equal(formatDuration(634), "10:34");
  assert.equal(formatDuration(3661), "1:01:01");
  assert.equal(formatDuration(null), "");
});
