import assert from "node:assert/strict";
import test from "node:test";

import { buildSummaryRange, SUMMARY_DEFAULT_RANGE_MONTHS } from "../src/domain/summary-projection.ts";

// A Summary range nobody chose keeps 12 months of history (Money insights,
// the pace and Ask's brief read it); the page opens on its last month through
// `focusMonth` (tests/summary-focus-month.test.mjs). A range the person chose
// (or a URL that names one) wins.

const MONTHS = ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
  "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];

test("a Summary range nobody chose is the 12 months ending the month the page is on", () => {
  assert.equal(SUMMARY_DEFAULT_RANGE_MONTHS, 12);
  assert.deepEqual(buildSummaryRange(MONTHS, undefined, "2026-12"), MONTHS.slice(1));
  assert.deepEqual(buildSummaryRange(MONTHS, undefined, "2026-07"), MONTHS.slice(0, 8));
  // With no month named or one without data, the latest month with data ends it.
  assert.deepEqual(buildSummaryRange(MONTHS, undefined, "2027-03"), MONTHS.slice(1));
});

test("a range the URL names still wins over the default", () => {
  assert.deepEqual(buildSummaryRange(MONTHS, "2026-10", "2026-12"), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(buildSummaryRange(MONTHS, "2026-12", "2026-12"), ["2026-12"]);
  // A start the household has no data for begins at its next month with data,
  // so a named range never grows to the 12-month default.
  const gappy = ["2025-10", "2026-03", "2026-05"];
  assert.deepEqual(buildSummaryRange(gappy, "2026-02", "2026-05"), ["2026-03", "2026-05"]);
  // A start after the end never yields an empty or reversed range.
  assert.deepEqual(buildSummaryRange(MONTHS, "2026-12", "2026-10"), ["2026-10"]);
});

test("no months, no range", () => {
  assert.deepEqual(buildSummaryRange([], undefined, "2026-12"), []);
});
