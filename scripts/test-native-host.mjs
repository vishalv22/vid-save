// Spawns the built vid-save-host binary, sends length-prefixed Native Messaging
// requests (ping + get_video_info for Big Buck Bunny), parses framed responses,
// and prints real results.
//
// Usage: node scripts/test-native-host.mjs [path-to-vid-save-host.exe]

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const TEST_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
const DEFAULT_HOST_PATHS = [
  path.join(REPO_ROOT, "target", "release", "vid-save-host.exe"),
  path.join(REPO_ROOT, "target", "debug", "vid-save-host.exe"),
];

const hostPath =
  process.argv[2] || DEFAULT_HOST_PATHS.find((p) => fs.existsSync(p));

if (!hostPath || !fs.existsSync(hostPath)) {
  console.error(
    "vid-save-host.exe not found. Build it first (e.g. cargo build --release -p vid-save-host) or pass its path."
  );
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
      if (waiters.length > 0) {
        waiters.shift().resolve(parsed);
      } else {
        queue.push(parsed);
      }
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

console.log(`Spawning host: ${hostPath}`);
const child = spawn(hostPath, [], { stdio: ["pipe", "pipe", "pipe"] });
let stderrOutput = "";
child.stderr.on("data", (chunk) => {
  stderrOutput += chunk.toString("utf8");
});

const readNext = createFrameReader(child.stdout);

try {
  // 1. Ping
  child.stdin.write(encodeFrame({ id: "ping-1", type: "ping" }));
  const pingResp = await readNext(5000);
  console.log("PING RESPONSE:", JSON.stringify(pingResp));
  if (!pingResp.ok) {
    throw new Error(`Ping failed: ${pingResp.error}`);
  }

  // 2. Real get_video_info
  child.stdin.write(
    encodeFrame({ id: "info-1", type: "get_video_info", url: TEST_URL })
  );
  const infoResp = await readNext(70000);
  if (!infoResp.ok) {
    console.error("GET_VIDEO_INFO ERROR:", infoResp.error);
    process.exitCode = 1;
  } else {
    const info = infoResp.result;
    console.log("TITLE:", info.title);
    console.log("VIDEO_OPTIONS:", info.video_options.length);
    console.log("AUDIO_OPTIONS:", info.audio_options.length);
    console.log("DEFAULT_VIDEO:", JSON.stringify(info.video_options[0] ?? null));
    console.log("DEFAULT_AUDIO:", JSON.stringify(info.audio_options[0] ?? null));
  }
} finally {
  child.stdin.end();
  await new Promise((resolve) => child.once("close", resolve));
  if (stderrOutput.trim()) {
    console.log("HOST STDERR:", stderrOutput.trim());
  }
}
