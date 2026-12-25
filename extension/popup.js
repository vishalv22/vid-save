import { fetchVideoInfo, sendDownloadJob } from "./data-provider.js";
import {
  buildDownloadJob,
  buildDownloadLabel,
  formatDuration,
  getDefaultOptionIndex,
  getOptionsForMode,
  isSupportedPageUrl,
} from "./popup-logic.js";

const SENT_RESET_DELAY_MS = 1200;
const ERROR_RESET_DELAY_MS = 2500;

const els = {
  stateLoading: document.getElementById("state-loading"),
  stateUnsupported: document.getElementById("state-unsupported"),
  stateError: document.getElementById("state-error"),
  stateReady: document.getElementById("state-ready"),
  errorText: document.getElementById("error-text"),
  retryBtn: document.getElementById("retry-btn"),
  thumbnail: document.getElementById("thumbnail"),
  thumbnailPlaceholder: document.getElementById("thumbnail-placeholder"),
  durationBadge: document.getElementById("duration-badge"),
  videoTitle: document.getElementById("video-title"),
  videoUploader: document.getElementById("video-uploader"),
  formatSelect: document.getElementById("format-select"),
  qualitySelect: document.getElementById("quality-select"),
  downloadBtn: document.getElementById("download-btn"),
  sendFeedback: document.getElementById("send-feedback"),
};

let currentUrl = "";
let currentInfo = null;
let isSending = false;

function showState(name) {
  els.stateLoading.hidden = name !== "loading";
  els.stateUnsupported.hidden = name !== "unsupported";
  els.stateError.hidden = name !== "error";
  els.stateReady.hidden = name !== "ready";
}

function showThumbnailPlaceholder() {
  els.thumbnail.hidden = true;
  els.thumbnail.removeAttribute("src");
  els.thumbnailPlaceholder.hidden = false;
}

function setThumbnail(url) {
  if (!url) {
    showThumbnailPlaceholder();
    return;
  }
  els.thumbnailPlaceholder.hidden = true;
  els.thumbnail.hidden = false;
  els.thumbnail.src = url;
}

els.thumbnail.addEventListener("error", () => {
  showThumbnailPlaceholder();
});

function getSelectedOption() {
  const mode = els.formatSelect.value;
  const options = getOptionsForMode(currentInfo, mode);
  if (options.length === 0) return null;
  const idx = Math.max(0, els.qualitySelect.selectedIndex);
  return options[idx] ?? options[0];
}

function updateDownloadButtonLabel() {
  const selected = getSelectedOption();
  els.downloadBtn.textContent = buildDownloadLabel(selected);
  els.downloadBtn.disabled = isSending || !selected;
}

function populateQualityDropdown() {
  const mode = els.formatSelect.value;
  const options = getOptionsForMode(currentInfo, mode);
  els.qualitySelect.innerHTML = "";

  if (options.length === 0) {
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.textContent = "No options available";
    els.qualitySelect.appendChild(emptyOpt);
    els.qualitySelect.disabled = true;
    updateDownloadButtonLabel();
    return;
  }

  options.forEach((opt) => {
    const el = document.createElement("option");
    el.value = opt.format_id;
    el.textContent = opt.label;
    els.qualitySelect.appendChild(el);
  });

  els.qualitySelect.selectedIndex = getDefaultOptionIndex(options);
  els.qualitySelect.disabled = isSending;
  updateDownloadButtonLabel();
}

function renderReady(info) {
  currentInfo = info;

  setThumbnail(info.thumbnail_url);

  const duration = formatDuration(info.duration_seconds);
  if (duration) {
    els.durationBadge.textContent = duration;
    els.durationBadge.hidden = false;
  } else {
    els.durationBadge.textContent = "";
    els.durationBadge.hidden = true;
  }

  els.videoTitle.textContent = info.title || "Untitled video";

  if (info.uploader) {
    els.videoUploader.textContent = info.uploader;
    els.videoUploader.hidden = false;
  } else {
    els.videoUploader.textContent = "";
    els.videoUploader.hidden = true;
  }

  // Video is always selected by default when metadata loads.
  els.formatSelect.value = "video";
  populateQualityDropdown();
  els.sendFeedback.hidden = true;
  els.sendFeedback.textContent = "";
  showState("ready");
}

function setControlsLocked(locked) {
  isSending = locked;
  els.formatSelect.disabled = locked;
  els.qualitySelect.disabled =
    locked || getOptionsForMode(currentInfo, els.formatSelect.value).length === 0;
  els.downloadBtn.disabled = locked || !getSelectedOption();
}

async function loadMetadata(url) {
  currentUrl = url;
  showState("loading");

  try {
    const info = await fetchVideoInfo(url);
    renderReady(info);
  } catch (err) {
    els.errorText.textContent =
      err instanceof Error ? err.message : "Could not fetch video info.";
    showState("error");
  }
}

async function getActiveTabUrl() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.url ?? "";
}

async function init() {
  try {
    const url = await getActiveTabUrl();
    if (!isSupportedPageUrl(url)) {
      showState("unsupported");
      return;
    }
    await loadMetadata(url);
  } catch (err) {
    els.errorText.textContent =
      err instanceof Error ? err.message : "Unable to read the active tab URL.";
    showState("error");
  }
}

els.formatSelect.addEventListener("change", () => {
  populateQualityDropdown();
});

els.qualitySelect.addEventListener("change", () => {
  updateDownloadButtonLabel();
});

els.retryBtn.addEventListener("click", () => {
  if (currentUrl && isSupportedPageUrl(currentUrl)) {
    loadMetadata(currentUrl);
  } else {
    init();
  }
});

els.downloadBtn.addEventListener("click", async () => {
  const selected = getSelectedOption();
  if (!selected || isSending) return;

  const mode = els.formatSelect.value;
  const job = buildDownloadJob(currentUrl, mode, selected, {
    title: currentInfo?.title,
    thumbnail_url: currentInfo?.thumbnail_url,
  });

  setControlsLocked(true);
  els.downloadBtn.classList.remove("is-sent");
  els.downloadBtn.textContent = "Sending…";
  els.sendFeedback.classList.remove("is-success");
  els.sendFeedback.hidden = true;
  els.sendFeedback.textContent = "";

  let delayMs = ERROR_RESET_DELAY_MS;
  try {
    await sendDownloadJob(job);
    els.downloadBtn.classList.add("is-sent");
    els.downloadBtn.textContent = "Sent to vid-save";
    els.sendFeedback.classList.add("is-success");
    els.sendFeedback.textContent = "Download started in vid-save.";
    els.sendFeedback.hidden = false;
    delayMs = SENT_RESET_DELAY_MS;
  } catch (err) {
    els.sendFeedback.textContent =
      err instanceof Error ? err.message : "Failed to send download job.";
    els.sendFeedback.hidden = false;
  }

  await new Promise((resolve) => setTimeout(resolve, delayMs));

  // Return popup to normal ready state with the same selections kept.
  els.downloadBtn.classList.remove("is-sent");
  els.sendFeedback.classList.remove("is-success");
  els.sendFeedback.hidden = true;
  els.sendFeedback.textContent = "";
  setControlsLocked(false);
  updateDownloadButtonLabel();
});

init();
