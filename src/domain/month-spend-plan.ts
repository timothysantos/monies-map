// The month plan as one calendar month (owner decisions, 2026-12-18; DOMAIN.md
// "Month Spend Plan"). Pure: the page read (pages/month-spend-plan.ts) hands
// in the view's entries, the month's plan rows with their actuals, the stored
// funding and today; nothing here reads a clock, a database or a model.
//
// 1. A plan runs from the 1st to the last day of a month. Money that came in
//    during a month funds the NEXT month ("December spends what came in
//    during November"), so a month never starts short because pay is late.
// 2. What a month can spend (its `funding`) is one of: the salaries that came
//    in last month, what usually comes in (the last 3 complete months'
//    average), last month's income (once that month was recorded from its
//    first day), or an amount the person typed.
// 3. Set aside first: bills and dated payments, saving and investing (the
//    plan rows of those money jobs). What is left is `left to spend`, split
//    between everyday categories; `left to split` is what no category got.
// 4. During the month: left = left to spend less what was spent on everyday
//    things, the share left, days left, a per-day amount (plain plan
//    arithmetic: what is left divided by the days left, never a forecast)
//    and money against the month (share of the month gone against share of
//    the money spent, in points).
// 5. Month end: kept = the plan for spending less what was spent, per
//    category under or over.
import { REGULAR_CREDIT_MIN_MINOR, payeeKey, payeeName, payerWord } from "./account-routines";
import { incomeMinor, spendingMinor } from "./category-offset";
import { isInvestmentPlanRow, isSavingsTargetRow } from "./money-job-plan";
import { isInvestmentsCategoryName, isSavingsCategoryName } from "./money-jobs";
import { addMonths, daysInMonth } from "./money-signals/format";
import type { EntryDto, MonthPlanRowDto } from "../types/dto";

// A salary matches a month before it when the amounts are within 1%.
export const SALARY_MATCH_RATIO = 0.01;
// The "usual" months: the last 3 complete months.
export const USUAL_MONTHS = 3;
// How far ahead a plan can be read: the month after this one.
export const PLAN_MONTHS_AHEAD = 1;

export const FUNDING_BASES = ["salaries", "usual", "last_month", "typed"] as const;
export type FundingBasis = typeof FUNDING_BASES[number];
// A month with no stored funding reads its planned income rows (the plan as
// it was before the funding step), labelled as such.
export type FundingSource = FundingBasis | "plan_income";

export type PlanEntry = Pick<EntryDto, "id" | "date" | "description" | "amountMinor" | "entryType" | "categoryName" | "ownershipType" | "ownerName" | "transferPurpose">;

export interface PlanPerson {
  id: string;
  name: string;
}

export type MonthStage = "past" | "current" | "future";

export interface MonthClock {
  month: string;
  stage: MonthStage;
  daysInMonth: number;
  // Days before today (today is still to spend); all of them once the month
  // ended, none before it starts.
  daysGone: number;
  // Days left, today included: 1 on the last day, 0 once the month ended.
  daysLeft: number;
  daysGoneShare: number;
}

export const isMonthKey = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

/** Where today sits in the month (today is the household's day, Asia/Singapore). */
export function monthClock(month: string, today: string): MonthClock {
  const days = daysInMonth(month);
  const current = today.slice(0, 7);
  const stage: MonthStage = month < current ? "past" : month > current ? "future" : "current";
  const daysGone = stage === "past" ? days : stage === "future" ? 0 : Number(today.slice(8, 10)) - 1;
  return { month, stage, daysInMonth: days, daysGone, daysLeft: days - daysGone, daysGoneShare: round4(daysGone / days) };
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

const monthOf = (date: string) => date.slice(0, 7);

// The complete months "usual" figures read: the 3 before the planned month,
// or before this month when the plan is for next month (it has not ended).
export function usualMonthsFor(month: string, today: string) {
  const anchor = month < today.slice(0, 7) ? month : today.slice(0, 7);
  return [-3, -2, -1].map((offset) => addMonths(anchor, offset));
}

/** Every month the plan read needs entries for, oldest first. */
export function planReadMonths(month: string, today: string) {
  const first = [addMonths(month, -4), usualMonthsFor(month, today)[0]].sort()[0];
  const months: string[] = [];
  for (let item = first; item <= month; item = addMonths(item, 1)) months.push(item);
  return months;
}

// --- Salaries -------------------------------------------------------------

export type SalaryStatus = "arrived" | "due" | "missing" | "none";

export interface PersonSalary {
  personId: string;
  name: string;
  // arrived: it came in during the month that funds this one; due: that
  // month is still going and its usual day has not passed; missing: it
  // did not come; none: no salary found in the last 4 months.
  status: SalaryStatus;
  // The salary that arrived (its regular part, without a bonus); 0 unless
  // arrived.
  amountMinor: number;
  // The day it arrived (the latest, with two employers).
  date?: string;
  // The same within 1% in each of the 3 months before it.
  matchedLastThree: boolean;
  // Paid by the same payer in that month beyond the salary (a bonus).
  extraMinor: number;
  // The usual amount and day, for a salary that is due or missing.
  usualMinor?: number;
  usualDay?: number;
  payers: string[];
}

export interface SalaryOption {
  // Whose income funds the month: the month before it.
  fundedBy: string;
  amountMinor: number;
  people: PersonSalary[];
}

const median = (values: number[]) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
};

const isSalaryCategory = (name?: string | null) => String(name ?? "").trim().toLowerCase() === "salary";

// A salary source of one person: entries in the Salary category, or the
// regular income the account routines recognise (at least $500 from the same
// payer in two months in a row). Matched across banks by the payer's word.
function salarySources(entries: PlanEntry[], months: string[]) {
  const groups = new Map<string, PlanEntry[]>();
  for (const entry of entries) {
    if (incomeMinor(entry) <= 0 || entry.ownershipType !== "direct" || !entry.ownerName) continue;
    const payer = payerWord(entry.description) || payeeKey(entry.description);
    if (!payer) continue;
    const key = `${entry.ownerName}|${payer}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.entries()].filter(([, rows]) => {
    if (rows.some((row) => isSalaryCategory(row.categoryName))) return true;
    const big = new Set(rows.filter((row) => row.amountMinor >= REGULAR_CREDIT_MIN_MINOR).map((row) => monthOf(row.date)));
    return months.some((item, index) => index > 0 && big.has(item) && big.has(months[index - 1]));
  }).map(([key, rows]) => ({ ownerName: key.split("|")[0], rows: [...rows].sort((left, right) => left.date.localeCompare(right.date)) }));
}

/**
 * Each person's salary that came in during the month before `month`
 * (`entries` are the view's, covering at least the 4 months before it).
 */
export function detectSalaries(input: { month: string; today: string; people: PlanPerson[]; entries: PlanEntry[] }): SalaryOption {
  const payMonth = addMonths(input.month, -1);
  const history = [-3, -2, -1].map((offset) => addMonths(payMonth, offset));
  const window = [...history, payMonth];
  const inWindow = input.entries.filter((entry) => window.includes(monthOf(entry.date)) && entry.date <= input.today);
  const sources = salarySources(inWindow, window);
  const payMonthOngoing = payMonth === input.today.slice(0, 7);

  const people = input.people.map((person): PersonSalary => {
    const own = sources.filter((source) => source.ownerName === person.name);
    if (!own.length) {
      return { personId: person.id, name: person.name, status: "none", amountMinor: 0, matchedLastThree: false, extraMinor: 0, payers: [] };
    }
    const lines = own.map((source) => {
      const usualMinor = median(source.rows.map((row) => row.amountMinor));
      const usualDay = median(source.rows.map((row) => Number(row.date.slice(8, 10))));
      const paid = source.rows.filter((row) => monthOf(row.date) === payMonth);
      // The regular part is the payment closest to the usual amount; any
      // other payment from the same payer that month is extra (a bonus).
      const salary = [...paid].sort((left, right) => Math.abs(left.amountMinor - usualMinor) - Math.abs(right.amountMinor - usualMinor) || left.date.localeCompare(right.date))[0];
      const matched = Boolean(salary) && history.every((item) => source.rows.some((row) => monthOf(row.date) === item
        && Math.abs(row.amountMinor - salary.amountMinor) <= Math.round(salary.amountMinor * SALARY_MATCH_RATIO)));
      const status: SalaryStatus = salary ? "arrived" : payMonthOngoing && Number(input.today.slice(8, 10)) <= usualDay ? "due" : "missing";
      return {
        status,
        salary,
        matched,
        extraMinor: paid.filter((row) => row !== salary).reduce((sum, row) => sum + row.amountMinor, 0),
        usualMinor,
        usualDay,
        payer: payeeName(source.rows.at(-1)!.description) || "Regular income"
      };
    });
    const arrived = lines.filter((line) => line.salary);
    const status: SalaryStatus = arrived.length === lines.length ? "arrived" : lines.some((line) => line.status === "missing") ? "missing" : "due";
    const waiting = lines.filter((line) => !line.salary);
    return {
      personId: person.id,
      name: person.name,
      status,
      amountMinor: arrived.reduce((sum, line) => sum + line.salary!.amountMinor, 0),
      ...(arrived.length ? { date: arrived.map((line) => line.salary!.date).sort().at(-1) } : {}),
      matchedLastThree: arrived.length === lines.length && lines.every((line) => line.matched),
      extraMinor: lines.reduce((sum, line) => sum + line.extraMinor, 0),
      ...(waiting.length ? { usualMinor: waiting.reduce((sum, line) => sum + line.usualMinor, 0), usualDay: Math.max(...waiting.map((line) => line.usualDay)) } : {}),
      payers: [...new Set(lines.map((line) => line.payer))]
    };
  });
  return { fundedBy: payMonth, amountMinor: people.reduce((sum, person) => sum + person.amountMinor, 0), people };
}

// --- Funding options -------------------------------------------------------

export interface FundingOptions {
  fundedBy: string;
  // Null when nobody in the view has a salary in the last 4 months.
  salaries: SalaryOption | null;
  // The last 3 complete months' average income; only months with entries
  // count (monthsCounted says how many). Null with none.
  usual: { amountMinor: number; months: string[] } | null;
  // Last month's income, once last month has ended and was recorded from
  // its first day (an entry exists before it began).
  lastMonth: { amountMinor: number; month: string } | null;
}

const monthsWithEntries = (entries: PlanEntry[]) => new Set(entries.map((entry) => monthOf(entry.date)));

/**
 * The options step 1 offers. `entries` are the view's (scope applied);
 * `earliestEntryDate` is the household's earliest loaded entry, to know
 * whether last month was recorded from its first day.
 */
export function fundingOptions(input: { month: string; today: string; people: PlanPerson[]; entries: PlanEntry[]; earliestEntryDate: string | null }): FundingOptions {
  const fundedBy = addMonths(input.month, -1);
  const salaries = detectSalaries(input);
  const recorded = monthsWithEntries(input.entries);
  const incomeIn = (month: string) => input.entries.filter((entry) => monthOf(entry.date) === month).reduce((sum, entry) => sum + incomeMinor(entry), 0);
  const usualMonths = usualMonthsFor(input.month, input.today).filter((month) => recorded.has(month));
  const lastMonthComplete = fundedBy < input.today.slice(0, 7);
  const recordedFromStart = Boolean(input.earliestEntryDate) && input.earliestEntryDate! < `${fundedBy}-01`;
  return {
    fundedBy,
    salaries: salaries.people.some((person) => person.status !== "none") ? salaries : null,
    usual: usualMonths.length
      ? { amountMinor: Math.round(usualMonths.reduce((sum, month) => sum + incomeIn(month), 0) / usualMonths.length), months: usualMonths }
      : null,
    lastMonth: lastMonthComplete && recordedFromStart ? { amountMinor: incomeIn(fundedBy), month: fundedBy } : null
  };
}

/** The amount a basis stands for today, or null when it is not on offer. */
export function fundingOptionAmount(options: FundingOptions, basis: Exclude<FundingBasis, "typed">): number | null {
  if (basis === "salaries") return options.salaries?.amountMinor ?? null;
  if (basis === "usual") return options.usual?.amountMinor ?? null;
  return options.lastMonth?.amountMinor ?? null;
}

// --- Category usual ----------------------------------------------------------

// Everyday spending: what the spend money job counts (paybacks lower it;
// money filed under Investments or Savings was moved, not spent).
const everydaySpendMinor = (entry: PlanEntry) => (isInvestmentsCategoryName(entry.categoryName) || isSavingsCategoryName(entry.categoryName) ? 0 : spendingMinor(entry));

const categoryKey = (name?: string | null) => String(name ?? "").trim().toLowerCase();

/** Each category's usual: its average spending over the last 3 complete months that have entries. */
export function categoryUsuals(input: { month: string; today: string; entries: PlanEntry[] }) {
  const recorded = monthsWithEntries(input.entries);
  const months = usualMonthsFor(input.month, input.today).filter((month) => recorded.has(month));
  const totals = new Map<string, { name: string; minor: number }>();
  for (const entry of input.entries) {
    if (!months.includes(monthOf(entry.date))) continue;
    const amount = everydaySpendMinor(entry);
    if (!amount) continue;
    const key = categoryKey(entry.categoryName);
    const total = totals.get(key) ?? { name: entry.categoryName, minor: 0 };
    total.minor += amount;
    totals.set(key, total);
  }
  const usual = new Map<string, { name: string; usualMinor: number }>();
  for (const [key, total] of totals) {
    const usualMinor = months.length ? Math.max(0, Math.round(total.minor / months.length)) : 0;
    if (usualMinor > 0) usual.set(key, { name: total.name, usualMinor });
  }
  return { months, usual };
}

// --- The plan and the month ------------------------------------------------

export interface StoredFunding {
  basis: FundingBasis;
  amountMinor: number;
}

export type SetAsideJob = "bill" | "save" | "invest";

export interface SetAsideRow {
  id: string;
  label: string;
  categoryName: string;
  job: SetAsideJob;
  plannedMinor: number;
  dueDate?: string;
  // What has gone towards it (a bill only): its linked entries, or with none
  // linked, spending in its category; never more than its plan.
  coveredMinor: number;
}

export interface PlanCategory {
  name: string;
  rowIds: string[];
  plannedMinor: number;
  spentMinor: number;
  leftMinor: number;
  overMinor: number;
  usualMinor: number;
}

export interface MonthSpendRails {
  // Left to spend as planned (funding less set aside).
  planMinor: number;
  // Everyday spending: the spend money job's spending less what went to
  // the bills set aside.
  spentMinor: number;
  // planMinor - spentMinor; below zero when over plan.
  leftMinor: number;
  // left / plan between 0 and 1 (0 when nothing was planned or it is over).
  shareLeft: number;
  daysInMonth: number;
  daysLeft: number;
  // Plan arithmetic, not a forecast (owner decision, 2026-12-18): what is
  // left (never below 0) divided by the days left, today included. A future
  // month divides its whole plan by its days; null once the month ended.
  perDayMinor: number | null;
  moneyVsMonth: {
    daysGoneShare: number;
    spentShare: number;
    // (spentShare - daysGoneShare) in points: above 0 the money is going
    // faster than the month.
    differencePoints: number;
  };
}

export interface MonthEndKept {
  // The plan for spending (left to spend plus the bills) less spending:
  // what was kept when positive, else what went over.
  keptMinor: number;
  overMinor: number;
  categories: Array<{ name: string; underMinor: number; overMinor: number }>;
}

export interface MonthSpendPlan {
  month: string;
  clock: MonthClock;
  funding: { source: FundingSource; amountMinor: number } | null;
  setAside: { billsMinor: number; savingMinor: number; investingMinor: number; totalMinor: number; rows: SetAsideRow[] };
  leftToSpendMinor: number | null;
  leftToSplitMinor: number | null;
  categories: PlanCategory[];
  // Everyday categories with spending this month or a usual but no plan line.
  otherCategories: Array<{ name: string; spentMinor: number; usualMinor: number }>;
  rails: MonthSpendRails | null;
  monthEnd: MonthEndKept | null;
}

function setAsideJob(row: MonthPlanRowDto): SetAsideJob | "category" {
  if (isSavingsTargetRow(row)) return "save";
  if (isInvestmentPlanRow(row)) return "invest";
  return row.section === "planned_items" ? "bill" : "category";
}

/**
 * The month's plan and how it is going. `planRows` are the view's plan rows
 * with their actuals (the Month page's derivePlanRowActuals); `entries` are
 * the view's entries of the month (scope applied).
 */
export function buildMonthSpendPlan(input: {
  month: string;
  today: string;
  stored: StoredFunding | null;
  plannedIncomeMinor: number;
  planRows: MonthPlanRowDto[];
  entries: PlanEntry[];
  usual: Map<string, { name: string; usualMinor: number }>;
}): MonthSpendPlan {
  const clock = monthClock(input.month, input.today);
  const entries = input.entries.filter((entry) => monthOf(entry.date) === input.month);
  const funding = input.stored
    ? { source: input.stored.basis as FundingSource, amountMinor: input.stored.amountMinor }
    : input.plannedIncomeMinor > 0 ? { source: "plan_income" as const, amountMinor: input.plannedIncomeMinor } : null;

  // Spending per category, without the entries a bill is linked to.
  const billLinked = new Set(input.planRows.filter((row) => setAsideJob(row) === "bill").flatMap((row) => row.actualEntryIds ?? []));
  const pool = new Map<string, number>();
  let everydaySpending = 0;
  for (const entry of entries) {
    const amount = everydaySpendMinor(entry);
    everydaySpending += amount;
    if (billLinked.has(entry.id)) continue;
    const key = categoryKey(entry.categoryName);
    pool.set(key, (pool.get(key) ?? 0) + amount);
  }

  // A bill is covered by its linked entries; one with none linked by the
  // spending in its category, bills in date order, up to its plan.
  const claimed = new Map<string, number>();
  const rows: SetAsideRow[] = [];
  const bills = input.planRows.filter((row) => setAsideJob(row) === "bill")
    .sort((left, right) => (left.planDate ?? "9999").localeCompare(right.planDate ?? "9999") || left.label.localeCompare(right.label));
  for (const row of bills) {
    let covered: number;
    if (row.linkedEntryIds?.length) {
      covered = Math.min(row.plannedMinor, Math.max(0, row.actualMinor));
    } else {
      const key = categoryKey(row.categoryName);
      const free = Math.max(0, (pool.get(key) ?? 0) - (claimed.get(key) ?? 0));
      covered = Math.min(row.plannedMinor, free);
      claimed.set(key, (claimed.get(key) ?? 0) + covered);
    }
    rows.push({ id: row.id, label: row.label, categoryName: row.categoryName, job: "bill", plannedMinor: row.plannedMinor, ...(row.planDate ? { dueDate: row.planDate } : {}), coveredMinor: covered });
  }
  for (const row of input.planRows) {
    const job = setAsideJob(row);
    if (job === "save" || job === "invest") {
      rows.push({ id: row.id, label: row.label, categoryName: row.categoryName, job, plannedMinor: row.plannedMinor, coveredMinor: 0 });
    }
  }
  const sumOf = (job: SetAsideJob) => rows.filter((row) => row.job === job).reduce((sum, row) => sum + row.plannedMinor, 0);
  const billsMinor = sumOf("bill");
  const savingMinor = sumOf("save");
  const investingMinor = sumOf("invest");
  const totalMinor = billsMinor + savingMinor + investingMinor;
  const billsCovered = rows.filter((row) => row.job === "bill").reduce((sum, row) => sum + row.coveredMinor, 0);

  // Everyday categories: one line per category (a category planned twice
  // is added up), spending as the Month page counts it, less what an
  // unlinked bill in the same category already took.
  const byCategory = new Map<string, PlanCategory>();
  for (const row of input.planRows.filter((item) => setAsideJob(item) === "category")) {
    const key = categoryKey(row.categoryName);
    const line = byCategory.get(key) ?? { name: row.categoryName, rowIds: [], plannedMinor: 0, spentMinor: 0, leftMinor: 0, overMinor: 0, usualMinor: input.usual.get(key)?.usualMinor ?? 0 };
    line.rowIds.push(row.id);
    line.plannedMinor += row.plannedMinor;
    byCategory.set(key, line);
  }
  const categories = [...byCategory.entries()].map(([key, line]) => {
    const spentMinor = Math.max(0, (pool.get(key) ?? 0) - (claimed.get(key) ?? 0));
    const leftMinor = line.plannedMinor - spentMinor;
    return { ...line, spentMinor, leftMinor: Math.max(0, leftMinor), overMinor: Math.max(0, -leftMinor) };
  });
  const planned = new Set(byCategory.keys());
  const billKeys = new Set(bills.map((row) => categoryKey(row.categoryName)));
  const otherKeys = new Set([...pool.keys(), ...input.usual.keys()].filter((key) => !planned.has(key)));
  const otherCategories = [...otherKeys].map((key) => ({
    name: input.usual.get(key)?.name ?? entries.find((entry) => categoryKey(entry.categoryName) === key)?.categoryName ?? key,
    spentMinor: Math.max(0, (pool.get(key) ?? 0) - (claimed.get(key) ?? 0)),
    usualMinor: input.usual.get(key)?.usualMinor ?? 0
  })).filter((line) => line.spentMinor > 0 || (line.usualMinor > 0 && !billKeys.has(categoryKey(line.name))))
    .sort((left, right) => right.usualMinor - left.usualMinor || right.spentMinor - left.spentMinor || left.name.localeCompare(right.name));

  const leftToSpendMinor = funding ? funding.amountMinor - totalMinor : null;
  const leftToSplitMinor = leftToSpendMinor === null ? null : leftToSpendMinor - categories.reduce((sum, line) => sum + line.plannedMinor, 0);
  const spentMinor = Math.max(0, everydaySpending - billsCovered);

  let rails: MonthSpendRails | null = null;
  if (leftToSpendMinor !== null) {
    const leftMinor = leftToSpendMinor - spentMinor;
    const spentShare = leftToSpendMinor > 0 ? round4(spentMinor / leftToSpendMinor) : spentMinor > 0 ? 1 : 0;
    rails = {
      planMinor: leftToSpendMinor,
      spentMinor,
      leftMinor,
      shareLeft: leftToSpendMinor > 0 ? round4(Math.min(1, Math.max(0, leftMinor / leftToSpendMinor))) : 0,
      daysInMonth: clock.daysInMonth,
      daysLeft: clock.daysLeft,
      perDayMinor: clock.daysLeft > 0 ? Math.floor(Math.max(0, leftMinor) / clock.daysLeft) : null,
      moneyVsMonth: {
        daysGoneShare: clock.daysGoneShare,
        spentShare,
        differencePoints: Math.round((spentShare - clock.daysGoneShare) * 100)
      }
    };
  }

  // Once the month ended: the plan for spending (left to spend plus the
  // bills) less everything spent on everyday things and bills.
  let monthEnd: MonthEndKept | null = null;
  if (clock.stage === "past" && leftToSpendMinor !== null) {
    const net = leftToSpendMinor + billsMinor - everydaySpending;
    monthEnd = {
      keptMinor: Math.max(0, net),
      overMinor: Math.max(0, -net),
      categories: categories.map((line) => ({ name: line.name, underMinor: line.leftMinor, overMinor: line.overMinor }))
    };
  }

  return {
    month: input.month,
    clock,
    funding,
    setAside: { billsMinor, savingMinor, investingMinor, totalMinor, rows },
    leftToSpendMinor,
    leftToSplitMinor,
    categories,
    otherCategories,
    rails,
    monthEnd
  };
}
