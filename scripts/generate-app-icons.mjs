// Syncs all Tauri Windows desktop app icons and the in-app logo from the
// committed source icon pack at assets/icons/app/ (rounded-square V icon).
// Zero external dependencies.
//
// Usage: node scripts/generate-app-icons.mjs

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(REPO_ROOT, "assets", "icons", "app");
const OUT_DIR = path.join(REPO_ROOT, "apps", "desktop", "src-tauri", "icons");
const PUBLIC_LOGO_PATH = path.join(REPO_ROOT, "apps", "desktop", "public", "vid-save-logo.png");

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgba8(buffer) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(sig)) {
    throw new Error("Invalid PNG signature.");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "IEND") {
      break;
    }
  }

  if (bitDepth !== 8 || colorType !== 6 || width <= 0 || height <= 0) {
    throw new Error(
      `Unsupported PNG format (expected 8-bit RGBA, got bitDepth=${bitDepth}, colorType=${colorType}).`
    );
  }

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = 4;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;

    for (let x = 0; x < stride; x++) {
      const curr = raw[rowStart + x];
      const left = x >= bpp ? out[outStart + x - bpp] : 0;
      const up = y > 0 ? out[outStart - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[outStart - stride + x - bpp] : 0;
      let val;
      switch (filter) {
        case 0:
          val = curr;
          break;
        case 1:
          val = (curr + left) & 0xff;
          break;
        case 2:
          val = (curr + up) & 0xff;
          break;
        case 3:
          val = (curr + ((left + up) >>> 1)) & 0xff;
          break;
        case 4:
          val = (curr + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG filter type ${filter}.`);
      }
      out[outStart + x] = val;
    }
  }

  return { width, height, rgba: out };
}

function downsampleRgba(src, targetSize) {
  const { width: sw, height: sh, rgba } = src;
  const dst = Buffer.alloc(targetSize * targetSize * 4);
  const scaleX = sw / targetSize;
  const scaleY = sh / targetSize;

  for (let dy = 0; dy < targetSize; dy++) {
    const y0 = dy * scaleY;
    const y1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(y0);
    const iy1 = Math.min(sh, Math.ceil(y1));

    for (let dx = 0; dx < targetSize; dx++) {
      const x0 = dx * scaleX;
      const x1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(x0);
      const ix1 = Math.min(sw, Math.ceil(x1));

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let wSum = 0;

      for (let sy = iy0; sy < iy1; sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        for (let sx = ix0; sx < ix1; sx++) {
          const wx = Math.min(sx + 1, x1) - Math.max(sx, x0);
          const w = wx * wy;
          const idx = (sy * sw + sx) * 4;
          const a = rgba[idx + 3] / 255;
          rSum += rgba[idx] * a * w;
          gSum += rgba[idx + 1] * a * w;
          bSum += rgba[idx + 2] * a * w;
          aSum += a * w;
          wSum += w;
        }
      }

      const outIdx = (dy * targetSize + dx) * 4;
      if (aSum > 0 && wSum > 0) {
        dst[outIdx] = Math.round(rSum / aSum);
        dst[outIdx + 1] = Math.round(gSum / aSum);
        dst[outIdx + 2] = Math.round(bSum / aSum);
        dst[outIdx + 3] = Math.round((aSum / wSum) * 255);
      }
    }
  }

  return dst;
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

function copyExact(srcName, destPath) {
  const srcPath = path.join(SRC_DIR, srcName);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing source icon: ${srcPath}`);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.copyFileSync(srcPath, destPath);
  const stat = fs.statSync(destPath);
  console.log(`Copied ${srcName} -> ${path.relative(REPO_ROOT, destPath)} (${stat.size} bytes)`);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// Exact files from the committed source icon pack
const directCopies = [
  ["icon32.png", path.join(OUT_DIR, "32x32.png")],
  ["icon128.png", path.join(OUT_DIR, "128x128.png")],
  ["icon256.png", path.join(OUT_DIR, "128x128@2x.png")],
  ["icon512.png", path.join(OUT_DIR, "icon.png")],
  ["icon.ico", path.join(OUT_DIR, "icon.ico")],
  ["icon128.png", PUBLIC_LOGO_PATH],
];

for (const [srcName, destPath] of directCopies) {
  copyExact(srcName, destPath);
}

// Resample Windows Store / Tile PNGs from the 1024px source icon
const master = decodePngRgba8(fs.readFileSync(path.join(SRC_DIR, "icon1024.png")));
const resizedTargets = [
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

for (const [filename, size] of resizedTargets) {
  const rgba = downsampleRgba(master, size);
  const png = encodePng(size, rgba);
  const outPath = path.join(OUT_DIR, filename);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${filename} (${size}x${size}, ${png.length} bytes)`);
}
