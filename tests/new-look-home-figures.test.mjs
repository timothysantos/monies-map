// The figures under the new look's Home (owner decision, 2026-12-19;
// src/client/new-look-home-figures-model.js): "this month", "the last 12
// months" and "coming up · subscriptions and bills". Proved on the real
// Worker's Summary page: every month's spent, in and kept are the lead a
// one-month Summary shows for that month, to the cent, in every view; hidden
// money keeps no tone; a month with no plan reads as Summary's Simple view;
// Coming up is Summary's own by week, cut short, with no total.
import assert from "node:assert/strict";
import test from "node:test";

import { buildHomeComingUp, buildHomeHistory, buildHomeMonthFigures } from "../src/client/new-look-home-figures-model.js";
import { buildSummaryLeadModel, monthLeadInputs } from "../src/client/summary-lead-model.js";
import { buildComingUp } from "../src/client/subscriptions-model.js";
import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

// What summary-panel.jsx hands the Home: a month's lead from the page's month rows.
const leadsOf = (page) => (month) => {
  const inputs = monthLeadInputs(page, month);
  return inputs ? buildSummaryLeadModel(inputs.metricCards, { categoryShare: inputs.categoryShare, investmentMoves: inputs.investmentMoves }) : null;
};
const byKey = (figures) => Object.fromEntries(figures.map((figure) => [figure.key, figure]));

test("this month and each of the last 12 months are the lead a one-month Summary shows, in every view", async (t) => {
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
    const page = await get(`/api/summary-page?view=${view}&month=${last}&scope=direct_plus_shared`);
    const month = page.focusMonth;
    const history = buildHomeHistory(page, leadsOf(page), month, { moneyShown: true });
    assert.equal(history.length, Math.min(12, page.months.length), `${view}: one line a month, at most 12`);
    assert.equal(history[0].month, month, `${view}: newest first, the Home's month on top`);
    assert.deepEqual(history.map((row) => row.month), [...history.map((row) => row.month)].sort().reverse());
    const thisMonth = buildHomeMonthFigures(leadsOf(page), month, { moneyShown: true });
    assert.deepEqual(thisMonth, history[0], `${view}: "this month" is the history's top line`);
    for (const row of history) {
      const one = await get(`/api/summary-page?view=${view}&month=${row.month}&scope=direct_plus_shared&summary_start=${row.month}&summary_end=${row.month}`);
      const lead = buildSummaryLeadModel(one.metricCards, { categoryShare: one.categoryShareChart, investmentMoves: one.investmentMoves ?? null });
      const figures = byKey(row.figures);
      assert.equal(row.period, `${row.month}:${row.month}`);
      assert.equal(figures.spent.minor, lead.spent.amountMinor, `${view} ${row.month}: spent`);
      assert.equal(figures.in.minor, lead.income.amountMinor, `${view} ${row.month}: in`);
      assert.equal(figures.kept.minor, lead.saved.amountMinor, `${view} ${row.month}: kept`);
      // Openable as on Summary: what it is, and its plan part when the month has one.
      assert.deepEqual(row.figures.map((figure) => figure.fig), ["spending", "earned", "kept"]);
      assert.deepEqual(row.figures.map((figure) => figure.plan), lead.hasPlan ? ["", "income", ""] : [null, null, null]);
      assert.equal(figures.kept.tone, lead.saved.tone);
      assert.equal(figures.spent.tone, lead.hasPlan ? lead.spent.tone : lead.simple.spent.tone);
      compared += 1;
    }
  }
  assert.ok(compared >= 12, `compared ${compared} months`);
});

test("hidden money: the same figures with no tone at all", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { trackedMonths } = (await api("/api/app-shell")).payload;
  const page = (await api(`/api/summary-page?view=household&month=${trackedMonths.at(-1)}`)).payload.summaryPage;
  const shown = buildHomeHistory(page, leadsOf(page), page.focusMonth, { moneyShown: true });
  const hidden = buildHomeHistory(page, leadsOf(page), page.focusMonth, { moneyShown: false });
  assert.ok(shown.some((row) => row.figures.some((figure) => figure.tone && figure.tone !== "neutral")), "shown money has tones");
  for (const row of hidden) {
    for (const figure of row.figures) assert.equal(figure.tone, null, `${row.month} ${figure.key}: no tone`);
  }
  assert.deepEqual(hidden.map((row) => row.figures.map((figure) => figure.minor)), shown.map((row) => row.figures.map((figure) => figure.minor)));
  assert.equal(buildHomeMonthFigures(leadsOf(page), page.focusMonth, { moneyShown: false }).figures.every((figure) => figure.tone === null), true);
});

test("a month with no plan reads as Summary's Simple view: spent against what came in, nothing to open in a plan", () => {
  const row = (month, extra) => ({
    month, plannedIncomeMinor: 0, actualIncomeMinor: 300_000, estimatedExpensesMinor: 0, realExpensesMinor: 120_000,
    savingsGoalMinor: 0, realizedSavingsMinor: 180_000, ...extra
  });
  const page = {
    months: [
      row("2026-04", { plannedIncomeMinor: 500_000, estimatedExpensesMinor: 100_000 }),
      row("2026-05"),
      row("2026-06", { actualIncomeMinor: 100_000, realizedSavingsMinor: -20_000 })
    ],
    categoryShareByMonth: [],
    investmentMovesByMonth: [],
    plannedInvestByMonth: []
  };
  // May: no plan. Spending under what came in is plain ink; kept is mint.
  const may = byKey(buildHomeMonthFigures(leadsOf(page), "2026-05", { moneyShown: true }).figures);
  assert.deepEqual([may.spent.minor, may.in.minor, may.kept.minor], [120_000, 300_000, 180_000]);
  assert.deepEqual([may.spent.tone, may.in.tone, may.kept.tone], ["neutral", "in", "in"]);
  assert.deepEqual([may.spent.plan, may.in.plan, may.kept.plan], [null, null, null]);
  assert.equal(may.spent.ask, "");
  // June: no plan, more went out than came in: rose, and it asks why.
  const june = byKey(buildHomeMonthFigures(leadsOf(page), "2026-06", { moneyShown: true }).figures);
  assert.deepEqual([june.spent.tone, june.kept.tone, june.kept.minor], ["short", "short", -20_000]);
  assert.equal(june.spent.ask, "spentMore");
  // April has a plan and went over it: rose against the plan, with Open plan.
  const april = byKey(buildHomeMonthFigures(leadsOf(page), "2026-04", { moneyShown: true }).figures);
  assert.deepEqual([april.spent.tone, april.spent.plan, april.in.plan, april.spent.ask], ["short", "", "income", "spentOverPlan"]);
  // The history stops at the Home's month and leaves out a month it has no row for.
  assert.deepEqual(buildHomeHistory(page, leadsOf(page), "2026-05", { moneyShown: true }).map((item) => item.month), ["2026-05", "2026-04"]);
  assert.equal(buildHomeMonthFigures(leadsOf(page), "2026-07", { moneyShown: true }), null);
  assert.deepEqual(buildHomeHistory({}, leadsOf({}), "2026-05", { moneyShown: true }), []);
});

test("coming up is Summary's own by week, cut to the first charges, with how many more and no total", () => {
  const series = (name, usualDay, extra = {}) => ({
    key: `${name}|monthly`, name, period: "monthly", kind: "fixed", status: "active", usualDay,
    nextDate: `2026-11-${String(usualDay).padStart(2, "0")}`, lowMinor: 1000, highMinor: 1000,
    latest: { date: `2026-10-${String(usualDay).padStart(2, "0")}`, amountMinor: 1000, ids: [name] }, ...extra
  });
  const answer = {
    today: "2026-11-10",
    series: [
      series("NETFLIX", 14), series("SP SERVICES", 18, { kind: "varies", lowMinor: 11860, highMinor: 14285 }),
      series("SINGTEL", 22), series("SPOTIFY", 27), series("GYM", 28), series("CLOUD", 29)
    ]
  };
  const comingUp = buildComingUp(answer);
  assert.equal(comingUp.count, 6);
  const home = buildHomeComingUp(comingUp, { limit: 4 });
  assert.deepEqual(home.weeks.map((week) => [week.key, week.items.map((item) => item.name)]), [
    ["this", ["NETFLIX"]],
    ["next", ["SP SERVICES", "SINGTEL"]],
    ["later", ["SPOTIFY"]]
  ]);
  assert.deepEqual([home.weeks[1].items[0].lowMinor, home.weeks[1].items[0].highMinor], [11860, 14285]);
  assert.equal(home.more, 2);
  assert.equal(home.endDate, comingUp.endDate);
  assert.equal("total" in home, false, "no total: a total of what has not happened is a pace");
  assert.equal(buildHomeComingUp(comingUp).more, 1, "five by default");
  // Nothing due, or no answer yet: no section.
  assert.equal(buildHomeComingUp(buildComingUp({ today: "2026-11-10", series: [] })), null);
  assert.equal(buildHomeComingUp(null), null);
});
