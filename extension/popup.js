import {
  fetchVideoInfo,
  openDesktopApp,
  sendDownloadJob,
} from "./data-provider.js";
import {
  buildDownloadJob,
  buildDownloadLabel,
  classifyPageUrl,
  formatDuration,
  getDefaultOptionIndex,
  getNextModeForKey,
  getOptionDisplayParts,
  getOptionIndexForKey,
  getOptionsForMode,
  mapFetchError,
} from "./popup-logic.js";

const SENT_RESET_DELAY_MS = 1200;
const ERROR_RESET_DELAY_MS = 2500;

const els = {
  openAppBtn: document.getElementById("open-app-btn"),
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
  modeVideoBtn: document.getElementById("mode-video-btn"),
  modeAudioBtn: document.getElementById("mode-audio-btn"),
  qualityDropdown: document.getElementById("quality-dropdown"),
  qualityTrigger: document.getElementById("quality-trigger"),
  qualityTriggerContent: document.getElementById("quality-trigger-content"),
  qualityListbox: document.getElementById("quality-listbox"),
  downloadBtn: document.getElementById("download-btn"),
  sendFeedback: document.getElementById("send-feedback"),
};

let currentUrl = "";
let currentInfo = null;
let currentMode = "video";
let selectedIndex = -1;
let activeIndex = -1;
let isDropdownOpen = false;
let isSending = false;

function showState(name) {
  if (name !== "ready") {
    closeDropdown(false);
  }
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

function getCurrentOptions() {
  return getOptionsForMode(currentInfo, currentMode);
}

function getSelectedOption() {
  const options = getCurrentOptions();
  if (options.length === 0) return null;
  if (selectedIndex < 0 || selectedIndex >= options.length) return options[0];
  return options[selectedIndex];
}

function createCheckIcon() {
  const wrap = document.createElement("span");
  wrap.className = "option-check";
  wrap.setAttribute("aria-hidden", "true");

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const polyline = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  polyline.setAttribute("points", "20 6 9 17 4 12");
  svg.appendChild(polyline);
  wrap.appendChild(svg);
  return wrap;
}

function populateOptionRowInner(container, option, mode) {
  container.textContent = "";
  const parts = getOptionDisplayParts(option, mode);

  const main = document.createElement("span");
  main.className = "option-main";

  const labelEl = document.createElement("span");
  labelEl.className = "option-label";
  labelEl.textContent = parts.label;
  main.appendChild(labelEl);

  if (parts.chips.length > 0) {
    const chipsWrap = document.createElement("span");
    chipsWrap.className = "option-chips";
    parts.chips.forEach((chip) => {
      const chipEl = document.createElement("span");
      chipEl.className = `chip chip-${chip.kind}`;
      chipEl.textContent = chip.text;
      chipsWrap.appendChild(chipEl);
    });
    main.appendChild(chipsWrap);
  }

  const sizeEl = document.createElement("span");
  sizeEl.className = "option-size";
  sizeEl.textContent = parts.sizeText;

  container.appendChild(main);
  container.appendChild(sizeEl);
}

function renderTrigger() {
  const selected = getSelectedOption();
  if (!selected) {
    els.qualityTriggerContent.textContent = "";
    const empty = document.createElement("span");
    empty.className = "option-label";
    empty.textContent = "No options available";
    els.qualityTriggerContent.appendChild(empty);
    els.qualityTrigger.disabled = true;
    return;
  }

  populateOptionRowInner(els.qualityTriggerContent, selected, currentMode);
  els.qualityTrigger.disabled = isSending;
}

function updateActiveDescendant() {
  const items = els.qualityListbox.querySelectorAll('[role="option"]');
  items.forEach((item, idx) => {
    item.classList.toggle("is-active", idx === activeIndex);
  });

  if (activeIndex >= 0 && activeIndex < items.length) {
    const activeEl = items[activeIndex];
    els.qualityListbox.setAttribute("aria-activedescendant", activeEl.id);
    activeEl.scrollIntoView({ block: "nearest" });
  } else {
    els.qualityListbox.removeAttribute("aria-activedescendant");
  }
}

function renderListbox() {
  const options = getCurrentOptions();
  els.qualityListbox.textContent = "";

  options.forEach((opt, idx) => {
    const item = document.createElement("div");
    item.id = `quality-opt-${idx}`;
    item.className = "quality-option";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(idx === selectedIndex));
    item.dataset.index = String(idx);

    const inner = document.createElement("span");
    inner.className = "option-row-inner";
    populateOptionRowInner(inner, opt, currentMode);

    item.appendChild(inner);
    item.appendChild(createCheckIcon());

    item.addEventListener("pointermove", () => {
      if (activeIndex !== idx) {
        activeIndex = idx;
        updateActiveDescendant();
      }
    });

    item.addEventListener("click", () => {
      selectOption(idx, true);
    });

    els.qualityListbox.appendChild(item);
  });

  updateActiveDescendant();
}

function updateDownloadButtonLabel() {
  const selected = getSelectedOption();
  els.downloadBtn.textContent = buildDownloadLabel(selected);
  els.downloadBtn.disabled = isSending || !selected;
}

function openDropdown() {
  const options = getCurrentOptions();
  if (isSending || options.length === 0 || isDropdownOpen) return;

  isDropdownOpen = true;
  activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
  renderListbox();
  els.qualityListbox.hidden = false;
  els.qualityTrigger.setAttribute("aria-expanded", "true");
  els.qualityListbox.focus();
  updateActiveDescendant();
}

function closeDropdown(returnFocus) {
  if (!isDropdownOpen && els.qualityListbox.hidden) return;
  isDropdownOpen = false;
  els.qualityListbox.hidden = true;
  els.qualityTrigger.setAttribute("aria-expanded", "false");
  els.qualityListbox.removeAttribute("aria-activedescendant");
  if (returnFocus && !els.qualityTrigger.disabled) {
    els.qualityTrigger.focus();
  }
}

function selectOption(idx, returnFocus) {
  const options = getCurrentOptions();
  if (idx >= 0 && idx < options.length) {
    selectedIndex = idx;
    renderTrigger();
    updateDownloadButtonLabel();
  }
  closeDropdown(returnFocus);
}

function syncModeButtons() {
  const isVideo = currentMode === "video";
  els.modeVideoBtn.setAttribute("aria-checked", String(isVideo));
  els.modeVideoBtn.tabIndex = isVideo ? 0 : -1;
  els.modeAudioBtn.setAttribute("aria-checked", String(!isVideo));
  els.modeAudioBtn.tabIndex = isVideo ? -1 : 0;
  els.modeVideoBtn.disabled = isSending;
  els.modeAudioBtn.disabled = isSending;
}

function setMode(mode, focusButton = false) {
  const normalized = mode === "audio" ? "audio" : "video";
  currentMode = normalized;
  closeDropdown(false);
  syncModeButtons();

  const options = getCurrentOptions();
  selectedIndex = getDefaultOptionIndex(options);
  activeIndex = selectedIndex;
  renderTrigger();
  updateDownloadButtonLabel();

  if (focusButton) {
    (normalized === "video" ? els.modeVideoBtn : els.modeAudioBtn).focus();
  }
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

  setMode("video", false);
  els.sendFeedback.hidden = true;
  els.sendFeedback.textContent = "";
  showState("ready");
}

function setControlsLocked(locked) {
  isSending = locked;
  if (locked) {
    closeDropdown(false);
  }
  syncModeButtons();
  els.qualityTrigger.disabled = locked || getCurrentOptions().length === 0;
  els.downloadBtn.disabled = locked || !getSelectedOption();
}

async function loadMetadata(url) {
  currentUrl = url;
  showState("loading");

  try {
    const info = await fetchVideoInfo(url);
    renderReady(info);
  } catch (err) {
    // Log raw native-host / yt-dlp error to console only; show friendly text in popup.
    console.error("[vid-save] fetchVideoInfo failed:", err);
    const mapped = mapFetchError(err);
    if (mapped.isNoVideo) {
      showState("unsupported");
      return;
    }
    els.errorText.textContent = mapped.message;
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
    if (classifyPageUrl(url) === "unsupported") {
      showState("unsupported");
      return;
    }
    await loadMetadata(url);
  } catch (err) {
    console.error("[vid-save] init failed:", err);
    els.errorText.textContent = mapFetchError(err).message;
    showState("error");
  }
}

els.openAppBtn.addEventListener("click", async () => {
  try {
    await openDesktopApp();
    window.close();
  } catch (err) {
    console.error("[vid-save] openDesktopApp failed:", err);
    els.errorText.textContent = mapFetchError(err).message;
    showState("error");
  }
});

for (const btn of [els.modeVideoBtn, els.modeAudioBtn]) {
  btn.addEventListener("click", () => {
    if (isSending) return;
    const mode = btn.dataset.mode;
    if (mode !== currentMode) {
      setMode(mode, false);
    }
  });

  btn.addEventListener("keydown", (e) => {
    if (isSending) return;
    const nextMode = getNextModeForKey(currentMode, e.key);
    if (nextMode) {
      e.preventDefault();
      setMode(nextMode, true);
    }
  });
}

els.qualityTrigger.addEventListener("click", () => {
  if (isDropdownOpen) {
    closeDropdown(true);
  } else {
    openDropdown();
  }
});

els.qualityTrigger.addEventListener("keydown", (e) => {
  if (isSending) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    openDropdown();
  }
});

els.qualityListbox.addEventListener("keydown", (e) => {
  const options = getCurrentOptions();
  if (e.key === "Escape") {
    e.preventDefault();
    closeDropdown(true);
    return;
  }
  if (e.key === "Tab") {
    closeDropdown(false);
    return;
  }
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    selectOption(activeIndex, true);
    return;
  }
  const nextIdx = getOptionIndexForKey(activeIndex, options.length, e.key);
  if (nextIdx !== null) {
    e.preventDefault();
    activeIndex = nextIdx;
    updateActiveDescendant();
  }
});

document.addEventListener("pointerdown", (e) => {
  if (isDropdownOpen && !els.qualityDropdown.contains(e.target)) {
    closeDropdown(false);
  }
});

els.retryBtn.addEventListener("click", () => {
  if (currentUrl && classifyPageUrl(currentUrl) !== "unsupported") {
    loadMetadata(currentUrl);
  } else {
    init();
  }
});

els.downloadBtn.addEventListener("click", async () => {
  const selected = getSelectedOption();
  if (!selected || isSending) return;

  const job = buildDownloadJob(currentUrl, currentMode, selected, {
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
    console.error("[vid-save] sendDownloadJob failed:", err);
    els.sendFeedback.textContent = mapFetchError(err).message;
    els.sendFeedback.hidden = false;
  }

  await new Promise((resolve) => setTimeout(resolve, delayMs));

  els.downloadBtn.classList.remove("is-sent");
  els.sendFeedback.classList.remove("is-success");
  els.sendFeedback.hidden = true;
  els.sendFeedback.textContent = "";
  setControlsLocked(false);
  updateDownloadButtonLabel();
});

init();
