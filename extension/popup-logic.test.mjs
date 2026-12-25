import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDownloadJob,
  buildDownloadLabel,
  formatBytes,
  formatDuration,
  formatSize,
  getDefaultOptionIndex,
  getOptionsForMode,
  isSupportedPageUrl,
} from "./popup-logic.js";

test("isSupportedPageUrl accepts http and https web pages", () => {
  assert.equal(isSupportedPageUrl("https://www.youtube.com/watch?v=aqz-KE-bpKQ"), true);
  assert.equal(isSupportedPageUrl("https://www.instagram.com/reel/abc123/"), true);
  assert.equal(isSupportedPageUrl("http://example.com/video"), true);
});

test("isSupportedPageUrl rejects browser internal and extension pages", () => {
  assert.equal(isSupportedPageUrl("chrome://extensions"), false);
  assert.equal(isSupportedPageUrl("edge://settings"), false);
  assert.equal(isSupportedPageUrl("about:blank"), false);
  assert.equal(isSupportedPageUrl("chrome-extension://abcdefghijklmnop/popup.html"), false);
  assert.equal(isSupportedPageUrl("edge-extension://abcdefghijklmnop/popup.html"), false);
  assert.equal(isSupportedPageUrl("file:///C:/Videos/clip.mp4"), false);
  assert.equal(isSupportedPageUrl("https://chromewebstore.google.com/detail/foo/bar"), false);
  assert.equal(isSupportedPageUrl("https://chrome.google.com/webstore/category/extensions"), false);
  assert.equal(isSupportedPageUrl("https://microsoftedge.microsoft.com/addons/detail/foo"), false);
  assert.equal(isSupportedPageUrl(""), false);
  assert.equal(isSupportedPageUrl(null), false);
  assert.equal(isSupportedPageUrl("not a url"), false);
});

test("formatBytes handles B, KB, MB, GB", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1500), "1.5 KB");
  assert.equal(formatBytes(125000), "125 KB");
  assert.equal(formatBytes(15000000), "15.0 MB");
  assert.equal(formatBytes(732311706), "732 MB");
  assert.equal(formatBytes(2450000000), "2.5 GB");
});

test("formatSize handles exact, estimate, and null values", () => {
  assert.equal(formatSize(732311706, true), "~732 MB");
  assert.equal(formatSize(15000000, false), "15.0 MB");
  assert.equal(formatSize(1500, true), "~1.5 KB");
  assert.equal(formatSize(2450000000, false), "2.5 GB");
  assert.equal(formatSize(null, false), "size unknown");
  assert.equal(formatSize(null, true), "size unknown");
  assert.equal(formatSize(undefined, false), "size unknown");
  assert.equal(formatSize(NaN, false), "size unknown");
});

test("buildDownloadLabel formats exact, estimate, and unknown sizes", () => {
  assert.equal(
    buildDownloadLabel({ size_bytes: 732311706, size_is_estimate: true }),
    "Download • ~732 MB"
  );
  assert.equal(
    buildDownloadLabel({ size_bytes: 64200000, size_is_estimate: false }),
    "Download • 64.2 MB"
  );
  assert.equal(
    buildDownloadLabel({ size_bytes: null, size_is_estimate: false }),
    "Download • size unknown"
  );
  assert.equal(buildDownloadLabel(null), "Download • size unknown");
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

  const videos = getOptionsForMode(sampleInfo, "video");
  assert.equal(videos.length, 2);
  assert.equal(getDefaultOptionIndex(videos), 1);

  const audios = getOptionsForMode(sampleInfo, "audio");
  assert.equal(audios.length, 2);
  assert.equal(getDefaultOptionIndex(audios), 0);

  assert.equal(getDefaultOptionIndex([]), -1);
  assert.equal(getDefaultOptionIndex([{ format_id: "1" }]), 0);
});

test("buildDownloadJob produces expected payload shape", () => {
  const videoJob = buildDownloadJob("https://example.com/v", "video", {
    format_id: "401",
    audio_format_id: "140",
    label: "2160p60 MP4",
    size_bytes: 732311706,
    size_is_estimate: true,
  });
  assert.deepEqual(videoJob, {
    url: "https://example.com/v",
    mode: "video",
    format_id: "401",
    audio_format_id: "140",
    label: "2160p60 MP4",
    size_bytes: 732311706,
    size_is_estimate: true,
  });

  const audioJob = buildDownloadJob("https://example.com/v", "audio", {
    format_id: "140",
    audio_format_id: "ignored",
    label: "128 kbps M4A",
    size_bytes: 10100000,
    size_is_estimate: false,
  });
  assert.equal(audioJob.audio_format_id, null);
  assert.equal(audioJob.mode, "audio");
});

test("formatDuration formats minutes, hours, and handles missing values", () => {
  assert.equal(formatDuration(65), "1:05");
  assert.equal(formatDuration(634), "10:34");
  assert.equal(formatDuration(3661), "1:01:01");
  assert.equal(formatDuration(null), "");
  assert.equal(formatDuration(-5), "");
});
