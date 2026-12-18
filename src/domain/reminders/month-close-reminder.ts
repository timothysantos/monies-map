// A month's leftovers (DOMAIN.md "Done Month"): for the last complete month
// (and the one before it for 45 days after it ended), from the day every
// active statement account has its statement for it. The month is done or
// not by the one rule the Month page's wrap-up reads (month-done.ts); To do
// shows only the blockers still left, never a checklist of what passed, and
// nothing once the month is done (bar the one-time "all in" line). Derived,
// never stored: nothing records a month as closed (owner decision D3).
import { addDays, addMonths, daysBetween } from "../money-signals/format";
import type { MonthCloseCheckDto, MonthCloseReminderDto } from "../../types/dto";
import { accountInView, type ReminderInputs } from "./facts";
import { hasStatementForMonth } from "./account-reminders";
import { openSplitsAsOf } from "./splits-reminders";
import { REMINDER_THRESHOLDS } from "./thresholds";
import { monthDoneState, statementAccountCountsFor } from "../month-done";

export function lastCompleteMonth(today: string) {
  return addMonths(today.slice(0, 7), -1);
}

const lastDayOf = (month: string) => addDays(`${addMonths(month, 1)}-01`, -1);

// The months a card can be asked about today: the last complete month, and
// the one before it while it ended no more than 45 days ago.
export function monthCloseCandidateMonths(today: string) {
  const last = lastCompleteMonth(today);
  const before = addMonths(last, -1);
  return daysBetween(lastDayOf(before), today) <= REMINDER_THRESHOLDS.monthClose.showDaysAfterMonthEnd ? [before, last] : [last];
}

// The accounts the done rule counts for a month (month-done.ts): accounts
// with no statement at all stay quiet, as for the missing-statement
// reminder (they are Import inbox setup), and so does one whose statements
// start after the month.
function statementAccountsOf(input: Pick<ReminderInputs, "accounts" | "viewId">, month: string) {
  return input.accounts.filter((account) => (
    ["bank", "credit_card"].includes(account.kind)
    && accountInView(account, input.viewId)
    && statementAccountCountsFor(account.checkpoints.map((checkpoint) => checkpoint.month).sort()[0], month)
  ));
}

// The candidate months whose statements are all in: the only months the
// loader needs to read entries and a note for.
export function monthsWithAllStatements(input: Pick<ReminderInputs, "today" | "accounts" | "viewId">) {
  return monthCloseCandidateMonths(input.today).filter((month) => {
    const statementAccounts = statementAccountsOf(input, month);
    return statementAccounts.length > 0 && statementAccounts.every((account) => hasStatementForMonth(account, month));
  });
}

function monthCloseCard(input: ReminderInputs, month: string, covered: { splits: boolean }): MonthCloseReminderDto | null {
  const facts = input.monthClose[month];
  const statementAccounts = statementAccountsOf(input, month);
  if (!facts || !statementAccounts.length || !statementAccounts.every((account) => hasStatementForMonth(account, month))) {
    return null;
  }

  const splits = openSplitsAsOf(input, lastDayOf(month));
  const state = monthDoneState({
    month,
    today: input.today,
    statementAccountCount: statementAccounts.length,
    statementsMissingCount: 0,
    otherCount: facts.otherEntryCount,
    estimateCount: facts.estimateCount,
    splitsOpenCount: splits.count
  });
  // Only what is left, and never what another card already says: an open
  // Splits balance that has its own Splits reminder is that card's.
  const checks: MonthCloseCheckDto[] = [];
  if (state.left.includes("other")) checks.push({ id: "other", done: false, count: facts.otherEntryCount });
  if (state.left.includes("estimates")) checks.push({ id: "estimates", done: false, count: facts.estimateCount });
  if (state.left.includes("splits") && !covered.splits) checks.push({ id: "splits", done: false, ...splits });
  if (!state.done && !checks.length) {
    return null;
  }
  return {
    key: `month_close:${month}`,
    kind: "month_close",
    month,
    checks,
    allDone: state.done
  };
}

// Oldest month first. `covered.splits`: a Splits reminder is in the list.
export function monthCloseReminders(input: ReminderInputs, covered = { splits: false }): MonthCloseReminderDto[] {
  return monthCloseCandidateMonths(input.today).flatMap((month) => monthCloseCard(input, month, covered) ?? []);
}

// The last complete month's card alone.
export function monthCloseReminder(input: ReminderInputs, covered = { splits: false }): MonthCloseReminderDto | null {
  return monthCloseCard(input, lastCompleteMonth(input.today), covered);
}
