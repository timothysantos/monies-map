// When a month is done (DOMAIN.md "Month Wrap-up", "Done month"): the one
// rule the Month page's wrap-up card and Ask's To do both read, so the two
// can never disagree about the same facts. Derived, never stored: nothing
// records a month as closed, so an entry added later simply makes the month
// not done again until its check passes.
//
// A month is done once it has ended and every blocker that applies passes.
// The blockers are what leaves the month's records unfinished:
// - statements: every statement account in the view that has statements
//   has this month's (the bank's word on the month is in);
// - other: no expense of the month left in Other (no category);
// - estimates: no foreign currency estimate of the month the bank has not
//   confirmed (its amount may still change);
// - splits: nothing on Splits still to settle from on or before the
//   month's last day.
// The monthly note and "Over plan" are information, never blockers: a note
// is optional, and spending over plan is a fact about the month, not
// something to fix. "Usually shared, not on Splits yet" is a suggestion the
// person may ignore (AGENTS.md "Usually shared"), so it is information too.
import { UNCATEGORISED_CATEGORY_NAMES } from "./reminders/thresholds";

export const MONTH_DONE_BLOCKERS = ["statements", "other", "estimates", "splits"] as const;
export type MonthDoneBlocker = (typeof MONTH_DONE_BLOCKERS)[number];

export interface MonthDoneFacts {
  month: string;
  today: string;
  // Statement accounts in the view that have any statement, and how many of
  // them have none for this month.
  statementAccountCount: number;
  statementsMissingCount: number;
  otherCount: number;
  estimateCount: number;
  // Open settle-ups and group balances from records on or before the month's last day.
  splitsOpenCount: number;
}

export interface MonthDoneState {
  ended: boolean;
  // The blockers that do not pass yet, in MONTH_DONE_BLOCKERS order.
  left: MonthDoneBlocker[];
  // Ended and nothing left. The month in progress is never done.
  done: boolean;
}

/** Whether the month has ended on `today` (a household day, "2026-11-02"). */
export function monthHasEnded(month: string, today: string) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month < today.slice(0, 7);
}

/**
 * Whether a statement account counts for a month's "statements" blocker: it
 * has statements, and its first statement is for this month or before (an
 * account whose statements start later has nothing to say about the month).
 * The caller passes only active accounts in the view.
 */
export function statementAccountCountsFor(firstStatementMonth: string | null | undefined, month: string) {
  return Boolean(firstStatementMonth) && String(firstStatementMonth) <= month;
}

/** An entry the "other" blocker counts: an expense still in Other. */
export function isLeftInOther(entry: { entryType: string; categoryName: string }) {
  return entry.entryType === "expense" && UNCATEGORISED_CATEGORY_NAMES.includes(entry.categoryName);
}

export function monthDoneState(facts: MonthDoneFacts): MonthDoneState {
  const passes: Record<MonthDoneBlocker, boolean> = {
    // No statement account in the view: the check does not apply.
    statements: facts.statementAccountCount === 0 || facts.statementsMissingCount === 0,
    other: facts.otherCount === 0,
    estimates: facts.estimateCount === 0,
    splits: facts.splitsOpenCount === 0
  };
  const ended = monthHasEnded(facts.month, facts.today);
  const left = MONTH_DONE_BLOCKERS.filter((id) => !passes[id]);
  return { ended, left, done: ended && left.length === 0 };
}

// The month's foreign currency estimates the bank has not confirmed
// (DOMAIN.md "Foreign Currency Estimate"), household-wide and bounded by the
// month: each surface keeps the ones among its view's entries.
export const MONTH_ESTIMATES_SQL = `
  SELECT id FROM transactions
  WHERE household_id = ?
    AND transaction_date >= ? AND transaction_date <= ?
    AND entry_type = 'expense'
    AND original_currency IS NOT NULL
    AND bank_certification_status = 'provisional'
`;
