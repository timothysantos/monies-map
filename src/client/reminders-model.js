// What the To do cards at the top of Ask show, as plain data (docs/flows/
// reminders-flow.md). Pure: the server's reminders (GET /api/reminders), what
// this device remembers (reminders-device-state.js), the day, whether money is
// hidden and a money formatter go in; cards, their words, their money tones,
// the page each one opens and its Later choices come out. The components
// (reminders-block.jsx) only lay these out, and tests/reminders-client-model.
// test.mjs pins them.

import { isReminderHidden } from "./reminders-device-state";
import { shiftIsoDate } from "./reminders-actions";
import { remindersCopy as copy, reminderDate, reminderMonthName, reminderShortDate } from "./copy/reminders-copy";

// At most this many cards before "N more": a phone keeps the brief
// peeking above the chips, the wide docked panel has room for three.
export const PHONE_CARD_LIMIT = 2;
export const DOCK_CARD_LIMIT = 3;

export function cardLimitFor(placement) {
  return placement === "docked" ? DOCK_CARD_LIMIT : PHONE_CARD_LIMIT;
}

const nextMonthOf = (month) => {
  const [year, number] = month.split("-").map(Number);
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`;
};

// The coming Monday: next week's first day, never today.
export function nextMondayAfter(today) {
  const [year, month, day] = today.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return shiftIsoDate(today, ((8 - weekday) % 7) || 7);
}

// Later: Tomorrow, In 3 days, Next week, each with its date, then one "not
// for this one" choice for the kind. A price change has none of it ("Got it").
export function laterChoices(reminder, today) {
  const days = [
    { id: "tomorrow", label: copy.laterSheet.tomorrow, date: shiftIsoDate(today, 1) },
    { id: "in-3-days", label: copy.laterSheet.inThreeDays, date: shiftIsoDate(today, 3) },
    { id: "next-week", label: copy.laterSheet.nextWeek, date: nextMondayAfter(today) }
  ].map((choice) => ({ ...choice, dateText: reminderDate(choice.date) }));
  switch (reminder.kind) {
    // No natural "not for this one" for these: only later.
    case "scheduled_check":
      return { days, skips: [], note: copy.scheduledCheck.laterNote };
    case "waiting_files":
      return { days, skips: [], note: copy.waitingFiles.laterNote };
    case "split_links":
      return { days, skips: [], note: copy.splitLinks.laterNote };
    case "category_suggestions":
      return { days, skips: [], note: copy.categorySuggestions.laterNote };
    case "quick_words":
      return { days, skips: [copy.quickWords.skip], note: copy.quickWords.laterNote };
    case "card_bill":
      return { days, skips: [copy.cardBill.skip, copy.cardBill.elsewhere], note: copy.cardBill.laterNote };
    case "statement_missing":
      return { days, skips: [copy.statement.skip(reminderMonthName(nextMonthOf(reminder.statementMonth)))], note: copy.statement.laterNote };
    case "splits_waiting":
      return { days, skips: [copy.splits.skip], note: copy.splits.laterNote };
    case "month_close":
      return { days, skips: [copy.monthClose.skip], note: copy.monthClose.laterNote };
    case "tax_relief":
      return { days, skips: [copy.taxRelief.skip], note: copy.taxRelief.laterNote };
    default:
      return null;
  }
}

function laterTitleFor(reminder) {
  switch (reminder.kind) {
    case "scheduled_check": return copy.scheduledCheck.laterTitle(reminder.accountName);
    case "waiting_files": return copy.waitingFiles.laterTitle;
    case "split_links": return copy.splitLinks.laterTitle;
    case "category_suggestions": return copy.categorySuggestions.laterTitle;
    case "quick_words": return copy.quickWords.laterTitle;
    case "card_bill": return copy.cardBill.laterTitle(reminder.accountName);
    case "statement_missing": return copy.statement.laterTitle(reminder.accountName, reminderMonthName(reminder.statementMonth));
    case "splits_waiting": return reminder.direction === "between" ? copy.splits.laterTitleHousehold : copy.splits.laterTitle(otherName(reminder));
    case "month_close": return copy.monthClose.laterTitle(reminderMonthName(reminder.month));
    case "tax_relief": return copy.taxRelief.laterTitle;
    default: return "";
  }
}

// The other person in a Splits reminder, from the viewer's side.
function otherName(reminder) {
  return reminder.direction === "you_owe" ? reminder.toName : reminder.fromName;
}

// "today", "yesterday", or "on Mon 15 Dec".
function dayWords(date, today) {
  if (date === today) return copy.waitingFiles.today;
  if (date === shiftIsoDate(today, -1)) return copy.waitingFiles.yesterday;
  return copy.waitingFiles.onDay(reminderDate(date));
}

function moneyText(minor, currency, { hidden, formatMoney }) {
  return hidden ? copy.hiddenAmount : formatMoney(minor, currency);
}

// The page a card (or one of a checklist's rows) opens: a path and the
// filters to put on it. The view, month and scope come from the Ask page.
export function reminderTarget(reminder, row = null) {
  switch (reminder.kind) {
    case "scheduled_check":
      return { pathname: "/summary", extra: {} };
    // Check my books, where the full report runs.
    case "needs_fixing":
      return { pathname: "/check", extra: {} };
    case "waiting_files":
      return { pathname: "/imports", extra: {} };
    // Splits in its review of possible links.
    case "split_links":
      return { pathname: "/splits", extra: { split_mode: "matches" } };
    // Settings at its category suggestions.
    case "category_suggestions":
      return { pathname: "/settings", extra: { settings_section: "categoryRules" } };
    // The quick pad's list of payments that need a few words, opened in Ask.
    case "quick_words":
      return { pathname: "/ask", extra: {}, pad: "words", personId: reminder.personId };
    case "card_bill":
      return { pathname: "/entries", extra: { entry_wallet: reminder.accountId } };
    case "statement_missing":
      return { pathname: "/imports", extra: {} };
    case "splits_waiting":
      return { pathname: "/splits", extra: {} };
    case "price_change":
      return { pathname: "/entries", extra: { entry_search: reminder.payeeName } };
    case "tax_relief":
      return { pathname: "/summary", extra: {} };
    case "month_close":
      if (row === "other") return { pathname: "/entries", extra: { month: reminder.month, entry_category: "Other" } };
      if (row === "splits") return { pathname: "/splits", extra: {} };
      // "Open September" and the estimates row land on the Month page's
      // wrap-up card (design.md "Month wrap-up"), whose row opens exactly
      // the estimates in Entries.
      return { pathname: "/month", extra: { month: reminder.month }, hash: "#month-wrap-up" };
    default:
      return { pathname: "/summary", extra: {} };
  }
}

// The month's Splits balances another card says, when this device put
// every such card away: the month's own card says Splits instead (a count).
function splitsTakenBack(reminder, options) {
  const keys = reminder.coveredBy ?? [];
  return keys.length > 0 && keys.some((key) => isReminderHidden(options.state?.items?.[key], options.today)) ? reminder.coveredSplitsCount ?? 0 : 0;
}

// Only the leftovers: every row is something still to do, with its one action.
function checkRows(reminder, options) {
  const rows = copy.monthClose.checks;
  const takenBack = splitsTakenBack(reminder, options);
  const checks = takenBack
    ? reminder.checks.some((check) => check.id === "splits")
      ? reminder.checks.map((check) => (check.id === "splits" ? { id: "splits", done: false, count: check.count + takenBack } : check))
      : [...reminder.checks, { id: "splits", done: false, count: takenBack }]
    : reminder.checks;
  return checks.map((check) => {
    if (check.id === "other") {
      return { id: "other", done: false, label: rows.other.label, value: rows.other.value(check.count), amountText: "", amountTone: "neutral", opens: true };
    }
    if (check.id === "estimates") {
      return { id: "estimates", done: false, label: rows.estimates.label, value: rows.estimates.value(check.count), amountText: "", amountTone: "neutral", opens: true };
    }
    // Splits: one open balance with one person says how much; several only count.
    const single = typeof check.amountMinor === "number" && check.withName;
    return {
      id: "splits",
      done: false,
      label: rows.splits.label,
      value: single ? rows.splits.withName(check.withName) : rows.splits.many(check.count),
      amountText: single ? moneyText(check.amountMinor, check.currency ?? "SGD", options) : "",
      // The check does not say which way the money goes, so it stays plain ink.
      amountTone: "neutral",
      opens: true
    };
  });
}

function buildCard(reminder, options) {
  const { today, hidden, formatMoney } = options;
  const base = { key: reminder.key, kind: reminder.kind, hidden, target: reminderTarget(reminder), later: laterChoices(reminder, today), laterTitle: laterTitleFor(reminder), amountText: "", amountTone: "neutral" };
  switch (reminder.kind) {
    case "scheduled_check": {
      const monthName = reminderMonthName(reminder.firstShortDate.slice(0, 7));
      return {
        ...base,
        icon: "calendar",
        tone: "butter",
        title: copy.scheduledCheck.title({
          accountName: reminder.accountName,
          monthName,
          payee: reminder.payees.length === 1 ? reminder.payees[0] : copy.scheduledCheck.regular
        }),
        sentence: copy.scheduledCheck.sentence({
          dateText: reminderShortDate(reminder.statementEndDate),
          shortText: hidden ? "" : moneyText(reminder.shortMinor, reminder.currency, options),
          shortDateText: reminderShortDate(reminder.firstShortDate),
          hidden
        }),
        // What the payments leave uncovered: a shortfall, so rose (never while hidden).
        amountText: moneyText(reminder.shortMinor, reminder.currency, options),
        amountTone: hidden ? "neutral" : "short",
        primaryLabel: copy.scheduledCheck.open,
        quiet: "later"
      };
    }
    // The transfers whose two sides are not linked: "Link both" fixes them
    // here when they are clear pairs; "This is fine" is the check page's own.
    case "needs_fixing":
      return {
        ...base,
        later: null,
        icon: "transfer",
        tone: "sky",
        title: copy.needsFixing.transfersTitle(reminder.count),
        sentence: copy.needsFixing.transfersSentence,
        primaryLabel: reminder.clearPairCount > 0 ? copy.needsFixing.link(reminder.clearPairCount) : copy.needsFixing.open,
        primaryAction: reminder.clearPairCount > 0 ? "link-pairs" : "open",
        clearPairCount: reminder.clearPairCount,
        findings: reminder.findings,
        quiet: "fine"
      };
    case "waiting_files":
      return {
        ...base,
        icon: "file",
        tone: "sky",
        title: copy.waitingFiles.title(reminder.count),
        sentence: copy.waitingFiles.sentence(dayWords(reminder.newestDate, today)),
        primaryLabel: copy.waitingFiles.open(reminder.count),
        quiet: "later"
      };
    case "split_links":
      return {
        ...base,
        icon: "people",
        tone: "sky",
        title: copy.splitLinks.title(reminder.count),
        sentence: copy.splitLinks.sentence,
        primaryLabel: copy.splitLinks.open,
        quiet: "later"
      };
    case "category_suggestions":
      return {
        ...base,
        icon: "tag",
        tone: "lavender",
        title: copy.categorySuggestions.title(reminder.count),
        sentence: copy.categorySuggestions.sentence,
        primaryLabel: copy.categorySuggestions.open,
        quiet: "later"
      };
    case "quick_words":
      return {
        ...base,
        icon: "card",
        tone: "butter",
        title: copy.quickWords.title(reminder.count, reminder.allToday),
        sentence: copy.quickWords.sentence,
        primaryLabel: copy.quickWords.open,
        quiet: "later"
      };
    case "card_bill": {
      const overdue = reminder.daysUntilDue < 0;
      return {
        ...base,
        icon: "card",
        tone: "butter",
        title: copy.cardBill.title(reminder.accountName, reminder.daysUntilDue),
        sentence: copy.cardBill.sentence({
          dueText: reminderDate(reminder.dueDate),
          overdue,
          hasPaid: reminder.paidMinor > 0,
          paidText: reminder.paidMinor > 0 && !hidden ? moneyText(reminder.paidMinor, reminder.currency, options) : ""
        }),
        amountText: moneyText(reminder.leftMinor, reminder.currency, options),
        // Plain ink until the bill is late; then it is a debt (rose).
        amountTone: overdue && !hidden ? "short" : "neutral",
        primaryLabel: copy.cardBill.open,
        quiet: "later"
      };
    }
    case "statement_missing": {
      const monthName = reminderMonthName(reminder.statementMonth);
      return {
        ...base,
        icon: "file",
        tone: "sky",
        title: copy.statement.title(reminder.accountName, monthName),
        sentence: copy.statement.sentence(reminder.daysSinceExpected, reminderShortDate(reminder.expectedOn), monthName),
        primaryLabel: copy.statement.open,
        quiet: "later"
      };
    }
    case "splits_waiting": {
      const common = { direction: reminder.direction, otherName: otherName(reminder), fromName: reminder.fromName, toName: reminder.toName, weeks: reminder.weeks };
      const dateText = reminderShortDate(reminder.sinceDate);
      const isSettleUp = reminder.variant === "settle_up";
      return {
        ...base,
        icon: "people",
        tone: "person",
        personName: reminder.direction === "between" ? "" : otherName(reminder),
        title: isSettleUp ? copy.splits.settleUpTitle(common) : copy.splits.balanceTitle(common),
        sentence: isSettleUp
          ? copy.splits.settleUpSentence({ ...common, dateText, hidden })
          : copy.splits.balanceSentence({ ...common, groupName: reminder.groupName ?? "", dateText, hidden }),
        amountText: moneyText(reminder.amountMinor, reminder.currency, options),
        amountTone: hidden ? "neutral" : { you_owe: "short", owed_to_you: "in", between: "neutral" }[reminder.direction],
        primaryLabel: copy.splits.open,
        quiet: "later"
      };
    }
    case "price_change": {
      const delta = reminder.toMinor - reminder.fromMinor;
      return {
        ...base,
        later: null,
        icon: "repeat",
        tone: "lavender",
        title: copy.price.title({ payeeName: reminder.payeeName, newText: moneyText(reminder.toMinor, reminder.currency, options), period: reminder.period, hidden }),
        sentence: copy.price.sentence({
          oldText: moneyText(reminder.fromMinor, reminder.currency, options),
          higher: delta > 0,
          priorCount: reminder.priorChargeCount,
          period: reminder.period,
          dateText: reminderShortDate(reminder.firstNewChargeDate),
          hidden
        }),
        amountText: hidden ? copy.hiddenAmount : `${delta > 0 ? "+" : "-"}${formatMoney(Math.abs(delta), reminder.currency)}`,
        primaryLabel: copy.price.open,
        quiet: "got-it"
      };
    }
    case "tax_relief": {
      const names = [...new Set(reminder.items.map((item) => item.personName))];
      const lines = names.map((name) => copy.taxRelief.line({
        name,
        withName: names.length > 1,
        parts: reminder.items.filter((item) => item.personName === name).map((item) => copy.taxRelief.part(formatMoney(item.roomMinor, "SGD"), copy.taxRelief.reliefs[item.relief]))
      }));
      return {
        ...base,
        icon: "calendar",
        tone: "butter",
        title: copy.taxRelief.title(reminder.daysLeft),
        sentence: hidden ? copy.taxRelief.hiddenSentence : lines.join(" "),
        primaryLabel: copy.taxRelief.open,
        quiet: "later"
      };
    }
    case "month_close": {
      const monthName = reminderMonthName(reminder.month);
      const rows = checkRows(reminder, options);
      // Nothing of its own to show (another card says the rest): no card.
      if (!rows.length) return null;
      // "Everything else checks out" only when it does: not while a Splits
      // card says part of what is left.
      const elsewhere = (reminder.coveredBy?.length ?? 0) > 0 && !splitsTakenBack(reminder, options);
      return {
        ...base,
        icon: "calendar",
        tone: "sky",
        title: copy.monthClose.title(monthName, false),
        sentence: elsewhere ? copy.monthClose.sentenceSplitsElsewhere(rows.length) : copy.monthClose.sentence(rows.length),
        rows: rows.map((row) => ({ ...row, target: row.opens ? reminderTarget(reminder, row.id) : null })),
        primaryLabel: copy.monthClose.open(monthName),
        quiet: "later"
      };
    }
    default:
      return null;
  }
}

// The one mint line for a month that has just been finished.
function allInLine(reminder) {
  return {
    key: reminder.key,
    kind: "month_all_in",
    title: copy.monthClose.title(reminderMonthName(reminder.month), true)
  };
}

// The foldedLine a card shrinks to for the rest of the visit after a choice.
function foldedLine(key, choice) {
  return {
    key,
    kind: "folded",
    text: choice.until ? copy.folded.until(reminderDate(choice.until)) : choice.gotIt ? copy.folded.gotIt : copy.folded.skipped
  };
}

/**
 * The list Ask shows. `waitingOnBankCount` adds the one muted "Waiting on the
 * bank" line: never a card, never counted, and not something to do, so a
 * list with only that line is still empty ("Nothing needs you", unless
 * `todoIncomplete` says a To do read failed).
 * @param {{
 *   reminders: any[], state: import("./reminders-device-state").ReminderState, today: string, hidden: boolean,
 *   formatMoney: (minor: number, currency: string) => string, folded?: Record<string, { until?: string, gotIt?: boolean }>,
 *   allInKeys?: Set<string>, expanded?: boolean, limit: number, waitingOnBankCount?: number, todoIncomplete?: boolean
 * }} input
 */
export function buildReminderList({ reminders, state, today, hidden, formatMoney, folded = {}, allInKeys = new Set(), expanded = false, limit, waitingOnBankCount = 0, todoIncomplete = false }) {
  const options = { today, hidden, formatMoney, state };
  const entries = [];
  for (const reminder of reminders) {
    const item = state.items[reminder.key];
    if (folded[reminder.key]) {
      entries.push(foldedLine(reminder.key, folded[reminder.key]));
    } else if (reminder.kind === "month_close" && reminder.allDone) {
      // Finished: one line, once, and only for a checklist this device showed open.
      if ((item?.open && !item.doneShown && !isReminderHidden(item, today)) || allInKeys.has(reminder.key)) entries.push(allInLine(reminder));
    } else if (!isReminderHidden(item, today)) {
      const built = buildCard(reminder, options);
      if (built) entries.push(built);
    }
  }
  const shown = expanded ? entries : entries.slice(0, limit);
  return {
    entries: shown,
    total: entries.length,
    more: entries.length - shown.length,
    isEmpty: entries.length === 0,
    // "Nothing needs you" only when the whole answer was read: a To do read
    // that failed on the server may have left something out.
    canSayNothing: entries.length === 0 && !todoIncomplete,
    waitingLine: waitingOnBankCount > 0 ? copy.waitingOnBank(waitingOnBankCount) : null
  };
}

// The check-in signals a visible reminder already says, so "Since you last
// looked" skips them: a card bill with a reminder card is not also its
// headline, nor is the scheduled check. (A Later or "not for this one" on the
// card gives the headline back.)
export function coveredSignalKeys(reminders, state, today) {
  return reminders
    .filter((reminder) => (reminder.kind === "card_bill" || reminder.kind === "scheduled_check") && !isReminderHidden(state.items[reminder.key], today))
    .map((reminder) => (reminder.kind === "card_bill"
      ? `card-bill:${reminder.accountId}:${reminder.statementMonth}`
      : `upcoming-shortfall:${reminder.accountId}:${reminder.firstShortDate}`));
}

// The checklist's own keys that are finished and about to show their line:
// the hook freezes them for the visit, so the line stays after it is marked.
export function allInKeysToShow(reminders, state, today) {
  return reminders
    .filter((reminder) => reminder.kind === "month_close" && reminder.allDone)
    .filter((reminder) => {
      const item = state.items[reminder.key];
      return item?.open && !item.doneShown && !isReminderHidden(item, today);
    })
    .map((reminder) => reminder.key);
}

// Whether a month's leftovers card shows on this device (it has a row of its
// own, or a Splits row taken back from a card put away). Only a card that
// showed is remembered as open, so its "all in" line never follows a card
// the person never saw.
export function monthCardShows(reminder, state, today) {
  return reminder.kind === "month_close" && !reminder.allDone
    && (reminder.checks.length > 0 || splitsTakenBack(reminder, { state, today }) > 0);
}
