// The new look's Home is always one calendar month (newLookHomeMonth,
// summary-panel.jsx), even when the address names a range: its figures and
// its strip are that month's own, as a one-month Summary shows them.
import assert from "node:assert/strict";
import test from "node:test";

import { buildSummaryLeadModel, monthLeadInputs, newLookHomeMonth } from "../src/client/summary-lead-model.js";
import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

test("on a named range Home reads one month, the same as that month alone", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { trackedMonths } = (await api("/api/app-shell")).payload;
  const [start, end] = [trackedMonths.at(-3), trackedMonths.at(-1)];
  const get = async (query) => (await api(`/api/summary-page?view=household&month=${end}&scope=direct_plus_shared&${query}`)).payload.summaryPage;
  const range = await get(`summary_start=${start}&summary_end=${end}`);
  assert.equal("focusMonth" in range, false, "a named range has no focus");
  // Not this month (the demo's months are in the past): the range's last.
  const month = newLookHomeMonth(range, "2099-01");
  assert.equal(month, end);
  const one = await get(`summary_start=${end}&summary_end=${end}`);
  const home = monthLeadInputs(range, month);
  assert.deepEqual(home.metricCards, one.metricCards, "the month's own cards, not the range's");
  assert.deepEqual(home.categoryShare, one.categoryShareChart, "and its own category share");
  const lead = buildSummaryLeadModel(home.metricCards, { categoryShare: home.categoryShare, investmentMoves: home.investmentMoves });
  const rangeLead = buildSummaryLeadModel(range.metricCards, { categoryShare: range.categoryShareChart, investmentMoves: range.investmentMoves ?? null });
  assert.notEqual(lead.spent.amountMinor, rangeLead.spent.amountMinor, "the range would have shown three months' spending");
  // This month wins when the range holds it.
  assert.equal(newLookHomeMonth(range, start), start);
  assert.equal(newLookHomeMonth({ ...range, focusMonth: start }, end), start, "a focus month comes first");
});
