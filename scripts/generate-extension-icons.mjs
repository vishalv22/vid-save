// Syncs the vid-save browser extension PNG icons (16, 32, 48, 128 px) from the
// committed source icon pack at assets/icons/extension/ (circle V icon).
// Zero external dependencies.
//
// Usage: node scripts/generate-extension-icons.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(REPO_ROOT, "assets", "icons", "extension");
const OUT_DIR = path.join(REPO_ROOT, "extension", "icons");
const SIZES = [16, 32, 48, 128];

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const srcPath = path.join(SRC_DIR, `icon${size}.png`);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing source extension icon: ${srcPath}`);
  }
  const outPath = path.join(OUT_DIR, `icon-${size}.png`);
  fs.copyFileSync(srcPath, outPath);
  const stat = fs.statSync(outPath);
  console.log(`Copied icon${size}.png -> ${path.relative(REPO_ROOT, outPath)} (${stat.size} bytes)`);
}
