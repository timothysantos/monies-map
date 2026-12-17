import assert from "node:assert/strict";
import test from "node:test";

import { buildMonthSheetModel } from "../src/client/summary-month-sheet-model.js";
import { buildSummaryLeadModel } from "../src/client/summary-lead-model.js";
import { buildSummaryPage } from "../src/domain/summary-projection.ts";

// The "Pick a month" sheet shows spend against the spend plan, the figure
// the Summary hero shows (splitMoneyUse, money-jobs.ts): the savings target
// and the investment plan are not spend plan, and money filed under
// Investments or Savings was moved, not spent.

const snapshot = (month, overrides = {}) => ({
  month,
  plannedIncomeMinor: 0,
  actualIncomeMinor: 0,
  estimatedExpensesMinor: 0,
  realExpensesMinor: 0,
  savingsGoalMinor: 0,
  realizedSavingsMinor: 0,
  estimatedDiffMinor: 0,
  realDiffMinor: 0,
  note: "",
  ...overrides
});

const entry = (id, date, categoryName, entryType, amountMinor) => ({
  id, date, description: id, accountName: "UOB One", categoryName,
  entryType, ownershipType: "direct", ownerName: "Tim", amountMinor, offsetsCategory: false,
  splits: [{ personId: "person-tim", personName: "Tim", amountMinor, ratioBasisPoints: 10_000 }]
});

// October plans $4,548.10 in all: $1,988.10 to spend, $1,500 to save and
// $1,060 to invest (the shape of the production report: "of $45,481 plan"
// on the sheet against "of $19,881 plan" on the hero). November has a plan
// with no saving or investing.
const SNAPSHOTS = [
  snapshot("2026-10", { plannedIncomeMinor: 600_000, estimatedExpensesMinor: 454_810, savingsGoalMinor: 150_000 }),
  snapshot("2026-11", { plannedIncomeMinor: 600_000, estimatedExpensesMinor: 200_000 })
];
const PLANNED = [
  { ...SNAPSHOTS[0], plannedInvestMinor: 106_000 },
  { ...SNAPSHOTS[1], plannedInvestMinor: 0 }
];
const ENTRIES = [
  entry("pay-oct", "2026-10-01", "Salary", "income", 600_000),
  entry("food-oct", "2026-10-05", "Groceries", "expense", 120_000),
  entry("etf-oct", "2026-10-06", "Investments", "expense", 106_000),
  entry("pay-nov", "2026-11-01", "Salary", "income", 600_000),
  entry("food-nov", "2026-11-05", "Groceries", "expense", 250_000)
];

function summaryPage(rangeMonths) {
  return buildSummaryPage(
    "household",
    ENTRIES.filter((item) => rangeMonths.includes(item.date.slice(0, 7))),
    { household: SNAPSHOTS.filter((item) => rangeMonths.includes(item.month)) },
    { household: PLANNED.filter((item) => rangeMonths.includes(item.month)) },
    [],
    rangeMonths.at(-1),
    rangeMonths,
    rangeMonths,
    {}
  );
}

// The hero for a page, as summary-panel.jsx builds it.
function hero(page) {
  const lead = buildSummaryLeadModel(page.metricCards, {
    categoryShare: page.categoryShareChart,
    investmentMoves: page.investmentMoves ?? null
  });
  return { actualMinor: lead.spent.amountMinor, plannedMinor: lead.plannedSpendMinor };
}

test("the sheet's All months card shows the hero's spend and spend plan", () => {
  const page = summaryPage(["2026-10", "2026-11"]);
  const model = buildMonthSheetModel(page);
  assert.deepEqual(hero(page), { actualMinor: 370_000, plannedMinor: 398_810 });
  assert.equal(model.total.plannedMinor, 398_810);
  assert.equal(model.total.actualMinor, 370_000);
  assert.equal(model.total.isOver, false);
  // Negative: the whole planned outgoings (spend, save and invest) are not
  // the plan the card shows.
  assert.notEqual(model.total.plannedMinor, 654_810);
});

test("each month tile shows that month's hero spend and spend plan", () => {
  const model = buildMonthSheetModel(summaryPage(["2026-10", "2026-11"]));
  const tiles = new Map(model.years.flatMap((year) => year.months).map((tile) => [tile.month, tile]));
  for (const month of ["2026-10", "2026-11"]) {
    const { actualMinor, plannedMinor } = tiles.get(month);
    assert.deepEqual({ actualMinor, plannedMinor }, hero(summaryPage([month])), month);
  }
  // October: $1,988.10 spend plan, $1,200 spent (the $1,060 into
  // Investments was moved, not spent), so the bar is 60% and not over.
  assert.deepEqual(tiles.get("2026-10"), {
    month: "2026-10", actualMinor: 120_000, plannedMinor: 198_810, barPercent: 60, tone: "neutral", toneClass: "money-neutral", isOver: false
  });
  // November has no saving or investing: its plan is its planned spend,
  // and it is over plan.
  assert.deepEqual(tiles.get("2026-11"), {
    month: "2026-11", actualMinor: 250_000, plannedMinor: 200_000, barPercent: 100, tone: "short", toneClass: "money-short", isOver: true
  });
});

test("the month sheet lists months newest first, rose only over plan", () => {
  const months = [
    snapshot("2025-11", { realExpensesMinor: 121_826, estimatedExpensesMinor: 300_896 }),
    snapshot("2025-12", { realExpensesMinor: 126_471 }),
    snapshot("2026-01", { realExpensesMinor: 442_849, estimatedExpensesMinor: 300_896 }),
    snapshot("2026-02")
  ];
  const model = buildMonthSheetModel({ months });
  assert.deepEqual(model.years.map((year) => year.year), ["2026", "2025"]);
  assert.deepEqual(model.years[0].months.map((month) => month.month), ["2026-02", "2026-01"]);
  assert.deepEqual(model.years[1].months.map((month) => month.month), ["2025-12", "2025-11"]);
  const [february, january] = model.years[0].months;
  const [december, november] = model.years[1].months;
  assert.deepEqual(november, { month: "2025-11", actualMinor: 121_826, plannedMinor: 300_896, barPercent: 40, tone: "neutral", toneClass: "money-neutral", isOver: false });
  assert.deepEqual(january, { month: "2026-01", actualMinor: 442_849, plannedMinor: 300_896, barPercent: 100, tone: "short", toneClass: "money-short", isOver: true });
  // Spending with no plan is over plan, as the Summary month cards show it.
  assert.equal(december.isOver, true);
  assert.equal(december.barPercent, 100);
  // Nothing spent and nothing planned is an empty, neutral bar.
  assert.deepEqual(february, { month: "2026-02", actualMinor: 0, plannedMinor: 0, barPercent: 0, tone: "neutral", toneClass: "money-neutral", isOver: false });
});

test("an empty or loading range gives an empty sheet, not an error", () => {
  const empty = {
    total: { actualMinor: 0, plannedMinor: 0, barPercent: 0, tone: "neutral", toneClass: "money-neutral", isOver: false },
    years: []
  };
  assert.deepEqual(buildMonthSheetModel({ months: [] }), empty);
  assert.deepEqual(buildMonthSheetModel(null), empty);
});

// The sheet writes out the two lines of the split it needs (so its lazy
// chunk shares no first-screen module); they must give splitMoneyUse's
// answers for every shape of input.
test("the sheet's spend and spend plan are splitMoneyUse's", async () => {
  const { splitMoneyUse } = await import("../src/domain/money-jobs.ts");
  const { sheetSpendFigures } = await import("../src/client/summary-month-sheet-model.js");
  const cases = [
    { spentMinor: 370_000, slices: [{ label: "Groceries", valueMinor: 264_000 }, { label: "Investments", valueMinor: 106_000 }], plannedSpendMinor: 654_810, savingsTargetMinor: 150_000, plannedInvestMinor: 106_000 },
    { spentMinor: 50_000, slices: [{ label: " savings ", valueMinor: 30_000 }, { label: "INVESTMENTS", valueMinor: 40_000 }], plannedSpendMinor: 100_000, savingsTargetMinor: 80_000, plannedInvestMinor: 60_000 },
    { spentMinor: 0, slices: [], plannedSpendMinor: 0 },
    { spentMinor: 10_000, slices: [{ label: "Savings goal", valueMinor: 10_000 }], plannedSpendMinor: 20_000, savingsTargetMinor: -5_000, plannedInvestMinor: 0 }
  ];
  for (const input of cases) {
    const invested = input.slices.filter((slice) => slice.label.trim().toLowerCase() === "investments").reduce((sum, slice) => sum + slice.valueMinor, 0);
    const saved = input.slices.filter((slice) => slice.label.trim().toLowerCase() === "savings").reduce((sum, slice) => sum + slice.valueMinor, 0);
    const split = splitMoneyUse({ incomeMinor: 0, ...input, investedMinor: invested, savedMovedMinor: saved });
    assert.deepEqual(sheetSpendFigures(input), { spending: split.spending, spendPlan: split.spendPlan }, JSON.stringify(input));
  }
  // Negative: "Savings goal" is not the Savings category, so it stays spend.
  assert.equal(sheetSpendFigures(cases[3]).spending, 10_000);
});
