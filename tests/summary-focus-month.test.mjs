// A Summary nobody chose a range for keeps 12 months of history (Money
// insights, the pace and Ask's brief read it) and opens on its answer: the
// page names its last month as `focusMonth`, and the lead shows that month
// alone (focusLeadInputs, summary-panel.jsx). Proved here on the real Worker:
// the focus lead is the lead a one-month range shows, to the cent, in every
// view and scope, and a named range has no focus.
import assert from "node:assert/strict";
import test from "node:test";

import { buildSummaryLeadModel, focusLeadInputs } from "../src/client/summary-lead-model.js";
import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

test("a default Summary keeps its history and its lead is the focus month's, as a one-month range shows it", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const get = async (pathname) => {
    const response = await api(pathname);
    assert.equal(response.status, 200, JSON.stringify(response.payload));
    return response.payload.summaryPage;
  };
  const { trackedMonths } = (await api("/api/app-shell")).payload;
  const last = trackedMonths.at(-1);
  let compared = 0;
  for (const view of ["household", "person-tim", "person-joyce"]) {
    for (const scope of ["direct", "shared", "direct_plus_shared"]) {
      const page = await get(`/api/summary-page?view=${view}&month=${last}&scope=${scope}`);
      // The history stays: several months for insights, the pace and Ask.
      assert.ok(page.rangeMonths.length > 1, `${view} ${scope}: the default keeps its months`);
      assert.equal(page.focusMonth, page.rangeEndMonth, `${view} ${scope}: it opens on its last month`);
      const one = await get(`/api/summary-page?view=${view}&month=${last}&scope=${scope}&summary_start=${page.focusMonth}&summary_end=${page.focusMonth}`);
      assert.equal("focusMonth" in one, false, "a named range has no focus");
      const focus = focusLeadInputs(page);
      assert.deepEqual(focus.metricCards, one.metricCards, `${view} ${scope}: the lead's cards`);
      assert.deepEqual(focus.categoryShare, one.categoryShareChart, `${view} ${scope}: the category share`);
      assert.deepEqual(focus.investmentMoves, one.investmentMoves ?? null, `${view} ${scope}: the investment moves`);
      assert.deepEqual(page.overPlan, one.overPlan, `${view} ${scope}: the over-plan line`);
      // And the lead the panel builds from them is the one-month page's.
      assert.deepEqual(
        buildSummaryLeadModel(focus.metricCards, { categoryShare: focus.categoryShare, investmentMoves: focus.investmentMoves }),
        buildSummaryLeadModel(one.metricCards, { categoryShare: one.categoryShareChart, investmentMoves: one.investmentMoves ?? null })
      );
      // The focus is not the range: the range's own cards differ.
      assert.notDeepEqual(page.metricCards, one.metricCards, `${view} ${scope}: the range is more than its last month`);
      compared += 1;
    }
  }
  assert.equal(compared, 9);
});

test("a named range, even of 12 months, opens on the range: no focus", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { trackedMonths } = (await api("/api/app-shell")).payload;
  const page = (await api(`/api/summary-page?view=household&month=${trackedMonths.at(-1)}&scope=direct_plus_shared&summary_start=${trackedMonths[0]}&summary_end=${trackedMonths.at(-1)}`)).payload.summaryPage;
  assert.equal("focusMonth" in page, false);
  assert.equal(focusLeadInputs(page), null);
  assert.equal(focusLeadInputs(null), null);
});

test("Money insights read the default page's history: a one-month page alone leaves the history lines silent", async (t) => {
  const { buildSummarySignals } = await import("../src/domain/money-signals/summary-signals.ts");
  const { api } = await openSeededDatabase(t, template);
  const { trackedMonths } = (await api("/api/app-shell")).payload;
  const last = trackedMonths.at(-1);
  const read = async (query) => (await api(`/api/summary-page?view=household&month=${last}&scope=direct_plus_shared${query}`)).payload.summaryPage;
  const sgd = (minor) => `$${(minor / 100).toFixed(2)}`;
  // As summary-panel.jsx asks, on a day in the page's last month.
  const signalsOf = (page) => buildSummarySignals({
    today: `${page.rangeMonths.at(-1)}-18`,
    focusMonth: page.rangeMonths.at(-1),
    months: page.months,
    categoryShareByMonth: page.categoryShareByMonth,
    accountPills: [],
    accountKinds: {},
    availableMonths: page.availableMonths ?? [],
    bankFeesYear: page.bankFeesYear,
    view: { id: "household", label: "Household" },
    formatMoney: sgd
  }).filter(Boolean).map((signal) => signal.key.split(":")[0]);
  const history = signalsOf(await read(""));
  const alone = signalsOf(await read(`&summary_start=${last}&summary_end=${last}`));
  assert.ok(history.length > alone.length, `history ${history.join(",")} | one month ${alone.join(",")}`);
  assert.ok(history.some((key) => !alone.includes(key)), "a line only the history can say");
});
