// Which statements are missing (DOMAIN.md "Statement Schedule"): from an
// account's own saved statements, the months missing between two of them
// (a gap), the months after the latest whose statement should be out by now
// (overdue), and when the next one is expected. Dates only, never money.
import assert from "node:assert/strict";
import test from "node:test";

import { readStatementSchedule } from "../src/domain/statement-schedule.ts";
import { STATEMENT_SCHEDULE_CONFIG } from "../src/domain/statement-schedule-config.ts";

const saved = (month, statementEndDate) => ({ month, ...(statementEndDate ? { statementEndDate } : {}) });

test("the lag after a statement closes is a small configured estimate", () => {
  assert.equal(STATEMENT_SCHEDULE_CONFIG.publishLagDays, 3);
  assert.equal(STATEMENT_SCHEDULE_CONFIG.closingDaySample, 3);
});

test("a month missing between two saved statements is a gap; the next one is expected after the usual closing day", () => {
  const schedule = readStatementSchedule({
    today: "2026-12-02",
    checkpoints: [saved("2026-11", "2026-11-12"), saved("2026-08", "2026-08-12"), saved("2026-10", "2026-10-12")]
  });
  assert.deepEqual(schedule, {
    gapMonths: ["2026-09"],
    overdueMonths: [],
    expected: { month: "2026-12", on: "2026-12-15", state: "next" }
  });
});

test("several gaps in one account are all listed, oldest first", () => {
  const schedule = readStatementSchedule({
    today: "2026-12-02",
    checkpoints: [saved("2026-02", "2026-02-28"), saved("2026-05", "2026-05-31"), saved("2026-07", "2026-07-31"), saved("2026-10", "2026-10-31"), saved("2026-11", "2026-11-30")]
  });
  assert.deepEqual(schedule.gapMonths, ["2026-03", "2026-04", "2026-06", "2026-08", "2026-09"]);
  assert.deepEqual(schedule.overdueMonths, []);
});

test("statements after the latest saved one whose expected day has passed are overdue, and the latest of them names when it came out", () => {
  const schedule = readStatementSchedule({
    today: "2026-12-02",
    checkpoints: [saved("2026-07", "2026-07-12"), saved("2026-06", "2026-06-12")]
  });
  assert.deepEqual(schedule, {
    gapMonths: [],
    overdueMonths: ["2026-08", "2026-09", "2026-10", "2026-11"],
    firstOverdue: { month: "2026-08", closedOn: "2026-08-12" },
    expected: { month: "2026-11", on: "2026-11-15", state: "came_out" }
  });
});

test("a statement whose period has closed but which is not expected yet is not missing", () => {
  const checkpoints = [saved("2026-09", "2026-09-30"), saved("2026-10", "2026-10-31")];
  const schedule = readStatementSchedule({ today: "2026-12-02", checkpoints });
  assert.deepEqual(schedule, {
    gapMonths: [],
    overdueMonths: [],
    expected: { month: "2026-11", on: "2026-12-03", state: "not_out_yet" }
  });
  // On its expected day it is missing.
  assert.deepEqual(readStatementSchedule({ today: "2026-12-03", checkpoints }), {
    gapMonths: [],
    overdueMonths: ["2026-11"],
    firstOverdue: { month: "2026-11", closedOn: "2026-11-30" },
    expected: { month: "2026-11", on: "2026-12-03", state: "came_out" }
  });
});

test("a statement whose period is still open is the next one, not missing", () => {
  const schedule = readStatementSchedule({
    today: "2026-12-02",
    checkpoints: [saved("2026-10", "2026-10-31"), saved("2026-11", "2026-11-30")]
  });
  // A month-end account closes on the 31st in December, not the 30th.
  assert.deepEqual(schedule, {
    gapMonths: [],
    overdueMonths: [],
    expected: { month: "2026-12", on: "2027-01-03", state: "next" }
  });
});

test("a closing day that drifts between the 9th and 11th uses the middle of the latest three", () => {
  const schedule = readStatementSchedule({
    today: "2026-12-02",
    checkpoints: [saved("2026-08", "2026-08-03"), saved("2026-09", "2026-09-11"), saved("2026-10", "2026-10-10"), saved("2026-11", "2026-11-09")]
  });
  assert.deepEqual(schedule.expected, { month: "2026-12", on: "2026-12-13", state: "next" });
});

test("February: a month-end account closes on the 28th, and a card closing on the 30th closes on the 28th too", () => {
  const monthEnd = readStatementSchedule({
    today: "2027-03-02",
    checkpoints: [saved("2026-12", "2026-12-31"), saved("2027-01", "2027-01-31")]
  });
  assert.deepEqual(monthEnd.expected, { month: "2027-02", on: "2027-03-03", state: "not_out_yet" });
  assert.deepEqual(monthEnd.overdueMonths, []);

  const thirtieth = readStatementSchedule({
    today: "2027-03-04",
    checkpoints: [saved("2026-12", "2026-12-30"), saved("2027-01", "2027-01-30")]
  });
  assert.deepEqual(thirtieth.overdueMonths, ["2027-02"]);
  assert.deepEqual(thirtieth.expected, { month: "2027-02", on: "2027-03-03", state: "came_out" });
});

test("a card named by the month before its closing day keeps that naming for the months it expects", () => {
  // The October statement closes on 4 November: November's closes on 4 December.
  const schedule = readStatementSchedule({
    today: "2026-12-02",
    checkpoints: [saved("2026-08", "2026-09-04"), saved("2026-10", "2026-11-04")]
  });
  assert.deepEqual(schedule, {
    gapMonths: ["2026-09"],
    overdueMonths: [],
    expected: { month: "2026-11", on: "2026-12-07", state: "next" }
  });
});

test("an account with one statement saved expects the next on the same day a month later", () => {
  const schedule = readStatementSchedule({ today: "2026-12-02", checkpoints: [saved("2026-11", "2026-11-12")] });
  assert.deepEqual(schedule, {
    gapMonths: [],
    overdueMonths: [],
    expected: { month: "2026-12", on: "2026-12-15", state: "next" }
  });
});

test("a statement saved without its dates is read as closing at month end", () => {
  const schedule = readStatementSchedule({ today: "2026-08-18", checkpoints: [saved("2026-06")] });
  assert.deepEqual(schedule.overdueMonths, ["2026-07"]);
  assert.deepEqual(schedule.expected, { month: "2026-07", on: "2026-08-03", state: "came_out" });
});

test("an account with no statement has no schedule: nothing is guessed", () => {
  assert.equal(readStatementSchedule({ today: "2026-12-02", checkpoints: [] }), null);
  assert.equal(readStatementSchedule({ today: "2026-12-02", checkpoints: [saved("not-a-month")] }), null);
});

test("asked as at the end of a month, every month before it counts, as the month wrap-up needs", () => {
  // The month wrap-up lists the month in progress's statements as the ones
  // expected once it is over, whatever day each one closes.
  const schedule = readStatementSchedule({
    today: "2026-11-01",
    due: "month_after",
    checkpoints: [saved("2026-09", "2026-09-30")]
  });
  assert.deepEqual(schedule.overdueMonths, ["2026-10"]);
});
