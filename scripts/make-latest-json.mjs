// Generates latest.json in Tauri v2 updater format from a signed NSIS installer .sig file.
//
// Usage:
//   node scripts/make-latest-json.mjs --version 1.0.1 --sig target/release/bundle/nsis/vid-save_1.0.1_x64-setup.exe.sig --notes "Bug fixes" [--out latest.json] [--repo vishalv22/vid-save]
//
// Can also import { buildLatestJson } for unit tests.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_REPO = "vishalv22/vid-save";

export function buildLatestJson({
  version,
  notes,
  sigPath,
  repo = DEFAULT_REPO,
  pubDate = new Date().toISOString(),
}) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+([-.][0-9A-Za-z.]+)?$/.test(version.trim())) {
    throw new Error(`Invalid version '${version}'. Expected semver like 1.0.1.`);
  }
  const cleanVersion = version.trim();

  if (typeof sigPath !== "string" || !sigPath.trim()) {
    throw new Error("Missing required --sig path.");
  }
  if (!fs.existsSync(sigPath)) {
    throw new Error(`Signature file not found: ${sigPath}`);
  }
  const signature = fs.readFileSync(sigPath, "utf8").trim();
  if (!signature) {
    throw new Error(`Signature file is empty: ${sigPath}`);
  }

  if (typeof repo !== "string" || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo.trim())) {
    throw new Error(`Invalid repo '${repo}'. Expected owner/name.`);
  }
  const cleanRepo = repo.trim();

  const installerName = `vid-save_${cleanVersion}_x64-setup.exe`;
  const url = `https://github.com/${cleanRepo}/releases/download/v${cleanVersion}/${installerName}`;

  return {
    version: cleanVersion,
    notes: typeof notes === "string" ? notes.trim() : "",
    pub_date: pubDate,
    platforms: {
      "windows-x86_64": {
        signature,
        url,
      },
    },
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith("--")) continue;
    const key = k.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) {
      throw new Error(`Missing value for flag ${k}`);
    }
    args[key] = val;
    i += 1;
  }
  return args;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  let notes = args.notes ?? "";
  if (args["notes-file"]) {
    if (!fs.existsSync(args["notes-file"])) {
      throw new Error(`Notes file not found: ${args["notes-file"]}`);
    }
    notes = fs.readFileSync(args["notes-file"], "utf8");
  }

  const latest = buildLatestJson({
    version: args.version,
    notes,
    sigPath: args.sig,
    repo: args.repo || DEFAULT_REPO,
  });

  const outPath = args.out || "latest.json";
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(latest, null, 2) + "\n", "utf8");
  console.log(`Wrote ${outPath} for vid-save v${latest.version}`);
  console.log(`  URL: ${latest.platforms["windows-x86_64"].url}`);
}
