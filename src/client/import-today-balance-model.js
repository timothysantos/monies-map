// "Today, against your bank app" in the Imports page's account check
// (DOMAIN.md "Today's Balance"): the figure a person types from their bank
// app, compared with the account's balance as of today. Compare only: the
// typed figure is never saved, sent or kept in the URL or on the device.
import { addDaysToIsoDate } from "./app-dates";
import { buildEntriesFilterSearch } from "./entry-filter-params";
import { formatDateOnly, parseMoneyInput } from "./formatters";

const MONEY_TEXT = /^-?\d[\d,]*(\.\d*)?$|^-?\.\d+$/;

/**
 * A typed balance in cents, read like the app's other money fields
 * (parseMoneyInput: commas, a minus), or null when it is not money.
 * @param {string} text
 * @returns {number | null}
 */
export function parseTypedBalance(text) {
  const compact = String(text ?? "").replace(/\s+/g, "").replace(/^(-?)S?\$/i, "$1");
  if (!MONEY_TEXT.test(compact)) {
    return null;
  }
  const minor = parseMoneyInput(compact, null);
  return Number.isFinite(minor) ? minor : null;
}

/**
 * The typed figure against the app's balance today, as the bank app shows
 * it: a card's amount owed is plus there and minus inside the app (the
 * opening and statement balances' convention). Null when there is nothing
 * to compare: no figure that reads as money, or no balance for today.
 * @param {{ kind: string, todayBalanceMinor?: number, typedText: string }} input
 * @returns {{ matches: boolean, tone: "in" | "short", appBalanceMinor: number, offByMinor: number } | null}
 */
export function compareTodayBalance({ kind, todayBalanceMinor, typedText }) {
  if (!Number.isFinite(todayBalanceMinor)) {
    return null;
  }
  const typedMinor = parseTypedBalance(typedText);
  if (typedMinor == null) {
    return null;
  }
  const appBalanceMinor = kind === "credit_card" ? -todayBalanceMinor : todayBalanceMinor;
  const offByMinor = Math.abs(typedMinor - appBalanceMinor);
  return {
    matches: offByMinor === 0,
    tone: offByMinor === 0 ? "in" : "short",
    appBalanceMinor,
    offByMinor
  };
}

/**
 * Entries on this account from the day after the statement to today, with
 * the Entries page's own filters (entry_wallet, entry_day_from/to). Null
 * when no day is left after the statement.
 */
export function buildEntriesSinceHref({ accountId, sinceDate, today, viewId }) {
  const dayFrom = sinceDate ? addDaysToIsoDate(sinceDate, 1) : "";
  if (!dayFrom || dayFrom > today) {
    return null;
  }
  const params = buildEntriesFilterSearch({
    viewId,
    month: today.slice(0, 7),
    scope: "direct_plus_shared",
    wallets: [accountId],
    dayFrom,
    dayTo: today
  }, { fromAsk: false });
  return `/entries?${params.toString()}`;
}

/**
 * "12 Dec", or "12 Dec 2025" outside this year: a statement's last day in
 * the account check.
 */
export function statementDayLabel(date, today) {
  const label = formatDateOnly(date);
  return date.slice(0, 4) === today.slice(0, 4) ? label.replace(` ${date.slice(0, 4)}`, "") : label;
}
