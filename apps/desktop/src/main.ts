import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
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
}

interface Settings {
  download_dir: string;
  notifications_enabled: boolean;
  minimize_to_tray: boolean;
  extension_guide_dismissed: boolean;
  auto_check_updates: boolean;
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
let showingSettings = false;
let savedFeedbackTimer: number | null = null;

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
  const pct = Math.max(0, Math.min(100, job.progress_percent || 0));

  if (job.status === "completed") {
    parts.push("100%");
    if (job.total_bytes !== null) parts.push(formatBytes(job.total_bytes));
    return parts.join(" • ");
  }

  if (
    job.status === "downloading" ||
    job.status === "merging" ||
    job.status === "paused" ||
    job.status === "cancelled" ||
    job.status === "failed"
  ) {
    parts.push(`${pct.toFixed(1)}%`);
  }

  if (job.total_bytes !== null) {
    parts.push(`${formatBytes(job.downloaded_bytes)} / ${formatBytes(job.total_bytes)}`);
  } else if (job.downloaded_bytes > 0) {
    parts.push(formatBytes(job.downloaded_bytes));
  }

  if (
    job.status === "downloading" ||
    job.status === "paused" ||
    job.status === "merging"
  ) {
    const speed = job.status === "downloading" && !job.stalled ? job.speed_bytes_per_sec : 0;
    parts.push(formatSpeed(speed));
  }

  if (job.status === "downloading" && !job.stalled) {
    const eta = formatEta(job.eta_seconds);
    if (eta) parts.push(eta);
  }

  return parts.join(" • ");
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

window.addEventListener("DOMContentLoaded", () => {
  const viewSubtitle = document.getElementById("view-subtitle") as HTMLSpanElement;
  const clearCompletedBtn = document.getElementById("clear-completed-btn") as HTMLButtonElement;
  const openFolderBtn = document.getElementById("open-folder-btn") as HTMLButtonElement;
  const settingsToggleBtn = document.getElementById("settings-toggle-btn") as HTMLButtonElement;
  const errorBanner = document.getElementById("error-banner") as HTMLParagraphElement;
  const downloadsView = document.getElementById("downloads-view") as HTMLElement;
  const settingsView = document.getElementById("settings-view") as HTMLElement;
  const emptyState = document.getElementById("empty-state") as HTMLElement;
  const jobsList = document.getElementById("jobs-list") as HTMLUListElement;
  const downloadDirInput = document.getElementById("download-dir-input") as HTMLInputElement;
  const browseDirBtn = document.getElementById("browse-dir-btn") as HTMLButtonElement;
  const resetDirBtn = document.getElementById("reset-dir-btn") as HTMLButtonElement;
  const notificationsToggle = document.getElementById("notifications-toggle") as HTMLInputElement;
  const notificationStatus = document.getElementById("notification-status") as HTMLParagraphElement;
  const trayToggle = document.getElementById("tray-toggle") as HTMLInputElement;
  const settingsFeedback = document.getElementById("settings-feedback") as HTMLParagraphElement;
  const settingsError = document.getElementById("settings-error") as HTMLParagraphElement;
  const footerText = document.getElementById("footer-text") as HTMLSpanElement;

  const firstLaunchGuide = document.getElementById("first-launch-guide") as HTMLElement;
  const dismissGuideBtn = document.getElementById("dismiss-guide-btn") as HTMLButtonElement;
  const guideExtId = document.getElementById("guide-ext-id") as HTMLElement;
  const guideExtDir = document.getElementById("guide-ext-dir") as HTMLInputElement;
  const guideOpenExtBtn = document.getElementById("guide-open-ext-btn") as HTMLButtonElement;
  const guideCopyExtBtn = document.getElementById("guide-copy-ext-btn") as HTMLButtonElement;

  const settingsExtId = document.getElementById("settings-ext-id") as HTMLElement;
  const settingsExtDir = document.getElementById("settings-ext-dir") as HTMLInputElement;
  const settingsOpenExtBtn = document.getElementById("settings-open-ext-btn") as HTMLButtonElement;
  const settingsCopyExtBtn = document.getElementById("settings-copy-ext-btn") as HTMLButtonElement;
  const updateDot = document.getElementById("update-dot") as HTMLSpanElement;

  const ytdlpVersionText = document.getElementById("ytdlp-version-text") as HTMLParagraphElement;
  const updateYtdlpBtn = document.getElementById("update-ytdlp-btn") as HTMLButtonElement;
  const ytdlpStatusMsg = document.getElementById("ytdlp-status-msg") as HTMLParagraphElement;
  const ytdlpErrorMsg = document.getElementById("ytdlp-error-msg") as HTMLParagraphElement;

  const aboutVersionText = document.getElementById("about-version-text") as HTMLParagraphElement;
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
  };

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
        // Silent startup check stays unobtrusive if offline or feed isn't published yet.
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
      footerText.textContent = `${appInfo.name} v${appInfo.version} • ${appInfo.third_party_summary}`;
      aboutVersionText.textContent = `${appInfo.name} v${appInfo.version}`;
    } catch {
      footerText.textContent = "vid-save";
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
      if (showingSettings) showSettingsError(msg);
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
      const target = showingSettings ? settingsExtDir : guideExtDir;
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

  function setView(showSettings: boolean) {
    showingSettings = showSettings;
    downloadsView.hidden = showSettings;
    settingsView.hidden = !showSettings;
    settingsToggleBtn.classList.toggle("is-active", showSettings);
    settingsToggleBtn.setAttribute("aria-pressed", String(showSettings));
    viewSubtitle.textContent = showSettings ? "Settings" : "Downloads";
    clearCompletedBtn.hidden =
      showSettings || !latestJobs.some((j) => j.status === "completed");
    if (showSettings) {
      void refreshNotificationStatus();
      void refreshYtdlpInfo();
    }
  }

  settingsToggleBtn.addEventListener("click", () => {
    setView(!showingSettings);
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

  openFolderBtn.addEventListener("click", openDownloadsFolder);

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
        thumbWrap.innerHTML = "";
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
    body.appendChild(track);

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
    const hasCompleted = jobs.some((j) => j.status === "completed");
    clearCompletedBtn.hidden = showingSettings || !hasCompleted;
    emptyState.hidden = jobs.length > 0;

    const activeIds = new Set(jobs.map((j) => j.id));
    for (const id of pendingConfirm.keys()) {
      if (!activeIds.has(id)) pendingConfirm.delete(id);
    }
    for (const id of cardErrors.keys()) {
      if (!activeIds.has(id)) cardErrors.delete(id);
    }

    jobsList.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const job of jobs) {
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
  }

  void loadInitialInfoAndSettings();
  void refreshJobs();
  window.setInterval(() => {
    void refreshJobs();
  }, POLL_INTERVAL_MS);
});
