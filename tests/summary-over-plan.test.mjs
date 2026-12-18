// The categories over plan under the Summary lead (design.md "Summary lead",
// "Over plan"): when Summary shows one month, the (at most 3) category
// budgets furthest over plan, by the Month page's own plan rows and the one
// rule (budgetLinesOverPlan) the Month wrap-up and the "category over plan"
// insight read. The D1 test holds Summary and Month to the same rows in
// every view; the negatives prove it stays out of the payload otherwise.
import assert from "node:assert/strict";
import test from "node:test";

import { budgetLinesOverPlan } from "../src/domain/money-signals/month-signals.ts";
import { buildSummaryOverPlan, SUMMARY_OVER_PLAN_LIMIT } from "../src/domain/summary-over-plan.ts";
import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";

const planRow = (id, categoryName, plannedMinor, section = "budget_buckets") => ({
  id, section, categoryName, label: categoryName, plannedMinor, actualMinor: 0, ownershipType: "shared", splits: []
});
const expense = (id, date, categoryName, amountMinor) => ({
  id, date, categoryName, entryType: "expense", amountMinor, ownershipType: "shared", splits: [], offsetsCategory: false
});

test("a one-month Summary names its category budgets over plan, furthest over first, at most 3", () => {
  const rows = [planRow("p-food", "Food", 10_000), planRow("p-shop", "Shopping", 5_000), planRow("p-gro", "Groceries", 8_000), planRow("p-fun", "Fun", 1_000), planRow("p-ok", "Transport", 9_000)];
  const entries = [
    expense("e1", "2026-12-03", "Food", 15_000), // $50 over
    expense("e2", "2026-12-04", "Shopping", 25_000), // $200 over
    expense("e3", "2026-12-05", "Groceries", 8_500), // $5 over
    expense("e4", "2026-12-06", "Fun", 1_050), // 50 cents: under the $1 rule
    expense("e5", "2026-12-07", "Transport", 2_000), // under plan
    expense("e6", "2026-11-30", "Transport", 90_000) // another month: not counted
  ];
  const over = buildSummaryOverPlan("2026-12", rows, entries, "household");
  assert.equal(SUMMARY_OVER_PLAN_LIMIT, 3);
  assert.deepEqual(over, [
    { id: "p-shop", name: "Shopping", plannedMinor: 5_000, actualMinor: 25_000 },
    { id: "p-food", name: "Food", plannedMinor: 10_000, actualMinor: 15_000 },
    { id: "p-gro", name: "Groceries", plannedMinor: 8_000, actualMinor: 8_500 }
  ]);
});

test("nothing over plan, no plan, or only a dated payment over: no line and no field", () => {
  const rows = [planRow("p-food", "Food", 10_000)];
  assert.equal(buildSummaryOverPlan("2026-12", rows, [expense("e1", "2026-12-03", "Food", 9_000)], "household"), undefined);
  assert.equal(buildSummaryOverPlan("2026-12", [], [expense("e1", "2026-12-03", "Food", 9_000)], "household"), undefined);
  // A dated payment (planned_items) is not a category budget.
  assert.equal(buildSummaryOverPlan("2026-12", [planRow("p-rent", "Housing", 100, "planned_items")], [expense("e1", "2026-12-03", "Housing", 9_000)], "household"), undefined);
  // Spending in another month does not count.
  assert.equal(buildSummaryOverPlan("2026-12", rows, [expense("e1", "2026-11-03", "Food", 90_000)], "household"), undefined);
});

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

test("Summary's categories over plan are the Month page's, in every view, for every seeded month", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const get = async (pathname) => {
    const response = await api(pathname);
    assert.equal(response.status, 200, JSON.stringify(response.payload));
    return response.payload;
  };
  const { trackedMonths } = await get("/api/app-shell");
  let withLine = 0;
  let without = 0;
  let cut = 0;
  for (const view of ["household", "person-tim", "person-joyce"]) {
    for (const month of trackedMonths) {
      const { summaryPage } = await get(`/api/summary-page?view=${view}&month=${month}&scope=direct_plus_shared&summary_start=${month}&summary_end=${month}`);
      const { monthPage } = await get(`/api/month-page?view=${view}&month=${month}&scope=direct_plus_shared`);
      const monthOver = budgetLinesOverPlan(monthPage.planSections);
      const expected = monthOver.slice(0, 3).map((row) => ({ id: row.id, name: row.label || row.categoryName, plannedMinor: row.plannedMinor, actualMinor: row.actualMinor }));
      if (expected.length) {
        assert.deepEqual(summaryPage.overPlan, expected, `${view} ${month}`);
        withLine += 1;
        cut += monthOver.length > 3 ? 1 : 0;
      } else {
        assert.equal("overPlan" in summaryPage, false, `${view} ${month}: no field when nothing is over plan`);
        without += 1;
      }
    }
  }
  assert.ok(withLine >= 4, `months with categories over plan: ${withLine}`);
  assert.ok(without >= 1, `months with none: ${without}`);
  assert.ok(cut >= 1, "a month with more than 3 over plan is cut to the 3 furthest over");

  // A named range of several months carries no line and no focus.
  const { summaryPage: wide } = await get(`/api/summary-page?view=household&month=${trackedMonths.at(-1)}&scope=direct_plus_shared&summary_start=${trackedMonths[0]}&summary_end=${trackedMonths.at(-1)}`);
  assert.equal("overPlan" in wide, false);
  assert.equal("focusMonth" in wide, false);
});
