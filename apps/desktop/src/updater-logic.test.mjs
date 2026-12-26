import test from "node:test";
import assert from "node:assert/strict";
import {
  formatUpdaterError,
  hasActiveDownloadJobs,
  initialUpdateState,
  transitionUpdateState,
} from "./updater-logic.js";

test("update check transitions cleanly to up_to_date or available", () => {
  let s = initialUpdateState();
  s = transitionUpdateState(s, { type: "CHECK_START" });
  assert.equal(s.status, "checking");

  const upToDate = transitionUpdateState(s, { type: "CHECK_NONE" });
  assert.equal(upToDate.status, "up_to_date");
  assert.equal(upToDate.error, null);

  const avail = transitionUpdateState(s, {
    type: "CHECK_AVAILABLE",
    version: "1.1.0",
    notes: "Bug fixes",
  });
  assert.equal(avail.status, "available");
  assert.equal(avail.version, "1.1.0");
  assert.equal(avail.notes, "Bug fixes");
});

test("error never turns into up_to_date", () => {
  let s = transitionUpdateState(initialUpdateState(), { type: "CHECK_START" });
  s = transitionUpdateState(s, { type: "CHECK_ERROR", error: "404 Not Found" });
  assert.equal(s.status, "error");
  assert.match(s.error, /update feed/i);

  const attempted = transitionUpdateState(s, { type: "CHECK_NONE" });
  assert.equal(attempted.status, "error");
});

test("download progress transitions monotonically to ready", () => {
  let s = initialUpdateState();
  s = transitionUpdateState(s, { type: "CHECK_AVAILABLE", version: "1.2.0" });
  s = transitionUpdateState(s, { type: "DOWNLOAD_START" });
  assert.equal(s.status, "downloading");
  assert.equal(s.progressPercent, 0);

  s = transitionUpdateState(s, { type: "DOWNLOAD_PROGRESS", percent: 45 });
  assert.equal(s.progressPercent, 45);
  s = transitionUpdateState(s, { type: "DOWNLOAD_PROGRESS", percent: 20 });
  assert.equal(s.progressPercent, 45);
  s = transitionUpdateState(s, { type: "DOWNLOAD_DONE" });
  assert.equal(s.status, "ready");
  assert.equal(s.progressPercent, 100);
});

test("formatUpdaterError maps signature, 404, and offline errors clearly", () => {
  assert.match(formatUpdaterError("Invalid minisign signature"), /signature/i);
  assert.match(formatUpdaterError("HTTP 404 for latest.json"), /update feed/i);
  assert.match(formatUpdaterError("error sending request: dns failed"), /offline/i);
  assert.equal(formatUpdaterError("weird error"), "weird error");
});

test("hasActiveDownloadJobs detects queued/downloading/merging only", () => {
  assert.equal(hasActiveDownloadJobs([{ status: "completed" }, { status: "paused" }]), false);
  assert.equal(hasActiveDownloadJobs([{ status: "queued" }]), true);
  assert.equal(hasActiveDownloadJobs([{ status: "downloading" }]), true);
  assert.equal(hasActiveDownloadJobs([{ status: "merging" }]), true);
});
