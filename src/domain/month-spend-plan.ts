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
// A payment recurs when the month before or after has one within 5%.
export const SALARY_RECUR_RATIO = 0.05;
// The "usual" months: the last 3 complete months.
export const USUAL_MONTHS = 3;
// How far ahead a plan can be read: the month after this one.
export const PLAN_MONTHS_AHEAD = 1;

export const FUNDING_BASES = ["salaries", "usual", "last_month", "typed"] as const;
export type FundingBasis = typeof FUNDING_BASES[number];
// A month with no stored funding reads its planned income rows (the plan as
// it was before the funding step), labelled as such.
export type FundingSource = FundingBasis | "plan_income";

export type PlanEntry = Pick<EntryDto, "id" | "date" | "description" | "amountMinor" | "entryType" | "categoryName" | "ownershipType" | "ownerName" | "transferPurpose" | "linkedTransfer">;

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

const descriptionWords = (description: string) => String(description ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().split(" ").filter(Boolean);

// Money from inside the household is never a salary: a transfer linked to
// another of the household's accounts, or money naming a person of the
// household ("PAYNOW TRANSFER FROM TIM"). Counting it would add the same
// pay twice in the household view.
function fromHousehold(entry: PlanEntry, householdWords: Set<string>) {
  return Boolean(entry.linkedTransfer) || descriptionWords(entry.description).some((word) => householdWords.has(word));
}

interface SalarySource {
  ownerName: string;
  rows: PlanEntry[];
}

// A salary source of one person: payments of at least $500 (smaller ones,
// such as expense claims, are never salary) from one payer, matched across
// banks by the payer's word, either in the Salary category or recurring
// month to month at a similar amount (within 5%; the account routines'
// regular income). A payer with nothing in the latest two complete months
// before the plan has stopped paying (a job change) and drops out.
function salarySources(entries: PlanEntry[], householdWords: Set<string>, stillPaidFrom: string): SalarySource[] {
  const groups = new Map<string, PlanEntry[]>();
  for (const entry of entries) {
    if (incomeMinor(entry) < REGULAR_CREDIT_MIN_MINOR || entry.ownershipType !== "direct" || !entry.ownerName) continue;
    if (fromHousehold(entry, householdWords)) continue;
    const payer = payerWord(entry.description) || payeeKey(entry.description);
    if (!payer) continue;
    const key = `${entry.ownerName}|${payer}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const recursNextTo = (row: PlanEntry, rows: PlanEntry[]) => rows.some((other) => other !== row
    && Math.abs(monthIndex(monthOf(other.date)) - monthIndex(monthOf(row.date))) === 1
    && Math.abs(other.amountMinor - row.amountMinor) <= row.amountMinor * SALARY_RECUR_RATIO);
  return [...groups.entries()]
    .filter(([, rows]) => rows.some((row) => isSalaryCategory(row.categoryName)) || rows.some((row) => recursNextTo(row, rows)))
    .filter(([, rows]) => rows.some((row) => monthOf(row.date) >= stillPaidFrom))
    .map(([key, rows]) => ({ ownerName: key.split("|")[0], rows: [...rows].sort((left, right) => left.date.localeCompare(right.date)) }));
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));

// One source's salary in each month: the payments within 5% of its usual
// amount, as many as it usually pays in a month (twice-monthly pay is two),
// added up. Anything else from the payer that month is extra (a bonus, a
// 13th month). A month with none near the usual (a big raise) takes the
// payments closest to it.
function sourceMonths(source: SalarySource, history: string[]) {
  const usualMinor = median(source.rows.map((row) => row.amountMinor));
  const near = (row: PlanEntry) => Math.abs(row.amountMinor - usualMinor) <= usualMinor * SALARY_RECUR_RATIO;
  const rowsIn = (month: string) => source.rows.filter((row) => monthOf(row.date) === month);
  const historyCounts = history.map((month) => rowsIn(month).filter(near).length).filter((count) => count > 0);
  const perMonth = (month: string) => {
    const rows = rowsIn(month);
    const count = historyCounts.length ? median(historyCounts) : Math.max(1, rows.filter(near).length);
    const ranked = [...rows].sort((left, right) => Number(near(right)) - Number(near(left))
      || Math.abs(left.amountMinor - usualMinor) - Math.abs(right.amountMinor - usualMinor) || left.date.localeCompare(right.date));
    const salary = ranked.slice(0, count);
    return {
      salaryMinor: salary.reduce((sum, row) => sum + row.amountMinor, 0),
      date: salary.map((row) => row.date).sort().at(-1),
      extraMinor: ranked.slice(count).reduce((sum, row) => sum + row.amountMinor, 0)
    };
  };
  const usualDay = median(source.rows.filter(near).map((row) => Number(row.date.slice(8, 10))));
  return { usualMinor: usualMinor * (historyCounts.length ? median(historyCounts) : 1), usualDay, perMonth };
}

/**
 * Each person's salary that came in during the month before `month`
 * (`entries` are the view's, covering at least the 4 months before it;
 * `householdPeople` are everyone in the household, whose money is never a
 * salary, defaulting to `people`).
 */
export function detectSalaries(input: { month: string; today: string; people: PlanPerson[]; householdPeople?: PlanPerson[]; entries: PlanEntry[] }): SalaryOption {
  const payMonth = addMonths(input.month, -1);
  const history = [-3, -2, -1].map((offset) => addMonths(payMonth, offset));
  const window = [...history, payMonth];
  const payMonthOngoing = payMonth === input.today.slice(0, 7);
  // The latest two complete months up to the pay month.
  const stillPaidFrom = addMonths(payMonth, payMonthOngoing ? -2 : -1);
  const householdWords = new Set((input.householdPeople ?? input.people).flatMap((person) => descriptionWords(person.name)).filter((word) => word.length >= 2));
  const inWindow = input.entries.filter((entry) => window.includes(monthOf(entry.date)) && entry.date <= input.today);
  const sources = salarySources(inWindow, householdWords, stillPaidFrom);

  const people = input.people.map((person): PersonSalary => {
    const own = sources.filter((source) => source.ownerName === person.name);
    if (!own.length) {
      return { personId: person.id, name: person.name, status: "none", amountMinor: 0, matchedLastThree: false, extraMinor: 0, payers: [] };
    }
    const lines = own.map((source) => {
      const { usualMinor, usualDay, perMonth } = sourceMonths(source, history);
      const paid = perMonth(payMonth);
      const arrived = paid.salaryMinor > 0;
      const matched = arrived && history.every((item) => Math.abs(perMonth(item).salaryMinor - paid.salaryMinor) <= Math.round(paid.salaryMinor * SALARY_MATCH_RATIO));
      const status: SalaryStatus = arrived ? "arrived" : payMonthOngoing && Number(input.today.slice(8, 10)) <= usualDay ? "due" : "missing";
      return { status, paid, matched, usualMinor, usualDay, payer: payeeName(source.rows.at(-1)!.description) || "Regular income" };
    });
    const arrived = lines.filter((line) => line.status === "arrived");
    const waiting = lines.filter((line) => line.status !== "arrived");
    const status: SalaryStatus = !waiting.length ? "arrived" : waiting.some((line) => line.status === "missing") ? "missing" : "due";
    return {
      personId: person.id,
      name: person.name,
      status,
      amountMinor: arrived.reduce((sum, line) => sum + line.paid.salaryMinor, 0),
      ...(arrived.length ? { date: arrived.map((line) => line.paid.date!).sort().at(-1) } : {}),
      matchedLastThree: !waiting.length && lines.every((line) => line.matched),
      extraMinor: lines.reduce((sum, line) => sum + line.paid.extraMinor, 0),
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

// A month counts towards a usual only when it was recorded from its first
// day (an entry exists before it began) and has entries of its own.
const recordedFromFirstDay = (month: string, earliestEntryDate: string | null) => Boolean(earliestEntryDate) && earliestEntryDate! < `${month}-01`;
function completeMonths(months: string[], entries: PlanEntry[], earliestEntryDate: string | null) {
  const recorded = monthsWithEntries(entries);
  return months.filter((month) => recorded.has(month) && recordedFromFirstDay(month, earliestEntryDate));
}

/**
 * The options step 1 offers. `entries` are the view's (scope applied);
 * `earliestEntryDate` is the household's earliest loaded entry, to know
 * whether last month was recorded from its first day.
 */
export function fundingOptions(input: { month: string; today: string; people: PlanPerson[]; householdPeople?: PlanPerson[]; entries: PlanEntry[]; earliestEntryDate: string | null }): FundingOptions {
  const fundedBy = addMonths(input.month, -1);
  const salaries = detectSalaries(input);
  const incomeIn = (month: string) => input.entries.filter((entry) => monthOf(entry.date) === month).reduce((sum, entry) => sum + incomeMinor(entry), 0);
  const usualMonths = completeMonths(usualMonthsFor(input.month, input.today), input.entries, input.earliestEntryDate);
  const lastMonthComplete = fundedBy < input.today.slice(0, 7);
  const recordedFromStart = recordedFromFirstDay(fundedBy, input.earliestEntryDate);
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

// A bill's shape for matching entries in other months: its category, its
// planned amount and the day of the month it is due.
export interface BillShape {
  categoryName: string;
  plannedMinor: number;
  dueDay: number;
}

// An entry pays a bill when it is in the bill's category, within 10% of its
// planned amount and within 7 days of its due day.
export const BILL_MATCH_RATIO = 0.1;
export const BILL_MATCH_DAYS = 7;
function matchesBill(entry: PlanEntry, bill: BillShape) {
  return entry.entryType === "expense"
    && categoryKey(entry.categoryName) === categoryKey(bill.categoryName)
    && Math.abs(entry.amountMinor - bill.plannedMinor) <= bill.plannedMinor * BILL_MATCH_RATIO
    && Math.abs(Number(entry.date.slice(8, 10)) - bill.dueDay) <= BILL_MATCH_DAYS;
}

/**
 * Each category's usual: its average spending over the last 3 complete
 * months, leaving out the entries that look like this month's bills (they
 * are set aside, not everyday spending).
 */
export function categoryUsuals(input: { month: string; today: string; entries: PlanEntry[]; earliestEntryDate: string | null; bills?: BillShape[] }) {
  const months = completeMonths(usualMonthsFor(input.month, input.today), input.entries, input.earliestEntryDate);
  const totals = new Map<string, { name: string; minor: number }>();
  for (const entry of input.entries) {
    if (!months.includes(monthOf(entry.date))) continue;
    if ((input.bills ?? []).some((bill) => matchesBill(entry, bill))) continue;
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
  // The scope the amount was worked out in (absent on an older row).
  scope?: string;
}

export type SetAsideJob = "bill" | "save" | "invest";

export interface SetAsideRow {
  id: string;
  label: string;
  categoryName: string;
  job: SetAsideJob;
  plannedMinor: number;
  dueDate?: string;
  // What has gone towards it (a bill only), never more than its plan: its
  // linked entries, or with none linked the one entry that matches it (its
  // category, within 10% of its plan, within 7 days of its due day).
  coveredMinor: number;
  // A bill only: paid once an entry linked to it or matching it is recorded,
  // "not_paid_yet" until then; what that entry cost over the plan.
  status?: "paid" | "not_paid_yet";
  overMinor?: number;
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
  // What the bills cost over their plans. The category lines, the other
  // categories and this add up to the rails' spent.
  billsOverMinor: number;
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
  // The scope the plan is read in; a basis saved in another scope reads as
  // the amount it was saved at (typed).
  scope?: string;
  plannedIncomeMinor: number;
  planRows: MonthPlanRowDto[];
  entries: PlanEntry[];
  usual: Map<string, { name: string; usualMinor: number }>;
}): MonthSpendPlan {
  const clock = monthClock(input.month, input.today);
  const entries = input.entries.filter((entry) => monthOf(entry.date) === input.month);
  const storedSource = (stored: StoredFunding): FundingSource => (
    stored.basis !== "typed" && stored.scope && input.scope && stored.scope !== input.scope ? "typed" : stored.basis
  );
  const funding = input.stored
    ? { source: storedSource(input.stored), amountMinor: input.stored.amountMinor }
    : input.plannedIncomeMinor > 0 ? { source: "plan_income" as const, amountMinor: input.plannedIncomeMinor } : null;

  // Each bill is paid by its linked entries, or with none linked by the one
  // entry of the month that matches it (bills in date order, an entry pays
  // one bill). Only those entries are kept out of everyday spending; other
  // spending in a bill's category stays everyday spending.
  const bills = input.planRows.filter((row) => setAsideJob(row) === "bill")
    .sort((left, right) => (left.planDate ?? "9999").localeCompare(right.planDate ?? "9999") || left.label.localeCompare(right.label));
  const linked = new Set(bills.flatMap((row) => row.actualEntryIds ?? []));
  const billEntries = new Set<string>();
  const rows: SetAsideRow[] = [];
  for (const row of bills) {
    let paidMinor = 0;
    let paid = false;
    if (row.linkedEntryIds?.length) {
      paid = (row.actualEntryIds ?? []).length > 0;
      paidMinor = Math.max(0, row.actualMinor);
      (row.actualEntryIds ?? []).forEach((id) => billEntries.add(id));
    } else if (row.planDate) {
      const shape = { categoryName: row.categoryName, plannedMinor: row.plannedMinor, dueDay: Number(row.planDate.slice(8, 10)) };
      const match = entries
        .filter((entry) => !billEntries.has(entry.id) && !linked.has(entry.id) && matchesBill(entry, shape))
        .sort((left, right) => Math.abs(Number(left.date.slice(8, 10)) - shape.dueDay) - Math.abs(Number(right.date.slice(8, 10)) - shape.dueDay) || left.id.localeCompare(right.id))[0];
      if (match) {
        paid = true;
        paidMinor = match.amountMinor;
        billEntries.add(match.id);
      }
    }
    const coveredMinor = Math.min(row.plannedMinor, paidMinor);
    rows.push({
      id: row.id, label: row.label, categoryName: row.categoryName, job: "bill", plannedMinor: row.plannedMinor,
      ...(row.planDate ? { dueDate: row.planDate } : {}),
      coveredMinor, status: paid ? "paid" : "not_paid_yet", overMinor: Math.max(0, paidMinor - row.plannedMinor)
    });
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
  const billsOverMinor = rows.reduce((sum, row) => sum + (row.overMinor ?? 0), 0);

  // Everyday spending per category, without the entries that paid bills.
  const pool = new Map<string, number>();
  let everydaySpending = 0;
  for (const entry of entries) {
    const amount = everydaySpendMinor(entry);
    everydaySpending += amount;
    if (billEntries.has(entry.id)) continue;
    const key = categoryKey(entry.categoryName);
    pool.set(key, (pool.get(key) ?? 0) + amount);
  }

  // Everyday categories: one line per category (a category planned twice
  // is added up). With no bill entry in it, a line's spending is the Month
  // page's for the same category.
  const byCategory = new Map<string, PlanCategory>();
  for (const row of input.planRows.filter((item) => setAsideJob(item) === "category")) {
    const key = categoryKey(row.categoryName);
    const line = byCategory.get(key) ?? { name: row.categoryName, rowIds: [], plannedMinor: 0, spentMinor: 0, leftMinor: 0, overMinor: 0, usualMinor: input.usual.get(key)?.usualMinor ?? 0 };
    line.rowIds.push(row.id);
    line.plannedMinor += row.plannedMinor;
    byCategory.set(key, line);
  }
  const categories = [...byCategory.entries()].map(([key, line]) => {
    const spentMinor = Math.max(0, pool.get(key) ?? 0);
    const leftMinor = line.plannedMinor - spentMinor;
    return { ...line, spentMinor, leftMinor: Math.max(0, leftMinor), overMinor: Math.max(0, -leftMinor) };
  });
  const planned = new Set(byCategory.keys());
  const otherKeys = new Set([...pool.keys(), ...input.usual.keys()].filter((key) => !planned.has(key)));
  const otherCategories = [...otherKeys].map((key) => ({
    name: input.usual.get(key)?.name ?? entries.find((entry) => categoryKey(entry.categoryName) === key)?.categoryName ?? key,
    spentMinor: Math.max(0, pool.get(key) ?? 0),
    usualMinor: input.usual.get(key)?.usualMinor ?? 0
  })).filter((line) => line.spentMinor > 0 || line.usualMinor > 0)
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
    billsOverMinor,
    rails,
    monthEnd
  };
}
