// End-to-end download test through the Chrome Native Messaging protocol.
// 1. Spawns vid-save-host.exe
// 2. Sends get_video_info for Big Buck Bunny
// 3. Picks the lowest video option >= 360p that has an audio_format_id (tests real ffmpeg merge!)
// 4. Sends "download" native message
// 5. Polls %LOCALAPPDATA%\vid-save\jobs\<job_id>.json until completed or failed
// 6. Verifies the output file exists, is non-empty, and reads its duration with ffmpeg.exe
//
// Usage: node scripts/test-download-e2e.mjs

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

if (!fs.existsSync(HOST_PATH)) {
  console.error(`Installed host not found at ${HOST_PATH}. Run scripts/install-native-host.ps1 first.`);
  process.exit(1);
}
if (!fs.existsSync(FFMPEG_PATH)) {
  console.error(`ffmpeg sidecar not found at ${FFMPEG_PATH}. Run scripts/fetch-ffmpeg.ps1 first.`);
  process.exit(1);
}

function encodeFrame(obj) {
  const jsonBuf = Buffer.from(JSON.stringify(obj), "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(jsonBuf.length, 0);
  return Buffer.concat([lenBuf, jsonBuf]);
}

function createFrameReader(stream) {
  let buffer = Buffer.alloc(0);
  const queue = [];
  const waiters = [];
  let closedError = null;

  function flush() {
    while (buffer.length >= 4) {
      const msgLen = buffer.readUInt32LE(0);
      if (buffer.length < 4 + msgLen) break;
      const body = buffer.subarray(4, 4 + msgLen).toString("utf8");
      buffer = buffer.subarray(4 + msgLen);
      const parsed = JSON.parse(body);
      if (waiters.length > 0) waiters.shift().resolve(parsed);
      else queue.push(parsed);
    }
  }

  stream.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    try {
      flush();
    } catch (err) {
      closedError = err;
      while (waiters.length > 0) waiters.shift().reject(err);
    }
  });

  stream.on("end", () => {
    closedError = closedError || new Error("Host closed stdout unexpectedly.");
    while (waiters.length > 0) waiters.shift().reject(closedError);
  });

  return function readNext(timeoutMs = 70000) {
    if (queue.length > 0) return Promise.resolve(queue.shift());
    if (closedError) return Promise.reject(closedError);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for host response after ${timeoutMs}ms.`));
      }, timeoutMs);
      waiters.push({
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
  };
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

console.log(`Spawning installed host: ${HOST_PATH}`);
const child = spawn(HOST_PATH, [], { stdio: ["pipe", "pipe", "pipe"] });
const readNext = createFrameReader(child.stdout);

let jobId = null;
let chosenOption = null;

try {
  // 1. Fetch metadata
  child.stdin.write(encodeFrame({ id: "e2e-info", type: "get_video_info", url: TEST_URL }));
  const infoResp = await readNext(70000);
  if (!infoResp.ok) {
    throw new Error(`get_video_info failed: ${infoResp.error}`);
  }
  const info = infoResp.result;
  console.log(`TITLE: ${info.title}`);

  // 2. Pick lowest video option >= 360p that requires ffmpeg merging (has audio_format_id)
  const candidates = info.video_options.filter(
    (v) => v.height >= 360 && Boolean(v.audio_format_id)
  );
  candidates.sort((a, b) => a.height - b.height || (a.fps || 0) - (b.fps || 0));
  chosenOption = candidates[0];
  if (!chosenOption) {
    throw new Error("No video option >= 360p with audio_format_id found to test merging.");
  }
  console.log(
    `CHOSEN: ${chosenOption.label} (format_id=${chosenOption.format_id}, audio_format_id=${chosenOption.audio_format_id})`
  );

  // 3. Send download message
  child.stdin.write(
    encodeFrame({
      id: "e2e-dl",
      type: "download",
      url: TEST_URL,
      title: info.title,
      thumbnail_url: info.thumbnail_url,
      mode: "video",
      format_id: chosenOption.format_id,
      audio_format_id: chosenOption.audio_format_id,
      label: chosenOption.label,
      size_bytes: chosenOption.size_bytes,
    })
  );
  const dlResp = await readNext(15000);
  if (!dlResp.ok) {
    throw new Error(`download request rejected: ${dlResp.error}`);
  }
  jobId = dlResp.result.job_id;
  console.log(`QUEUED JOB ID: ${jobId}`);
} finally {
  // Close host stdin right away — confirms detached worker survives host exit!
  child.stdin.end();
  await new Promise((resolve) => child.once("exit", resolve));
}

// 4. Poll job file until completed or failed (up to 5 minutes)
const jobFile = path.join(JOBS_DIR, `${jobId}.json`);
const deadline = Date.now() + 300_000;
let lastStatus = "";
let finalJob = null;

while (Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  if (!fs.existsSync(jobFile)) continue;
  let job;
  try {
    job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
  } catch {
    continue;
  }
  const line = `${job.status} (${(job.progress_percent || 0).toFixed(1)}%)`;
  if (line !== lastStatus) {
    console.log(`  JOB STATUS: ${line}`);
    lastStatus = line;
  }
  if (job.status === "completed" || job.status === "failed") {
    finalJob = job;
    break;
  }
}

if (!finalJob) {
  console.error(`Timed out waiting for job ${jobId} to finish.`);
  process.exit(1);
}

if (finalJob.status === "failed") {
  console.error(`JOB FAILED: ${finalJob.error}`);
  process.exit(1);
}

const outPath = finalJob.output_path;
if (!outPath || !fs.existsSync(outPath)) {
  console.error(`Job completed but output file missing: ${outPath}`);
  process.exit(1);
}

const stat = fs.statSync(outPath);
if (stat.size <= 0) {
  console.error(`Output file is empty: ${outPath}`);
  process.exit(1);
}

const duration = readFfmpegDuration(outPath);
console.log("=== END-TO-END DOWNLOAD VERIFIED ===");
console.log(`  JOB ID    : ${jobId}`);
console.log(`  LABEL     : ${chosenOption.label}`);
console.log(`  FILE PATH : ${outPath}`);
console.log(`  FILE SIZE : ${stat.size} bytes`);
console.log(`  DURATION  : ${duration}`);
