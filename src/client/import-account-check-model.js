// Which statements are missing, as lines for one account in the Imports
// page's account check (DOMAIN.md "Statement Schedule"). The server sends
// the months still to bring in and the next expected statement; this splits
// the months into gaps (between saved statements) and an overdue run (after
// the latest) and words them. Dates only: nothing here reads an amount, so
// hidden money changes none of it.
import { importMessages } from "./copy/en-SG-imports";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * @typedef {{ month: string, on: string, state: "came_out" | "not_out_yet" | "next" }} ExpectedStatement
 * @typedef {{ latestStatementMonth?: string, missingStatementMonths: string[], expectedStatement?: ExpectedStatement }} ScheduleCheck
 */

/**
 * The account's chip and lines; null for an account with no statement saved
 * (nothing is guessed for it).
 * @param {ScheduleCheck} check
 * @param {string} today YYYY-MM-DD in Singapore
 */
export function describeStatementSchedule(check, today) {
  const latest = check.latestStatementMonth;
  const expected = check.expectedStatement;
  if (!latest || !expected) {
    return null;
  }
  const year = today.slice(0, 4);
  const month = (key) => monthName(key, year);
  const gaps = gapRuns(check.missingStatementMonths.filter((key) => key < latest));
  const overdue = check.missingStatementMonths.filter((key) => key > latest);
  // "missing" lines name statements to bring in; the "when" line says when
  // one came out or is expected.
  const lines = gaps.map((run) => ({
    kind: "missing",
    text: importMessages.accountCheckGap(run.map(month), month(addMonths(run[0], -1)), month(addMonths(run.at(-1), 1)))
  }));
  if (overdue.length) {
    lines.push({ kind: "missing", text: importMessages.accountCheckOverdue(month(latest), overdue.map(month)) });
  }
  const date = shortDate(expected.on);
  lines.push({
    kind: "when",
    text: expected.state === "came_out"
      ? importMessages.accountCheckCameOut(month(expected.month), date)
      : expected.state === "not_out_yet"
        ? importMessages.accountCheckNotOutYet(month(expected.month), date)
        : importMessages.accountCheckNextStatement(date)
  });
  const count = gaps.flat().length + overdue.length;
  return {
    // Rose for statements overdue since the latest (the one to act on
    // first), butter for a gap between saved statements.
    chip: count ? { count, tone: overdue.length ? "rose" : "butter" } : null,
    lines
  };
}

/**
 * How many statements the chips name in all.
 * @param {ScheduleCheck[]} checks
 * @param {string} today
 */
export function countMissingStatements(checks, today) {
  return checks.reduce((total, check) => total + (describeStatementSchedule(check, today)?.chip?.count ?? 0), 0);
}

// Consecutive months in one run: ["2026-03", "2026-04", "2026-06"] is two.
function gapRuns(months) {
  const runs = [];
  for (const key of [...months].sort()) {
    const run = runs.at(-1);
    if (run && addMonths(run.at(-1), 1) === key) {
      run.push(key);
    } else {
      runs.push([key]);
    }
  }
  return runs;
}

// "September"; "September 2025" when it is not this year.
function monthName(key, currentYear) {
  const name = MONTH_NAMES[Number(key.slice(5, 7)) - 1] ?? key;
  return key.slice(0, 4) === currentYear ? name : `${name} ${key.slice(0, 4)}`;
}

// "7 Dec": always within about a month of today, so no year.
function shortDate(date) {
  return `${Number(date.slice(8, 10))} ${MONTH_SHORT[Number(date.slice(5, 7)) - 1]}`;
}

function addMonths(key, count) {
  const index = Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1 + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}
