// Pure updater state machine & error formatter (no DOM or Tauri runtime deps).
// Unit-tested directly via `node --test apps/desktop/src/updater-logic.test.mjs`.

export function initialUpdateState() {
  return {
    status: "idle", // "idle" | "checking" | "up_to_date" | "available" | "downloading" | "ready" | "error"
    version: null,
    notes: null,
    progressPercent: 0,
    error: null,
  };
}

export function formatUpdaterError(rawError) {
  const text = (
    rawError instanceof Error ? rawError.message : String(rawError ?? "")
  ).trim();
  const lower = text.toLowerCase();

  if (
    lower.includes("signature") ||
    lower.includes("minisign") ||
    lower.includes("invalid key") ||
    lower.includes("verification failed")
  ) {
    return "Update signature verification failed. The update was blocked for safety.";
  }

  if (
    lower.includes("404") ||
    lower.includes("not found") ||
    lower.includes("latest.json") ||
    lower.includes("could not fetch a valid release")
  ) {
    return "No published update feed was found yet. Updates will work once a GitHub release is published.";
  }

  if (
    lower.includes("offline") ||
    lower.includes("dns") ||
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("network") ||
    lower.includes("failed to connect") ||
    lower.includes("connection") ||
    lower.includes("error sending request") ||
    lower.includes("fetch")
  ) {
    return "You appear to be offline or the update server could not be reached. Check your connection and try again.";
  }

  return text || "Update check failed. Please try again later.";
}

export function transitionUpdateState(current, event) {
  switch (event.type) {
    case "CHECK_START":
      return {
        status: "checking",
        version: null,
        notes: null,
        progressPercent: 0,
        error: null,
      };
    case "CHECK_NONE":
      // Never claim up-to-date unless we were actually completing a check.
      if (current.status !== "checking") return current;
      return {
        status: "up_to_date",
        version: null,
        notes: null,
        progressPercent: 0,
        error: null,
      };
    case "CHECK_AVAILABLE":
      return {
        status: "available",
        version: event.version || null,
        notes: event.notes || null,
        progressPercent: 0,
        error: null,
      };
    case "CHECK_ERROR":
    case "DOWNLOAD_ERROR":
      return {
        status: "error",
        version: event.type === "DOWNLOAD_ERROR" ? current.version : null,
        notes: event.type === "DOWNLOAD_ERROR" ? current.notes : null,
        progressPercent: 0,
        error: formatUpdaterError(event.error),
      };
    case "DOWNLOAD_START":
      if (current.status !== "available" && current.status !== "error") {
        return current;
      }
      return {
        ...current,
        status: "downloading",
        progressPercent: 0,
        error: null,
      };
    case "DOWNLOAD_PROGRESS": {
      if (current.status !== "downloading") return current;
      const pct = Math.max(0, Math.min(100, Number(event.percent) || 0));
      return {
        ...current,
        progressPercent: Math.max(current.progressPercent, pct),
      };
    }
    case "DOWNLOAD_DONE":
      if (current.status !== "downloading") return current;
      return {
        ...current,
        status: "ready",
        progressPercent: 100,
        error: null,
      };
    default:
      return current;
  }
}

export function hasActiveDownloadJobs(jobs) {
  return (
    Array.isArray(jobs) &&
    jobs.some(
      (j) =>
        j &&
        (j.status === "queued" ||
          j.status === "downloading" ||
          j.status === "merging")
    )
  );
}
