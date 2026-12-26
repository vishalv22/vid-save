import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PAGE,
  buildDownloadButtonLabel,
  buildHomeDownloadPayload,
  formatBytesBinary,
  formatDuration,
  getDefaultOptionIndex,
  getNextModeForKey,
  getOptionDisplayParts,
  getOptionIndexForKey,
  initialFetchState,
  mapHomeFetchError,
  normalizePage,
  pageTitle,
  processClipboardPaste,
  transitionFetchState,
  transitionRoute,
  validateHomeUrl,
} from "./home-logic.js";

test("page routing validates pages and keeps view-folder as an action", () => {
  assert.equal(DEFAULT_PAGE, "home");
  assert.equal(normalizePage("downloads"), "downloads");
  assert.equal(normalizePage("unknown"), "home");

  assert.equal(transitionRoute("home", "downloads"), "downloads");
  assert.equal(transitionRoute("downloads", "settings"), "settings");
  assert.equal(transitionRoute("settings", "about"), "about");
  assert.equal(transitionRoute("about", "view-folder"), "about");
  assert.equal(transitionRoute("home", "bogus"), "home");

  assert.equal(pageTitle("home"), "Home");
  assert.equal(pageTitle("downloads"), "Downloads");
  assert.equal(pageTitle("settings"), "Settings");
  assert.equal(pageTitle("about"), "About");
});

test("validateHomeUrl accepts http/https and rejects empty or unsafe inputs", () => {
  assert.deepEqual(validateHomeUrl("  https://youtu.be/aqz-KE-bpKQ  "), {
    ok: true,
    url: "https://youtu.be/aqz-KE-bpKQ",
    error: null,
  });

  assert.equal(validateHomeUrl("").ok, false);
  assert.equal(validateHomeUrl("   ").ok, false);
  assert.equal(validateHomeUrl("file:///C:/Windows/win.ini").ok, false);
  assert.equal(validateHomeUrl("javascript:alert(1)").ok, false);
  assert.equal(validateHomeUrl("--exec calc").ok, false);
  assert.equal(validateHomeUrl("not a url").ok, false);
});

test("processClipboardPaste handles valid text and empty clipboard", () => {
  assert.deepEqual(processClipboardPaste("  https://youtube.com/watch?v=abc\r\n"), {
    ok: true,
    value: "https://youtube.com/watch?v=abc",
    error: null,
  });
  assert.deepEqual(processClipboardPaste("   "), {
    ok: false,
    value: null,
    error: "Clipboard is empty.",
  });
  assert.equal(processClipboardPaste(null).ok, false);
});

test("fetch state transitions cleanly with friendly errors", () => {
  let state = initialFetchState();
  assert.equal(state.status, "idle");

  state = transitionFetchState(state, {
    type: "FETCH_START",
    url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  });
  assert.equal(state.status, "fetching");
  assert.equal(state.info, null);

  state = transitionFetchState(state, {
    type: "FETCH_ERROR",
    error: "ERROR: [youtube] xyz: Video unavailable",
  });
  assert.equal(state.status, "error");
  assert.equal(state.error, "This video is unavailable or was removed.");

  state = transitionFetchState(state, {
    type: "FETCH_START",
    url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  });
  const sampleInfo = { id: "1", title: "BBB", video_options: [], audio_options: [] };
  state = transitionFetchState(state, { type: "FETCH_SUCCESS", info: sampleInfo });
  assert.equal(state.status, "ready");
  assert.deepEqual(state.info, sampleInfo);

  state = transitionFetchState(state, { type: "CLEAR" });
  assert.deepEqual(state, initialFetchState());
});

test("mapHomeFetchError hides raw yt-dlp text", () => {
  assert.equal(
    mapHomeFetchError("Private video. Sign in if you've been granted access"),
    "This video needs a login. vid-save cannot download it yet."
  );
  assert.equal(
    mapHomeFetchError("Sign in to confirm your age. This video is age-restricted."),
    "This video is age-restricted and cannot be downloaded yet."
  );
  assert.equal(
    mapHomeFetchError("Unsupported URL: https://example.com/"),
    "No video found on this page."
  );
  assert.equal(
    mapHomeFetchError("HTTP Error 404: Not Found"),
    "No video found on this page."
  );
  assert.equal(
    mapHomeFetchError("yt-dlp timed out after 60 seconds while fetching video info."),
    "Could not reach the site. Check your connection and try again."
  );
  assert.equal(
    mapHomeFetchError("yt-dlp executable not found"),
    "vid-save download engine is missing. Re-run the installer or fetch script."
  );
  assert.equal(
    mapHomeFetchError("Traceback weird internal error xyz"),
    "Something went wrong while fetching this video. Try again."
  );
  assert.equal(
    mapHomeFetchError(
      "YouTube still blocked this. Make sure you are signed in to YouTube in your browser, then try again."
    ),
    "YouTube still blocked this. Make sure you are signed in to YouTube in your browser, then try again."
  );
  assert.equal(
    mapHomeFetchError(
      "No browser login cookies are available for this site yet. Open the video in your browser and click the vid-save extension once, then try again."
    ),
    "No browser login cookies are available for this site yet. Open the video in your browser and click the vid-save extension once, then try again."
  );
});

test("buildHomeDownloadPayload validates fields and never includes paths", () => {
  const valid = buildHomeDownloadPayload(
    "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    "video",
    {
      format_id: "401",
      audio_format_id: "140",
      label: "2160p60 MP4",
      size_bytes: 732311706,
    },
    { title: "Big Buck Bunny", thumbnail_url: "https://example.com/t.jpg" }
  );
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.payload, {
    url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    mode: "video",
    format_id: "401",
    audio_format_id: "140",
    label: "2160p60 MP4",
    size_bytes: 732311706,
    title: "Big Buck Bunny",
    thumbnail_url: "https://example.com/t.jpg",
  });
  assert.equal("output_path" in valid.payload, false);

  assert.equal(
    buildHomeDownloadPayload("file:///C:/a.mp4", "video", { format_id: "18" }).ok,
    false
  );
  assert.equal(
    buildHomeDownloadPayload("https://example.com/v", "video", { format_id: "22;calc" }).ok,
    false
  );
  assert.equal(
    buildHomeDownloadPayload("https://example.com/v", "video", { format_id: "-f" }).ok,
    false
  );
  assert.equal(
    buildHomeDownloadPayload("https://example.com/v", "video", {
      format_id: "137",
      audio_format_id: "140 && whoami",
    }).ok,
    false
  );
  assert.equal(
    buildHomeDownloadPayload("https://example.com/v", "playlist", { format_id: "18" }).ok,
    false
  );
});

test("quality formatting and keyboard helpers match popup behavior", () => {
  const MB = 1024 * 1024;
  assert.equal(formatBytesBinary(960.2 * MB), "960.2 MB");
  assert.equal(formatBytesBinary(1024 * MB + 1024), "1.0 GB");
  assert.equal(formatDuration(634), "10:34");
  assert.equal(
    buildDownloadButtonLabel({ size_bytes: 64.2 * MB, size_is_estimate: false }),
    "Download • 64.2 MB"
  );
  assert.deepEqual(
    getOptionDisplayParts(
      { height: 2160, fps: 60, container: "mp4", size_bytes: 960.2 * MB, size_is_estimate: true },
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
  assert.equal(getDefaultOptionIndex([{ is_default: false }, { is_default: true }]), 1);
  assert.equal(getNextModeForKey("video", "ArrowRight"), "audio");
  assert.equal(getOptionIndexForKey(0, 3, "ArrowDown"), 1);
});
