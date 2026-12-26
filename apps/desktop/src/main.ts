import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";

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

  let latestJobs: DownloadJob[] = [];
  let appInfo: AppInfo | null = null;
  let extInfo: ExtensionSetupInfo | null = null;
  let currentSettings: Settings = {
    download_dir: "",
    notifications_enabled: true,
    minimize_to_tray: true,
    extension_guide_dismissed: false,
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
