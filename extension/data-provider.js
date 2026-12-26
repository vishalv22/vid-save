// Native Messaging data provider for the vid-save extension popup.
// Talks to the local Rust host binary registered under "com.vidsave.host".

import {
  extractNetscapeCookies,
  getCookieDomainsForUrl,
} from "./popup-logic.js";

const NATIVE_HOST_NAME = "com.vidsave.host";
const FETCH_TIMEOUT_MS = 70_000;
const DOWNLOAD_TIMEOUT_MS = 15_000;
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

function sendNativeMessage(payload, timeoutMs) {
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
      const secs = Math.round(timeoutMs / 1000);
      finish(
        reject,
        new Error(`Timed out after ${secs} seconds waiting for vid-save host.`)
      );
    }, timeoutMs);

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
      port.postMessage({ id, ...payload });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finish(reject, new Error(mapNativeDisconnectError(msg)));
    }
  });
}

/**
 * Asks the native host for its current settings state via `ping`.
 * When `use_browser_cookies` is false (default), no cookies are ever read or sent.
 */
async function shouldAttachBrowserCookies() {
  try {
    const info = await sendNativeMessage({ type: "ping" }, 5_000);
    return Boolean(info && info.use_browser_cookies === true);
  } catch {
    return false;
  }
}

async function readSiteCookiesIfEnabled(url) {
  if (!chrome.cookies || typeof chrome.cookies.getAll !== "function") {
    return null;
  }
  const enabled = await shouldAttachBrowserCookies();
  if (!enabled) {
    return null;
  }
  const domains = getCookieDomainsForUrl(url);
  if (domains.length === 0) {
    return null;
  }
  const collected = [];
  for (const domain of domains) {
    try {
      const items = await chrome.cookies.getAll({ domain });
      if (Array.isArray(items)) {
        collected.push(...items);
      }
    } catch {
      // Skip domains without permission or unavailable stores.
    }
  }
  const normalized = extractNetscapeCookies(collected);
  return normalized.length > 0 ? normalized : null;
}

/**
 * Fetches normalized video metadata matching docs/METADATA_CONTRACT.md
 * via Chrome Native Messaging to com.vidsave.host.
 */
export async function fetchVideoInfo(url) {
  const cookies = await readSiteCookiesIfEnabled(url);
  const payload = cookies
    ? { type: "get_video_info", url, cookies }
    : { type: "get_video_info", url };
  return sendNativeMessage(payload, FETCH_TIMEOUT_MS);
}

/**
 * Queues a real download job via Chrome Native Messaging to com.vidsave.host.
 * Resolves with `{ job_id, status: "queued" }` immediately once queued.
 */
export async function sendDownloadJob(job) {
  const cookies = await readSiteCookiesIfEnabled(job.url);
  const payload = cookies
    ? { type: "download", ...job, cookies }
    : { type: "download", ...job };
  return sendNativeMessage(payload, DOWNLOAD_TIMEOUT_MS);
}

/**
 * Launches (or focuses via single-instance) the vid-save desktop app.
 */
export function openDesktopApp() {
  return sendNativeMessage({ type: "open_app" }, 10_000);
}
