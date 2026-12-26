import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildLatestJson } from "./make-latest-json.mjs";

test("buildLatestJson produces valid Tauri updater JSON from fixture .sig", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vid-save-latest-"));
  const sigPath = path.join(dir, "vid-save_1.0.1_x64-setup.exe.sig");
  fs.writeFileSync(sigPath, "FAKE_BASE64_SIGNATURE_DATA\n", "utf8");

  try {
    const out = buildLatestJson({
      version: "1.0.1",
      notes: "Fixed issue #1",
      sigPath,
      pubDate: "2026-12-26T00:00:00.000Z",
    });

    assert.deepEqual(out, {
      version: "1.0.1",
      notes: "Fixed issue #1",
      pub_date: "2026-12-26T00:00:00.000Z",
      platforms: {
        "windows-x86_64": {
          signature: "FAKE_BASE64_SIGNATURE_DATA",
          url: "https://github.com/vishalv22/vid-save/releases/download/v1.0.1/vid-save_1.0.1_x64-setup.exe",
        },
      },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildLatestJson fails loudly on missing .sig, empty .sig, or bad version", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vid-save-latest-err-"));
  const emptySig = path.join(dir, "empty.sig");
  fs.writeFileSync(emptySig, "   \n", "utf8");

  try {
    assert.throws(
      () => buildLatestJson({ version: "1.0.1", notes: "", sigPath: path.join(dir, "nope.sig") }),
      /not found/i
    );
    assert.throws(
      () => buildLatestJson({ version: "1.0.1", notes: "", sigPath: emptySig }),
      /empty/i
    );
    assert.throws(
      () => buildLatestJson({ version: "bad", notes: "", sigPath: emptySig }),
      /Invalid version/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
