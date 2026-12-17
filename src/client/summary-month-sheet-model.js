// The phone's "Pick a month" sheet figures (summary-month-sheet.jsx), from
// the Summary page DTO already loaded; nothing is fetched. Only the lazy
// sheet imports this.
//
// Each figure is the Summary hero's own (summary-lead-model.js): spend and
// spend plan as the money jobs' split works them out (splitMoneyUse,
// money-jobs.ts), so the savings target and the investment plan are not
// spend plan, and money filed under Investments or Savings was moved, not
// spent. The All months card splits the hero's own inputs (the page's
// metric cards and category share); a month tile splits that month's row,
// category share and investment plan, as Earned vs spent does
// (summary-earned-spent-model.js).
//
// The two lines of that split the sheet needs are written out here, not
// imported: money-jobs.ts sits in a first-screen file, and a lazy chunk
// sharing it splits it into a first-screen file of its own
// (scripts/check-initial-bundle.mjs), as buildLeadChangeNote does in
// summary-lead-model.js. tests/summary-month-sheet-model.test.mjs holds
// them to splitMoneyUse and the sheet to the hero.
import { spendTone } from "../domain/money-tone";
import { moneyToneClass } from "./money-tone-class";

const atLeastZero = (minor) => Math.max(0, minor ?? 0);

// The category names whose money was moved, not spent (money-jobs.ts).
const categoryName = (label) => String(label ?? "").trim().toLowerCase();
const filedUnder = (slices, name) => atLeastZero(
  slices.reduce((sum, slice) => sum + (categoryName(slice.label) === name ? slice.valueMinor : 0), 0)
);

/**
 * splitMoneyUse's `spending` and `spendPlan` (money-jobs.ts).
 * @param {{ spentMinor: number, slices?: Array<{ label: string, valueMinor: number }>, plannedSpendMinor: number, savingsTargetMinor?: number, plannedInvestMinor?: number }} input
 */
export function sheetSpendFigures({ spentMinor, slices = [], plannedSpendMinor, savingsTargetMinor = 0, plannedInvestMinor = 0 }) {
  const movedMinor = filedUnder(slices, "investments") + filedUnder(slices, "savings");
  return {
    spending: atLeastZero((spentMinor ?? 0) - movedMinor),
    spendPlan: atLeastZero((plannedSpendMinor ?? 0) - atLeastZero(savingsTargetMinor) - atLeastZero(plannedInvestMinor))
  };
}

// Spend against plan: actual spend, the spend plan, how full the bar is
// (capped at 100) and the money tone (rose only over plan,
// src/domain/money-tone.ts) with its text class.
function spendAgainstPlan(actualMinor, plannedMinor) {
  const barPercent = plannedMinor > 0
    ? Math.min(100, Math.round((actualMinor / plannedMinor) * 100))
    : actualMinor > 0 ? 100 : 0;
  const tone = spendTone(actualMinor, plannedMinor);
  return { actualMinor, plannedMinor, barPercent, tone, toneClass: moneyToneClass(tone), isOver: tone === "short" };
}

// Planned spend reads sky, like every plan figure.
export const PLAN_TONE_CLASS = moneyToneClass("plan");

// The range's figures, from the inputs the hero reads (summary-panel.jsx,
// buildSummaryLeadModel): the page's metric cards and its category share.
function rangeFigures(summaryPage) {
  const card = (label) => summaryPage?.metricCards?.find((item) => item.label === label)?.amountMinor;
  if (typeof card("Actual spend") !== "number" || typeof card("Planned spend") !== "number") {
    return null;
  }
  return sheetSpendFigures({
    spentMinor: card("Actual spend"),
    slices: summaryPage.categoryShareChart ?? [],
    plannedSpendMinor: card("Planned spend"),
    savingsTargetMinor: card("Savings target") ?? 0,
    plannedInvestMinor: card("Planned investments") ?? 0
  });
}

// The All months card, then the months grouped by year, newest year and
// month first. A page still loading (no metric cards) shows nothing spent.
export function buildMonthSheetModel(summaryPage = null) {
  const months = summaryPage?.months ?? [];
  const range = rangeFigures(summaryPage);
  const total = spendAgainstPlan(range?.spending ?? 0, range?.spendPlan ?? 0);

  const shareByMonth = new Map((summaryPage?.categoryShareByMonth ?? []).map((item) => [item.month, item.data ?? []]));
  const investPlanByMonth = new Map((summaryPage?.plannedInvestByMonth ?? []).map((item) => [item.month, item.plannedInvestMinor]));
  const byYear = new Map();
  for (const month of [...months].sort((left, right) => right.month.localeCompare(left.month))) {
    const year = month.month.slice(0, 4);
    if (!byYear.has(year)) {
      byYear.set(year, []);
    }
    const figures = sheetSpendFigures({
      spentMinor: month.realExpensesMinor ?? 0,
      slices: shareByMonth.get(month.month) ?? [],
      plannedSpendMinor: month.estimatedExpensesMinor ?? 0,
      savingsTargetMinor: month.savingsGoalMinor ?? 0,
      plannedInvestMinor: investPlanByMonth.get(month.month) ?? 0
    });
    byYear.get(year).push({ month: month.month, ...spendAgainstPlan(figures.spending, figures.spendPlan) });
  }
  return {
    total,
    years: [...byYear.entries()].map(([year, yearMonths]) => ({ year, months: yearMonths }))
  };
}
