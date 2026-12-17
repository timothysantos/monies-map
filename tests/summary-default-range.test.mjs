import assert from "node:assert/strict";
import test from "node:test";

import { buildSummaryRange, SUMMARY_DEFAULT_RANGE_MONTHS } from "../src/domain/summary-projection.ts";

// Summary opens on its answer (owner decision, 2026-12-18, "every screen
// opens on its answer"): a fresh visit with no range in the URL shows this
// month, not the 12 months ending it. A range the person chose (or a URL that
// names one) still wins, and the header's ‹ › then step one month at a time.

const MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
  "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];

test("a Summary range nobody chose is the month the page is on, alone", () => {
  assert.equal(SUMMARY_DEFAULT_RANGE_MONTHS, 1);
  assert.deepEqual(buildSummaryRange(MONTHS, undefined, "2026-12"), ["2026-12"]);
  assert.deepEqual(buildSummaryRange(MONTHS, undefined, "2026-07"), ["2026-07"]);
});

test("with no month named, the default is the latest month with data", () => {
  assert.deepEqual(buildSummaryRange(MONTHS), ["2026-12"]);
  // A month the household has no data for falls back to the latest one.
  assert.deepEqual(buildSummaryRange(MONTHS, undefined, "2027-03"), ["2026-12"]);
});

test("a range the URL names still wins over the one-month default", () => {
  assert.deepEqual(buildSummaryRange(MONTHS, "2026-01", "2026-12"), MONTHS);
  assert.deepEqual(buildSummaryRange(MONTHS, "2026-10", "2026-12"), ["2026-10", "2026-11", "2026-12"]);
  // A start the household has no data for begins at its next month with data.
  const gappy = ["2025-10", "2026-03", "2026-05"];
  assert.deepEqual(buildSummaryRange(gappy, "2026-02", "2026-05"), ["2026-03", "2026-05"]);
  // A start after the end never yields an empty or reversed range.
  assert.deepEqual(buildSummaryRange(MONTHS, "2026-12", "2026-10"), ["2026-10"]);
});

test("no months, no range", () => {
  assert.deepEqual(buildSummaryRange([], undefined, "2026-12"), []);
});
