import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseDefaultDownloadsTab,
  filterJobsForTab,
  formatDateAdded,
  getEmptyStateForTab,
  getNextTabForKey,
  getTabCounts,
  getTabForJobStatus,
} from "./downloads-logic.js";

test("getTabForJobStatus maps every status to the right tab", () => {
  assert.equal(getTabForJobStatus("queued"), "downloading");
  assert.equal(getTabForJobStatus("downloading"), "downloading");
  assert.equal(getTabForJobStatus("merging"), "downloading");
  assert.equal(getTabForJobStatus("paused"), "downloading");
  assert.equal(getTabForJobStatus("completed"), "finished");
  assert.equal(getTabForJobStatus("failed"), "failed");
  assert.equal(getTabForJobStatus("cancelled"), "failed");
});

test("getTabCounts counts jobs per tab accurately", () => {
  const jobs = [
    { id: "1", status: "queued" },
    { id: "2", status: "downloading" },
    { id: "3", status: "merging" },
    { id: "4", status: "paused" },
    { id: "5", status: "completed" },
    { id: "6", status: "completed" },
    { id: "7", status: "failed" },
    { id: "8", status: "cancelled" },
  ];
  assert.deepEqual(getTabCounts(jobs), {
    downloading: 4,
    finished: 2,
    failed: 2,
  });
  assert.deepEqual(getTabCounts([]), {
    downloading: 0,
    finished: 0,
    failed: 0,
  });
});

test("chooseDefaultDownloadsTab prefers downloading, then finished, else downloading", () => {
  assert.equal(
    chooseDefaultDownloadsTab([
      { status: "completed" },
      { status: "paused" },
    ]),
    "downloading"
  );
  assert.equal(
    chooseDefaultDownloadsTab([
      { status: "completed" },
      { status: "failed" },
    ]),
    "finished"
  );
  assert.equal(
    chooseDefaultDownloadsTab([{ status: "failed" }]),
    "downloading"
  );
  assert.equal(chooseDefaultDownloadsTab([]), "downloading");
});

test("filterJobsForTab filters by tab and sorts newest first", () => {
  const jobs = [
    { id: "old", status: "completed", created_at: 100 },
    { id: "new", status: "completed", created_at: 300 },
    { id: "mid", status: "completed", created_at: 200 },
    { id: "act", status: "downloading", created_at: 400 },
    { id: "can", status: "cancelled", created_at: 250 },
    { id: "err", status: "failed", created_at: 500 },
  ];

  assert.deepEqual(
    filterJobsForTab(jobs, "finished").map((j) => j.id),
    ["new", "mid", "old"]
  );
  assert.deepEqual(
    filterJobsForTab(jobs, "downloading").map((j) => j.id),
    ["act"]
  );
  assert.deepEqual(
    filterJobsForTab(jobs, "failed").map((j) => j.id),
    ["err", "can"]
  );
});

test("getEmptyStateForTab returns the expected friendly text for each tab", () => {
  assert.equal(
    getEmptyStateForTab("downloading"),
    "Nothing downloading. Paste a link on Home or use the extension."
  );
  assert.equal(getEmptyStateForTab("finished"), "No finished downloads yet.");
  assert.equal(getEmptyStateForTab("failed"), "No failed downloads. Good.");
});

test("getNextTabForKey handles ArrowLeft, ArrowRight, Home, End", () => {
  assert.equal(getNextTabForKey("downloading", "ArrowRight"), "finished");
  assert.equal(getNextTabForKey("failed", "ArrowRight"), "downloading");
  assert.equal(getNextTabForKey("downloading", "ArrowLeft"), "failed");
  assert.equal(getNextTabForKey("finished", "Home"), "downloading");
  assert.equal(getNextTabForKey("downloading", "End"), "failed");
  assert.equal(getNextTabForKey("downloading", "Enter"), null);
});

test("formatDateAdded formats valid timestamps and returns empty for invalid", () => {
  assert.equal(formatDateAdded(null), "");
  assert.equal(formatDateAdded(0), "");
  assert.equal(formatDateAdded(NaN), "");
  assert.ok(formatDateAdded(Date.UTC(2026, 11, 26, 10, 30)).length > 0);
});
