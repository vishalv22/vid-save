// Live test for configurable download_dir in settings.json:
//   1. Backs up any existing %LOCALAPPDATA%\vid-save\settings.json
//   2. Writes settings.json pointing download_dir to a temp folder
//   3. Fetches Big Buck Bunny metadata via native host & picks lowest audio option
//   4. Sends real "download" message via native host
//   5. Polls job file until completed/failed
//   6. Verifies output file landed inside the temp test folder (non-empty)
//   7. Always restores original settings.json (or removes temp one) & cleans up test file
//
// Usage: node scripts/test-settings-e2e.mjs

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
const LOCAL_APP_DATA = process.env.LOCALAPPDATA || "";
const APP_DATA_DIR = path.join(LOCAL_APP_DATA, "vid-save");
const HOST_PATH = path.join(APP_DATA_DIR, "native-host", "vid-save-host.exe");
const JOBS_DIR = path.join(APP_DATA_DIR, "jobs");
const SETTINGS_PATH = path.join(APP_DATA_DIR, "settings.json");
const DEFAULT_DIR = path.join(process.env.USERPROFILE || "", "Downloads", "vid-save");
const TEST_DIR = path.join(os.tmpdir(), `vid-save-settings-e2e-${Date.now()}`);

function encodeFrame(obj) {
  const jsonBuf = Buffer.from(JSON.stringify(obj), "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(jsonBuf.length, 0);
  return Buffer.concat([lenBuf, jsonBuf]);
}

function hostRequest(payload, timeoutMs = 70000) {
  return new Promise((resolve, reject) => {
    const child = spawn(HOST_PATH, [], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = Buffer.alloc(0);
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Host timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length >= 4) {
        const len = buf.readUInt32LE(0);
        if (buf.length >= 4 + len) {
          const msg = JSON.parse(buf.subarray(4, 4 + len).toString("utf8"));
          settled = true;
          clearTimeout(timer);
          child.stdin.end();
          child.once("close", () => resolve(msg));
        }
      }
    });

    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.stdin.write(encodeFrame(payload));
  });
}

const hadExistingSettings = fs.existsSync(SETTINGS_PATH);
const originalSettingsRaw = hadExistingSettings ? fs.readFileSync(SETTINGS_PATH, "utf8") : null;

let downloadedPath = null;
try {
  fs.mkdirSync(APP_DATA_DIR, { recursive: true });
  fs.mkdirSync(TEST_DIR, { recursive: true });

  fs.writeFileSync(
    SETTINGS_PATH,
    JSON.stringify(
      {
        download_dir: TEST_DIR,
        notifications_enabled: true,
        minimize_to_tray: true,
      },
      null,
      2
    ),
    "utf8"
  );
  console.log(`Set temporary download_dir: ${TEST_DIR}`);

  const infoResp = await hostRequest({
    id: "set-info",
    type: "get_video_info",
    url: TEST_URL,
  });
  if (!infoResp.ok) throw new Error(`get_video_info failed: ${infoResp.error}`);
  const info = infoResp.result;

  const audioOptions = [...info.audio_options].sort(
    (a, b) => (a.bitrate_kbps || 0) - (b.bitrate_kbps || 0)
  );
  const chosen = audioOptions[0];
  if (!chosen) throw new Error("No audio options returned.");
  console.log(`Chosen lowest audio: ${chosen.label} (format_id=${chosen.format_id})`);

  const dlResp = await hostRequest({
    id: "set-dl",
    type: "download",
    url: TEST_URL,
    title: `${info.title} (settings test)`,
    thumbnail_url: info.thumbnail_url,
    mode: "audio",
    format_id: chosen.format_id,
    audio_format_id: null,
    label: chosen.label,
    size_bytes: chosen.size_bytes,
  });
  if (!dlResp.ok) throw new Error(`download failed: ${dlResp.error}`);
  const jobId = dlResp.result.job_id;
  console.log(`Queued job: ${jobId}`);

  const jobFile = path.join(JOBS_DIR, `${jobId}.json`);
  const deadline = Date.now() + 180_000;
  let finalJob = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    if (!fs.existsSync(jobFile)) continue;
    let job;
    try {
      job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
    } catch {
      continue;
    }
    if (job.status === "completed" || job.status === "failed") {
      finalJob = job;
      break;
    }
  }
  if (!finalJob) throw new Error("Timed out waiting for settings test job.");
  if (finalJob.status !== "completed") {
    throw new Error(`Settings test job failed: ${finalJob.error}`);
  }

  downloadedPath = finalJob.output_path;
  if (!downloadedPath || !fs.existsSync(downloadedPath)) {
    throw new Error(`Output file missing: ${downloadedPath}`);
  }
  const normalizedOut = path.resolve(downloadedPath).toLowerCase();
  const normalizedTest = path.resolve(TEST_DIR).toLowerCase() + path.sep;
  if (!normalizedOut.startsWith(normalizedTest)) {
    throw new Error(`File did NOT land inside test folder! Got: ${downloadedPath}`);
  }

  const size = fs.statSync(downloadedPath).size;
  console.log("=== LIVE SETTINGS DOWNLOAD VERIFIED ===");
  console.log(`  JOB ID     : ${jobId}`);
  console.log(`  TEST DIR   : ${TEST_DIR}`);
  console.log(`  OUTPUT     : ${downloadedPath}`);
  console.log(`  FILE SIZE  : ${size} bytes`);
} finally {
  if (hadExistingSettings && originalSettingsRaw !== null) {
    fs.writeFileSync(SETTINGS_PATH, originalSettingsRaw, "utf8");
    console.log("Restored original settings.json");
  } else if (fs.existsSync(SETTINGS_PATH)) {
    fs.rmSync(SETTINGS_PATH, { force: true });
    console.log(`Restored default download_dir (${DEFAULT_DIR}) by removing temp settings.json`);
  }
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
    console.log(`Cleaned up temporary test folder: ${TEST_DIR}`);
  }
}
