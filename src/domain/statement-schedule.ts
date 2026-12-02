// Which statements are missing (DOMAIN.md "Statement Schedule"). From an
// account's own saved statements: the months missing between two of them (a
// gap), the months after the latest whose statement should be out by now
// (overdue), and when the next one is expected. Dates only, never money.
//
// A statement's month is its saved `checkpoint_month`, the month the app
// already names it by ("the October statement"). For most banks that is the
// month its period ends in; a card named by the month before its closing day
// (an October statement closing on 4 November) keeps that naming, because the
// months it expects are counted from the latest saved one's own offset.
import { addDays, addMonths, daysInMonth, monthsBetween } from "./money-signals/format";
import { STATEMENT_SCHEDULE_CONFIG } from "./statement-schedule-config";

export type ScheduleCheckpoint = { month: string; statementEndDate?: string };

export type StatementSchedule = {
  // Months with no saved statement between the first and latest saved ones.
  gapMonths: string[];
  // Months after the latest saved statement whose statement is out by now.
  overdueMonths: string[];
  // The earliest overdue month and the day its period closed around, for the
  // Summary reminder, which is late by this same rule.
  firstOverdue?: { month: string; closedOn: string };
  // "came_out": the latest overdue month and the day it came out around.
  // "not_out_yet": the next month's period has closed, its statement is not
  // expected before `on`. "next": the next month's period is still open.
  expected?: { month: string; on: string; state: "came_out" | "not_out_yet" | "next" };
};

// "expected_date": a statement is missing from the day it is expected (its
// usual closing day plus the publish lag). "month_after": from the 1st of the
// month after its month, the month wrap-up's question for a month in progress.
export type StatementDue = "expected_date" | "month_after";

const MONTH_END = 31;
// An account that last saved a statement long ago lists at most this many
// overdue months (ten years), so a bad date never loops for long.
const MAX_OVERDUE_MONTHS = 120;

export function readStatementSchedule({
  checkpoints,
  today,
  due = "expected_date"
}: {
  checkpoints: ScheduleCheckpoint[];
  today: string;
  due?: StatementDue;
}): StatementSchedule | null {
  const valid = checkpoints.filter((checkpoint) => isMonthKey(checkpoint.month));
  if (!valid.length) {
    return null;
  }
  const savedMonths = new Set(valid.map((checkpoint) => checkpoint.month));
  const months = Array.from(savedMonths).sort();
  const first = months[0];
  const latest = months[months.length - 1];

  const gapMonths: string[] = [];
  for (let month = addMonths(first, 1); month < latest; month = addMonths(month, 1)) {
    if (!savedMonths.has(month)) {
      gapMonths.push(month);
    }
  }

  const closing = usualClosing(valid);
  const closesOn = (month: string) => closingDateIn(addMonths(month, closing.monthOffset), closing.day);
  const outOn = (month: string) => addDays(closesOn(month), STATEMENT_SCHEDULE_CONFIG.publishLagDays);
  const isDue = (month: string) => (due === "month_after" ? addMonths(month, 1) <= today.slice(0, 7) : outOn(month) <= today);

  const overdueMonths: string[] = [];
  let next = addMonths(latest, 1);
  while (isDue(next) && overdueMonths.length < MAX_OVERDUE_MONTHS) {
    overdueMonths.push(next);
    next = addMonths(next, 1);
  }

  const lastOverdue = overdueMonths.at(-1);
  const expected: StatementSchedule["expected"] = lastOverdue
    ? { month: lastOverdue, on: outOn(lastOverdue), state: "came_out" }
    : { month: next, on: outOn(next), state: closesOn(next) < today ? "not_out_yet" : "next" };
  const firstOverdue = overdueMonths.length ? { month: overdueMonths[0], closedOn: closesOn(overdueMonths[0]) } : undefined;
  return { gapMonths, overdueMonths, ...(firstOverdue ? { firstOverdue } : {}), expected };
}

// The account's usual closing day and how many months after its named month
// a statement closes (0 for most banks, 1 for a card named by the month
// before). A statement that ends on the last day of its month closes at month
// end (the 31st, kept inside shorter months). With no end dates saved the
// account is read as closing at month end.
function usualClosing(checkpoints: ScheduleCheckpoint[]) {
  const dated = checkpoints
    .filter((checkpoint) => /^\d{4}-\d{2}-\d{2}$/.test(checkpoint.statementEndDate ?? ""))
    .sort((left, right) => left.month.localeCompare(right.month));
  if (!dated.length) {
    return { day: MONTH_END, monthOffset: 0 };
  }
  const days = dated
    .slice(-STATEMENT_SCHEDULE_CONFIG.closingDaySample)
    .map((checkpoint) => closingDayOf(checkpoint.statementEndDate!));
  const latest = dated[dated.length - 1];
  return {
    day: medianDay(days),
    monthOffset: Math.max(0, monthsBetween(latest.month, latest.statementEndDate!.slice(0, 7)))
  };
}

function closingDayOf(endDate: string) {
  const day = Number(endDate.slice(8, 10));
  return day === daysInMonth(endDate.slice(0, 7)) ? MONTH_END : day;
}

// The middle value of a few days of the month; the lower one for two.
export function medianDay(days: number[]) {
  const sorted = [...days].sort((left, right) => left - right);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

// The day a statement falls on in a month: its usual closing day, kept
// inside the month (the 31st reads as the 30th in September).
export function closingDateIn(month: string, usualDay: number) {
  return `${month}-${String(Math.min(usualDay, daysInMonth(month))).padStart(2, "0")}`;
}

function isMonthKey(value: string | undefined) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value ?? "");
}
