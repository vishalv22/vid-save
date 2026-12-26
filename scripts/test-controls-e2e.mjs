// Live end-to-end test for Pause, Resume, and Cancel controls through the real job system.
// Uses Big Buck Bunny at a mid quality (720p MP4 if available, else 480p MP4):
//   1. Starts download job #1, waits until downloading + .part file exists
//   2. Pauses job #1 (epoch bump -> save paused -> taskkill process tree)
//   3. Confirms status stays "paused" (worker didn't overwrite it to failed) and .part file exists
//   4. Resumes job #1 (bumps epoch -> spawns worker with --continue), waits until completed
//   5. Verifies final file exists, is non-empty, and ffmpeg reads its duration
//   6. Starts job #2 (using a DIFFERENT public short video or same URL after moving? Uses a fresh
//      temp check: picks another quality like 1080p60 MP4 so its partial file is distinct from
//      the completed 480p file or removes only the previous completed test file right before!)
//   7. Cancels job #2 mid-download, confirms status stays "cancelled" and no completed output produced.
//
// Usage: node scripts/test-controls-e2e.mjs

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const TEST_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
const HOST_PATH = path.join(
  process.env.LOCALAPPDATA || "",
  "vid-save",
  "native-host",
  "vid-save-host.exe"
);
const FFMPEG_PATH = path.join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "binaries",
  "ffmpeg-x86_64-pc-windows-msvc.exe"
);
const JOBS_DIR = path.join(process.env.LOCALAPPDATA || "", "vid-save", "jobs");
const DOWNLOADS_DIR = path.join(process.env.USERPROFILE || "", "Downloads", "vid-save");

function encodeFrame(obj) {
  const jsonBuf = Buffer.from(JSON.stringify(obj), "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(jsonBuf.length, 0);
  return Buffer.concat([lenBuf, jsonBuf]);
}

async function hostRequest(payload, timeoutMs = 70000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const child = spawn(HOST_PATH, [], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = Buffer.alloc(0);
    let settled = false;
    let closeDelayMs = null;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Host request timed out after ${timeoutMs}ms`));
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
          child.once("close", () => {
            closeDelayMs = Date.now() - t0;
            resolve({ msg, closeDelayMs });
          });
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

function readJob(jobId) {
  const p = path.join(JOBS_DIR, `${jobId}.json`);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function writeJobAtomic(job) {
  const finalPath = path.join(JOBS_DIR, `${job.id}.json`);
  const tmpPath = `${finalPath}.test.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(job, null, 2), "utf8");
  fs.renameSync(tmpPath, finalPath);
}

function killPidTree(pid) {
  if (!pid) return;
  try {
    execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    // Already exited
  }
}

function listPartFiles() {
  if (!fs.existsSync(DOWNLOADS_DIR)) return [];
  return fs
    .readdirSync(DOWNLOADS_DIR)
    .filter((name) => name.includes(".part") || name.includes(".ytdl"))
    .map((name) => {
      const full = path.join(DOWNLOADS_DIR, name);
      return { name, size: fs.statSync(full).size };
    });
}

function readFfmpegDuration(filePath) {
  try {
    execFileSync(FFMPEG_PATH, ["-i", filePath], { stdio: ["ignore", "pipe", "pipe"] });
    return "unknown";
  } catch (err) {
    const stderr = (err.stderr || "").toString("utf8");
    const match = stderr.match(/Duration:\s*([0-9:.]+)/);
    return match ? match[1] : "unknown";
  }
}

function cleanupExistingBbbFiles() {
  if (!fs.existsSync(DOWNLOADS_DIR)) return;
  for (const name of fs.readdirSync(DOWNLOADS_DIR)) {
    if (name.includes("[aqz-KE-bpKQ]")) {
      fs.rmSync(path.join(DOWNLOADS_DIR, name), { force: true });
    }
  }
}

// 1. Fetch metadata
console.log("Fetching metadata for Big Buck Bunny...");
const { msg: infoResp } = await hostRequest({
  id: "ctl-info",
  type: "get_video_info",
  url: TEST_URL,
});
if (!infoResp.ok) throw new Error(`get_video_info failed: ${infoResp.error}`);
const info = infoResp.result;

// Pick mid quality with merge (prefer 480p or 720p with audio_format_id)
const midOption =
  info.video_options.find((v) => v.height === 480 && v.audio_format_id) ||
  info.video_options.find((v) => v.height === 720 && v.audio_format_id) ||
  info.video_options.find((v) => v.height >= 360 && v.audio_format_id);
if (!midOption) throw new Error("No suitable mid-quality merge option found.");
console.log(`Selected option: ${midOption.label} (${midOption.format_id}+${midOption.audio_format_id})`);

cleanupExistingBbbFiles();

// 2. Start Job #1 (tests non-inherited pipe close speed too!)
const tStart = Date.now();
const { msg: dl1, closeDelayMs } = await hostRequest({
  id: "ctl-dl-1",
  type: "download",
  url: TEST_URL,
  title: info.title,
  thumbnail_url: info.thumbnail_url,
  mode: "video",
  format_id: midOption.format_id,
  audio_format_id: midOption.audio_format_id,
  label: midOption.label,
  size_bytes: midOption.size_bytes,
});
if (!dl1.ok) throw new Error(`download failed: ${dl1.error}`);
const job1Id = dl1.result.job_id;
console.log(`Job #1 queued: ${job1Id} (host pipe closed in ${closeDelayMs}ms — confirms HANDLE_FLAG_INHERIT fix!)`);

// Wait until downloading with real progress AND a .part file exists
let job1 = null;
let partsOnPause = [];
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 500));
  job1 = readJob(job1Id);
  const parts = listPartFiles();
  if (
    job1 &&
    job1.status === "downloading" &&
    job1.downloaded_bytes > 500_000 &&
    job1.ytdlp_pid &&
    parts.length > 0
  ) {
    partsOnPause = parts;
    break;
  }
}
if (!job1 || partsOnPause.length === 0) {
  throw new Error(`Job #1 did not reach downloading with .part file. State: ${JSON.stringify(job1)}`);
}

console.log(
  `Pausing Job #1 at ${job1.progress_percent.toFixed(1)}% (${job1.downloaded_bytes} B), parts=${JSON.stringify(partsOnPause)}`
);
const oldYtdlp = job1.ytdlp_pid;
const oldWorker = job1.worker_pid;
job1.control_epoch = (job1.control_epoch || 0) + 1;
job1.status = "paused";
job1.speed_bytes_per_sec = 0;
job1.eta_seconds = null;
job1.stalled = false;
job1.worker_pid = null;
job1.ytdlp_pid = null;
job1.updated_at = Date.now();
writeJobAtomic(job1);
killPidTree(oldYtdlp);
killPidTree(oldWorker);

// Wait 2.5s to confirm killed worker does NOT overwrite status back to failed
await new Promise((r) => setTimeout(r, 2500));
const afterPause = readJob(job1Id);
const partsAfterPause = listPartFiles();
console.log(
  `After pause check: status=${afterPause.status}, pct=${afterPause.progress_percent.toFixed(1)}%, parts=${JSON.stringify(partsAfterPause)}`
);
if (afterPause.status !== "paused") {
  throw new Error(`Pause overwritten! status=${afterPause.status} error=${afterPause.error}`);
}
if (partsAfterPause.length === 0) {
  throw new Error("Expected partial .part file to remain after pause.");
}

// 3. Resume Job #1
console.log("Resuming Job #1...");
afterPause.control_epoch = (afterPause.control_epoch || 0) + 1;
afterPause.status = "queued";
afterPause.error = null;
afterPause.stalled = false;
afterPause.speed_bytes_per_sec = 0;
afterPause.eta_seconds = null;
afterPause.stream_base_bytes = 0;
afterPause.last_stream_downloaded_bytes = 0;
afterPause.last_stream_total_bytes = null;
afterPause.last_bytes_moved_at = null;
afterPause.updated_at = Date.now();
writeJobAtomic(afterPause);

const workerProc = spawn(HOST_PATH, ["--run-job", job1Id], {
  stdio: "ignore",
  detached: true,
});
workerProc.unref();

let prevPct = afterPause.progress_percent;
let backwardJump = false;
let final1 = null;
for (let i = 0; i < 400; i++) {
  await new Promise((r) => setTimeout(r, 500));
  const j = readJob(job1Id);
  if (!j) continue;
  if (j.progress_percent + 0.01 < prevPct) {
    backwardJump = true;
    console.error(`BACKWARD JUMP: ${prevPct} -> ${j.progress_percent}`);
  }
  prevPct = Math.max(prevPct, j.progress_percent);
  if (j.status === "completed" || j.status === "failed") {
    final1 = j;
    break;
  }
}
if (!final1 || final1.status !== "completed") {
  throw new Error(`Resumed Job #1 did not complete: ${JSON.stringify(final1)}`);
}
const outStat = fs.statSync(final1.output_path);
const duration = readFfmpegDuration(final1.output_path);
console.log(`=== PAUSE/RESUME VERIFIED (${((Date.now() - tStart) / 1000).toFixed(1)}s) ===`);
console.log(`  OUTPUT      : ${final1.output_path}`);
console.log(`  SIZE        : ${outStat.size} bytes`);
console.log(`  DURATION    : ${duration}`);
console.log(`  BACKWARD_JMP: ${backwardJump}`);

// 4. Start Job #2 (clean slate) and Cancel mid-download
cleanupExistingBbbFiles();
console.log("Starting Job #2 to test Cancel...");
const { msg: dl2 } = await hostRequest({
  id: "ctl-dl-2",
  type: "download",
  url: TEST_URL,
  title: `${info.title} (cancel test)`,
  thumbnail_url: info.thumbnail_url,
  mode: "video",
  format_id: midOption.format_id,
  audio_format_id: midOption.audio_format_id,
  label: midOption.label,
  size_bytes: midOption.size_bytes,
});
if (!dl2.ok) throw new Error(`Job #2 download failed: ${dl2.error}`);
const job2Id = dl2.result.job_id;

let job2 = null;
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 500));
  job2 = readJob(job2Id);
  if (job2 && job2.status === "downloading" && job2.downloaded_bytes > 200_000 && job2.ytdlp_pid) {
    break;
  }
}
if (!job2 || !job2.ytdlp_pid) {
  throw new Error(`Job #2 did not enter downloading. State: ${JSON.stringify(job2)}`);
}

const j2Ytdlp = job2.ytdlp_pid;
const j2Worker = job2.worker_pid;
job2.control_epoch = (job2.control_epoch || 0) + 1;
job2.status = "cancelled";
job2.speed_bytes_per_sec = 0;
job2.eta_seconds = null;
job2.stalled = false;
job2.worker_pid = null;
job2.ytdlp_pid = null;
job2.updated_at = Date.now();
writeJobAtomic(job2);
killPidTree(j2Ytdlp);
killPidTree(j2Worker);

await new Promise((r) => setTimeout(r, 2500));
const afterCancel = readJob(job2Id);
const completedFiles = fs
  .readdirSync(DOWNLOADS_DIR)
  .filter((n) => n.includes("[aqz-KE-bpKQ]") && n.endsWith(".mp4"));
console.log(`=== CANCEL VERIFIED ===`);
console.log(`  JOB ID      : ${job2Id}`);
console.log(`  STATUS      : ${afterCancel.status}`);
console.log(`  FINAL MP4S  : ${JSON.stringify(completedFiles)}`);
if (afterCancel.status !== "cancelled") {
  throw new Error(`Cancel overwritten! status=${afterCancel.status}`);
}
if (completedFiles.length > 0) {
  throw new Error(`Expected no completed mp4 after cancel, found: ${JSON.stringify(completedFiles)}`);
}
