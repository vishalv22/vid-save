// Generates all Tauri Windows desktop app icons (including multi-resolution icon.ico)
// using the exact same vid-save visual identity as scripts/generate-extension-icons.mjs
// (dark rounded square + violet download arrow). Zero external dependencies.
//
// Usage: node scripts/generate-app-icons.mjs

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_DIR = path.resolve(
  __dirname,
  "..",
  "apps",
  "desktop",
  "src-tauri",
  "icons"
);

// Palette (matches scripts/generate-extension-icons.mjs)
const BG_TOP = [22, 24, 34];       // #161822
const BG_BOTTOM = [13, 15, 22];    // #0d0f16
const BORDER = [58, 52, 86];       // subtle violet-tinted edge
const ARROW_TOP = [167, 139, 250]; // #a78bfa
const ARROW_BOT = [124, 58, 237];  // #7c3aed

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sdRoundedBox(px, py, halfW, halfH, r) {
  const qx = Math.abs(px) - (halfW - r);
  const qy = Math.abs(py) - (halfH - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function inDownloadArrow(u, v) {
  const inShaft = u >= 0.41 && u <= 0.59 && v >= 0.21 && v <= 0.52;
  const inHead = pointInTriangle(u, v, 0.25, 0.47, 0.75, 0.47, 0.5, 0.73);
  const inTray = u >= 0.26 && u <= 0.74 && v >= 0.77 && v <= 0.855;
  return inShaft || inHead || inTray;
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const sup = size <= 32 ? 8 : size <= 128 ? 4 : 2;
  const invSup = 1 / sup;
  const invSupSq = invSup * invSup;
  const half = 0.46;
  const radius = 0.12;
  const borderWidth = size <= 16 ? 0.045 : 0.032;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < sup; sy++) {
        for (let sx = 0; sx < sup; sx++) {
          const u = (x + (sx + 0.5) * invSup) / size;
          const v = (y + (sy + 0.5) * invSup) / size;
          const d = sdRoundedBox(u - 0.5, v - 0.5, half, half, radius);
          if (d > 0) continue;

          let r;
          let g;
          let b;
          if (inDownloadArrow(u, v)) {
            const t = clamp01((v - 0.21) / 0.65);
            r = lerp(ARROW_TOP[0], ARROW_BOT[0], t);
            g = lerp(ARROW_TOP[1], ARROW_BOT[1], t);
            b = lerp(ARROW_TOP[2], ARROW_BOT[2], t);
          } else if (d > -borderWidth) {
            r = BORDER[0];
            g = BORDER[1];
            b = BORDER[2];
          } else {
            const t = clamp01(v);
            r = lerp(BG_TOP[0], BG_BOTTOM[0], t);
            g = lerp(BG_TOP[1], BG_BOTTOM[1], t);
            b = lerp(BG_TOP[2], BG_BOTTOM[2], t);
          }

          rAcc += r;
          gAcc += g;
          bAcc += b;
          aAcc += 1;
        }
      }

      const idx = (y * size + x) * 4;
      if (aAcc > 0) {
        buf[idx] = Math.round(rAcc / aAcc);
        buf[idx + 1] = Math.round(gAcc / aAcc);
        buf[idx + 2] = Math.round(bAcc / aAcc);
        buf[idx + 3] = Math.round(aAcc * invSupSq * 255);
      }
    }
  }
  return buf;
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

// Multi-resolution Windows ICO containing PNG-encoded icon images (supported on Vista+).
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;

  for (const { size, png } of entries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0; // palette count
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const cache = new Map();
function getPng(size) {
  if (!cache.has(size)) {
    cache.set(size, encodePng(size, renderIcon(size)));
  }
  return cache.get(size);
}

const pngTargets = [
  ["32x32.png", 32],
  ["128x128.png", 128],
  ["128x128@2x.png", 256],
  ["icon.png", 512],
  ["Square30x30Logo.png", 30],
  ["Square44x44Logo.png", 44],
  ["Square71x71Logo.png", 71],
  ["Square89x89Logo.png", 89],
  ["Square107x107Logo.png", 107],
  ["Square142x142Logo.png", 142],
  ["Square150x150Logo.png", 150],
  ["Square284x284Logo.png", 284],
  ["Square310x310Logo.png", 310],
  ["StoreLogo.png", 50],
];

for (const [filename, size] of pngTargets) {
  const png = getPng(size);
  const outPath = path.join(OUT_DIR, filename);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${filename} (${size}x${size}, ${png.length} bytes)`);
}

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const ico = encodeIco(icoSizes.map((size) => ({ size, png: getPng(size) })));
const icoPath = path.join(OUT_DIR, "icon.ico");
fs.writeFileSync(icoPath, ico);
console.log(`Generated icon.ico (${icoSizes.join(", ")} px, ${ico.length} bytes)`);
