// Native Messaging data provider for the vid-save extension popup.
// Talks to the local Rust host binary registered under "com.vidsave.host".

const NATIVE_HOST_NAME = "com.vidsave.host";
const FETCH_TIMEOUT_MS = 70_000;
const HOST_NOT_INSTALLED_MSG =
  "vid-save app is not installed yet. Run the installer, then try again.";

let requestCounter = 0;

function nextRequestId() {
  requestCounter += 1;
  return `req-${Date.now()}-${requestCounter}`;
}

function mapNativeDisconnectError(rawMessage) {
  const lower = (rawMessage || "").toLowerCase();
  if (
    lower.includes("not found") ||
    lower.includes("no such native") ||
    lower.includes("failed to start native messaging host")
  ) {
    return HOST_NOT_INSTALLED_MSG;
  }
  if (lower.includes("forbidden")) {
    return "vid-save native host rejected this extension ID. Re-run the installer, then try again.";
  }
  if (rawMessage && rawMessage.trim()) {
    return rawMessage.trim();
  }
  return HOST_NOT_INSTALLED_MSG;
}

/**
 * Fetches normalized video metadata matching docs/METADATA_CONTRACT.md
 * via Chrome Native Messaging to com.vidsave.host.
 */
export function fetchVideoInfo(url) {
  return new Promise((resolve, reject) => {
    const id = nextRequestId();
    let settled = false;
    let port = null;
    let timer = null;

    function finish(fn, value) {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (port) {
        try {
          port.disconnect();
        } catch {
          // Ignore disconnect errors after settlement.
        }
        port = null;
      }
      fn(value);
    }

    timer = setTimeout(() => {
      finish(
        reject,
        new Error("Timed out after 70 seconds waiting for vid-save host.")
      );
    }, FETCH_TIMEOUT_MS);

    try {
      port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finish(reject, new Error(mapNativeDisconnectError(msg)));
      return;
    }

    port.onMessage.addListener((message) => {
      if (!message || typeof message !== "object") {
        finish(reject, new Error("Received an invalid response from vid-save host."));
        return;
      }
      if (message.id && message.id !== id) {
        return;
      }
      if (message.ok === true) {
        finish(resolve, message.result);
      } else {
        finish(
          reject,
          new Error(message.error || "vid-save host returned an unknown error.")
        );
      }
    });

    port.onDisconnect.addListener(() => {
      const lastError = chrome.runtime?.lastError?.message ?? "";
      finish(reject, new Error(mapNativeDisconnectError(lastError)));
    });

    try {
      port.postMessage({
        id,
        type: "get_video_info",
        url,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finish(reject, new Error(mapNativeDisconnectError(msg)));
    }
  });
}

/**
 * Download execution is not wired up yet in Milestone 4A.
 * Milestone 4B will implement real job handoff to the desktop app here.
 */
export async function sendDownloadJob(_job) {
  throw new Error(
    "Downloading is not wired up yet. Real downloads arrive in Milestone 4B."
  );
}
