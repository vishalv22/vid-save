// Generates crisp PNG icons (16, 32, 48, 128 px) for the vid-save extension
// using only Node.js built-in modules (no external dependencies or artwork).
//
// Design: dark rounded square with subtle border and a violet download arrow.
//
// Usage: node scripts/generate-extension-icons.mjs

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_DIR = path.resolve(__dirname, "..", "extension", "icons");
const SIZES = [16, 32, 48, 128];

// Palette
const BG_TOP = [22, 24, 34];       // #161822
const BG_BOTTOM = [13, 15, 22];    // #0d0f16
const BORDER = [58, 52, 86];       // subtle violet-tinted edge
const ARROW_TOP = [167, 139, 250]; // #a78bfa (violet-400)
const ARROW_BOT = [124, 58, 237];  // #7c3aed (violet-600)

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Signed distance to a rounded rectangle centered at (0, 0)
function sdRoundedBox(px, py, halfW, halfH, r) {
  const qx = Math.abs(px) - (halfW - r);
  const qy = Math.abs(py) - (halfH - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

// Signed distance to a downward-pointing triangle defined in normalized [0,1] coords
function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function inDownloadArrow(u, v) {
  // Shaft: centered vertical bar
  const inShaft = u >= 0.41 && u <= 0.59 && v >= 0.21 && v <= 0.52;
  // Arrowhead: crisp downward triangle
  const inHead = pointInTriangle(u, v, 0.25, 0.47, 0.75, 0.47, 0.5, 0.73);
  // Tray line underneath arrow
  const inTray = u >= 0.26 && u <= 0.74 && v >= 0.77 && v <= 0.855;
  return inShaft || inHead || inTray;
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const sup = size <= 32 ? 8 : 4; // supersampling for crisp edges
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
      if (aAcc === 0) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
      } else {
        buf[idx] = Math.round(rAcc / aAcc);
        buf[idx + 1] = Math.round(gAcc / aAcc);
        buf[idx + 2] = Math.round(bAcc / aAcc);
        buf[idx + 3] = Math.round(aAcc * invSupSq * 255);
      }
    }
  }
  return buf;
}

// Minimal PNG encoder (CRC32 + IHDR/IDAT/IEND chunks)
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
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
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

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const rgba = renderIcon(size);
  const png = encodePng(size, size, rgba);
  const outPath = path.join(OUT_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${png.length} bytes)`);
}
