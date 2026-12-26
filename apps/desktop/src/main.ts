import { invoke } from "@tauri-apps/api/core";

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

type ConfirmKind = "remove" | "delete";

const POLL_INTERVAL_MS = 1000;

// UI state preserved across 1-second poll refreshes
const pendingConfirm = new Map<string, ConfirmKind>();
const inFlightJobs = new Set<string>();
const cardErrors = new Map<string, string>();
let isClearingCompleted = false;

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
  const clearCompletedBtn = document.getElementById(
    "clear-completed-btn"
  ) as HTMLButtonElement;
  const openFolderBtn = document.getElementById(
    "open-folder-btn"
  ) as HTMLButtonElement;
  const errorBanner = document.getElementById("error-banner") as HTMLParagraphElement;
  const emptyState = document.getElementById("empty-state") as HTMLElement;
  const jobsList = document.getElementById("jobs-list") as HTMLUListElement;

  let latestJobs: DownloadJob[] = [];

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

    // Thumbnail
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

    // Body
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

    // Progress bar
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

    // Per-job action buttons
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
    clearCompletedBtn.hidden = !hasCompleted;
    emptyState.hidden = jobs.length > 0;

    // Clean up stale confirm/error state for removed jobs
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

  void refreshJobs();
  window.setInterval(() => {
    void refreshJobs();
  }, POLL_INTERVAL_MS);
});
