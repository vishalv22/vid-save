import { invoke } from "@tauri-apps/api/core";

type JobStatus = "queued" | "downloading" | "merging" | "completed" | "failed";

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
}

const POLL_INTERVAL_MS = 1000;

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
  if (bps === null || !Number.isFinite(bps) || bps <= 0) return "";
  return `${formatBytes(bps)}/s`;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "";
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
  if (job.status === "downloading" || job.status === "merging") {
    parts.push(`${pct.toFixed(1)}%`);
  } else if (job.status === "completed") {
    parts.push("100%");
  }

  if (job.status === "completed" && job.total_bytes !== null) {
    parts.push(formatBytes(job.total_bytes));
  } else if (job.status === "downloading") {
    if (job.total_bytes !== null) {
      parts.push(`${formatBytes(job.downloaded_bytes)} / ${formatBytes(job.total_bytes)}`);
    } else if (job.downloaded_bytes > 0) {
      parts.push(formatBytes(job.downloaded_bytes));
    }
    const speed = formatSpeed(job.speed_bytes_per_sec);
    if (speed) parts.push(speed);
    const eta = formatEta(job.eta_seconds);
    if (eta) parts.push(eta);
  }

  return parts.join(" • ");
}

function createJobCard(
  job: DownloadJob,
  onOpenFolder: () => void
): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "job-card";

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

  if (job.status === "failed" && job.error) {
    const errEl = document.createElement("p");
    errEl.className = "job-error";
    errEl.textContent = job.error;
    body.appendChild(errEl);
  }

  if (job.status === "completed") {
    const actions = document.createElement("div");
    actions.className = "job-actions";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-secondary";
    btn.textContent = "Open folder";
    btn.addEventListener("click", onOpenFolder);
    actions.appendChild(btn);
    body.appendChild(actions);
  }

  li.appendChild(body);
  return li;
}

window.addEventListener("DOMContentLoaded", () => {
  const openFolderBtn = document.getElementById("open-folder-btn") as HTMLButtonElement;
  const errorBanner = document.getElementById("error-banner") as HTMLParagraphElement;
  const emptyState = document.getElementById("empty-state") as HTMLElement;
  const jobsList = document.getElementById("jobs-list") as HTMLUListElement;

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

  async function refreshJobs() {
    try {
      const jobs = await invoke<DownloadJob[]>("list_jobs");
      errorBanner.hidden = true;
      emptyState.hidden = jobs.length > 0;
      jobsList.innerHTML = "";
      const frag = document.createDocumentFragment();
      for (const job of jobs) {
        frag.appendChild(createJobCard(job, openDownloadsFolder));
      }
      jobsList.appendChild(frag);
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
