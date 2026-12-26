import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  chooseDefaultDownloadsTab,
  filterJobsForTab,
  formatDateAdded,
  getEmptyStateForTab,
  getNextTabForKey,
  getTabCounts,
  type DownloadTab,
} from "./downloads-logic.js";
import {
  DEFAULT_PAGE,
  buildDownloadButtonLabel,
  buildHomeDownloadPayload,
  formatDuration,
  getDefaultOptionIndex,
  getNextModeForKey,
  getOptionDisplayParts,
  getOptionIndexForKey,
  getOptionsForMode,
  initialFetchState,
  processClipboardPaste,
  transitionFetchState,
  transitionRoute,
  validateHomeUrl,
  type AppPage,
  type AudioOption,
  type FetchState,
  type VideoInfo,
  type VideoOption,
} from "./home-logic.js";
import {
  hasActiveDownloadJobs,
  initialUpdateState,
  transitionUpdateState,
  type UpdateState,
} from "./updater-logic.js";

type JobStatus =
  | "queued"
  | "downloading"
  | "merging"
  | "paused"
  | "cancelled"
  | "completed"
  | "failed";

interface DownloadJob {
  id: string;
  url: string;
  title: string;
  thumbnail_url: string | null;
  mode: "video" | "audio";
  format_id: string;
  audio_format_id: string | null;
  label: string;
  size_bytes: number | null;
  status: JobStatus;
  progress_percent: number;
  downloaded_bytes: number;
  total_bytes: number | null;
  speed_bytes_per_sec: number | null;
  eta_seconds: number | null;
  output_path: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
  stalled?: boolean;
  duration_seconds?: number | null;
}

interface Settings {
  download_dir: string;
  notifications_enabled: boolean;
  minimize_to_tray: boolean;
  extension_guide_dismissed: boolean;
  auto_check_updates: boolean;
  use_browser_cookies: boolean;
}

interface YtDlpInfo {
  path: string;
  exists: boolean;
  version: string | null;
  error: string | null;
}

interface YtDlpUpdateResult {
  old_version: string;
  new_version: string;
  updated: boolean;
  message: string;
}

interface ExtensionSetupInfo {
  extension_id: string;
  extension_dir: string;
  show_first_launch: boolean;
}

interface ExtensionConnectionStatus {
  connected: boolean;
  last_seen_ms: number | null;
  age_seconds: number | null;
}

interface AppInfo {
  name: string;
  version: string;
  default_download_dir: string;
  third_party_summary: string;
}

type ConfirmKind = "remove" | "delete";

const POLL_INTERVAL_MS = 1000;

const pendingConfirm = new Map<string, ConfirmKind>();
const inFlightJobs = new Set<string>();
const cardErrors = new Map<string, string>();
let isClearingCompleted = false;
let currentPage: AppPage = DEFAULT_PAGE;
let savedFeedbackTimer: number | null = null;
let pasteNoteTimer: number | null = null;

function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1000;
  let idx = 0;
  while (value >= 1000 && idx < units.length - 1) {
    value /= 1000;
    idx += 1;
  }
  const num = value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return `${num} ${units[idx]}`;
}

function formatSpeed(bps: number | null): string {
  const safe = bps !== null && Number.isFinite(bps) && bps > 0 ? bps : 0;
  if (safe === 0) return "0 KB/s";
  return `${formatBytes(safe)}/s`;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `ETA ${h}:${pad(m)}:${pad(s)}` : `ETA ${m}:${pad(s)}`;
}

function buildMetaLine(job: DownloadJob): string {
  const parts: string[] = [job.label];

  if (job.total_bytes !== null) {
    if (job.status === "completed") {
      parts.push(formatBytes(job.total_bytes));
    } else {
      parts.push(`${formatBytes(job.downloaded_bytes)} / ${formatBytes(job.total_bytes)}`);
    }
  } else if (job.downloaded_bytes > 0) {
    parts.push(formatBytes(job.downloaded_bytes));
  } else {
    parts.push("size unknown");
  }

  const added = formatDateAdded(job.created_at);
  if (added) {
    parts.push(added);
  }

  return parts.join(" • ");
}

function buildProgressStatsLine(job: DownloadJob): string {
  const pct =
    job.status === "completed"
      ? 100
      : Math.max(0, Math.min(100, job.progress_percent || 0));
  const parts: string[] = [`${pct.toFixed(1)}%`];

  const speed =
    job.status === "downloading" && !job.stalled ? job.speed_bytes_per_sec : 0;
  parts.push(formatSpeed(speed));

  if (job.status === "downloading" && !job.stalled) {
    const eta = formatEta(job.eta_seconds);
    if (eta) parts.push(eta);
  }

  return parts.join(" • ");
}

function createEmptyTabIcon(tab: DownloadTab): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "30");
  svg.setAttribute("height", "30");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  if (tab === "finished") {
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "9");
    const check = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    check.setAttribute("points", "8.5 12.5 11 15 15.5 9.5");
    svg.appendChild(circle);
    svg.appendChild(check);
  } else if (tab === "failed") {
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "9");
    const line1 = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line1.setAttribute("x1", "12");
    line1.setAttribute("y1", "8");
    line1.setAttribute("x2", "12");
    line1.setAttribute("y2", "12.5");
    const line2 = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line2.setAttribute("x1", "12");
    line2.setAttribute("y1", "16");
    line2.setAttribute("x2", "12.01");
    line2.setAttribute("y2", "16");
    svg.appendChild(circle);
    svg.appendChild(line1);
    svg.appendChild(line2);
  } else {
    const path1 = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path1.setAttribute("d", "M12 3v12");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("points", "7 10 12 15 17 10");
    const path2 = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path2.setAttribute("d", "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2");
    svg.appendChild(path1);
    svg.appendChild(poly);
    svg.appendChild(path2);
  }

  return svg;
}

function makeButton(
  label: string,
  className: string,
  disabled: boolean,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.textContent = label;
  btn.disabled = disabled;
  btn.addEventListener("click", onClick);
  return btn;
}

function createCheckIcon(): HTMLSpanElement {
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

function populateOptionRowInner(
  container: HTMLElement,
  option: VideoOption | AudioOption,
  mode: "video" | "audio"
): void {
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
    for (const chip of parts.chips) {
      const chipEl = document.createElement("span");
      chipEl.className = `chip chip-${chip.kind}`;
      chipEl.textContent = chip.text;
      chipsWrap.appendChild(chipEl);
    }
    main.appendChild(chipsWrap);
  }

  const sizeEl = document.createElement("span");
  sizeEl.className = "option-size";
  sizeEl.textContent = parts.sizeText;

  container.appendChild(main);
  container.appendChild(sizeEl);
}

window.addEventListener("DOMContentLoaded", () => {
  // Navigation & shell
  const navHomeBtn = document.getElementById("nav-home-btn") as HTMLButtonElement;
  const navDownloadsBtn = document.getElementById("nav-downloads-btn") as HTMLButtonElement;
  const navFolderBtn = document.getElementById("nav-folder-btn") as HTMLButtonElement;
  const navSettingsBtn = document.getElementById("nav-settings-btn") as HTMLButtonElement;
  const navAboutBtn = document.getElementById("nav-about-btn") as HTMLButtonElement;
  const updateDot = document.getElementById("update-dot") as HTMLSpanElement;
  const errorBanner = document.getElementById("error-banner") as HTMLParagraphElement;

  const homeView = document.getElementById("home-view") as HTMLElement;
  const downloadsView = document.getElementById("downloads-view") as HTMLElement;
  const settingsView = document.getElementById("settings-view") as HTMLElement;
  const aboutView = document.getElementById("about-view") as HTMLElement;

  // First-launch guide
  const firstLaunchGuide = document.getElementById("first-launch-guide") as HTMLElement;
  const dismissGuideBtn = document.getElementById("dismiss-guide-btn") as HTMLButtonElement;
  const guideExtId = document.getElementById("guide-ext-id") as HTMLElement;
  const guideExtDir = document.getElementById("guide-ext-dir") as HTMLInputElement;
  const guideOpenExtBtn = document.getElementById("guide-open-ext-btn") as HTMLButtonElement;
  const guideCopyExtBtn = document.getElementById("guide-copy-ext-btn") as HTMLButtonElement;

  // Home page
  const homeUrlInput = document.getElementById("home-url-input") as HTMLInputElement;
  const homePasteBtn = document.getElementById("home-paste-btn") as HTMLButtonElement;
  const homeFetchBtn = document.getElementById("home-fetch-btn") as HTMLButtonElement;
  const homeFetchSpinner = document.getElementById("home-fetch-spinner") as HTMLSpanElement;
  const homeFetchLabel = document.getElementById("home-fetch-label") as HTMLSpanElement;
  const homePasteMsg = document.getElementById("home-paste-msg") as HTMLParagraphElement;
  const homeFetchError = document.getElementById("home-fetch-error") as HTMLParagraphElement;

  const homeResultCard = document.getElementById("home-result-card") as HTMLElement;
  const homeThumb = document.getElementById("home-thumb") as HTMLImageElement;
  const homeThumbPlaceholder = document.getElementById("home-thumb-placeholder") as HTMLDivElement;
  const homeDurationBadge = document.getElementById("home-duration-badge") as HTMLSpanElement;
  const homeVideoTitle = document.getElementById("home-video-title") as HTMLHeadingElement;
  const homeVideoSub = document.getElementById("home-video-sub") as HTMLParagraphElement;
  const homeModeVideoBtn = document.getElementById("home-mode-video-btn") as HTMLButtonElement;
  const homeModeAudioBtn = document.getElementById("home-mode-audio-btn") as HTMLButtonElement;
  const homeQualityDropdown = document.getElementById("home-quality-dropdown") as HTMLDivElement;
  const homeQualityTrigger = document.getElementById("home-quality-trigger") as HTMLButtonElement;
  const homeQualityTriggerContent = document.getElementById("home-quality-trigger-content") as HTMLSpanElement;
  const homeQualityListbox = document.getElementById("home-quality-listbox") as HTMLDivElement;
  const homeDownloadBtn = document.getElementById("home-download-btn") as HTMLButtonElement;
  const homeDownloadError = document.getElementById("home-download-error") as HTMLParagraphElement;
  const homeDownloadSuccess = document.getElementById("home-download-success") as HTMLDivElement;
  const homeJumpDownloadsBtn = document.getElementById("home-jump-downloads-btn") as HTMLButtonElement;
  const homeExtPromo = document.getElementById("home-ext-promo") as HTMLElement;
  const homeExtConnected = document.getElementById("home-ext-connected") as HTMLDivElement;
  const homeGetExtBtn = document.getElementById("home-get-ext-btn") as HTMLButtonElement;

  // Downloads page
  const clearCompletedBtn = document.getElementById("clear-completed-btn") as HTMLButtonElement;
  const tabDownloadingBtn = document.getElementById("tab-downloading") as HTMLButtonElement;
  const tabFinishedBtn = document.getElementById("tab-finished") as HTMLButtonElement;
  const tabFailedBtn = document.getElementById("tab-failed") as HTMLButtonElement;
  const tabCountDownloading = document.getElementById("tab-count-downloading") as HTMLSpanElement;
  const tabCountFinished = document.getElementById("tab-count-finished") as HTMLSpanElement;
  const tabCountFailed = document.getElementById("tab-count-failed") as HTMLSpanElement;
  const downloadsTabPanel = document.getElementById("downloads-tabpanel") as HTMLDivElement;
  const emptyState = document.getElementById("empty-state") as HTMLElement;
  const emptyIcon = document.getElementById("empty-icon") as HTMLDivElement;
  const emptyText = document.getElementById("empty-text") as HTMLParagraphElement;
  const jobsList = document.getElementById("jobs-list") as HTMLUListElement;

  // Settings page
  const downloadDirInput = document.getElementById("download-dir-input") as HTMLInputElement;
  const browseDirBtn = document.getElementById("browse-dir-btn") as HTMLButtonElement;
  const resetDirBtn = document.getElementById("reset-dir-btn") as HTMLButtonElement;
  const notificationsToggle = document.getElementById("notifications-toggle") as HTMLInputElement;
  const notificationStatus = document.getElementById("notification-status") as HTMLParagraphElement;
  const trayToggle = document.getElementById("tray-toggle") as HTMLInputElement;
  const cookiesToggle = document.getElementById("cookies-toggle") as HTMLInputElement;
  const settingsFeedback = document.getElementById("settings-feedback") as HTMLParagraphElement;
  const settingsError = document.getElementById("settings-error") as HTMLParagraphElement;
  const settingsExtSection = document.getElementById("settings-extension-section") as HTMLElement;
  const settingsExtId = document.getElementById("settings-ext-id") as HTMLElement;
  const settingsExtDir = document.getElementById("settings-ext-dir") as HTMLInputElement;
  const settingsOpenExtBtn = document.getElementById("settings-open-ext-btn") as HTMLButtonElement;
  const settingsCopyExtBtn = document.getElementById("settings-copy-ext-btn") as HTMLButtonElement;
  const ytdlpVersionText = document.getElementById("ytdlp-version-text") as HTMLParagraphElement;
  const updateYtdlpBtn = document.getElementById("update-ytdlp-btn") as HTMLButtonElement;
  const ytdlpStatusMsg = document.getElementById("ytdlp-status-msg") as HTMLParagraphElement;
  const ytdlpErrorMsg = document.getElementById("ytdlp-error-msg") as HTMLParagraphElement;

  // About page (single location for app info, credits, links, and update controls)
  const aboutAppName = document.getElementById("about-app-name") as HTMLHeadingElement;
  const aboutVersionText = document.getElementById("about-version-text") as HTMLParagraphElement;
  const aboutCreditsText = document.getElementById("about-credits-text") as HTMLParagraphElement;
  const aboutInstagramBtn = document.getElementById("about-instagram-btn") as HTMLButtonElement;
  const aboutGithubBtn = document.getElementById("about-github-btn") as HTMLButtonElement;
  const checkUpdatesBtn = document.getElementById("check-updates-btn") as HTMLButtonElement;
  const installUpdateBtn = document.getElementById("install-update-btn") as HTMLButtonElement;
  const restartUpdateBtn = document.getElementById("restart-update-btn") as HTMLButtonElement;
  const autoUpdateToggle = document.getElementById("auto-update-toggle") as HTMLInputElement;
  const updateProgressWrap = document.getElementById("update-progress-wrap") as HTMLDivElement;
  const updateProgressFill = document.getElementById("update-progress-fill") as HTMLDivElement;
  const updateStatusMsg = document.getElementById("update-status-msg") as HTMLParagraphElement;
  const updateNotes = document.getElementById("update-notes") as HTMLParagraphElement;
  const updateErrorMsg = document.getElementById("update-error-msg") as HTMLParagraphElement;
  const restartConfirmBox = document.getElementById("restart-confirm-box") as HTMLDivElement;
  const restartConfirmBtn = document.getElementById("restart-confirm-btn") as HTMLButtonElement;
  const restartCancelBtn = document.getElementById("restart-cancel-btn") as HTMLButtonElement;

  let latestJobs: DownloadJob[] = [];
  let activeDownloadsTab: DownloadTab = "downloading";
  let appInfo: AppInfo | null = null;
  let extInfo: ExtensionSetupInfo | null = null;
  let isUpdatingYtdlp = false;
  let updateState: UpdateState = initialUpdateState();
  let pendingUpdateHandle: Update | null = null;
  let currentSettings: Settings = {
    download_dir: "",
    notifications_enabled: true,
    minimize_to_tray: true,
    extension_guide_dismissed: false,
    auto_check_updates: true,
    use_browser_cookies: false,
  };

  // Home state
  let fetchState: FetchState = initialFetchState();
  let homeMode: "video" | "audio" = "video";
  let homeSelectedIdx = -1;
  let homeActiveIdx = -1;
  let isHomeDropdownOpen = false;
  let isStartingDownload = false;
  let extensionConnected = false;

  const navButtons: Array<{ page: AppPage; btn: HTMLButtonElement; view: HTMLElement }> = [
    { page: "home", btn: navHomeBtn, view: homeView },
    { page: "downloads", btn: navDownloadsBtn, view: downloadsView },
    { page: "settings", btn: navSettingsBtn, view: settingsView },
    { page: "about", btn: navAboutBtn, view: aboutView },
  ];

  function showPage(target: AppPage) {
    const next = transitionRoute(currentPage, target);
    currentPage = next;
    closeHomeDropdown(false);
    errorBanner.hidden = true;

    for (const item of navButtons) {
      const active = item.page === next;
      item.view.hidden = !active;
      item.btn.classList.toggle("is-active", active);
      if (active) {
        item.btn.setAttribute("aria-current", "page");
      } else {
        item.btn.removeAttribute("aria-current");
      }
    }

    if (next === "home") {
      void refreshExtensionStatus();
    } else if (next === "downloads") {
      setDownloadsTab(chooseDefaultDownloadsTab(latestJobs), false);
      clearCompletedBtn.hidden = !latestJobs.some((j) => j.status === "completed");
    } else if (next === "settings") {
      void refreshNotificationStatus();
      void refreshYtdlpInfo();
    }
  }

  const downloadTabButtons: Array<{ tab: DownloadTab; btn: HTMLButtonElement; countEl: HTMLSpanElement }> = [
    { tab: "downloading", btn: tabDownloadingBtn, countEl: tabCountDownloading },
    { tab: "finished", btn: tabFinishedBtn, countEl: tabCountFinished },
    { tab: "failed", btn: tabFailedBtn, countEl: tabCountFailed },
  ];

  function setDownloadsTab(tab: DownloadTab, focusBtn = false) {
    activeDownloadsTab = tab;
    for (const item of downloadTabButtons) {
      const selected = item.tab === tab;
      item.btn.setAttribute("aria-selected", String(selected));
      item.btn.tabIndex = selected ? 0 : -1;
      if (selected) {
        downloadsTabPanel.setAttribute("aria-labelledby", item.btn.id);
        if (focusBtn) {
          item.btn.focus();
        }
      }
    }
    renderJobs(latestJobs);
  }

  for (const item of downloadTabButtons) {
    item.btn.addEventListener("click", () => setDownloadsTab(item.tab, false));
    item.btn.addEventListener("keydown", (e) => {
      const nextTab = getNextTabForKey(activeDownloadsTab, e.key);
      if (nextTab) {
        e.preventDefault();
        setDownloadsTab(nextTab, true);
      }
    });
  }

  for (const item of navButtons) {
    item.btn.addEventListener("click", () => showPage(item.page));
  }

  navFolderBtn.addEventListener("click", () => {
    void openDownloadsFolder();
  });

  // Home page helpers
  function showPasteNote(msg: string) {
    homePasteMsg.textContent = msg;
    homePasteMsg.hidden = false;
    if (pasteNoteTimer !== null) {
      window.clearTimeout(pasteNoteTimer);
    }
    pasteNoteTimer = window.setTimeout(() => {
      homePasteMsg.hidden = true;
      pasteNoteTimer = null;
    }, 2600);
  }

  function showHomeThumbPlaceholder() {
    homeThumb.hidden = true;
    homeThumb.removeAttribute("src");
    homeThumbPlaceholder.hidden = false;
  }

  homeThumb.addEventListener("error", () => {
    showHomeThumbPlaceholder();
  });

  function getHomeOptions(): Array<VideoOption | AudioOption> {
    return getOptionsForMode(fetchState.info, homeMode);
  }

  function getHomeSelectedOption(): VideoOption | AudioOption | null {
    const opts = getHomeOptions();
    if (opts.length === 0) return null;
    if (homeSelectedIdx < 0 || homeSelectedIdx >= opts.length) return opts[0];
    return opts[homeSelectedIdx];
  }

  function syncHomeModeButtons() {
    const isVideo = homeMode === "video";
    homeModeVideoBtn.setAttribute("aria-checked", String(isVideo));
    homeModeVideoBtn.tabIndex = isVideo ? 0 : -1;
    homeModeAudioBtn.setAttribute("aria-checked", String(!isVideo));
    homeModeAudioBtn.tabIndex = isVideo ? -1 : 0;
    homeModeVideoBtn.disabled = isStartingDownload;
    homeModeAudioBtn.disabled = isStartingDownload;
  }

  function renderHomeTrigger() {
    const selected = getHomeSelectedOption();
    if (!selected) {
      homeQualityTriggerContent.textContent = "";
      const empty = document.createElement("span");
      empty.className = "option-label";
      empty.textContent = "No options available";
      homeQualityTriggerContent.appendChild(empty);
      homeQualityTrigger.disabled = true;
      return;
    }
    populateOptionRowInner(homeQualityTriggerContent, selected, homeMode);
    homeQualityTrigger.disabled = isStartingDownload;
  }

  function updateHomeDownloadButton() {
    const selected = getHomeSelectedOption();
    if (isStartingDownload) {
      homeDownloadBtn.textContent = "Starting download…";
      homeDownloadBtn.disabled = true;
      return;
    }
    homeDownloadBtn.textContent = buildDownloadButtonLabel(selected);
    homeDownloadBtn.disabled = !selected;
  }

  function updateHomeActiveDescendant() {
    const items = homeQualityListbox.querySelectorAll('[role="option"]');
    items.forEach((item, idx) => {
      item.classList.toggle("is-active", idx === homeActiveIdx);
    });
    if (homeActiveIdx >= 0 && homeActiveIdx < items.length) {
      const activeEl = items[homeActiveIdx] as HTMLElement;
      homeQualityListbox.setAttribute("aria-activedescendant", activeEl.id);
      activeEl.scrollIntoView({ block: "nearest" });
    } else {
      homeQualityListbox.removeAttribute("aria-activedescendant");
    }
  }

  function renderHomeListbox() {
    const options = getHomeOptions();
    homeQualityListbox.textContent = "";
    options.forEach((opt, idx) => {
      const item = document.createElement("div");
      item.id = `home-quality-opt-${idx}`;
      item.className = "quality-option";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(idx === homeSelectedIdx));

      const inner = document.createElement("span");
      inner.className = "option-row-inner";
      populateOptionRowInner(inner, opt, homeMode);
      item.appendChild(inner);
      item.appendChild(createCheckIcon());

      item.addEventListener("pointermove", () => {
        if (homeActiveIdx !== idx) {
          homeActiveIdx = idx;
          updateHomeActiveDescendant();
        }
      });

      item.addEventListener("click", () => {
        selectHomeOption(idx, true);
      });

      homeQualityListbox.appendChild(item);
    });
    updateHomeActiveDescendant();
  }

  function openHomeDropdown() {
    const options = getHomeOptions();
    if (isStartingDownload || options.length === 0 || isHomeDropdownOpen) return;
    isHomeDropdownOpen = true;
    homeActiveIdx = homeSelectedIdx >= 0 ? homeSelectedIdx : 0;
    renderHomeListbox();
    homeQualityListbox.hidden = false;
    homeQualityTrigger.setAttribute("aria-expanded", "true");
    homeQualityListbox.focus();
    updateHomeActiveDescendant();
  }

  function closeHomeDropdown(returnFocus: boolean) {
    if (!isHomeDropdownOpen && homeQualityListbox.hidden) return;
    isHomeDropdownOpen = false;
    homeQualityListbox.hidden = true;
    homeQualityTrigger.setAttribute("aria-expanded", "false");
    homeQualityListbox.removeAttribute("aria-activedescendant");
    if (returnFocus && !homeQualityTrigger.disabled) {
      homeQualityTrigger.focus();
    }
  }

  function selectHomeOption(idx: number, returnFocus: boolean) {
    const options = getHomeOptions();
    if (idx >= 0 && idx < options.length) {
      homeSelectedIdx = idx;
      renderHomeTrigger();
      updateHomeDownloadButton();
    }
    closeHomeDropdown(returnFocus);
  }

  function setHomeMode(mode: "video" | "audio", focusBtn = false) {
    homeMode = mode;
    closeHomeDropdown(false);
    syncHomeModeButtons();
    const options = getHomeOptions();
    homeSelectedIdx = getDefaultOptionIndex(options);
    homeActiveIdx = homeSelectedIdx;
    renderHomeTrigger();
    updateHomeDownloadButton();
    if (focusBtn) {
      (mode === "video" ? homeModeVideoBtn : homeModeAudioBtn).focus();
    }
  }

  function syncHomeExtensionBanner() {
    const isReady = fetchState.status === "ready" && fetchState.info !== null;
    homeExtPromo.hidden = isReady || extensionConnected;
    homeExtConnected.hidden = isReady || !extensionConnected;
  }

  async function refreshExtensionStatus() {
    try {
      const status = await invoke<ExtensionConnectionStatus>("get_extension_connection_status");
      extensionConnected = Boolean(status.connected);
    } catch {
      extensionConnected = false;
    }
    syncHomeExtensionBanner();
  }

  function renderFetchState() {
    const isFetching = fetchState.status === "fetching";
    const isReady = fetchState.status === "ready" && fetchState.info !== null;

    homeFetchBtn.disabled = isFetching;
    homeFetchSpinner.hidden = !isFetching;
    homeFetchLabel.textContent = isFetching ? "Fetching..." : "Fetch Video File";

    if (fetchState.status === "error" && fetchState.error) {
      homeFetchError.textContent = fetchState.error;
      homeFetchError.hidden = false;
    } else {
      homeFetchError.hidden = true;
      homeFetchError.textContent = "";
    }

    homeResultCard.hidden = !isReady;
    syncHomeExtensionBanner();

    if (isReady && fetchState.info) {
      const info = fetchState.info;
      if (info.thumbnail_url) {
        homeThumbPlaceholder.hidden = true;
        homeThumb.hidden = false;
        homeThumb.src = info.thumbnail_url;
      } else {
        showHomeThumbPlaceholder();
      }

      const duration = formatDuration(info.duration_seconds);
      if (duration) {
        homeDurationBadge.textContent = duration;
        homeDurationBadge.hidden = false;
      } else {
        homeDurationBadge.textContent = "";
        homeDurationBadge.hidden = true;
      }

      homeVideoTitle.textContent = info.title || "Untitled video";
      const subParts: string[] = [];
      if (info.uploader) subParts.push(info.uploader);
      if (duration) subParts.push(duration);
      homeVideoSub.textContent = subParts.join(" • ");
      homeVideoSub.hidden = subParts.length === 0;
    }
  }

  async function runHomeFetch() {
    if (fetchState.status === "fetching") return;
    homePasteMsg.hidden = true;
    homeDownloadSuccess.hidden = true;
    homeDownloadError.hidden = true;
    closeHomeDropdown(false);

    const validation = validateHomeUrl(homeUrlInput.value);
    if (!validation.ok) {
      fetchState = transitionFetchState(fetchState, {
        type: "FETCH_ERROR",
        error: validation.error,
      });
      renderFetchState();
      return;
    }

    fetchState = transitionFetchState(fetchState, {
      type: "FETCH_START",
      url: validation.url,
    });
    renderFetchState();

    try {
      const info = await invoke<VideoInfo>("get_video_info", { url: validation.url });
      fetchState = transitionFetchState(fetchState, { type: "FETCH_SUCCESS", info });
      setHomeMode("video", false);
      renderFetchState();
    } catch (err) {
      console.error("[vid-save] get_video_info failed:", err);
      fetchState = transitionFetchState(fetchState, { type: "FETCH_ERROR", error: err });
      renderFetchState();
    }
  }

  homePasteBtn.addEventListener("click", async () => {
    homeFetchError.hidden = true;
    try {
      const text = await navigator.clipboard.readText();
      const result = processClipboardPaste(text);
      if (!result.ok || result.value === null) {
        showPasteNote(result.error ?? "Clipboard is empty.");
        return;
      }
      homeUrlInput.value = result.value;
      homeUrlInput.focus();
      homePasteMsg.hidden = true;
    } catch {
      showPasteNote("Could not read clipboard. Use Ctrl+V or right-click to paste.");
      homeUrlInput.focus();
    }
  });

  homeFetchBtn.addEventListener("click", () => {
    void runHomeFetch();
  });

  homeUrlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runHomeFetch();
    }
  });

  for (const btn of [homeModeVideoBtn, homeModeAudioBtn]) {
    btn.addEventListener("click", () => {
      if (isStartingDownload) return;
      const mode = btn.dataset.mode === "audio" ? "audio" : "video";
      if (mode !== homeMode) setHomeMode(mode, false);
    });
    btn.addEventListener("keydown", (e) => {
      if (isStartingDownload) return;
      const next = getNextModeForKey(homeMode, e.key);
      if (next) {
        e.preventDefault();
        setHomeMode(next, true);
      }
    });
  }

  homeQualityTrigger.addEventListener("click", () => {
    if (isHomeDropdownOpen) closeHomeDropdown(true);
    else openHomeDropdown();
  });

  homeQualityTrigger.addEventListener("keydown", (e) => {
    if (isStartingDownload) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openHomeDropdown();
    }
  });

  homeQualityListbox.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeHomeDropdown(true);
      return;
    }
    if (e.key === "Tab") {
      closeHomeDropdown(false);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      selectHomeOption(homeActiveIdx, true);
      return;
    }
    const nextIdx = getOptionIndexForKey(homeActiveIdx, getHomeOptions().length, e.key);
    if (nextIdx !== null) {
      e.preventDefault();
      homeActiveIdx = nextIdx;
      updateHomeActiveDescendant();
    }
  });

  document.addEventListener("pointerdown", (e) => {
    if (
      isHomeDropdownOpen &&
      e.target instanceof Node &&
      !homeQualityDropdown.contains(e.target)
    ) {
      closeHomeDropdown(false);
    }
  });

  homeDownloadBtn.addEventListener("click", async () => {
    if (isStartingDownload || !fetchState.info) return;
    const selected = getHomeSelectedOption();
    const built = buildHomeDownloadPayload(
      fetchState.url || fetchState.info.webpage_url,
      homeMode,
      selected,
      {
        title: fetchState.info.title,
        thumbnail_url: fetchState.info.thumbnail_url,
      }
    );
    if (!built.ok) {
      homeDownloadError.textContent = built.error;
      homeDownloadError.hidden = false;
      return;
    }

    isStartingDownload = true;
    closeHomeDropdown(false);
    syncHomeModeButtons();
    homeQualityTrigger.disabled = true;
    homeDownloadError.hidden = true;
    homeDownloadSuccess.hidden = true;
    updateHomeDownloadButton();

    try {
      await invoke<DownloadJob>("start_download", { request: built.payload });
      homeDownloadSuccess.hidden = false;
      void refreshJobs();
    } catch (err) {
      console.error("[vid-save] start_download failed:", err);
      homeDownloadError.textContent = typeof err === "string" ? err : String(err);
      homeDownloadError.hidden = false;
    } finally {
      isStartingDownload = false;
      syncHomeModeButtons();
      renderHomeTrigger();
      updateHomeDownloadButton();
    }
  });

  homeJumpDownloadsBtn.addEventListener("click", () => showPage("downloads"));

  homeGetExtBtn.addEventListener("click", () => {
    showPage("settings");
    settingsExtSection.scrollIntoView({ behavior: "smooth", block: "center" });
    settingsExtSection.focus();
  });

  // Settings / About helpers
  function showSavedFeedback() {
    settingsError.hidden = true;
    settingsFeedback.textContent = "Saved";
    settingsFeedback.hidden = false;
    if (savedFeedbackTimer !== null) {
      window.clearTimeout(savedFeedbackTimer);
    }
    savedFeedbackTimer = window.setTimeout(() => {
      settingsFeedback.hidden = true;
      savedFeedbackTimer = null;
    }, 1800);
  }

  function showSettingsError(message: string) {
    settingsFeedback.hidden = true;
    settingsError.textContent = message;
    settingsError.hidden = false;
  }

  async function refreshNotificationStatus() {
    try {
      const granted = await isPermissionGranted();
      if (granted) {
        notificationStatus.textContent =
          "Notify when a download completes or fails. (Permission: granted)";
        return;
      }
      const rustState = await invoke<string>("get_notification_permission");
      if (rustState === "denied") {
        notificationStatus.textContent =
          "Notifications are blocked by Windows Settings. Downloads still continue normally.";
      } else if (rustState === "unavailable") {
        notificationStatus.textContent =
          "Notifications are unavailable on this system. Downloads still continue normally.";
      } else {
        notificationStatus.textContent =
          "Notify when a download completes or fails. (Permission: prompt)";
      }
    } catch {
      notificationStatus.textContent =
        "Notifications status could not be checked. Downloads still continue normally.";
    }
  }

  function applySettingsToForm(settings: Settings) {
    currentSettings = settings;
    downloadDirInput.value = settings.download_dir;
    notificationsToggle.checked = settings.notifications_enabled;
    trayToggle.checked = settings.minimize_to_tray;
    cookiesToggle.checked = settings.use_browser_cookies;
    autoUpdateToggle.checked = settings.auto_check_updates;
  }

  function renderUpdateState() {
    const s = updateState;
    updateDot.hidden = s.status !== "available" && s.status !== "ready";
    checkUpdatesBtn.disabled = s.status === "checking" || s.status === "downloading";
    installUpdateBtn.hidden = s.status !== "available";
    restartUpdateBtn.hidden = s.status !== "ready";
    updateProgressWrap.hidden = s.status !== "downloading";
    updateProgressFill.style.width = `${s.progressPercent}%`;

    if (s.status !== "ready") {
      restartConfirmBox.hidden = true;
    }

    updateNotes.hidden = !s.notes;
    updateNotes.textContent = s.notes ?? "";

    if (s.status === "error") {
      updateStatusMsg.hidden = true;
      updateErrorMsg.textContent = s.error ?? "Update failed.";
      updateErrorMsg.hidden = false;
      return;
    }

    updateErrorMsg.hidden = true;
    switch (s.status) {
      case "idle":
        updateStatusMsg.hidden = true;
        break;
      case "checking":
        updateStatusMsg.textContent = "Checking for updates…";
        updateStatusMsg.hidden = false;
        break;
      case "up_to_date":
        updateStatusMsg.textContent = `You're up to date${appInfo ? ` (v${appInfo.version})` : ""}.`;
        updateStatusMsg.hidden = false;
        break;
      case "available":
        updateStatusMsg.textContent = `Update available: v${s.version ?? "new"}.`;
        updateStatusMsg.hidden = false;
        break;
      case "downloading":
        updateStatusMsg.textContent = `Downloading update… ${s.progressPercent.toFixed(0)}%`;
        updateStatusMsg.hidden = false;
        break;
      case "ready":
        updateStatusMsg.textContent = `Update v${s.version ?? ""} is ready. Restart to finish installing.`;
        updateStatusMsg.hidden = false;
        break;
    }
  }

  async function runUpdateCheck(silentOnError: boolean) {
    if (updateState.status === "checking" || updateState.status === "downloading") {
      return;
    }
    updateState = transitionUpdateState(updateState, { type: "CHECK_START" });
    if (!silentOnError) {
      renderUpdateState();
    }

    try {
      const result = await check();
      if (result) {
        pendingUpdateHandle = result;
        updateState = transitionUpdateState(updateState, {
          type: "CHECK_AVAILABLE",
          version: result.version,
          notes: result.body ?? null,
        });
      } else {
        pendingUpdateHandle = null;
        updateState = transitionUpdateState(updateState, { type: "CHECK_NONE" });
      }
      renderUpdateState();
    } catch (err) {
      pendingUpdateHandle = null;
      if (silentOnError) {
        updateState = initialUpdateState();
      } else {
        updateState = transitionUpdateState(updateState, {
          type: "CHECK_ERROR",
          error: err,
        });
      }
      renderUpdateState();
    }
  }

  async function refreshYtdlpInfo() {
    try {
      const info = await invoke<YtDlpInfo>("get_ytdlp_info");
      if (info.version) {
        ytdlpVersionText.textContent = `Installed version: ${info.version} (native-host copy)`;
      } else {
        ytdlpVersionText.textContent = info.error ?? "yt-dlp version unavailable.";
      }
      updateYtdlpBtn.disabled =
        isUpdatingYtdlp || !info.exists || hasActiveDownloadJobs(latestJobs);
    } catch (err) {
      ytdlpVersionText.textContent =
        typeof err === "string" ? err : "Could not check yt-dlp version.";
      updateYtdlpBtn.disabled = true;
    }
  }

  function syncYtdlpButtonState() {
    if (isUpdatingYtdlp) {
      updateYtdlpBtn.disabled = true;
      return;
    }
    if (hasActiveDownloadJobs(latestJobs)) {
      updateYtdlpBtn.disabled = true;
      updateYtdlpBtn.title = "Pause or finish active downloads before updating yt-dlp.";
    } else {
      updateYtdlpBtn.title = "";
      if (ytdlpVersionText.textContent?.startsWith("Installed version:")) {
        updateYtdlpBtn.disabled = false;
      }
    }
  }

  async function persistSettings(next: Settings): Promise<boolean> {
    try {
      const saved = await invoke<Settings>("update_settings", { settings: next });
      applySettingsToForm(saved);
      showSavedFeedback();
      return true;
    } catch (err) {
      showSettingsError(typeof err === "string" ? err : String(err));
      return false;
    }
  }

  async function loadInitialInfoAndSettings() {
    try {
      appInfo = await invoke<AppInfo>("get_app_info");
      aboutAppName.textContent = appInfo.name;
      aboutVersionText.textContent = `Version ${appInfo.version}`;
      aboutCreditsText.textContent = appInfo.third_party_summary;
    } catch {
      aboutAppName.textContent = "vid-save";
    }

    try {
      const loaded = await invoke<Settings>("get_settings");
      applySettingsToForm(loaded);
    } catch (err) {
      showSettingsError(typeof err === "string" ? err : String(err));
    }

    try {
      extInfo = await invoke<ExtensionSetupInfo>("get_extension_setup_info");
      guideExtId.textContent = extInfo.extension_id;
      guideExtDir.value = extInfo.extension_dir;
      settingsExtId.textContent = extInfo.extension_id;
      settingsExtDir.value = extInfo.extension_dir;
      firstLaunchGuide.hidden = !extInfo.show_first_launch;
    } catch {
      firstLaunchGuide.hidden = true;
    }

    await refreshExtensionStatus();
    await refreshNotificationStatus();
    await refreshYtdlpInfo();
    renderUpdateState();
    if (currentSettings.auto_check_updates) {
      void runUpdateCheck(true);
    }
  }

  async function openExtensionFolder() {
    errorBanner.hidden = true;
    try {
      await invoke("open_extension_folder");
    } catch (err) {
      const msg = typeof err === "string" ? err : String(err);
      if (currentPage === "settings") showSettingsError(msg);
      else {
        errorBanner.textContent = msg;
        errorBanner.hidden = false;
      }
    }
  }

  async function copyExtensionPath(btn: HTMLButtonElement) {
    const dir = extInfo?.extension_dir;
    if (!dir) return;
    try {
      await navigator.clipboard.writeText(dir);
      const original = btn.textContent;
      btn.textContent = "Copied";
      window.setTimeout(() => {
        btn.textContent = original;
      }, 1500);
    } catch {
      const target = currentPage === "settings" ? settingsExtDir : guideExtDir;
      target.select();
    }
  }

  guideOpenExtBtn.addEventListener("click", () => void openExtensionFolder());
  settingsOpenExtBtn.addEventListener("click", () => void openExtensionFolder());
  guideCopyExtBtn.addEventListener("click", () => void copyExtensionPath(guideCopyExtBtn));
  settingsCopyExtBtn.addEventListener("click", () => void copyExtensionPath(settingsCopyExtBtn));
  dismissGuideBtn.addEventListener("click", async () => {
    firstLaunchGuide.hidden = true;
    await persistSettings({
      ...currentSettings,
      extension_guide_dismissed: true,
    });
  });

  aboutInstagramBtn.addEventListener("click", async () => {
    try {
      await invoke("open_social_link", { target: "instagram" });
    } catch (err) {
      errorBanner.textContent = typeof err === "string" ? err : String(err);
      errorBanner.hidden = false;
    }
  });

  aboutGithubBtn.addEventListener("click", async () => {
    try {
      await invoke("open_social_link", { target: "github" });
    } catch (err) {
      errorBanner.textContent = typeof err === "string" ? err : String(err);
      errorBanner.hidden = false;
    }
  });

  downloadDirInput.addEventListener("change", () => {
    void persistSettings({
      ...currentSettings,
      download_dir: downloadDirInput.value,
    });
  });

  browseDirBtn.addEventListener("click", async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        defaultPath: currentSettings.download_dir || undefined,
      });
      if (typeof selected === "string" && selected.trim()) {
        await persistSettings({
          ...currentSettings,
          download_dir: selected,
        });
      }
    } catch (err) {
      showSettingsError(typeof err === "string" ? err : String(err));
    }
  });

  resetDirBtn.addEventListener("click", async () => {
    const defaultDir = appInfo?.default_download_dir;
    if (!defaultDir) {
      showSettingsError("Default downloads folder is unavailable.");
      return;
    }
    await persistSettings({
      ...currentSettings,
      download_dir: defaultDir,
    });
  });

  notificationsToggle.addEventListener("change", async () => {
    const enabled = notificationsToggle.checked;
    if (enabled) {
      try {
        const granted = await isPermissionGranted();
        if (!granted) {
          await requestPermission();
        }
      } catch {
        // Permission check/request failure must not block saving or downloads.
      }
      await refreshNotificationStatus();
    }
    await persistSettings({
      ...currentSettings,
      notifications_enabled: enabled,
    });
  });

  trayToggle.addEventListener("change", () => {
    void persistSettings({
      ...currentSettings,
      minimize_to_tray: trayToggle.checked,
    });
  });

  cookiesToggle.addEventListener("change", () => {
    void persistSettings({
      ...currentSettings,
      use_browser_cookies: cookiesToggle.checked,
    });
  });

  autoUpdateToggle.addEventListener("change", () => {
    void persistSettings({
      ...currentSettings,
      auto_check_updates: autoUpdateToggle.checked,
    });
  });

  updateYtdlpBtn.addEventListener("click", async () => {
    if (isUpdatingYtdlp) return;
    isUpdatingYtdlp = true;
    updateYtdlpBtn.disabled = true;
    updateYtdlpBtn.textContent = "Updating…";
    ytdlpStatusMsg.hidden = true;
    ytdlpErrorMsg.hidden = true;
    try {
      const result = await invoke<YtDlpUpdateResult>("update_ytdlp");
      ytdlpStatusMsg.textContent = result.message;
      ytdlpStatusMsg.hidden = false;
      ytdlpVersionText.textContent = `Installed version: ${result.new_version} (native-host copy)`;
    } catch (err) {
      ytdlpErrorMsg.textContent = typeof err === "string" ? err : String(err);
      ytdlpErrorMsg.hidden = false;
    } finally {
      isUpdatingYtdlp = false;
      updateYtdlpBtn.textContent = "Update yt-dlp";
      await refreshYtdlpInfo();
    }
  });

  checkUpdatesBtn.addEventListener("click", () => {
    void runUpdateCheck(false);
  });

  installUpdateBtn.addEventListener("click", async () => {
    if (!pendingUpdateHandle) return;
    updateState = transitionUpdateState(updateState, { type: "DOWNLOAD_START" });
    renderUpdateState();

    let downloaded = 0;
    let contentLength = 0;
    try {
      await pendingUpdateHandle.downloadAndInstall((event) => {
        if (event.event === "Started") {
          contentLength = event.data.contentLength ?? 0;
          downloaded = 0;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (contentLength > 0) {
            const pct = (downloaded / contentLength) * 100;
            updateState = transitionUpdateState(updateState, {
              type: "DOWNLOAD_PROGRESS",
              percent: pct,
            });
            renderUpdateState();
          }
        } else if (event.event === "Finished") {
          updateState = transitionUpdateState(updateState, { type: "DOWNLOAD_DONE" });
          renderUpdateState();
        }
      });
      updateState = transitionUpdateState(updateState, { type: "DOWNLOAD_DONE" });
      renderUpdateState();
    } catch (err) {
      updateState = transitionUpdateState(updateState, {
        type: "DOWNLOAD_ERROR",
        error: err,
      });
      renderUpdateState();
    }
  });

  restartUpdateBtn.addEventListener("click", async () => {
    if (hasActiveDownloadJobs(latestJobs)) {
      restartConfirmBox.hidden = false;
      return;
    }
    await relaunch();
  });

  restartConfirmBtn.addEventListener("click", async () => {
    restartConfirmBox.hidden = true;
    await relaunch();
  });

  restartCancelBtn.addEventListener("click", () => {
    restartConfirmBox.hidden = true;
  });

  async function runJobAction(jobId: string, command: string) {
    if (inFlightJobs.has(jobId)) return;
    inFlightJobs.add(jobId);
    cardErrors.delete(jobId);
    renderJobs(latestJobs);

    try {
      await invoke(command, { jobId });
      pendingConfirm.delete(jobId);
    } catch (err) {
      cardErrors.set(jobId, typeof err === "string" ? err : String(err));
    } finally {
      inFlightJobs.delete(jobId);
      await refreshJobs();
    }
  }

  async function openDownloadsFolder() {
    errorBanner.hidden = true;
    try {
      await invoke("open_downloads_folder");
    } catch (err) {
      errorBanner.textContent = typeof err === "string" ? err : String(err);
      errorBanner.hidden = false;
    }
  }

  clearCompletedBtn.addEventListener("click", async () => {
    if (isClearingCompleted) return;
    isClearingCompleted = true;
    clearCompletedBtn.disabled = true;
    errorBanner.hidden = true;
    try {
      await invoke("clear_completed_jobs");
    } catch (err) {
      errorBanner.textContent = typeof err === "string" ? err : String(err);
      errorBanner.hidden = false;
    } finally {
      isClearingCompleted = false;
      clearCompletedBtn.disabled = false;
      await refreshJobs();
    }
  });

  function createJobCard(job: DownloadJob): HTMLLIElement {
    const busy = inFlightJobs.has(job.id);
    const confirm = pendingConfirm.get(job.id);
    const cardErr = cardErrors.get(job.id);

    const li = document.createElement("li");
    li.className = "job-card";
    if (job.status === "paused" || job.status === "cancelled") {
      li.classList.add("is-muted");
    }

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "job-thumb-wrap";
    if (job.thumbnail_url) {
      const img = document.createElement("img");
      img.className = "job-thumb";
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.src = job.thumbnail_url;
      img.addEventListener("error", () => {
        thumbWrap.textContent = "";
        const fallback = document.createElement("span");
        fallback.className = "job-thumb-fallback";
        fallback.textContent = job.mode;
        thumbWrap.appendChild(fallback);
      });
      thumbWrap.appendChild(img);
    } else {
      const fallback = document.createElement("span");
      fallback.className = "job-thumb-fallback";
      fallback.textContent = job.mode;
      thumbWrap.appendChild(fallback);
    }
    const durText = formatDuration(job.duration_seconds);
    if (durText) {
      const durBadge = document.createElement("span");
      durBadge.className = "duration-badge";
      durBadge.textContent = durText;
      thumbWrap.appendChild(durBadge);
    }
    li.appendChild(thumbWrap);

    const body = document.createElement("div");
    body.className = "job-body";

    const top = document.createElement("div");
    top.className = "job-top";

    const title = document.createElement("div");
    title.className = "job-title";
    title.textContent = job.title;
    top.appendChild(title);

    const badge = document.createElement("span");
    badge.className = `status-badge status-${job.status}`;
    badge.textContent = job.status;
    top.appendChild(badge);
    body.appendChild(top);

    const meta = document.createElement("div");
    meta.className = "job-meta";
    meta.textContent = buildMetaLine(job);
    body.appendChild(meta);

    const progressRow = document.createElement("div");
    progressRow.className = "job-progress-row";

    const track = document.createElement("div");
    track.className = "progress-track";
    const fill = document.createElement("div");
    fill.className = `progress-fill is-${job.status}`;
    const pct =
      job.status === "completed"
        ? 100
        : Math.max(0, Math.min(100, job.progress_percent || 0));
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
    progressRow.appendChild(track);

    const stats = document.createElement("span");
    stats.className = "job-progress-stats";
    stats.textContent = buildProgressStatsLine(job);
    progressRow.appendChild(stats);

    body.appendChild(progressRow);

    if (job.status === "downloading" && job.stalled) {
      const warn = document.createElement("p");
      warn.className = "job-warning";
      warn.textContent = "Stalled — check your connection";
      body.appendChild(warn);
    }

    if (job.status === "failed" && job.error) {
      const errEl = document.createElement("p");
      errEl.className = "job-error";
      errEl.textContent = job.error;
      body.appendChild(errEl);
    }

    if (cardErr) {
      const actionErrEl = document.createElement("p");
      actionErrEl.className = "job-error";
      actionErrEl.textContent = cardErr;
      body.appendChild(actionErrEl);
    }

    const actions = document.createElement("div");
    actions.className = "job-actions";

    if (confirm === "remove") {
      actions.appendChild(
        makeButton("Confirm remove", "btn-danger", busy, () =>
          void runJobAction(job.id, "remove_job")
        )
      );
      actions.appendChild(
        makeButton("Keep", "btn-secondary", busy, () => {
          pendingConfirm.delete(job.id);
          renderJobs(latestJobs);
        })
      );
    } else if (confirm === "delete") {
      actions.appendChild(
        makeButton("Confirm delete file", "btn-danger", busy, () =>
          void runJobAction(job.id, "delete_job_file")
        )
      );
      actions.appendChild(
        makeButton("Keep", "btn-secondary", busy, () => {
          pendingConfirm.delete(job.id);
          renderJobs(latestJobs);
        })
      );
    } else {
      switch (job.status) {
        case "queued":
          actions.appendChild(
            makeButton("Cancel", "btn-secondary", busy, () =>
              void runJobAction(job.id, "cancel_job")
            )
          );
          break;
        case "downloading":
        case "merging":
          actions.appendChild(
            makeButton("Pause", "btn-secondary", busy, () =>
              void runJobAction(job.id, "pause_job")
            )
          );
          actions.appendChild(
            makeButton("Cancel", "btn-danger", busy, () =>
              void runJobAction(job.id, "cancel_job")
            )
          );
          break;
        case "paused":
        case "cancelled":
          actions.appendChild(
            makeButton("Resume", "btn-primary-sm", busy, () =>
              void runJobAction(job.id, "resume_job")
            )
          );
          actions.appendChild(
            makeButton("Remove", "btn-secondary", busy, () => {
              pendingConfirm.set(job.id, "remove");
              renderJobs(latestJobs);
            })
          );
          break;
        case "failed":
          actions.appendChild(
            makeButton("Retry", "btn-primary-sm", busy, () =>
              void runJobAction(job.id, "resume_job")
            )
          );
          actions.appendChild(
            makeButton("Remove", "btn-secondary", busy, () => {
              pendingConfirm.set(job.id, "remove");
              renderJobs(latestJobs);
            })
          );
          break;
        case "completed":
          actions.appendChild(
            makeButton("Open folder", "btn-secondary", busy, openDownloadsFolder)
          );
          actions.appendChild(
            makeButton("Remove", "btn-secondary", busy, () => {
              pendingConfirm.set(job.id, "remove");
              renderJobs(latestJobs);
            })
          );
          actions.appendChild(
            makeButton("Delete file", "btn-danger", busy, () => {
              pendingConfirm.set(job.id, "delete");
              renderJobs(latestJobs);
            })
          );
          break;
      }
    }

    body.appendChild(actions);
    li.appendChild(body);
    return li;
  }

  function renderJobs(jobs: DownloadJob[]) {
    latestJobs = jobs;
    syncYtdlpButtonState();

    const counts = getTabCounts(jobs);
    for (const item of downloadTabButtons) {
      const count = counts[item.tab];
      item.countEl.textContent = String(count);
      item.countEl.hidden = count === 0;
    }

    const hasCompleted = counts.finished > 0;
    clearCompletedBtn.hidden = currentPage !== "downloads" || !hasCompleted;

    const visibleJobs = filterJobsForTab(jobs, activeDownloadsTab);
    if (visibleJobs.length === 0) {
      emptyIcon.textContent = "";
      emptyIcon.appendChild(createEmptyTabIcon(activeDownloadsTab));
      emptyText.textContent = getEmptyStateForTab(activeDownloadsTab);
      emptyState.hidden = false;
    } else {
      emptyState.hidden = true;
    }

    const activeIds = new Set(jobs.map((j) => j.id));
    for (const id of pendingConfirm.keys()) {
      if (!activeIds.has(id)) pendingConfirm.delete(id);
    }
    for (const id of cardErrors.keys()) {
      if (!activeIds.has(id)) cardErrors.delete(id);
    }

    jobsList.textContent = "";
    const frag = document.createDocumentFragment();
    for (const job of visibleJobs) {
      frag.appendChild(createJobCard(job));
    }
    jobsList.appendChild(frag);
  }

  async function refreshJobs() {
    try {
      const jobs = await invoke<DownloadJob[]>("list_jobs");
      errorBanner.hidden = true;
      renderJobs(jobs);
    } catch (err) {
      errorBanner.textContent = typeof err === "string" ? err : String(err);
      errorBanner.hidden = false;
    }
    if (currentPage === "home") {
      void refreshExtensionStatus();
    }
  }

  showPage(DEFAULT_PAGE);
  renderFetchState();
  void loadInitialInfoAndSettings();
  void refreshJobs();
  window.setInterval(() => {
    void refreshJobs();
  }, POLL_INTERVAL_MS);
});
