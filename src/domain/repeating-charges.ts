// Repeating charges (DOMAIN.md "Repeating charge"): the charges that come
// back every month, every 3 or 6 months, or every year (streaming, phone, broadband, S&CC,
// insurance, utilities), found in recorded entries by fixed rules. One engine
// for the Summary card "Subscriptions and bills", its Coming up list and the
// subscription price change reminder, so they never disagree about what a
// series is or when its price went up.
//
// Pure: the caller loads the charges (expenses only, never a transfer and
// never Investments or Savings), each account's latest entry date and the
// household's choices, and passes today. Nothing here calls AI or guesses:
// a series is the same payee (payeeKey, the rule Account routines use),
// charged about a month (or 3, 6 or 12 months) apart, at similar amounts, or
// one the household said repeats on an entry (a hand mark beats the rules).
import { addDays, addMonths, daysBetween, daysInMonth, monthsBetween } from "./money-signals/format";
import { payeeKey, payeeName } from "./account-routines";
import { isInvestmentsCategoryName, isSavingsCategoryName } from "./money-jobs";
import { REMINDER_THRESHOLDS } from "./reminders/thresholds";

export type RepeatingPeriod = "monthly" | "quarterly" | "half_yearly" | "yearly";
export const REPEATING_PERIODS: readonly RepeatingPeriod[] = Object.freeze(["monthly", "quarterly", "half_yearly", "yearly"]);

// How many months one period is.
export const PERIOD_MONTHS: Readonly<Record<RepeatingPeriod, number>> = Object.freeze({
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12
});

// The rules' numbers, as the approved design states them.
export const REPEATING_RULES = Object.freeze({
  // How far back charges are read: a monthly series needs about a year, a
  // yearly one two charges a year apart plus the one before a change.
  monthlyLookbackMonths: 13,
  yearlyLookbackMonths: 26,
  // Monthly: charges 25 to 35 days apart, 3 or more in a row.
  monthlyGapMinDays: 25,
  monthlyGapMaxDays: 35,
  monthlyMinRun: 3,
  // Two in a row that pass every other test "might repeat".
  mightRepeatRun: 2,
  // Those two fall on the same day of the month, give or take this many.
  mightRepeatDayToleranceDays: 1,
  // A charge that moved to another card or wording lands on the same day of
  // the next month, give or take this many.
  movedDayToleranceDays: 1,
  // A kept series may miss a month without leaving the list.
  keptGapMaxDays: 70,
  // Every 3 or every 6 months: 3 or more charges that far apart, each within
  // this many days of the same day, with nothing else from the payee between
  // (nor in the period before the first).
  spacedMinRun: 3,
  spacedDayToleranceDays: 7,
  // Yearly: 2 or more charges 11 to 13 months apart (the old rule, now at most
  // "might repeat"); a listed one is also on the same day of the year within
  // this many days. Either way nothing else from the payee in the months
  // between (nor in the 11 months before the first): a shop is never yearly.
  yearlyGapMinMonths: 11,
  yearlyGapMaxMonths: 13,
  yearlyMinRun: 2,
  yearlyDayToleranceDays: 5,
  // Two or three yearly charges may differ by a price rise, never by more
  // than this share of the middle amount (two shop visits a year apart do).
  yearlyStepRatio: 0.25,
  // A payee charged several times a month (an app store, a ride app): the
  // same amount on about the same day, one a month, 3 or more months in a row
  // is its own series. "About the same day": within this many days.
  sameAmountDayToleranceDays: 4,
  sameAmountMinRun: 3,
  // Among other purchases near that price in the same months (a ride app's
  // fares), three in a row is chance; the run must be longer.
  sameAmountBusyMinRun: 4,
  // A fixed charge stays within $1 or 5% (10% when charged in another
  // currency) of its amount.
  fixedToleranceMinor: 100,
  fixedToleranceRatio: 0.05,
  foreignToleranceRatio: 0.1,
  // A bill that changes each month stays within half to double its middle
  // amount. Counted only in these categories (or once kept); elsewhere it
  // "might repeat".
  varyingCategories: Object.freeze(["Bills", "Insurance"]),
  // "Not seen since": the usual day plus this many days has passed.
  lateGraceDays: 10,
  // "Went up" shows on the row for this many days from the first new charge
  // (the reminder keeps its own 45).
  wentUpShowDays: 90
});

// The price change rule the reminder and the row share: charges at one
// amount for several periods in a row, then a new amount at least $1 and 5%
// different. Its numbers are the reminder's (thresholds.ts priceChange).
const PRICE_CHANGE_RULES = REMINDER_THRESHOLDS.priceChange;

export interface PriceCharge {
  date: string;
  month: string;
  amountMinor: number;
}

// Whether two charges are one period apart: next month, 3 or 6 months on,
// or about a year on (a yearly charge can land a few days either side of
// the anniversary).
function isNextPeriod(period: RepeatingPeriod, previous: PriceCharge, next: PriceCharge) {
  const gap = monthsBetween(previous.month, next.month);
  return period === "yearly"
    ? gap >= REPEATING_RULES.yearlyGapMinMonths && gap <= REPEATING_RULES.yearlyGapMaxMonths
    : gap === PERIOD_MONTHS[period];
}

// The length of the run of one amount that ends just before `endIndex`
// (exclusive), going back one period at a time. 0 when `endIndex` is 0.
function runLengthBefore(period: RepeatingPeriod, series: PriceCharge[], endIndex: number) {
  if (endIndex <= 0) {
    return 0;
  }
  const amount = series[endIndex - 1].amountMinor;
  let length = 1;
  for (let index = endIndex - 2; index >= 0; index -= 1) {
    if (series[index].amountMinor !== amount || !isNextPeriod(period, series[index], series[index + 1])) {
      break;
    }
    length += 1;
  }
  return length;
}

/**
 * The price change in a series sorted by date, or null: the newest run of
 * one amount, the run before it at a different amount (3 charges for a
 * monthly one, 2 for any longer period), a step of at least $1 and 5%, and
 * a first new charge no more than `showDays` before today.
 */
export function detectPriceChange<T extends PriceCharge>(period: RepeatingPeriod, series: T[], today: string, showDays: number) {
  const { stableMonthlyCharges, stableYearlyCharges, minChangeMinor, minChangeRatio } = PRICE_CHANGE_RULES;
  if (!series.length) {
    return null;
  }
  const last = series[series.length - 1];
  let firstNew = series.length - 1;
  while (firstNew > 0 && series[firstNew - 1].amountMinor === last.amountMinor && isNextPeriod(period, series[firstNew - 1], series[firstNew])) {
    firstNew -= 1;
  }
  if (firstNew === 0 || !isNextPeriod(period, series[firstNew - 1], series[firstNew])) {
    return null;
  }
  const priorCount = runLengthBefore(period, series, firstNew);
  const oldAmount = series[firstNew - 1].amountMinor;
  const change = Math.abs(last.amountMinor - oldAmount);
  const sinceFirstNew = daysBetween(series[firstNew].date, today);
  const enoughHistory = priorCount >= (period === "monthly" ? stableMonthlyCharges : stableYearlyCharges);
  if (!enoughHistory || change < minChangeMinor || change < oldAmount * minChangeRatio || sinceFirstNew < 0 || sinceFirstNew > showDays) {
    return null;
  }
  return { oldAmount, newAmount: last.amountMinor, lastOldCharge: series[firstNew - 1], firstNewCharge: series[firstNew], priorCount };
}

// One charge as the engine reads it. A loader may pass one row for several
// charges of one description in one month (`ids` longer than one): such a
// month is never part of a whole-payee series unless the household kept it.
// `parts` then names each charge, so a payee charged several times a month
// can still show a series of one amount inside it.
export interface RepeatingChargeRow {
  ids: string[];
  date: string;
  description: string;
  // Positive: the view's amount of the charge (or of all of `ids`).
  amountMinor: number;
  accountId: string;
  categoryName: string;
  entryType: string;
  // Charged in another currency: amounts are compared within 10%.
  isForeign: boolean;
  // Each charge of a row that holds several (same order as `ids` need not
  // hold): its id, date and the view's amount.
  parts?: Array<{ id: string; date: string; amountMinor: number }>;
}

export type RepeatingChoiceKind = "kept" | "not_repeating";

export interface RepeatingChoice {
  choice: RepeatingChoiceKind | null;
  displayName: string | null;
}

// Said by hand on an entry (DOMAIN.md "Repeating Charge", "said by hand"):
// this payee's charges (or, for a payee charged several times a month, its
// charges of about this amount) repeat every `period`, until `endsMonth`
// when one is given. Beats the rules: listed even when they would not find
// it, and never "not seen since" or "stopped" once it has an end.
export interface RepeatingMark {
  payeeKey: string;
  // Null: every charge of the payee. A number: the charges within the fixed
  // tolerance of it.
  amountMinor: number | null;
  period: RepeatingPeriod;
  endsMonth: string | null;
}

export type RepeatingStatus = "active" | "late" | "stopped" | "might_repeat" | "taken_off";

export interface RepeatingCharge {
  date: string;
  amountMinor: number;
  ids: string[];
}

export interface RepeatingSeries {
  // payeeKey + "|" + period, and "|" + the amount for a series of one amount
  // inside a payee charged several times a month: what a choice is kept
  // against.
  seriesKey: string;
  payeeKey: string;
  // The household's own name for it (Rename), else the payee as said.
  name: string;
  payeeName: string;
  // A series of one amount inside a busy payee: that amount, shown beside
  // the name so two can be told apart.
  amountTag?: number;
  period: RepeatingPeriod;
  // "fixed" (one amount, maybe a price change) or "varies" (a bill that
  // changes each month).
  amountKind: "fixed" | "varies";
  status: RepeatingStatus;
  kept: boolean;
  // Said by hand on an entry, and the last month it runs, when given.
  handMarked: boolean;
  endsMonth?: string;
  renamed: boolean;
  // The latest charge's category and account.
  categoryName: string;
  accountId: string;
  // The middle day of the month of the last 3 charges.
  usualDay: number;
  // When the next one usually comes (every 3, 6 or 12 months: the last
  // date that many months on).
  nextDate: string;
  // How many charges in a row were found.
  runLength: number;
  charges: Array<RepeatingCharge & { accountId: string; isForeign: boolean; categoryName: string }>;
  latest: RepeatingCharge;
  // The lowest and highest of the last 3 charges.
  lastThree: { lowMinor: number; highMinor: number };
  // The focus month (the last complete month) and the 12 months ending it.
  focus: { amountMinor: number; ids: string[] };
  year: { amountMinor: number; ids: string[] };
  // Whether the price change rule may read it: one fixed amount, each charge
  // in this currency and on its own (the reminder's guard).
  priceable: boolean;
  // The last charge at the old price and the first at the new one.
  wentUp?: { fromMinor: number; toMinor: number; lastOldDate: string; firstNewDate: string; fromIds: string[]; toIds: string[] };
  // The month of the last charge, for a series that is late or stopped.
  lastSeenMonth?: string;
}

export interface RepeatingChargesInput {
  today: string;
  rows: RepeatingChargeRow[];
  // Each account's latest entry date: a statement not in yet is not a
  // stopped subscription.
  accountLatestDate: Record<string, string>;
  choices?: Record<string, RepeatingChoice>;
  marks?: RepeatingMark[];
}

export interface RepeatingChargesResult {
  focusMonth: string;
  yearStartMonth: string;
  // Listed and counted: active and late series, then stopped ones (paid,
  // so counted, shown in the fold).
  series: RepeatingSeries[];
  // Two in a row, a year apart without the same day, or an amount that
  // changes outside Bills and Insurance: listed apart, never counted until
  // kept.
  mightRepeat: RepeatingSeries[];
  // "Not a subscription or bill": listed apart, never counted.
  takenOff: RepeatingSeries[];
}

const median = (values: number[]) => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};

export function withinFixed(amount: number, base: number, foreign: boolean) {
  const ratio = foreign ? REPEATING_RULES.foreignToleranceRatio : REPEATING_RULES.fixedToleranceRatio;
  return Math.abs(amount - base) <= Math.max(REPEATING_RULES.fixedToleranceMinor, base * ratio);
}

// One amount, or one step to a new amount (a price change): the charges
// split into stretches that each stay near their first amount, at most 3,
// and any stretch between the first and the last has 2 or more. A step is
// believed only beside 3 or more charges that held an amount: two shop
// visits at two prices, or three at three, are not a price change.
function isFixedAmount(charges: Array<RepeatingCharge & { isForeign: boolean }>, period: RepeatingPeriod) {
  const stretches: number[] = [];
  let base = charges[0].amountMinor;
  let length = 0;
  for (const charge of charges) {
    if (withinFixed(charge.amountMinor, base, charge.isForeign)) {
      length += 1;
    } else {
      stretches.push(length);
      base = charge.amountMinor;
      length = 1;
    }
  }
  stretches.push(length);
  const held = stretches.filter((count) => count >= 2).reduce((sum, count) => sum + count, 0);
  return stretches.length <= 3 && stretches.slice(1, -1).every((count) => count >= 2)
    && (stretches.length === 1 || held >= REPEATING_RULES.monthlyMinRun || (period === "yearly" && isNearOneAmount(charges)));
}

function isNearOneAmount(charges: RepeatingCharge[]) {
  const middle = median(charges.map((charge) => charge.amountMinor));
  return charges.every((charge) => Math.abs(charge.amountMinor - middle) <= middle * REPEATING_RULES.yearlyStepRatio);
}

function isVaryingAmount(charges: RepeatingCharge[]) {
  const middle = median(charges.map((charge) => charge.amountMinor));
  return charges.every((charge) => charge.amountMinor * 2 >= middle && charge.amountMinor <= middle * 2);
}

// The day a charge falls on in a month: its usual day, kept inside the month.
function dayIn(month: string, day: number) {
  return `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, "0")}`;
}

// The same day `months` later, kept inside that month.
function sameDayLater(date: string, months: number) {
  return dayIn(addMonths(date.slice(0, 7), months), Number(date.slice(8, 10)));
}

interface Charge extends RepeatingCharge {
  month: string;
  description: string;
  accountId: string;
  categoryName: string;
  isForeign: boolean;
  multiple: boolean;
  // A row of several charges: each one on its own.
  parts?: Charge[];
}

// The latest run: back from the newest charge while each is one period
// after the one before.
function latestRun(charges: Charge[], linked: (previous: Charge, next: Charge) => boolean) {
  let start = charges.length - 1;
  while (start > 0 && linked(charges[start - 1], charges[start])) {
    start -= 1;
  }
  return charges.slice(start);
}

function mergeMonths(charges: Charge[]): Charge[] {
  const byMonth = new Map<string, Charge>();
  for (const charge of charges) {
    const current = byMonth.get(charge.month);
    byMonth.set(charge.month, current
      ? { ...current, amountMinor: current.amountMinor + charge.amountMinor, ids: [...current.ids, ...charge.ids], multiple: true }
      : charge);
  }
  return [...byMonth.values()];
}

// Each charge on its own: a row of several is split into its parts.
const expand = (charges: Charge[]) => charges.flatMap((charge) => charge.parts ?? [charge]);

// Whether the payee charged anything else strictly between two charges.
function nothingBetween(all: Charge[], previous: Charge, next: Charge) {
  return !all.some((other) => other.date > previous.date && other.date < next.date);
}

// Whether the run's charges are the payee's only ones from `monthsBefore`
// months before the first of them to the last: nothing between, and no
// visit just before (a trip's two shops a year apart are not a yearly bill).
function onlyChargesOfPayee(all: Charge[], run: Charge[], monthsBefore: number) {
  const from = addMonths(run[0].month, -monthsBefore);
  const last = run[run.length - 1].date;
  const ids = new Set(run.flatMap((charge) => charge.ids));
  return all.every((other) => other.month < from || other.date > last || other.ids.every((id) => ids.has(id)));
}

// Whether `next` lands on `previous`'s day `months` on, within `tolerance`.
function onTheSameDay(previous: Charge, next: Charge, months: number, tolerance: number) {
  return Math.abs(daysBetween(sameDayLater(previous.date, months), next.date)) <= tolerance;
}

interface Found {
  period: RepeatingPeriod;
  run: Charge[];
  choice?: RepeatingChoice;
  // "might repeat" whatever its length (a weak yearly match, or an amount
  // that changes outside Bills and Insurance).
  weak?: boolean;
  handMark?: RepeatingMark;
  amountTag?: number;
}

type Built = { series: RepeatingSeries; weak: boolean };

function buildSeries(
  key: string,
  found: Found,
  input: RepeatingChargesInput,
  windows: { focusMonth: string; yearStartMonth: string }
): Built | null {
  const { period, run, choice, handMark } = found;
  const kept = choice?.choice === "kept" || Boolean(handMark);
  const fixed = isFixedAmount(run, period);
  const varies = !fixed && isVaryingAmount(run);
  if (!fixed && !varies && !handMark) {
    return null;
  }
  // An amount that changes counts only in Bills or Insurance, or once kept;
  // anywhere else, charged once a month, it "might repeat".
  const varyingWeak = !fixed && !kept && !REPEATING_RULES.varyingCategories.includes(run.at(-1)!.categoryName);
  // And only with 3 or more monthly charges behind it: two charges at two
  // amounts, a month or a year apart, are two visits to a shop.
  if (varyingWeak && (period === "yearly" || run.length < REPEATING_RULES.monthlyMinRun)) {
    return null;
  }
  const latest = run[run.length - 1];
  const lastThree = run.slice(-3);
  const usualDay = median(lastThree.map((charge) => Number(charge.date.slice(8, 10))));
  const nextDate = period === "monthly"
    ? dayIn(addMonths(latest.month, 1), usualDay)
    : sameDayLater(latest.date, PERIOD_MONTHS[period]);
  const seriesKey = `${key}|${period}${found.amountTag !== undefined ? `|${found.amountTag}` : ""}`;

  // Late: the usual day plus 10 days has passed with no charge, and the
  // account it came from has later entries (so the statement is in). A
  // second missed charge (every month or every 3 months) moves it to
  // stopped; a kept one never stops, and one said by hand to end is never
  // late at all (it leaves the list after its last month).
  const grace = REPEATING_RULES.lateGraceDays;
  const accountReach = input.accountLatestDate[latest.accountId] ?? "";
  const missedOnce = addDays(nextDate, grace);
  const nextAfter = period === "monthly"
    ? dayIn(addMonths(nextDate.slice(0, 7), 1), usualDay)
    : period === "quarterly" ? sameDayLater(nextDate, 3) : "";
  const missedTwice = nextAfter ? addDays(nextAfter, grace) : "";
  let status: RepeatingStatus = "active";
  if (!handMark?.endsMonth && input.today > missedOnce && accountReach > missedOnce) {
    status = !kept && missedTwice && input.today > missedTwice && accountReach > missedTwice ? "stopped" : "late";
  }

  const inYear = run.filter((charge) => charge.month >= windows.yearStartMonth && charge.month <= windows.focusMonth);
  const inFocus = run.filter((charge) => charge.month === windows.focusMonth);
  const total = (list: Charge[]) => ({ amountMinor: list.reduce((sum, charge) => sum + charge.amountMinor, 0), ids: list.flatMap((charge) => charge.ids) });

  // "Went up": the reminder's own rule, over charges in this currency.
  const priceable = fixed && run.every((charge) => !charge.isForeign && !charge.multiple);
  const change = priceable ? detectPriceChange(period, run, input.today, REPEATING_RULES.wentUpShowDays) : null;

  const ownName = choice?.displayName?.trim() || "";
  // The payee as a person says it, without a web address's ending
  // ("NETFLIX.COM" is "Netflix").
  const said = payeeName(latest.description.replace(/\.(?:COM|NET|ORG|SG|CO|IO)\b/gi, "")) || key;
  const series: RepeatingSeries = {
    seriesKey,
    payeeKey: key,
    name: ownName || said,
    payeeName: said,
    ...(found.amountTag !== undefined ? { amountTag: found.amountTag } : {}),
    period,
    amountKind: fixed ? "fixed" : "varies",
    status,
    kept,
    handMarked: Boolean(handMark),
    ...(handMark?.endsMonth ? { endsMonth: handMark.endsMonth } : {}),
    renamed: Boolean(ownName),
    categoryName: latest.categoryName,
    accountId: latest.accountId,
    usualDay,
    nextDate,
    runLength: run.length,
    charges: run.map(({ date, amountMinor, ids, accountId, isForeign, categoryName }) => ({ date, amountMinor, ids, accountId, isForeign, categoryName })),
    latest: { date: latest.date, amountMinor: latest.amountMinor, ids: latest.ids },
    lastThree: {
      lowMinor: Math.min(...lastThree.map((charge) => charge.amountMinor)),
      highMinor: Math.max(...lastThree.map((charge) => charge.amountMinor))
    },
    focus: total(inFocus),
    year: total(inYear),
    priceable,
    ...(change ? {
      wentUp: {
        fromMinor: change.oldAmount,
        toMinor: change.newAmount,
        firstNewDate: change.firstNewCharge.date,
        lastOldDate: change.lastOldCharge.date,
        fromIds: change.lastOldCharge.ids,
        toIds: change.firstNewCharge.ids
      }
    } : {}),
    ...(status === "late" || status === "stopped" ? { lastSeenMonth: latest.month } : {})
  };
  return { series, weak: Boolean(found.weak) || varyingWeak };
}

// Whether an entry can be part of a repeating series at all: an expense, not
// money moved into Investments or Savings.
export function isRepeatingCandidate(row: Pick<RepeatingChargeRow, "entryType" | "categoryName" | "amountMinor">) {
  return row.entryType === "expense"
    && row.amountMinor > 0
    && !isInvestmentsCategoryName(row.categoryName)
    && !isSavingsCategoryName(row.categoryName);
}

// The first and last month a page reads, for today: the yearly window.
export function repeatingWindowStart(today: string) {
  return `${addMonths(today.slice(0, 7), -REPEATING_RULES.yearlyLookbackMonths)}-01`;
}

// Said by hand: the payee's charges (one amount's, for a busy payee), one a
// month at most (two in one month added together), back from the newest
// while each is no more than two periods after the one before (one may be
// missed). Needs only one charge.
function handRun(charges: Charge[], mark: RepeatingMark, monthlyStart: string): Charge[] {
  const pool = mark.amountMinor === null
    ? charges
    : expand(charges).filter((charge) => withinFixed(charge.amountMinor, mark.amountMinor!, charge.isForeign));
  const windowed = mark.period === "monthly" ? pool.filter((charge) => charge.month >= monthlyStart) : pool;
  const merged = mergeMonths(windowed.filter((charge) => !mark.endsMonth || charge.month <= mark.endsMonth));
  if (!merged.length) {
    return [];
  }
  const step = PERIOD_MONTHS[mark.period];
  return latestRun(merged, (previous, next) => monthsBetween(previous.month, next.month) <= step * 2);
}

// The longer periods the rules look for when a payee is not charged every
// month: every 3 months, every 6 months (3 charges or more, on the same day,
// nothing else between), then every year.
function findSpaced(all: Charge[], choices: Record<string, RepeatingChoice>, key: string): Found | null {
  const singles = expand(all);
  for (const period of ["quarterly", "half_yearly"] as const) {
    const choice = choices[`${key}|${period}`];
    const kept = choice?.choice === "kept";
    const months = PERIOD_MONTHS[period];
    const run = latestRun(all, (previous, next) => (
      !previous.multiple && !next.multiple
      && monthsBetween(previous.month, next.month) === months
      && onTheSameDay(previous, next, months, REPEATING_RULES.spacedDayToleranceDays)
      && nothingBetween(singles, previous, next)
    ));
    if ((run.length >= REPEATING_RULES.spacedMinRun && onlyChargesOfPayee(singles, run, months - 1)) || (kept && run.length >= 2)) {
      return { period, run, choice };
    }
  }

  // Yearly. The old rule (11 to 13 months apart) is the floor; a listed one
  // is also on the same day of the year within a few days with nothing else
  // from the payee in the months between. A shop that happens to see the
  // same amount a year apart "might repeat" at most; one visited in between
  // is never yearly. A kept one is listed on the old rule alone.
  const choice = choices[`${key}|yearly`];
  const kept = choice?.choice === "kept";
  const loose = (previous: Charge, next: Charge) => {
    const gap = monthsBetween(previous.month, next.month);
    return gap >= REPEATING_RULES.yearlyGapMinMonths && gap <= REPEATING_RULES.yearlyGapMaxMonths
      && (kept || nothingBetween(singles, previous, next));
  };
  const run = latestRun(all, loose);
  if (!(run.length >= REPEATING_RULES.yearlyMinRun || (kept && run.length >= 1)) || !run.every((charge) => !charge.multiple || kept)) {
    return null;
  }
  if (!kept && !onlyChargesOfPayee(singles, run, REPEATING_RULES.yearlyGapMinMonths)) {
    return null;
  }
  const strict = run.every((charge, index) => index === 0
    || onTheSameDay(run[index - 1], charge, 12, REPEATING_RULES.yearlyDayToleranceDays));
  return { period: "yearly", run, choice, weak: !kept && !strict };
}

// A payee charged several times a month (APPLE.COM/BILL, Google Play, Grab):
// the same amount on about the same day, once a month, 3 or more months in a
// row is its own series, named with the payee and the amount. Rides and
// groceries change amount and day, so they never line up.
function findSameAmount(all: Charge[], key: string, choices: Record<string, RepeatingChoice>, taken: Set<string>): Found[] {
  // A row of several charges read without its parts cannot be split here.
  const singles = expand(all).filter((charge) => !charge.multiple && !taken.has(charge.ids[0]));
  const groups: Charge[][] = [];
  for (const charge of singles) {
    const group = groups.find((list) => withinFixed(charge.amountMinor, list[0].amountMinor, charge.isForeign));
    if (group) {
      group.push(charge);
    } else {
      groups.push([charge]);
    }
  }
  const found: Found[] = [];
  for (const group of groups) {
    if (group.length < REPEATING_RULES.sameAmountMinRun) {
      continue;
    }
    const byMonth = new Map<string, Charge[]>();
    for (const charge of group) {
      const list = byMonth.get(charge.month);
      if (list) {
        list.push(charge);
      } else {
        byMonth.set(charge.month, [charge]);
      }
    }
    // Back from the newest charge that has a run behind it: each month the
    // one charge on about the same day. A stray charge at the same amount
    // (a ride, a top-up) is stepped over, never part of the run.
    for (let end = group.length - 1; end >= REPEATING_RULES.sameAmountMinRun - 1; end -= 1) {
      const run = [group[end]];
      for (;;) {
        const next = run[0];
        const before = (byMonth.get(addMonths(next.month, -1)) ?? []).filter((charge) => (
          onTheSameDay(charge, next, 1, REPEATING_RULES.sameAmountDayToleranceDays)
        ));
        if (before.length !== 1) {
          break;
        }
        run.unshift(before[0]);
      }
      if (run.length < REPEATING_RULES.sameAmountMinRun) {
        continue;
      }
      // Two of one amount from the same account in one of its months: not
      // one charge a month (a grocer's usual basket, twice). A purchase a
      // few cents off on another day is only shopping at the same shop.
      const doubled = run.some((one) => byMonth.get(one.month)!.some((charge) => (
        charge !== one && charge.accountId === one.accountId
        && (charge.amountMinor === one.amountMinor || Math.abs(daysBetween(charge.date, one.date)) <= REPEATING_RULES.sameAmountDayToleranceDays)
      )));
      // Near-priced purchases on other days beside the run: a membership
      // inside a busy shop holds its price for longer than chance does.
      const busy = run.some((one) => byMonth.get(one.month)!.some((charge) => charge !== one && charge.accountId === one.accountId));
      if (!doubled && (!busy || run.length >= REPEATING_RULES.sameAmountBusyMinRun)) {
        const amountTag = run[0].amountMinor;
        found.push({ period: "monthly", run, amountTag, choice: choices[`${key}|monthly|${amountTag}`] });
        break;
      }
    }
  }
  return found;
}

// The charges the hand marks did not take. A row of several keeps the parts
// left: one part is a charge of its own, several stay one row.
function withoutTaken(all: Charge[], taken: Set<string>): Charge[] {
  if (!taken.size) {
    return all;
  }
  return all.flatMap((charge) => {
    if (!charge.ids.some((id) => taken.has(id))) {
      return [charge];
    }
    const left = (charge.parts ?? []).filter((part) => !taken.has(part.ids[0]));
    if (left.length <= 1) {
      return left;
    }
    return [{ ...charge, amountMinor: left.reduce((sum, part) => sum + part.amountMinor, 0), ids: left.map((part) => part.ids[0]), parts: left }];
  });
}

function detectPayee(key: string, all: Charge[], monthlyStart: string, choices: Record<string, RepeatingChoice>, taken: Set<string>): Found[] {
  const monthlyChoice = choices[`${key}|monthly`];
  const pool = withoutTaken(all, taken);
  if (!pool.length) {
    return [];
  }
  // Monthly first: the last 13 months, one charge a month, 25 to 35 days
  // apart. A kept one may have two in a month (added together) or miss one.
  const recent = pool.filter((charge) => charge.month >= monthlyStart);
  const keptMonthly = monthlyChoice?.choice === "kept";
  const monthlyCharges = keptMonthly ? mergeMonths(recent) : recent;
  let monthly: Found | null = null;
  if (monthlyCharges.length) {
    const run = latestRun(monthlyCharges, (previous, next) => {
      const gap = daysBetween(previous.date, next.date);
      if (previous.multiple || next.multiple) {
        return keptMonthly && monthsBetween(previous.month, next.month) === 1;
      }
      return gap >= REPEATING_RULES.monthlyGapMinDays && gap <= (keptMonthly ? REPEATING_RULES.keptGapMaxDays : REPEATING_RULES.monthlyGapMaxDays);
    });
    const clean = run.every((charge) => !charge.multiple) || keptMonthly;
    if (clean && (run.length >= REPEATING_RULES.mightRepeatRun || (keptMonthly && run.length >= 1))) {
      monthly = { period: "monthly", run, choice: monthlyChoice };
    }
  }
  if (monthly && monthly.run.length >= REPEATING_RULES.monthlyMinRun) {
    return [monthly];
  }
  const spaced = findSpaced(pool, choices, key);
  if (spaced && !spaced.weak) {
    return [spaced];
  }
  // Busy in the last 13 months (two charges in one month, or a row of
  // several): look for series of one amount inside it.
  const busy = recent.some((charge, index) => charge.multiple || (index > 0 && recent[index - 1].month === charge.month));
  if (busy && !keptMonthly) {
    const sameAmount = findSameAmount(recent, key, choices, taken);
    if (sameAmount.length) {
      return sameAmount;
    }
  }
  return [monthly ?? spaced].filter((item): item is Found => Boolean(item));
}

// How the money was sent, not who it went to: never a shared name.
const PAYMENT_WORDS = new Set(["PAYNOW", "PAYPAL", "GIRO", "FAST", "NETS", "TRANSFER", "PAYMENT", "BILL", "GRAB", "GOOGLE", "APPLE", "AMAZON"]);

// A bank that rewords a payee part way through ("www.anywheel." becomes
// "www.anywheel.sg", a PayNow line moves its words around) would otherwise
// leave one stopped charge and one new one. Two wordings are one payee when
// the keys are alike (one is the start of the other with the spaces out, or
// one's words are all in the other) and a charge under one is followed about
// a month later, from the same account at the same amount, by a charge under
// the other. A payee the household chose or marked for stays as it is. The
// joined payee takes the newest wording's key.
function joinRewordedPayees(byPayee: Map<string, Charge[]>, settled: (key: string) => boolean) {
  const facts = [...byPayee.keys()].filter((key) => !settled(key)).map((key) => {
    const words = [...new Set(key.split(" ").filter(Boolean))];
    return { key, squashed: words.join(""), words, wordSet: new Set(words), singles: null as Charge[] | null };
  });
  type Fact = typeof facts[number];
  const buckets = new Map<string, Fact[]>();
  for (const fact of facts) {
    const bucket = fact.squashed.slice(0, 8);
    const list = buckets.get(bucket);
    if (list) {
      list.push(fact);
    } else {
      buckets.set(bucket, [fact]);
    }
  }
  const singlesOf = (fact: Fact) => (fact.singles ??= expand(byPayee.get(fact.key)!));
  const follows = (left: Charge[], right: Charge[]) => left.some((one) => right.some((other) => {
    if (one.accountId !== other.accountId) {
      return false;
    }
    const gap = Math.abs(daysBetween(one.date, other.date));
    return gap >= REPEATING_RULES.monthlyGapMinDays && gap <= REPEATING_RULES.monthlyGapMaxDays
      && withinFixed(other.amountMinor, one.amountMinor, one.isForeign || other.isForeign);
  }));
  const parent = new Map<string, string>();
  const root = (key: string): string => {
    const up = parent.get(key);
    return up && up !== key ? root(up) : key;
  };
  const join = (left: Fact, right: Fact) => {
    if (root(left.key) !== root(right.key) && follows(singlesOf(left), singlesOf(right))) {
      parent.set(root(left.key), root(right.key));
    }
  };
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) {
      continue;
    }
    // One wording cut short: sorted, the longer wordings that start with a
    // shorter one sit right after it, so no pair is tried that cannot match.
    bucket.sort((left, right) => (left.squashed < right.squashed ? -1 : left.squashed > right.squashed ? 1 : 0));
    for (let left = 0; left < bucket.length; left += 1) {
      const short = bucket[left].squashed;
      if (short.length < 8) {
        continue;
      }
      for (let right = left + 1; right < bucket.length && bucket[right].squashed.startsWith(short); right += 1) {
        join(bucket[left], bucket[right]);
      }
    }
    // The same words in another order, or with words added: found through
    // each wording's rarest word, so only wordings that share it are tried.
    const byWord = new Map<string, Fact[]>();
    for (const fact of bucket) {
      for (const word of fact.words) {
        const list = byWord.get(word);
        if (list) {
          list.push(fact);
        } else {
          byWord.set(word, [fact]);
        }
      }
    }
    for (const few of bucket) {
      if (few.words.length < 3) {
        continue;
      }
      const rarest = few.words.reduce((best, word) => (byWord.get(word)!.length < byWord.get(best)!.length ? word : best));
      for (const many of byWord.get(rarest)!) {
        if (many !== few && many.words.length >= few.words.length && few.words.every((word) => many.wordSet.has(word))) {
          join(few, many);
        }
      }
    }
  }
  // A charge that moved to another card, or that the bank renamed past the
  // tests above ("shopee singapore mp" on one card, "shopee sg mp" on the
  // next): the wordings share only their first word, so the charge itself has
  // to hand over. One wording's last charge at an amount, which it had also
  // charged the month before, is followed the very next month on the same
  // day by the other wording's first charge at that exact amount. A payment
  // word is nobody's name, so it never counts as a shared first word.
  const starts = new Map<string, Array<{ fact: Fact; charge: Charge }>>();
  const ends: Array<{ fact: Fact; first: string; charge: Charge }> = [];
  for (const fact of facts) {
    const first = fact.words[0] ?? "";
    if (first.length < 4 || PAYMENT_WORDS.has(first.toUpperCase()) || /^\d+$/.test(first)) {
      continue;
    }
    const byAmount = new Map<number, Charge[]>();
    for (const charge of singlesOf(fact)) {
      if (charge.multiple) {
        continue;
      }
      const list = byAmount.get(charge.amountMinor);
      if (list) {
        list.push(charge);
      } else {
        byAmount.set(charge.amountMinor, [charge]);
      }
    }
    for (const [amount, list] of byAmount) {
      list.sort((left, right) => left.date.localeCompare(right.date));
      const start = `${first}|${amount}|${list[0].month}`;
      starts.set(start, [...(starts.get(start) ?? []), { fact, charge: list[0] }]);
      const last = list[list.length - 1];
      if (list.length >= 2 && onTheSameDay(list[list.length - 2], last, 1, REPEATING_RULES.movedDayToleranceDays)) {
        ends.push({ fact, first, charge: last });
      }
    }
  }
  for (const end of ends) {
    for (const start of starts.get(`${end.first}|${end.charge.amountMinor}|${addMonths(end.charge.month, 1)}`) ?? []) {
      if (start.fact !== end.fact && root(start.fact.key) !== root(end.fact.key)
        && onTheSameDay(end.charge, start.charge, 1, REPEATING_RULES.movedDayToleranceDays)) {
        parent.set(root(end.fact.key), root(start.fact.key));
      }
    }
  }
  if (!parent.size) {
    return byPayee;
  }
  const groups = new Map<string, string[]>();
  for (const key of byPayee.keys()) {
    groups.set(root(key), [...(groups.get(root(key)) ?? []), key]);
  }
  const joined = new Map<string, Charge[]>();
  const newest = (key: string) => byPayee.get(key)!.reduce((latest, charge) => (charge.date > latest ? charge.date : latest), "");
  for (const keys of groups.values()) {
    const key = keys.reduce((best, next) => (newest(next) > newest(best) ? next : best));
    joined.set(key, keys.flatMap((one) => byPayee.get(one)!));
  }
  return joined;
}

// A shop the household drops into, not a charge that repeats: the rules
// found a run, but the payee was paid as often outside it. Never asked of a
// series said by hand or kept, nor of 3 or more charges at one amount (a
// membership inside a busy shop). Two charges a month apart also need about
// the same day of the month, as a new subscription has.
function isDropIn(item: Found, all: Charge[], monthlyStart: string): boolean {
  if (item.handMark || item.choice?.choice === "kept" || item.period !== "monthly") {
    return false;
  }
  const run = item.run;
  const short = run.length < REPEATING_RULES.monthlyMinRun;
  if (short && run.length === 2 && !onTheSameDay(run[0], run[1], 1, REPEATING_RULES.mightRepeatDayToleranceDays)) {
    return true;
  }
  const last = run[run.length - 1];
  const oneAmount = run.every((charge) => withinFixed(charge.amountMinor, last.amountMinor, charge.isForeign || last.isForeign));
  if (oneAmount && !short) {
    return false;
  }
  const inRun = new Set(run.flatMap((charge) => charge.ids));
  const from = short ? `${monthlyStart}-01` : run[0].date;
  // Beside a short run only other amounts count: the same amount earlier is
  // the same charge after a missed month.
  const others = expand(all).filter((charge) => charge.date >= from && !charge.ids.some((id) => inRun.has(id))
    && !(short && withinFixed(charge.amountMinor, last.amountMinor, charge.isForeign || last.isForeign))).length;
  return others >= run.length;
}

export function findRepeatingCharges(input: RepeatingChargesInput): RepeatingChargesResult {
  const thisMonth = input.today.slice(0, 7);
  const focusMonth = addMonths(thisMonth, -1);
  const yearStartMonth = addMonths(focusMonth, -11);
  const monthlyStart = addMonths(thisMonth, -REPEATING_RULES.monthlyLookbackMonths);
  const yearlyStart = addMonths(thisMonth, -REPEATING_RULES.yearlyLookbackMonths);
  const windows = { focusMonth, yearStartMonth };
  const choices = input.choices ?? {};

  const byPayee = new Map<string, Charge[]>();
  for (const row of input.rows) {
    const key = payeeKey(row.description);
    const month = row.date.slice(0, 7);
    if (!key || !isRepeatingCandidate(row) || row.date > input.today || month < yearlyStart) {
      continue;
    }
    const base = {
      description: row.description,
      accountId: row.accountId,
      categoryName: row.categoryName,
      isForeign: row.isForeign
    };
    const list = byPayee.get(key) ?? [];
    list.push({
      ...base,
      date: row.date,
      month,
      amountMinor: row.amountMinor,
      ids: row.ids,
      multiple: row.ids.length > 1,
      ...(row.ids.length > 1 && row.parts?.length
        ? {
          parts: row.parts
            .filter((part) => part.amountMinor > 0)
            .map((part) => ({ ...base, date: part.date, month: part.date.slice(0, 7), amountMinor: part.amountMinor, ids: [part.id], multiple: false }))
            .sort((left, right) => left.date.localeCompare(right.date) || left.ids[0].localeCompare(right.ids[0]))
        }
        : {})
    });
    byPayee.set(key, list);
  }

  const marksByPayee = new Map<string, RepeatingMark[]>();
  for (const mark of input.marks ?? []) {
    marksByPayee.set(mark.payeeKey, [...(marksByPayee.get(mark.payeeKey) ?? []), mark]);
  }

  const choiceKeys = Object.keys(choices);
  const payees = joinRewordedPayees(byPayee, (key) => marksByPayee.has(key) || choiceKeys.some((choice) => choice.startsWith(`${key}|`)));

  const series: RepeatingSeries[] = [];
  const mightRepeat: RepeatingSeries[] = [];
  const takenOff: RepeatingSeries[] = [];
  for (const [key, all] of payees) {
    all.sort((left, right) => left.date.localeCompare(right.date) || left.ids[0].localeCompare(right.ids[0]));
    const found: Found[] = [];
    // Said by hand first: it beats the rules. A whole-payee mark leaves the
    // rules nothing to find; a mark of one amount takes only its charges.
    const marks = marksByPayee.get(key) ?? [];
    const taken = new Set<string>();
    for (const mark of marks) {
      if (mark.endsMonth && thisMonth > mark.endsMonth) {
        // Past its last month: off the list quietly, and its charges are
        // not the rules' to find again.
        for (const charge of expand(all)) {
          if (mark.amountMinor === null || withinFixed(charge.amountMinor, mark.amountMinor, charge.isForeign)) {
            charge.ids.forEach((id) => taken.add(id));
          }
        }
        continue;
      }
      const run = handRun(all, mark, monthlyStart);
      if (!run.length) {
        continue;
      }
      run.forEach((charge) => charge.ids.forEach((id) => taken.add(id)));
      const amountTag = mark.amountMinor ?? undefined;
      const seriesKey = `${key}|${mark.period}${amountTag !== undefined ? `|${amountTag}` : ""}`;
      found.push({ period: mark.period, run, handMark: mark, amountTag, choice: choices[seriesKey] });
    }
    const wholePayeeMarked = marks.some((mark) => mark.amountMinor === null);
    if (!wholePayeeMarked) {
      found.push(...detectPayee(key, all, monthlyStart, choices, taken));
    }

    for (const item of found) {
      if (isDropIn(item, all, monthlyStart)) {
        continue;
      }
      const built = buildSeries(key, item, input, windows);
      if (!built) {
        continue;
      }
      const { series: one, weak } = built;
      // Too old to matter: nothing in the last 12 months.
      if (one.latest.date.slice(0, 7) < yearStartMonth) {
        continue;
      }
      if (!item.handMark && item.choice?.choice === "not_repeating") {
        takenOff.push({ ...one, status: "taken_off" });
      } else if (!one.kept && (weak || (item.period === "monthly" && one.runLength < REPEATING_RULES.monthlyMinRun))) {
        // Might repeat: only while still current (not late or stopped).
        if (one.status === "active") {
          mightRepeat.push({ ...one, status: "might_repeat" });
        }
      } else {
        series.push(one);
      }
    }
  }

  const byCost = (left: RepeatingSeries, right: RepeatingSeries) => (
    right.year.amountMinor - left.year.amountMinor || left.name.localeCompare(right.name) || left.seriesKey.localeCompare(right.seriesKey)
  );
  const rank = (status: RepeatingStatus) => (status === "stopped" ? 1 : 0);
  series.sort((left, right) => rank(left.status) - rank(right.status) || byCost(left, right));
  mightRepeat.sort(byCost);
  takenOff.sort(byCost);
  return { focusMonth, yearStartMonth, series, mightRepeat, takenOff };
}

// What a series needs to say when it comes next (the server's DTO or the
// engine's own series).
export interface UpcomingSource {
  key: string;
  period: RepeatingPeriod;
  status: RepeatingStatus;
  usualDay: number;
  nextDate: string;
  kind: "fixed" | "varies";
  latest: { date: string; amountMinor: number };
  lowMinor: number;
  highMinor: number;
  // Said by hand to end: nothing comes after this month.
  endsMonth?: string;
}

export interface UpcomingCharge {
  key: string;
  date: string;
  // A fixed charge: its last amount (low = high). One that changes each
  // month: the lowest and highest of its last 3.
  lowMinor: number;
  highMinor: number;
}

export const COMING_UP_DAYS = 30;

/**
 * Coming up (DOMAIN.md "Repeating Charge"): each listed series' next charges
 * from today to `days` ahead, on its usual day (a monthly one once a month
 * after the month of its last charge, any longer one on its next date, and
 * never after the last month it was said to end), in
 * date order. Only series that are coming as usual: never one not seen
 * lately, stopped, taken off or only found twice. Dates and recorded
 * amounts only; nothing here adds them up.
 */
export function upcomingCharges(series: UpcomingSource[], today: string, days = COMING_UP_DAYS): UpcomingCharge[] {
  const end = addDays(today, days);
  const upcoming: UpcomingCharge[] = [];
  for (const item of series) {
    if (item.status !== "active") {
      continue;
    }
    const amounts = item.kind === "varies"
      ? { lowMinor: item.lowMinor, highMinor: item.highMinor }
      : { lowMinor: item.latest.amountMinor, highMinor: item.latest.amountMinor };
    const lastMonth = item.latest.date.slice(0, 7);
    const dates = item.period !== "monthly"
      ? [item.nextDate]
      : [0, 1, 2].map((ahead) => dayIn(addMonths(today.slice(0, 7), ahead), item.usualDay))
        .filter((date) => date.slice(0, 7) > lastMonth);
    for (const date of dates) {
      if (date >= today && date <= end && (!item.endsMonth || date.slice(0, 7) <= item.endsMonth)) {
        upcoming.push({ key: item.key, date, ...amounts });
      }
    }
  }
  return upcoming.sort((left, right) => left.date.localeCompare(right.date) || left.key.localeCompare(right.key));
}

// One part of "of this repeats" on a plan line (owner decision, 2026-12-02,
// stage 2): a listed series' charge in the plan's month, by the category it
// is filed under. `expected` is one not recorded yet that Coming up names in
// the month (the next 30 days, on its usual day); its amount and entries are
// the series' latest recorded charge, so View entries still totals it.
export interface PlanRepeatingCharge {
  seriesKey: string;
  category: string;
  amountMinor: number;
  ids: string[];
  // The month of those entries (an expected one's is its latest charge's).
  month: string;
  expected: boolean;
}

/**
 * The listed series' charges in `month`, for a plan line: each recorded
 * charge in the month at the view's amount, under its own category; and,
 * for a series with none recorded there yet that is coming as usual, the one
 * Coming up places in the month (never further ahead than Coming up looks),
 * at its latest recorded amount. Stopped, late, might-repeat and taken-off
 * series are never read. Information only: nothing here is a budget.
 */
export function planRepeatingCharges(result: RepeatingChargesResult, month: string, today: string): PlanRepeatingCharge[] {
  const parts: PlanRepeatingCharge[] = [];
  for (const series of result.series) {
    const recorded = series.charges.filter((charge) => charge.date.slice(0, 7) === month);
    if (recorded.length) {
      for (const charge of recorded) {
        parts.push({ seriesKey: series.seriesKey, category: charge.categoryName, amountMinor: charge.amountMinor, ids: charge.ids, month, expected: false });
      }
      continue;
    }
    if (series.status !== "active") {
      continue;
    }
    const source: UpcomingSource = {
      key: series.seriesKey,
      period: series.period,
      status: series.status,
      usualDay: series.usualDay,
      nextDate: series.nextDate,
      // Coming up's amount for a fixed one is its last; the line uses the
      // latest recorded charge either way, so its entries add up to it.
      kind: "fixed",
      latest: series.latest,
      lowMinor: series.latest.amountMinor,
      highMinor: series.latest.amountMinor,
      ...(series.endsMonth ? { endsMonth: series.endsMonth } : {})
    };
    if (upcomingCharges([source], today).some((charge) => charge.date.slice(0, 7) === month)) {
      parts.push({ seriesKey: series.seriesKey, category: series.categoryName, amountMinor: series.latest.amountMinor, ids: series.latest.ids, month: series.latest.date.slice(0, 7), expected: true });
    }
  }
  return parts.sort((left, right) => left.category.localeCompare(right.category) || left.seriesKey.localeCompare(right.seriesKey));
}

// What the listed series (active, late and stopped; never might repeat or
// taken off) were charged in one month: Summary's card's focus figure for its
// focus month, and Money insights' "Subscriptions and bills" figure for any
// month the card covers (owner decision, 2026-12-02: one answer).
export function repeatingMonthTotal(result: Pick<RepeatingChargesResult, "series">, month: string) {
  const charges = result.series.flatMap((series) => series.charges.filter((charge) => charge.date.slice(0, 7) === month));
  return { amountMinor: charges.reduce((sum, charge) => sum + charge.amountMinor, 0), ids: charges.flatMap((charge) => charge.ids) };
}
