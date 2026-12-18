import type { ReminderDto } from "../../types/dto";
import { cardBillReminders, statementMissingReminders } from "./account-reminders";
import type { ReminderInputs } from "./facts";
import { monthCloseReminders } from "./month-close-reminder";
import { priceChangeReminders } from "./price-change-reminders";
import { splitsReminderSubject, splitsWaitingReminders } from "./splits-reminders";
import { taxReliefReminders } from "./tax-relief-reminder";
import { quickWordsReminders } from "./quick-words-reminder";
import { categorySuggestionsReminders, needsFixingReminders, scheduledCheckReminders, splitLinksReminders, waitingFilesReminders } from "./todo-reminders";

// Position in the list: payments that need a few words, overdue bills, bills
// due soonest, the scheduled check, Needs fixing, waiting bank files, split links, category
// suggestions (owner decision, 2026-12-18), month close, statements (oldest
// first), tax relief room (December), Splits (longest waiting first), price
// changes.
function rank(reminder: ReminderDto) {
  switch (reminder.kind) {
    case "quick_words": return -0.5;
    case "card_bill": return reminder.daysUntilDue < 0 ? 0 : 1;
    case "scheduled_check": return 1.1;
    case "needs_fixing": return 1.2;
    case "waiting_files": return 1.4;
    case "split_links": return 1.6;
    case "category_suggestions": return 1.8;
    case "month_close": return 2;
    case "statement_missing": return 3;
    case "tax_relief": return 3.5;
    case "splits_waiting": return 4;
    case "price_change": return 5;
  }
}

// Within a rank: the most overdue or soonest bill, the oldest statement, the
// longest waiting Splits, the earliest month. Price changes have no order
// beyond the money tie-break.
function withinRank(reminder: ReminderDto) {
  switch (reminder.kind) {
    case "quick_words": return -Number(reminder.newestDate.replace(/-/g, ""));
    case "card_bill": return reminder.daysUntilDue;
    case "month_close": return Number(reminder.month.replace("-", ""));
    case "statement_missing": return -reminder.daysSinceExpected;
    case "splits_waiting": return -reminder.weeks * 1000 - (reminder.variant === "settle_up" ? 1 : 0);
    case "tax_relief": return 0;
    case "price_change": return 0;
    default: return 0;
  }
}

// Ties: more money first.
function moneyOf(reminder: ReminderDto) {
  switch (reminder.kind) {
    case "card_bill": return reminder.leftMinor;
    case "splits_waiting": return reminder.amountMinor;
    case "price_change": return reminder.toMinor - reminder.fromMinor;
    case "tax_relief": return reminder.items.reduce((sum, item) => sum + item.roomMinor, 0);
    case "scheduled_check": return reminder.shortMinor;
    default: return 0;
  }
}

// Every reminder the fixed rules raise for a view today, in the order they
// show. Pure: the loader passes the facts and the household's day, so the
// same facts always give the same list, and nothing here reads a clock, a
// database or a model.
export function buildReminders(input: ReminderInputs): ReminderDto[] {
  const splitsWaiting = splitsWaitingReminders(input);
  const monthClose = monthCloseReminders(input, new Map(splitsWaiting.map((reminder) => [splitsReminderSubject(reminder), reminder.key])));
  const reminders: ReminderDto[] = [
    ...quickWordsReminders(input),
    ...cardBillReminders(input),
    ...scheduledCheckReminders(input),
    ...needsFixingReminders(input),
    ...waitingFilesReminders(input),
    ...splitLinksReminders(input),
    ...categorySuggestionsReminders(input),
    ...monthClose,
    ...statementMissingReminders(input),
    ...taxReliefReminders(input),
    ...priceChangeReminders(input),
    // One card per subject: a Splits reminder says what is owed for its
    // balance, so a month's leftovers leave out that balance (only that one).
    ...splitsWaiting
  ];
  return reminders.sort((left, right) => (
    rank(left) - rank(right)
    || withinRank(left) - withinRank(right)
    || moneyOf(right) - moneyOf(left)
    || left.key.localeCompare(right.key)
  ));
}
