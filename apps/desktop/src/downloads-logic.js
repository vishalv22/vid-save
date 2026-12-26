// Pure Downloads page tab routing, counting, filtering, and formatting logic.
// No DOM or Tauri runtime dependencies; unit-tested directly in Node.

export const DOWNLOAD_TABS = ["downloading", "finished", "failed"];

export function getTabForJobStatus(status) {
  switch (status) {
    case "queued":
    case "downloading":
    case "merging":
    case "paused":
      return "downloading";
    case "completed":
      return "finished";
    case "failed":
    case "cancelled":
      return "failed";
    default:
      return "downloading";
  }
}

export function getTabCounts(jobs) {
  const counts = { downloading: 0, finished: 0, failed: 0 };
  if (!Array.isArray(jobs)) return counts;
  for (const job of jobs) {
    if (!job || typeof job !== "object") continue;
    counts[getTabForJobStatus(job.status)] += 1;
  }
  return counts;
}

export function chooseDefaultDownloadsTab(jobs) {
  const counts = getTabCounts(jobs);
  if (counts.downloading > 0) return "downloading";
  if (counts.finished > 0) return "finished";
  return "downloading";
}

export function filterJobsForTab(jobs, tab) {
  if (!Array.isArray(jobs)) return [];
  const validTab = DOWNLOAD_TABS.includes(tab) ? tab : "downloading";
  return jobs
    .filter((job) => job && typeof job === "object" && getTabForJobStatus(job.status) === validTab)
    .sort((a, b) => (Number(b.created_at) || 0) - (Number(a.created_at) || 0));
}

export function getEmptyStateForTab(tab) {
  switch (tab) {
    case "finished":
      return "No finished downloads yet.";
    case "failed":
      return "No failed downloads. Good.";
    case "downloading":
    default:
      return "Nothing downloading. Paste a link on Home or use the extension.";
  }
}

export function getNextTabForKey(currentTab, key) {
  const idx = DOWNLOAD_TABS.indexOf(currentTab);
  const safeIdx = idx >= 0 ? idx : 0;
  if (key === "Home") return DOWNLOAD_TABS[0];
  if (key === "End") return DOWNLOAD_TABS[DOWNLOAD_TABS.length - 1];
  if (key === "ArrowRight") {
    return DOWNLOAD_TABS[(safeIdx + 1) % DOWNLOAD_TABS.length];
  }
  if (key === "ArrowLeft") {
    return DOWNLOAD_TABS[(safeIdx - 1 + DOWNLOAD_TABS.length) % DOWNLOAD_TABS.length];
  }
  return null;
}

export function formatDateAdded(timestampMs) {
  if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return "";
  }
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
