import {
  IS_MOCK_PROVIDER,
  fetchVideoInfo,
  sendDownloadJob,
} from "./data-provider.js";
import {
  buildDownloadJob,
  buildDownloadLabel,
  formatDuration,
  getDefaultOptionIndex,
  getOptionsForMode,
  isSupportedPageUrl,
} from "./popup-logic.js";

const SENT_RESET_DELAY_MS = 1200;

const els = {
  mockBadge: document.getElementById("mock-badge"),
  stateLoading: document.getElementById("state-loading"),
  stateUnsupported: document.getElementById("state-unsupported"),
  stateError: document.getElementById("state-error"),
  stateReady: document.getElementById("state-ready"),
  errorText: document.getElementById("error-text"),
  retryBtn: document.getElementById("retry-btn"),
  thumbnail: document.getElementById("thumbnail"),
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

  if (info.thumbnail_url) {
    els.thumbnail.src = info.thumbnail_url;
    els.thumbnail.hidden = false;
  } else {
    els.thumbnail.removeAttribute("src");
    els.thumbnail.hidden = true;
  }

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
  els.downloadBtn.classList.remove("is-sent");
  showState("ready");
}

function setControlsLocked(locked) {
  isSending = locked;
  els.formatSelect.disabled = locked;
  els.qualitySelect.disabled = locked || getOptionsForMode(currentInfo, els.formatSelect.value).length === 0;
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
  els.mockBadge.hidden = !IS_MOCK_PROVIDER;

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
  const job = buildDownloadJob(currentUrl, mode, selected);

  setControlsLocked(true);
  els.downloadBtn.classList.remove("is-sent");
  els.downloadBtn.textContent = "Sending…";
  els.sendFeedback.hidden = true;

  try {
    await sendDownloadJob(job);
    els.downloadBtn.classList.add("is-sent");
    els.downloadBtn.textContent = "Sent to vid-save";
    els.sendFeedback.textContent = "Added to vid-save.";
    els.sendFeedback.hidden = false;

    await new Promise((resolve) => setTimeout(resolve, SENT_RESET_DELAY_MS));

    // Return popup to normal ready state with the same selections kept.
    els.downloadBtn.classList.remove("is-sent");
    els.sendFeedback.hidden = true;
    setControlsLocked(false);
    updateDownloadButtonLabel();
  } catch (err) {
    setControlsLocked(false);
    els.errorText.textContent =
      err instanceof Error ? err.message : "Failed to send download job.";
    showState("error");
  }
});

init();
