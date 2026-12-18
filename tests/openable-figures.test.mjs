// Openable figures (design.md "Openable figures", DOMAIN.md "Money
// figure"): every figure a card shows opens "View entries", Entries
// narrowed to exactly the money behind it, and the total Entries then shows
// is that figure to the cent. Proved here on the real Worker and a real
// local D1 (the demo household, Tim and Joyce), for the Summary range and
// the Month lead in Plan and Simple, the savings bar's parts, Intent vs
// Outcome, "Earned vs spent by month", the Month plan rows' actuals,
// Spending Mix and Top spending, and the Entries pills; with investments
// (the Investments category plus transfers into investment accounts, less
// transfers out), a payback, a Savings move, and person views and scopes.
//
// Each figure's link is the one the menu builds (figure-menu.js
// figureMenu); the Entries side runs the Entries page's own code on the
// entries-page DTO that link fetches (readEntriesFilterParams,
// getEntryDerivedData, buildEntriesTotalsModel).
import assert from "node:assert/strict";
import test from "node:test";

import { createEntry, createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";
import { figureMenu } from "../src/client/figure-menu-model.js";
import { readEntriesFilterParams, readEntriesRangeStart, ENTRY_FIGURES } from "../src/client/entry-filter-params.js";
import { getEntryDerivedData, getInvestmentAccountIds } from "../src/client/entry-filtering.js";
import { buildEntriesTotalsModel } from "../src/client/entries-totals-model.js";
import { buildSummaryLeadModel } from "../src/client/summary-lead-model.js";
import { buildMonthLeadModel } from "../src/client/month-lead-model.js";
import { buildMonthMetricCards } from "../src/client/month-helpers.js";
import { buildIntentMonthCard } from "../src/client/summary-intent-outcome-model.js";
import { buildEarnedSpentMonths } from "../src/client/summary-earned-spent-model.js";
import { buildChartMonths, chartSeries, pointFigure } from "../src/client/earned-spent-chart-model.js";
import { buildSavingsBarModel } from "../src/client/savings-bar-model.js";
import { buildSimpleMetrics } from "../src/client/simple-metrics-model.js";
import { bankFeesFigureMinor, cardRewardSpendFigureMinor, changedFigureMinor, dayRangeSpentMinor, monthWrapUpFigureMinor, planRepeatsFigureMinor, taxReliefFigureMinor, investmentPutInFigure, investmentPutInFigureMinor, MONEY_FIGURES, repeatingFigureMinor, usuallySharedFigureMinor } from "../src/domain/money-figures.ts";
import { repeatsByPlanLine } from "../src/client/plan-repeats-model.js";
import { buildInvestmentsOverTimeDto } from "../src/domain/pages/investments-over-time.ts";
import { buildTaxReliefsDto } from "../src/domain/pages/tax-reliefs.ts";
import { buildSubscriptionsModel, monthPeriod } from "../src/client/subscriptions-model.js";
import { todayInAppTimeZone } from "../src/lib/app-calendar.ts";
import { addMonths } from "../src/domain/money-signals/format.ts";
import { buildTripEventLeadModel } from "../src/client/trip-event-lead-model.js";
import { firmnessParts } from "../src/client/trip-page-model.js";
import { projectEntriesForView } from "../src/client/entry-row-projection.js";
import { entriesRangeMonths } from "../src/domain/pages/entries-page.ts";
import { buildEntriesFilterSearch } from "../src/client/entry-filter-params.js";
import { summarizeFilterAnswer } from "../src/client/ask-filter-answer.js";

const TIM = "person-tim";
const MAY = "2026-05";
const APRIL = "2026-04";
const MARCH = "2026-03";
// The Summary's default range ending in May 2026: twelve months.
const START = "2025-06";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

async function get(api, pathname) {
  const response = await api(pathname);
  assert.equal(response.status, 200, `${pathname}: ${JSON.stringify(response.payload).slice(0, 300)}`);
  return response.payload;
}

async function savePlanRow(api, row) {
  const { status, payload } = await api("/api/month-plan/save", {
    sectionKey: "planned_items", planDate: null, accountName: "", note: "", ownershipType: "direct", ownerName: "Tim", ...row
  });
  assert.equal(status, 200, JSON.stringify(payload));
}

// Tim, May 2026: a salary, a GIRO filed under Investments, a move into
// Savings and a payback; Endowus and IBKR (investment accounts): $2,000
// from UOB One into Endowus and $300 Endowus to IBKR in May, $5,000 back
// out of Endowus in April.
async function seed(api) {
  await createEntry(api, { date: "2026-05-25", description: "Figure salary", categoryName: "Salary", entryType: "income", amountMinor: 650_000 });
  await savePlanRow(api, { rowId: "figure-ifast", month: MAY, categoryName: "Investments", label: "iFAST", plannedMinor: 150_000 });
  await createEntry(api, { date: "2026-05-03", description: "iFAST GIRO", categoryName: "Investments", amountMinor: 120_000 });
  await createEntry(api, { date: "2026-05-04", description: "Top up savings", categoryName: "Savings", amountMinor: 50_000 });
  await createEntry(api, { date: "2026-05-05", description: "Figure groceries", categoryName: "Groceries", amountMinor: 8_000 });
  await createEntry(api, { date: "2026-05-06", description: "Refund groceries", categoryName: "Groceries", entryType: "income", amountMinor: 1_234 });
  for (const name of ["Endowus", "IBKR"]) {
    const created = await api("/api/accounts/create", { name, institution: name, kind: "investment", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: TIM });
    assert.equal(created.status, 200, JSON.stringify(created.payload));
  }
  const linkedTransfer = async ({ date, amountMinor, from, to, description }) => {
    const fromEntryId = await createEntry(api, { date, description, accountName: from, categoryName: "Transfer", entryType: "transfer", transferDirection: "out", amountMinor });
    const toEntryId = await createEntry(api, { date, description, accountName: to, categoryName: "Transfer", entryType: "transfer", transferDirection: "in", amountMinor });
    const linked = await api("/api/transfers/link", { fromEntryId, toEntryId });
    assert.equal(linked.status, 200, JSON.stringify(linked.payload));
  };
  await linkedTransfer({ date: "2026-05-12", amountMinor: 200_000, from: "UOB One", to: "Endowus", description: "Endowus top-up" });
  await linkedTransfer({ date: "2026-05-14", amountMinor: 30_000, from: "Endowus", to: "IBKR", description: "Endowus to IBKR" });
  await linkedTransfer({ date: "2026-04-20", amountMinor: 500_000, from: "Endowus", to: "UOB One", description: "Endowus withdrawal" });
}

// What Entries shows for a location: the page DTO the link fetches, run
// through the Entries page's own filtering and totals.
async function openEntries(api, location, accounts) {
  assert.equal(location.pathname, "/entries");
  const params = new URLSearchParams(location.search);
  const month = params.get("month");
  const from = readEntriesRangeStart(params, month);
  const page = await get(api, `/api/entries-page?view=${params.get("view")}&month=${month}${from ? `&from=${from}` : ""}`);
  const { selectedScope, entryFilters } = readEntriesFilterParams(params);
  const derived = getEntryDerivedData({
    entries: page.monthPage.entries,
    entryFilters,
    selectedScope,
    viewId: page.viewId,
    pinnedEntryIds: [],
    investmentAccountIds: getInvestmentAccountIds(accounts)
  });
  const model = buildEntriesTotalsModel({ ...derived, month: page.monthPage.month, rangeStartMonth: page.monthPage.rangeStartMonth ?? "", dayFrom: entryFilters.dayFrom, dayTo: entryFilters.dayTo, personLabel: page.label, figure: entryFilters.figure, figureMinor: derived.figureMinor });
  return { page, derived, model, params };
}

// The lead amount Entries shows after "View entries" from a figure: for a
// money job's figure its own total, for the Entries page's own figures the
// person's share where it differs (the aside), else the lead.
const shownTotal = (model) => model.spent.shareMinor ?? model.spent.amountMinor;

async function viewEntries(api, accounts, figure, { search, period = null, ids = [], arg = "" }) {
  const menu = figureMenu({ fig: figure, period, search, ids, arg });
  const entries = menu.items.find((item) => item.action === "entries");
  assert.ok(entries, `${figure} offers View entries`);
  return openEntries(api, entries.location, accounts);
}

const VIEWS = [
  { viewId: "household", scope: "direct_plus_shared" },
  { viewId: TIM, scope: "direct_plus_shared" },
  { viewId: TIM, scope: "direct" },
  { viewId: TIM, scope: "shared" }
];
const viewSearch = ({ viewId, scope }, month, extra = "") => `?view=${viewId}&month=${month}&scope=${scope}${extra}`;

async function monthLead(api, { viewId, scope }, month) {
  const page = await get(api, `/api/month-page?view=${viewId}&month=${month}&scope=${scope}`);
  const cards = buildMonthMetricCards({ planSections: page.monthPage.planSections, incomeRows: page.monthPage.incomeRows, currentMonthSummary: page.summaryPage.months[0] });
  const lead = buildMonthLeadModel(cards, page.summaryPage.months[0], {
    planRows: page.monthPage.planSections.flatMap((section) => section.rows),
    categoryShare: page.monthPage.categoryShareChart,
    investmentMoves: page.monthPage.investmentMoves
  });
  return { page, lead };
}

async function summaryLead(api, { viewId, scope }, start, end) {
  const { summaryPage } = await get(api, `/api/summary-page?view=${viewId}&month=${end}&scope=${scope}&summary_start=${start}&summary_end=${end}`);
  const lead = buildSummaryLeadModel(summaryPage.metricCards, { categoryShare: summaryPage.categoryShareChart, investmentMoves: summaryPage.investmentMoves ?? null });
  return { summaryPage, lead };
}

// The money jobs' figures a lead shows, by the money figure each opens.
function leadFigures(figures) {
  return {
    spending: figures.spending,
    invested: figures.invested,
    kept: figures.kept,
    earned: figures.income,
    from_savings: Math.max(0, figures.spending - figures.income),
    took_out: figures.takenFromInvestments
  };
}

test("the figure lists agree: Entries reads every money figure the domain defines", () => {
  assert.deepEqual([...ENTRY_FIGURES].sort(), [...MONEY_FIGURES].sort());
});

test("Month lead (Plan and Simple, every view and scope): each figure's View entries total is the figure to the cent", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await seed(api);
  const { accounts } = await get(api, "/api/reference-data");
  for (const view of VIEWS) {
    const { lead } = await monthLead(api, view, MAY);
    const expected = leadFigures(lead.figures);
    const search = viewSearch(view, MAY);
    const period = { startMonth: MAY, endMonth: MAY };
    for (const [figure, amountMinor] of Object.entries(expected)) {
      const { model } = await viewEntries(api, accounts, figure, { search, period });
      assert.equal(model.spent.amountMinor, amountMinor, `${view.viewId}/${view.scope} ${figure}`);
      assert.equal(model.figure, figure);
    }
    // Simple's lead is the same split: Earned and Spent.
    assert.deepEqual([lead.simple.earned.amountMinor, lead.simple.spent.amountMinor], [expected.earned, expected.spending]);
    // The Income and Saved columns are the bar's income and kept.
    assert.deepEqual([lead.income.amountMinor, lead.saved.amountMinor], [expected.earned, expected.kept]);
  }
  // Tim's May has money moved in: invested is the category plus the
  // Endowus top-up (the IBKR move between investment accounts adds nothing).
  const { lead } = await monthLead(api, VIEWS[1], MAY);
  assert.equal(lead.figures.invested, 320_000);
  const { derived } = await viewEntries(api, accounts, "invested", { search: viewSearch(VIEWS[1], MAY), period: { startMonth: MAY, endMonth: MAY } });
  assert.deepEqual(derived.filteredEntries.map((entry) => entry.description).sort(), ["Endowus top-up", "iFAST GIRO"]);
});

test("Summary range: View entries opens every month of the range and its total is the figure; one month alone is not", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await seed(api);
  const { accounts } = await get(api, "/api/reference-data");
  for (const view of VIEWS) {
    const { summaryPage, lead } = await summaryLead(api, view, START, MAY);
    assert.deepEqual([summaryPage.rangeStartMonth, summaryPage.rangeEndMonth], [START, MAY]);
    const search = viewSearch(view, MAY, `&summary_start=${START}&summary_end=${MAY}`);
    const period = { startMonth: START, endMonth: MAY };
    for (const [figure, amountMinor] of Object.entries(leadFigures(lead.figures))) {
      const { model, page } = await viewEntries(api, accounts, figure, { search, period });
      assert.equal(page.monthPage.rangeStartMonth, START);
      assert.equal(model.month, "Jun 2025 – May 2026");
      assert.equal(model.eyebrow.endsWith("· Jun 2025 – May 2026"), true);
      assert.equal(model.spent.amountMinor, amountMinor, `${view.viewId}/${view.scope} ${figure}`);
    }
  }
  // April's withdrawal ($5,000 out of Endowus) is in the range: Tim invested
  // $3,200 in May, so over the range more came out than went in.
  const { lead } = await summaryLead(api, VIEWS[1], START, MAY);
  assert.deepEqual([lead.figures.invested, lead.figures.takenFromInvestments], [0, 180_000]);
  // Negative: the old link (the range's last month only) shows another total.
  const { model: mayOnly } = await openEntries(api, { pathname: "/entries", search: `?view=${TIM}&month=${MAY}&scope=direct_plus_shared&entries_scope=direct_plus_shared&entry_figure=spending` }, accounts);
  assert.notEqual(mayOnly.spent.amountMinor, lead.figures.spending);
});

test("the savings bar's parts, legend lines and sentence open the figure each names", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await seed(api);
  const { accounts } = await get(api, "/api/reference-data");
  for (const [start, end] of [[MAY, MAY], [START, MAY]]) {
    const { lead } = await summaryLead(api, VIEWS[1], start, end);
    const bar = buildSavingsBarModel({ figures: lead.figures });
    const expected = leadFigures(lead.figures);
    const search = viewSearch(VIEWS[1], end, `&summary_start=${start}&summary_end=${end}`);
    for (const segment of bar.segments) {
      const { model } = await viewEntries(api, accounts, segment.fig, { search, period: { startMonth: start, endMonth: end } });
      assert.equal(model.spent.amountMinor, expected[segment.fig], `${start}:${end} ${segment.key}`);
    }
    assert.ok(Object.keys(expected).includes(bar.sentenceFig));
  }
});

test("Intent vs Outcome and Earned vs spent by month: each month's figures open that month's entries with the same totals", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await seed(api);
  const { accounts } = await get(api, "/api/reference-data");
  const view = VIEWS[1];
  const { summaryPage } = await summaryLead(api, view, START, MAY);
  // Per-month investment moves are sent only for the months with one.
  assert.deepEqual(summaryPage.investmentMovesByMonth, [{ month: APRIL, intoMinor: 0, outOfMinor: 500_000 }, { month: MAY, intoMinor: 200_000, outOfMinor: 0 }]);
  const rows = buildEarnedSpentMonths(summaryPage.months, summaryPage.categoryShareByMonth, summaryPage.investmentMovesByMonth);
  for (const month of summaryPage.months) {
    const search = viewSearch(view, month.month);
    const period = { startMonth: month.month, endMonth: month.month };
    const card = buildIntentMonthCard(month);
    for (const [figure, amountMinor] of [["spent", card.spent.amountMinor], ["earned", card.actualIncomeMinor], ["difference", card.metrics[2].actualMinor]]) {
      const { model } = await viewEntries(api, accounts, figure, { search, period });
      assert.equal(model.spent.amountMinor, amountMinor, `${month.month} intent ${figure}`);
    }
    const row = rows.find((item) => item.month === month.month);
    for (const [figure, amountMinor] of [["earned", row.earnedMinor], ["spending", row.spentMinor], ["invested", row.investedMinor], ["kept", row.keptMinor]]) {
      const { model } = await viewEntries(api, accounts, figure, { search, period });
      assert.equal(model.spent.amountMinor, amountMinor, `${month.month} earned-spent ${figure}`);
    }
  }
  // May's row is the Month lead's, investments included.
  const { lead } = await monthLead(api, view, MAY);
  const may = rows.find((item) => item.month === MAY);
  assert.deepEqual([may.investedMinor, may.keptMinor, may.spentMinor], [lead.figures.invested, lead.figures.kept, lead.figures.spending]);
});

test("the month chart's Spent so far and Planned so far: each point opens the spending so far, and the last gap is the Summary lead's", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await seed(api);
  const { accounts } = await get(api, "/api/reference-data");
  for (const view of VIEWS.slice(0, 2)) {
    const { summaryPage, lead } = await summaryLead(api, view, START, MAY);
    const rows = buildChartMonths({ mode: "plan", ...summaryPage });
    const [spentSoFar, plannedSoFar] = chartSeries("plan").slice(3);
    for (const row of rows) {
      for (const series of [spentSoFar, plannedSoFar]) {
        const figure = pointFigure("plan", series, row, rows[0].month);
        const [startMonth, endMonth] = figure.period.split(":");
        const search = viewSearch(view, endMonth, `&summary_start=${startMonth}&summary_end=${endMonth}`);
        const { model } = await viewEntries(api, accounts, figure.fig, { search, period: { startMonth, endMonth } });
        assert.equal(model.spent.amountMinor, row.spentSoFarMinor, `${view.viewId} ${series.key} ${row.month}`);
        // Open plan opens that month's plan.
        const plan = figureMenu({ fig: figure.fig, plan: figure.plan, period: { startMonth, endMonth }, search }).items.find((item) => item.action === "plan");
        assert.match(plan.location.search, new RegExp(`month=${endMonth}`));
      }
    }
    // The gap in the last month is the lead's over or under plan for the range.
    const last = rows.at(-1);
    assert.equal(last.spentSoFarMinor, lead.figures.spending);
    assert.equal(last.plannedSoFarMinor, lead.figures.spendPlan);
    assert.equal(Math.abs(last.plannedSoFarMinor - last.spentSoFarMinor), lead.headroom.amountMinor);
    assert.equal(last.plannedSoFarMinor - last.spentSoFarMinor < 0, lead.headroom.isOver);
  }
  // Tim's May plans iFAST under Investments: the page sends it month by month,
  // and without it the planned total would be that much over the lead's.
  const { summaryPage, lead } = await summaryLead(api, VIEWS[1], START, MAY);
  assert.deepEqual(summaryPage.plannedInvestByMonth, [{ month: MAY, plannedInvestMinor: 150_000 }]);
  const { plannedInvestByMonth: _sent, ...withoutPlan } = summaryPage;
  assert.equal(buildChartMonths({ mode: "plan", ...withoutPlan }).at(-1).plannedSoFarMinor - lead.figures.spendPlan, 150_000);
  // And the money filed under Investments and Savings is not spending: the
  // Spent columns added up are more than Spent so far.
  const rows = buildChartMonths({ mode: "plan", ...summaryPage });
  assert.ok(rows.reduce((total, row) => total + row.spentMinor, 0) > rows.at(-1).spentSoFarMinor);
});

test("Month plan rows' actuals, Spending Mix and Top spending open exactly their entries", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await seed(api);
  const { accounts } = await get(api, "/api/reference-data");
  for (const view of VIEWS.slice(0, 2)) {
    const { page, lead } = await monthLead(api, view, MAY);
    const search = viewSearch(view, MAY);
    const period = { startMonth: MAY, endMonth: MAY };
    let checked = 0;
    for (const section of page.monthPage.planSections) {
      for (const row of section.rows.filter((item) => item.actualEntryIds?.length)) {
        const { model } = await viewEntries(api, accounts, "spent", { search, ids: row.actualEntryIds });
        assert.equal(model.spent.amountMinor, row.actualMinor, `${view.viewId} ${section.key} ${row.label}`);
        checked += 1;
      }
    }
    for (const row of page.monthPage.incomeRows.filter((item) => item.actualEntryIds?.length)) {
      const { model } = await viewEntries(api, accounts, "earned", { search, ids: row.actualEntryIds });
      assert.equal(model.spent.amountMinor, row.actualMinor, `${view.viewId} income ${row.label}`);
      checked += 1;
    }
    assert.ok(checked > 0, "some plan row has an actual");
    for (const slice of page.monthPage.categoryShareChart) {
      const { model } = await viewEntries(api, accounts, "category", { search, period, arg: slice.label });
      assert.equal(model.spent.amountMinor, slice.valueMinor, `${view.viewId} mix ${slice.label}`);
    }
    // Top spending names three of those categories.
    const top = buildSimpleMetrics({ figures: lead.figures, categoryShare: page.monthPage.categoryShareChart, startMonth: MAY, endMonth: MAY, today: "2026-06-15" }).topCategories;
    assert.equal(top.length, 3);
  }
  // Summary's Spending Mix is the range's.
  const { summaryPage } = await summaryLead(api, VIEWS[0], START, MAY);
  const search = viewSearch(VIEWS[0], MAY, `&summary_start=${START}&summary_end=${MAY}`);
  for (const slice of summaryPage.categoryShareChart.slice(0, 4)) {
    const { model } = await viewEntries(api, accounts, "category", { search, period: { startMonth: START, endMonth: MAY }, arg: slice.label });
    assert.equal(model.spent.amountMinor, slice.valueMinor, `range mix ${slice.label}`);
  }
});

// A transfer with a purpose (DOMAIN.md "Transfer Purpose"): Tim's $450 to
// Joyce for Home is his Home spending and lowers hers. In every view the
// Month lead, its plan line, Spending Mix and the Entries pills open the
// rows that add up to them, the transfer read the same way in Entries.
test("a transfer with a purpose: every view's figures open entries that add up to them", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const created = await api("/api/accounts/create", { name: "Joyce Bank", institution: "DBS", kind: "bank", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-joyce" });
  assert.equal(created.status, 200, JSON.stringify(created.payload));
  await createEntry(api, { date: "2026-05-05", description: "HDB loan GIRO", accountName: "Joyce Bank", categoryName: "Home", amountMinor: 90_000, ownerName: "Joyce" });
  const fromEntryId = await createEntry(api, { date: "2026-05-01", description: "FAST to Joyce", accountName: "UOB Savings", categoryName: "Transfer", entryType: "transfer", transferDirection: "out", amountMinor: 45_000 });
  const toEntryId = await createEntry(api, { date: "2026-05-01", description: "FAST from Tim", accountName: "Joyce Bank", categoryName: "Transfer", entryType: "transfer", transferDirection: "in", amountMinor: 45_000, ownerName: "Joyce" });
  assert.equal((await api("/api/transfers/link", { fromEntryId, toEntryId })).status, 200);
  assert.equal((await api("/api/transfers/purpose", { entryId: fromEntryId, categoryName: "Home" })).status, 200);
  await savePlanRow(api, { rowId: "figure-house-loan", month: MAY, categoryName: "Home", label: "House loan", plannedMinor: 45_000, planDate: "2026-05-01" });
  assert.equal((await api("/api/month-plan/links", { rowId: "figure-house-loan", month: MAY, transactionIds: [fromEntryId] })).status, 200);
  const { accounts } = await get(api, "/api/reference-data");

  const homeByView = {};
  for (const view of [VIEWS[0], VIEWS[1], VIEWS[2], { viewId: "person-joyce", scope: "direct_plus_shared" }, { viewId: "person-joyce", scope: "direct" }]) {
    const { page, lead } = await monthLead(api, view, MAY);
    const search = viewSearch(view, MAY);
    const period = { startMonth: MAY, endMonth: MAY };
    for (const [figure, amountMinor] of Object.entries(leadFigures(lead.figures))) {
      const { model } = await viewEntries(api, accounts, figure, { search, period });
      assert.equal(model.spent.amountMinor, amountMinor, `${view.viewId}/${view.scope} ${figure}`);
    }
    for (const slice of page.monthPage.categoryShareChart) {
      const { model } = await viewEntries(api, accounts, "category", { search, period, arg: slice.label });
      assert.equal(model.spent.amountMinor, slice.valueMinor, `${view.viewId} mix ${slice.label}`);
    }
    const houseLoan = page.monthPage.planSections.flatMap((section) => section.rows).find((row) => (row.sourceRowIds ?? [row.id]).includes("figure-house-loan"));
    if (houseLoan?.actualEntryIds?.length) {
      const { model } = await viewEntries(api, accounts, "spent", { search, ids: houseLoan.actualEntryIds });
      assert.equal(model.spent.amountMinor, houseLoan.actualMinor, `${view.viewId} House loan`);
    }
    homeByView[`${view.viewId}/${view.scope}`] = {
      home: page.monthPage.categoryShareChart.find((slice) => slice.label === "Home")?.valueMinor ?? 0,
      houseLoan: houseLoan?.actualMinor ?? null
    };
  }
  assert.deepEqual(homeByView["household/direct_plus_shared"].houseLoan, 0);
  assert.deepEqual(homeByView["person-tim/direct_plus_shared"].houseLoan, 45_000);
  assert.equal(homeByView["person-tim/direct_plus_shared"].home + homeByView["person-joyce/direct_plus_shared"].home, homeByView["household/direct_plus_shared"].home);

  // The Entries list itself, in Tim's view: the row counts under Home and
  // keeps its ledger transfer for the editor.
  const { derived } = await openEntries(api, { pathname: "/entries", search: `?view=${TIM}&month=${MAY}&scope=direct_plus_shared&category=Home` }, accounts);
  const row = derived.filteredEntries.find((entry) => entry.id === fromEntryId);
  assert.deepEqual(
    { entryType: row.entryType, categoryName: row.categoryName, role: row.transferPurpose.role, ledger: [row.ledgerEntry.entryType, row.ledgerEntry.categoryName] },
    { entryType: "expense", categoryName: "Home", role: "sent", ledger: ["transfer", "Transfer"] }
  );
});

// The Entries page's own spending by category (entries-overview.jsx,
// design.md "Entries top"): every row and slice is the category's spending
// in the list's reading, so a transfer with a purpose is Tim's Home spending
// (amount and entry count), lowers Joyce's Home, and leaves the household's
// alone; the row's filter lists the transfer, and a slice's View entries
// (on Entries itself, no period of its own) narrows the list to the
// category, whose total is the slice to the cent.
test("Entries spending by category: a transfer with a purpose counts as the view reads it, and each slice opens rows that add up to it", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const created = await api("/api/accounts/create", { name: "Joyce Bank", institution: "DBS", kind: "bank", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-joyce" });
  assert.equal(created.status, 200, JSON.stringify(created.payload));
  await createEntry(api, { date: "2026-05-05", description: "HDB loan GIRO", accountName: "Joyce Bank", categoryName: "Home", amountMinor: 90_000, ownerName: "Joyce" });
  const fromEntryId = await createEntry(api, { date: "2026-05-01", description: "FAST to Joyce", accountName: "UOB Savings", categoryName: "Transfer", entryType: "transfer", transferDirection: "out", amountMinor: 45_000 });
  const toEntryId = await createEntry(api, { date: "2026-05-01", description: "FAST from Tim", accountName: "Joyce Bank", categoryName: "Transfer", entryType: "transfer", transferDirection: "in", amountMinor: 45_000, ownerName: "Joyce" });
  assert.equal((await api("/api/transfers/link", { fromEntryId, toEntryId })).status, 200);
  const { accounts } = await get(api, "/api/reference-data");
  const views = ["household", TIM, "person-joyce"];
  const homeOf = async (viewId, extra = "") => {
    const { derived } = await openEntries(api, { pathname: "/entries", search: `?view=${viewId}&month=${MAY}${extra}` }, accounts);
    return { derived, home: derived.expenseBreakdown.find((item) => item.label === "Home") ?? { valueMinor: 0, entryCount: 0 } };
  };
  const before = Object.fromEntries(await Promise.all(views.map(async (viewId) => [viewId, (await homeOf(viewId)).home])));
  assert.equal((await api("/api/transfers/purpose", { entryId: fromEntryId, categoryName: "Home" })).status, 200);

  for (const viewId of views) {
    const search = `?view=${viewId}&month=${MAY}`;
    const { derived, home } = await homeOf(viewId);
    const { page } = await monthLead(api, { viewId, scope: "direct_plus_shared" }, MAY);
    const monthHome = page.monthPage.categoryShareChart.find((slice) => slice.label === "Home")?.valueMinor ?? 0;
    assert.equal(home.valueMinor, monthHome, `${viewId}: Entries' Home is the Month's`);
    if (viewId === "household") {
      assert.deepEqual(home, before.household, "the household's Home is unchanged");
    } else if (viewId === TIM) {
      assert.equal(home.valueMinor, before[TIM].valueMinor + 45_000, "Tim's Home has his $450");
      assert.equal(home.entryCount, before[TIM].entryCount + 1);
    } else {
      assert.equal(home.valueMinor, Math.max(0, before["person-joyce"].valueMinor - 45_000), "Joyce's Home is lowered by it");
    }
    // A row's tap: the category filter lists the transfer in Tim's view.
    const { derived: filtered } = await homeOf(viewId, "&entry_category=Home");
    assert.equal(filtered.filteredEntries.some((entry) => entry.id === fromEntryId), viewId !== "household");
    // Every slice opens rows that add up to it.
    for (const item of derived.expenseBreakdown) {
      const menu = figureMenu({ fig: "category", period: null, search, pathname: "/entries", arg: item.label });
      const location = menu.items.find((entry) => entry.action === "entries").location;
      assert.deepEqual(new URLSearchParams(location.search).getAll("entry_category"), [item.label]);
      const { model } = await openEntries(api, location, accounts);
      assert.equal(model.spent.amountMinor, item.valueMinor, `${viewId} slice ${item.label}`);
    }
  }
});

test("the one figure Entries cannot show as it is: a budget line whose refunds are more than its spending reads zero", async (t) => {
  // The plan row's actual never goes below zero (derivePlanRowActuals);
  // its entries add up to the refund, shown as it is (below zero).
  const { api } = await openSeededDatabase(t, template);
  await createEntry(api, { date: "2026-05-06", description: "Refund only", categoryName: "Groceries", entryType: "income", amountMinor: 1_234 });
  const { accounts } = await get(api, "/api/reference-data");
  const { page } = await monthLead(api, VIEWS[1], MAY);
  const groceries = page.monthPage.planSections.flatMap((section) => section.rows).find((row) => row.categoryName === "Groceries" && row.actualEntryIds?.length);
  assert.ok(groceries, "Tim has a Groceries budget line in May");
  const { model } = await viewEntries(api, accounts, "spent", { search: viewSearch(VIEWS[1], MAY), ids: groceries.actualEntryIds });
  assert.equal(groceries.actualMinor, Math.max(0, shownTotal(model)));
});

test("Entries pills: View entries narrows the list to the rows behind the pill and the pill keeps its figure", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await seed(api);
  const { accounts } = await get(api, "/api/reference-data");
  for (const view of VIEWS) {
    const base = `?view=${view.viewId}&month=${MAY}&scope=${view.scope}&entries_scope=${view.scope}`;
    const { model: whole, derived: wholeRows } = await openEntries(api, { pathname: "/entries", search: base }, accounts);
    const pills = Object.fromEntries(whole.pills.map((pill) => [pill.key, pill]));
    for (const [figure, pill] of [["expenses", whole.spent], ["earned", pills.income], ["difference", pills.difference], ["transfers", pills.transfers], ["outflow", pills.outflow]]) {
      const menu = figureMenu({ fig: figure, period: null, search: base, pathname: "/entries" });
      const { model, derived } = await openEntries(api, menu.items[0].location, accounts);
      assert.equal(model.spent.amountMinor, pill.amountMinor, `${view.viewId}/${view.scope} ${figure}`);
      assert.ok(derived.filteredEntries.length <= wholeRows.filteredEntries.length);
    }
  }
});

// ---- Trips and events (DOMAIN.md "Trip or Event") --------------------------
//
// The trip view (entry_trip): its Spent, each person's pill, While away and
// Before you went, each category bar and each day open the trip view
// narrowed, whose Spent lead is the figure to the cent; pills and bars add
// up to Spent. Seoul trip, 3 to 9 April 2026: flights booked in March,
// a shared hotel added to Splits half each, Joyce's own dinner, Tim's taxi
// and a refund that counts against the trip.
const TRIP_VIEWS = [
  { viewId: "household", scope: "direct_plus_shared" },
  { viewId: TIM, scope: "direct_plus_shared" },
  { viewId: TIM, scope: "direct" },
  { viewId: TIM, scope: "shared" },
  { viewId: "person-joyce", scope: "direct_plus_shared" }
];

async function seedTrip(api) {
  const ids = [
    await createEntry(api, { date: "2026-03-14", description: "SQ flights to Seoul", categoryName: "Travel", amountMinor: 128_640 }),
    await createEntry(api, { date: "2026-04-03", description: "Lotte Hotel Seoul", categoryName: "Travel", amountMinor: 119_820 }),
    await createEntry(api, { date: "2026-04-04", description: "Gwangjang Market", categoryName: "Food & Drinks", accountName: "Citi Rewards", ownerName: "Joyce", amountMinor: 3_680 }),
    await createEntry(api, { date: "2026-04-05", description: "Kakao T taxi", categoryName: "Public Transport", amountMinor: 1_780 }),
    await createEntry(api, { date: "2026-04-06", description: "Refund Gwangjang", categoryName: "Food & Drinks", entryType: "income", amountMinor: 500 })
  ];
  const split = await api("/api/splits/expenses/from-entry", { entryId: ids[1], splitGroupId: null, splitBasisPoints: 5000 });
  assert.equal(split.status, 200, JSON.stringify(split.payload));
  // An April entry not on the trip stays out of every figure.
  await createEntry(api, { date: "2026-04-05", description: "Home groceries", categoryName: "Groceries", amountMinor: 4_321 });
  const saved = await api("/api/trip-events/save", { name: "Seoul trip", startDate: "2026-04-03", endDate: "2026-04-09", currency: "KRW" });
  assert.equal(saved.status, 200, JSON.stringify(saved.payload));
  const tripEvent = saved.payload.tripEvent;
  const set = await api("/api/trip-events/entries/set", { entryIds: ids, tripEventId: tripEvent.id });
  assert.equal(set.status, 200, JSON.stringify(set.payload));
  return tripEvent;
}

async function openTripView(api, location, accounts) {
  assert.equal(location.pathname, "/entries");
  const params = new URLSearchParams(location.search);
  const page = await get(api, `/api/entries-page?view=${params.get("view")}&month=${params.get("month")}&trip=${params.get("entry_trip")}`);
  const { selectedScope, entryFilters } = readEntriesFilterParams(params);
  const derived = getEntryDerivedData({ entries: page.monthPage.entries, entryFilters, selectedScope, viewId: page.viewId, pinnedEntryIds: [], investmentAccountIds: getInvestmentAccountIds(accounts) });
  const aggregateEntries = projectEntriesForView(derived.filteredEntries, page.viewId).aggregateEntries;
  const lead = buildTripEventLeadModel({
    tripEvent: page.tripView.tripEvent,
    aggregateEntries,
    pageEntries: page.monthPage.entries,
    entryFilters,
    viewId: page.viewId,
    people: [{ id: TIM, name: "Tim" }, { id: "person-joyce", name: "Joyce" }],
    investmentAccountIds: getInvestmentAccountIds(accounts)
  });
  return { page, derived, lead };
}

const tripOpen = (search, tripEvent, extra = {}) => figureMenu({ fig: "trip", arg: tripEvent.id, name: tripEvent.name, period: null, search, pathname: "/entries", ...extra });

test("trip view: Spent and every pill, category and day open the trip view narrowed, to the cent, and add up", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const tripEvent = await seedTrip(api);
  const { accounts } = await get(api, "/api/reference-data");
  const sums = [];
  for (const view of TRIP_VIEWS) {
    const search = `?view=${view.viewId}&month=${MAY}&scope=${view.scope}&entries_scope=${view.scope}&entry_trip=${tripEvent.id}`;
    const { lead, derived, page } = await openTripView(api, { pathname: "/entries", search }, accounts);
    const label = `${view.viewId}/${view.scope}`;
    assert.ok(page.monthPage.entries.every((entry) => entry.tripEventId === tripEvent.id), `${label}: only the trip's entries`);
    // Spent is the Entries Spent rule over the same rows.
    assert.equal(lead.spentMinor, derived.entryTotals.spendMinor, `${label} Spent`);
    // Its menu: no View entries (it is the list), the trip's own page, Ask about this.
    const listMenu = tripOpen(search, tripEvent, { trip: { list: true, name: tripEvent.name } });
    assert.deepEqual(listMenu.items.map((item) => item.action), ["trip", "ask"]);
    assert.equal(listMenu.items[0].label, "Open Seoul trip");
    assert.equal(listMenu.items[0].location.pathname, `/trips/${tripEvent.id}`);
    // Pills and bars add up.
    assert.equal(lead.beforeMinor + lead.whileAwayMinor, lead.spentMinor, `${label} before + away`);
    assert.equal(lead.byCategory.reduce((sum, row) => sum + row.amountMinor, 0), lead.spentMinor, `${label} categories`);
    assert.equal(lead.byDay.reduce((sum, row) => sum + row.amountMinor, 0), lead.spentMinor, `${label} days`);
    if (view.viewId === "household") {
      assert.equal(lead.personPills.reduce((sum, pill) => sum + pill.amountMinor, 0), lead.spentMinor, "Tim + Joyce = Spent");
    }
    // Every figure opens to itself.
    const figures = [
      ...lead.personPills.map((pill) => ({ name: pill.name, minor: pill.amountMinor, trip: { personId: pill.personId } })),
      ...lead.byCategory.map((row) => ({ name: row.categoryName, minor: row.amountMinor, trip: { categoryName: row.categoryName } })),
      ...lead.byDay.map((row) => ({ name: row.key, minor: row.amountMinor, ids: row.entryIds })),
      { name: "before", minor: lead.beforeMinor, ids: lead.byDay.find((row) => row.key === "before")?.entryIds ?? [] },
      { name: "away", minor: lead.whileAwayMinor, ids: lead.byDay.filter((row) => row.key !== "before").flatMap((row) => row.entryIds) }
    ].filter((figure) => figure.ids === undefined || figure.ids.length);
    for (const figure of figures) {
      const menu = tripOpen(search, tripEvent, { ids: figure.ids ?? [], trip: figure.trip ?? {} });
      const opened = await openTripView(api, menu.items[0].location, accounts);
      assert.equal(opened.lead.spentMinor, figure.minor, `${label} ${figure.name}`);
      assert.equal(opened.derived.entryTotals.spendMinor, figure.minor, `${label} ${figure.name} (Entries totals)`);
    }
    sums.push([label, lead.spentMinor]);
  }
  // The household: flights $1,286.40 + hotel $1,198.20 + dinner $36.80 +
  // taxi $17.80 - refund $5.00; Tim's share holds half the hotel.
  assert.deepEqual(sums, [
    ["household/direct_plus_shared", 253_420],
    [`${TIM}/direct_plus_shared`, 128_640 + 59_910 + 1_780 - 500],
    [`${TIM}/direct`, 128_640 + 1_780 - 500],
    [`${TIM}/shared`, 59_910],
    ["person-joyce/direct_plus_shared", 59_910 + 3_680]
  ]);
});

// The trip page (DOMAIN.md "Trip page", money-figures.ts `tripPageFigures`):
// the household's money whatever view the app is in (data-fig-view
// "household"). Spent, each day, each category and each person who paid
// open the trip view in the household view, whose Spent lead (and the
// Entries totals) are the figure to the cent; each list adds up to Spent.
test("trip page: Spent, every day, category and payer open the trip view at the figure, to the cent", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const tripEvent = await seedTrip(api);
  const { accounts } = await get(api, "/api/reference-data");
  const { tripPage: page } = await get(api, `/api/trip-page?trip=${tripEvent.id}`);
  assert.equal(page.spentMinor, 253_420);
  const figures = [
    { name: "Spent", minor: page.spentMinor },
    ...page.days.map((row) => ({ name: row.day, minor: row.amountMinor, ids: row.entryIds })),
    ...page.categories.map((row) => ({ name: row.categoryName, minor: row.amountMinor, trip: { categoryName: row.categoryName } })),
    ...page.payers.map((row) => ({ name: row.name, minor: row.amountMinor, ids: row.entryIds }))
  ];
  for (const list of [page.days, page.categories, page.payers]) {
    assert.equal(list.reduce((sum, row) => sum + row.amountMinor, 0), page.spentMinor);
  }
  // Tim paid the flights, the hotel and the taxi, less the refund; Joyce her dinner.
  assert.deepEqual(page.payers.map((row) => [row.name, row.amountMinor]), [["Tim", 128_640 + 119_820 + 1_780 - 500], ["Joyce", 3_680]]);
  for (const pageView of ["household", TIM]) {
    const search = `?view=${pageView}&month=${MAY}&scope=direct_plus_shared`;
    for (const figure of figures) {
      const menu = figureMenu({
        fig: "trip", arg: tripEvent.id, name: tripEvent.name, ids: figure.ids ?? [], period: null, search,
        pathname: `/trips/${tripEvent.id}`, view: "household", trip: { ...(figure.trip ?? {}), name: tripEvent.name }
      });
      // On its own page the menu never offers to open the page again.
      assert.ok(!menu.items.some((item) => item.action === "trip"), `${figure.name}: no Open trip on the trip page`);
      assert.equal(menu.items[0].action, "entries");
      const opened = await openTripView(api, menu.items[0].location, accounts);
      assert.equal(opened.page.viewId, "household", `${pageView} ${figure.name}: opens in the household view`);
      assert.equal(opened.lead.spentMinor, figure.minor, `${pageView} ${figure.name}`);
      assert.equal(opened.derived.entryTotals.spendMinor, figure.minor, `${pageView} ${figure.name} (Entries totals)`);
    }
  }
});

// How firm the trip page's total is (DOMAIN.md "Trip page", "how firm the
// total is"; money-figures.ts `tripPageFigures` byFirmness): confirmed by
// the bank, not on a statement yet, and estimated each open the trip view in
// the household view narrowed to exactly their entries, whose Spent lead is
// the part to the cent, and the three add up to Spent. The part the server
// sends without ids (the one with the most entries) is worked out by the
// page (trip-page-model.js `firmnessParts`), as the menu receives it.
test("trip page: each part of how firm the total is opens the trip view at the part, to the cent", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const tripEvent = await seedTrip(api);
  await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified' WHERE description IN ('SQ flights to Seoul', 'Lotte Hotel Seoul')").run();
  await db.prepare("UPDATE transactions SET original_amount_minor = 2300000, original_currency = 'KRW' WHERE description = 'Kakao T taxi'").run();
  const { accounts } = await get(api, "/api/reference-data");
  const { tripPage: page } = await get(api, `/api/trip-page?trip=${tripEvent.id}`);
  const parts = firmnessParts(page);
  assert.deepEqual(parts.map((part) => [part.part, part.amountMinor]), [["confirmed", 128_640 + 119_820], ["waiting", 3_680 - 500], ["estimate", 1_780]]);
  assert.equal(parts.reduce((sum, part) => sum + part.amountMinor, 0), page.spentMinor);
  for (const part of parts) {
    const menu = figureMenu({
      fig: "trip", arg: tripEvent.id, name: tripEvent.name, ids: part.entryIds, period: null, search: `?view=${TIM}&month=${MAY}&scope=direct`,
      pathname: `/trips/${tripEvent.id}`, view: "household", trip: { name: tripEvent.name }
    });
    assert.equal(menu.items[0].action, "entries");
    const opened = await openTripView(api, menu.items[0].location, accounts);
    assert.equal(opened.page.viewId, "household", `${part.part}: opens in the household view`);
    assert.equal(opened.lead.spentMinor, part.amountMinor, part.part);
    assert.equal(opened.derived.entryTotals.spendMinor, part.amountMinor, `${part.part} (Entries totals)`);
  }
});

test("trip view: an unknown trip lists nothing and names no trip; the other filters still narrow it", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const tripEvent = await seedTrip(api);
  const missing = await get(api, `/api/entries-page?view=household&month=${MAY}&trip=trip-nowhere`);
  assert.deepEqual(missing.monthPage.entries, []);
  assert.equal(missing.tripView.tripEvent, null);
  assert.equal(missing.monthPage.month, MAY, "the page keeps its month");
  const { accounts } = await get(api, "/api/reference-data");
  const { lead } = await openTripView(api, { pathname: "/entries", search: `?view=household&month=${MAY}&scope=direct_plus_shared&entry_trip=${tripEvent.id}&entry_category=Travel` }, accounts);
  assert.equal(lead.spentMinor, 128_640 + 119_820);
});

test("an unknown figure, a period that is not one, or a missing investment account kind is refused, not guessed", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await seed(api);
  const { accounts } = await get(api, "/api/reference-data");
  // An unknown figure is no filter: the whole month.
  const base = `?view=${TIM}&month=${MAY}&scope=direct_plus_shared&entries_scope=direct_plus_shared`;
  const { derived: whole } = await openEntries(api, { pathname: "/entries", search: base }, accounts);
  const { derived: unknown, model } = await openEntries(api, { pathname: "/entries", search: `${base}&entry_figure=everything` }, accounts);
  assert.equal(unknown.filteredEntries.length, whole.filteredEntries.length);
  assert.equal(model.figure, "");
  // A period: only when entry_to is the page's month, never backwards, at most 24 months.
  assert.equal(readEntriesRangeStart(new URLSearchParams("entry_from=2026-03&entry_to=2026-05"), MAY), MARCH);
  assert.equal(readEntriesRangeStart(new URLSearchParams("entry_from=2026-03&entry_to=2026-04"), MAY), "");
  assert.equal(readEntriesRangeStart(new URLSearchParams("entry_from=2026-06&entry_to=2026-05"), MAY), "");
  assert.equal(readEntriesRangeStart(new URLSearchParams("entry_from=2024-05&entry_to=2026-05"), MAY), "");
  assert.equal(readEntriesRangeStart(new URLSearchParams("entry_from=2024-06&entry_to=2026-05"), MAY), "2024-06");
  assert.deepEqual(entriesRangeMonths("2025-11", "2026-02"), ["2025-11", "2025-12", "2026-01", "2026-02"]);
  assert.deepEqual(entriesRangeMonths("2026-05", "2026-05"), []);
  assert.deepEqual(entriesRangeMonths("2024-05", "2026-05"), []);
  assert.deepEqual(entriesRangeMonths("May 2026", "2026-05"), []);
  // The server ignores a bad period too: one month, no rangeStartMonth.
  const bad = await get(api, `/api/entries-page?view=${TIM}&month=${MAY}&from=2027-01`);
  assert.equal(bad.monthPage.rangeStartMonth, undefined);
  assert.ok(bad.monthPage.entries.every((entry) => entry.date.startsWith(MAY)));
  // Without the accounts' kinds the moves into Endowus are not known, so the
  // figure is not the lead's: the kinds are what make it exact.
  const { lead } = await monthLead(api, VIEWS[1], MAY);
  const menu = figureMenu({ fig: "invested", period: { startMonth: MAY, endMonth: MAY }, search: viewSearch(VIEWS[1], MAY) });
  const { model: withoutKinds } = await openEntries(api, menu.items[0].location, []);
  assert.notEqual(withoutKinds.spent.amountMinor, lead.figures.invested);
});

// Subscriptions and bills (the `repeating` figure, money-figures.ts): every
// amount on the card (the last month, the last 12 months, a row's last
// charge and its 12 months, and both sides of "Went up") opens exactly the
// charges the server named, and Entries' Spent total is the amount, in every
// view and scope. The route reads the household's real today, so the charges
// are placed relative to it.
test("Subscriptions and bills: every figure opens exactly its charges and Entries' total is the figure", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { accounts } = await get(api, "/api/reference-data");
  const thisMonth = todayInAppTimeZone().slice(0, 7);
  const ago = (count) => addMonths(thisMonth, -count);
  for (let back = 6; back >= 1; back -= 1) {
    await createEntry(api, { date: `${ago(back)}-14`, description: "NETFLIX.COM 866-579-7172", accountName: "Citi Rewards", categoryName: "Entertainment", amountMinor: 1998, ownerName: "Joyce" });
    await createEntry(api, { date: `${ago(back)}-22`, description: "SINGTEL MOBILE 81234567", accountName: "UOB One", categoryName: "Bills", amountMinor: back === 1 ? 4290 : 3890, ownerName: "Tim" });
    const shared = await api("/api/entries/create", {
      date: `${ago(back)}-18`, description: "SP SERVICES UTILITIES", accountName: "Household Float", categoryName: "Bills",
      entryType: "expense", amountMinor: 11_000 + back * 1_111, ownershipType: "shared", ownerName: "Tim", splitBasisPoints: 6000
    });
    assert.equal(shared.status, 200, JSON.stringify(shared.payload));
  }
  let checked = 0;
  for (const view of VIEWS) {
    const answer = await get(api, `/api/repeating-charges?view=${view.viewId}&scope=${view.scope}`);
    const model = buildSubscriptionsModel(answer);
    assert.ok(model.rows.length > 0, `${view.viewId}:${view.scope} has rows`);
    const search = viewSearch(view, answer.focusMonth);
    const asPeriod = (text) => {
      const [startMonth, endMonth] = text.split(":");
      return { startMonth, endMonth };
    };
    const figures = [
      ["last month", model.totals.focus, model.focusPeriod],
      ["12 months", model.totals.year, model.yearPeriod],
      ...model.rows.flatMap((series) => [
        [`${series.name} last`, series.latest, monthPeriod(series.latest.date)],
        [`${series.name} year`, series.year, model.yearPeriod],
        ...(series.wentUp ? [
          [`${series.name} from`, { amountMinor: series.wentUp.fromMinor, ids: series.wentUp.fromIds }, monthPeriod(series.wentUp.fromDate)],
          [`${series.name} to`, { amountMinor: series.wentUp.toMinor, ids: series.wentUp.toIds }, monthPeriod(series.wentUp.date)]
        ] : [])
      ])
    ];
    for (const [label, amount, period] of figures) {
      const { model: entries, derived } = await viewEntries(api, accounts, "spent", { search, period: asPeriod(period), ids: amount.ids });
      assert.equal(shownTotal(entries), amount.amountMinor, `${view.viewId}:${view.scope} ${label}`);
      assert.equal(repeatingFigureMinor(amount.ids, derived.filteredEntries), amount.amountMinor, `${view.viewId}:${view.scope} ${label} (rule)`);
      checked += 1;
    }
  }
  assert.ok(checked >= 20, `checked ${checked} figures`);
});

// "$48 of this repeats" on a plan line (the plan repeats figure,
// plan-repeats-model.js): last month's recorded charges and this month's
// mix of recorded and still-to-come ones (at their latest recorded charge)
// open exactly their entries in every view and scope, and Entries' Spent
// total is the figure. A person view counts their share of a shared bill.
test("Of this repeats: a plan line's figure opens exactly its charges and Entries' total is the figure", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { accounts } = await get(api, "/api/reference-data");
  const today = todayInAppTimeZone();
  const thisMonth = today.slice(0, 7);
  const ago = (count) => addMonths(thisMonth, -count);
  // Charged on the 1st (already in this month) and on the day after today
  // (still to come this month when today is before the month's end).
  const comingDay = Math.min(Number(today.slice(8, 10)) + 1, 28);
  for (let back = 4; back >= 0; back -= 1) {
    await createEntry(api, { date: `${ago(back)}-01`, description: "SINGTEL MOBILE 81234567", accountName: "UOB One", categoryName: "Bills", amountMinor: 3890, ownerName: "Tim" });
    if (back > 0) {
      const shared = await api("/api/entries/create", {
        date: `${ago(back)}-${String(comingDay).padStart(2, "0")}`, description: "STARHUB FIBRE BROADBAND", accountName: "Household Float", categoryName: "Bills",
        entryType: "expense", amountMinor: 4990, ownershipType: "shared", ownerName: "Tim", splitBasisPoints: 6000
      });
      assert.equal(shared.status, 200, JSON.stringify(shared.payload));
    }
  }
  let checked = 0;
  for (const view of VIEWS) {
    for (const month of [ago(1), thisMonth]) {
      const answer = await get(api, `/api/repeating-charges/month?month=${month}&view=${view.viewId}&scope=${view.scope}`);
      // One plan line for Bills: all of the month's repeating Bills charges.
      const lines = repeatsByPlanLine([{ id: "line-bills", categoryName: "Bills", actualEntryIds: [] }], answer.planCharges, month);
      const figure = lines.get("line-bills");
      if (view.viewId !== "household" && view.scope === "shared" && !figure) continue;
      assert.ok(figure, `${view.viewId}:${view.scope} ${month} has a figure`);
      const [startMonth, endMonth] = figure.period.split(":");
      assert.equal(endMonth, month);
      const { model: entries, derived } = await viewEntries(api, accounts, "spent", { search: viewSearch(view, month), period: { startMonth, endMonth }, ids: figure.ids });
      assert.equal(shownTotal(entries), figure.amountMinor, `${view.viewId}:${view.scope} ${month}`);
      assert.equal(planRepeatsFigureMinor(figure.ids, derived.filteredEntries), figure.amountMinor, `${view.viewId}:${view.scope} ${month} (rule)`);
      checked += 1;
    }
  }
  assert.ok(checked >= 6, `checked ${checked} figures`);
});

// Bank fees this year (the `bank_fees` figure): the Money insights line's
// total opens exactly the year's fee rows (a refunded fee and its refund
// net to zero) and Entries' Spent total is the figure, in every view.
test("Bank fees this year: the year's fee rows add up to the line's total in every view", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { accounts } = await get(api, "/api/reference-data");
  const year = "2026";
  await createEntry(api, { date: `${year}-03-02`, description: "ANNUAL MEMBERSHIP FEE", accountName: "Citi Rewards", categoryName: "Fees", amountMinor: 19_620, ownerName: "Joyce" });
  await createEntry(api, { date: `${year}-03-09`, description: "ANNUALMEMBERFEEREV", accountName: "Citi Rewards", categoryName: "Fees", entryType: "income", amountMinor: 19_620, ownerName: "Joyce" });
  await createEntry(api, { date: `${year}-04-18`, description: "LATE PAYMENT CHARGE", accountName: "UOB One", categoryName: "Fees", amountMinor: 10_000, ownerName: "Tim" });
  await createEntry(api, { date: `${year}-05-02`, description: "INTEREST CHARGES", accountName: "UOB One", categoryName: "Fees", amountMinor: 1_840, ownerName: "Tim" });
  for (const [day, amountMinor] of [["03", 150], ["04", 120], ["05", 180]]) {
    await createEntry(api, { date: `${year}-05-${day}`, description: "CCY CONVERSION FEE", accountName: "Citi Rewards", categoryName: "Fees", amountMinor, ownerName: "Joyce" });
  }
  // A shop whose name has "fees" in it is not a fee.
  await createEntry(api, { date: `${year}-05-06`, description: "AMAZE*FEES SINGAPORE", accountName: "UOB One", categoryName: "Shopping", amountMinor: 4_500 });
  const expected = {
    household: 10_000 + 1_840 + 450,
    [`${TIM}:direct_plus_shared`]: 11_840,
    [`${TIM}:direct`]: 11_840,
    [`${TIM}:shared`]: null
  };
  for (const view of VIEWS) {
    const { summaryPage } = await summaryLead(api, view, START, MAY);
    const fees = summaryPage.bankFeesYear;
    const want = expected[view.viewId === "household" ? "household" : `${view.viewId}:${view.scope}`];
    if (want === null) {
      assert.equal(fees, undefined, `${view.viewId}:${view.scope} has no fees`);
      continue;
    }
    assert.equal(fees.netMinor, want, `${view.viewId}:${view.scope} total`);
    const { model, derived } = await viewEntries(api, accounts, "spent", { search: viewSearch(view, MAY), period: { startMonth: `${year}-01`, endMonth: MAY }, ids: fees.ids });
    assert.equal(shownTotal(model), fees.netMinor, `${view.viewId}:${view.scope} Entries total`);
    assert.equal(bankFeesFigureMinor(fees.ids, derived.filteredEntries), fees.netMinor, `${view.viewId}:${view.scope} rule`);
  }
});

// "What changed?" rows and "more than usual so far" (ask-changed.ts,
// usual-so-far.ts): each row's amount and the line's "so far" figure open
// exactly their entries, and Entries' Spent total is the figure.
test("What changed and More than usual so far: every figure opens entries that add up to it", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { accounts } = await get(api, "/api/reference-data");
  const today = todayInAppTimeZone();
  const thisMonth = today.slice(0, 7);
  const day = Math.min(Number(today.slice(8, 10)), 28);
  const on = (month, d) => `${month}-${String(d).padStart(2, "0")}`;
  for (let back = 1; back <= 3; back += 1) {
    await createEntry(api, { date: on(addMonths(thisMonth, -back), 1), description: "KOUFU FOOD COURT", categoryName: "Food & Drinks", amountMinor: 2_000 });
  }
  await createEntry(api, { date: on(thisMonth, 1), description: "KOUFU FOOD COURT", categoryName: "Food & Drinks", amountMinor: 9_000 });
  await createEntry(api, { date: on(thisMonth, 1), description: "BURNT ENDS", categoryName: "Food & Drinks", amountMinor: 80_000 });
  await createEntry(api, { date: on(addMonths(thisMonth, -1), day), description: "COURTS", categoryName: "Home", amountMinor: 30_000 });
  const ask = async (text) => (await api("/api/ai-assist/answer", { text, viewId: "household", month: thisMonth, scope: "direct_plus_shared" })).payload;
  const search = viewSearch(VIEWS[0], thisMonth);
  const changed = await ask("what changed this month?");
  assert.equal(changed.intent, "changed");
  const lines = changed.answer.lines;
  assert.ok(lines.some((line) => line.label === "Food & Drinks"), JSON.stringify(lines));
  for (const line of lines.filter((item) => item.figure?.ids?.length)) {
    const [startMonth, endMonth] = line.figure.period.split(":");
    const { model, derived } = await viewEntries(api, accounts, "spent", { search, period: { startMonth, endMonth }, ids: line.figure.ids });
    assert.equal(shownTotal(model), line.amountMinor, line.label);
    assert.equal(changedFigureMinor(line.figure.ids, derived.filteredEntries), line.amountMinor, `${line.label} (rule)`);
  }
  // Summary's "What changed this month" card: the so-far figure of each row,
  // last month's figure at the same point and each shop's open exactly their
  // entries, and Entries' Spent total is the figure to the cent.
  const card = (await get(api, "/api/summary-changed?view=household&scope=direct_plus_shared")).changed;
  const foodRow = card.rows.find((row) => row.category === "Food & Drinks");
  assert.equal(foodRow.direction, "up");
  assert.equal(foodRow.amountMinor, 89_000);
  assert.equal(foodRow.baseMinor, 2_000);
  assert.equal(foodRow.moreThanUsual, true);
  const homeRow = card.rows.find((row) => row.category === "Home");
  assert.equal(homeRow.direction, "down");
  for (const row of card.rows) {
    const figures = [
      [row.ids, row.amountMinor, thisMonth, row.category],
      [row.baseIds, row.baseMinor, card.baseMonth, `${row.category} last month`],
      ...row.shops.filter((shop) => shop.ids.length).map((shop) => [shop.ids, shop.amountMinor, thisMonth, `${row.category} / ${shop.name}`])
    ];
    // A figure with no entries (a shop that stopped) has nothing to open.
    for (const [ids, amountMinor, month, name] of figures.filter((figure) => figure[0].length)) {
      const { model, derived } = await viewEntries(api, accounts, "spent", { search, period: { startMonth: month, endMonth: month }, ids });
      assert.equal(shownTotal(model), amountMinor, name);
      assert.equal(changedFigureMinor(ids, derived.filteredEntries), amountMinor, `${name} (rule)`);
    }
  }
});

// Investments over time (the `invested` figure narrowed to the moves the
// card counted, money-figures.ts investmentPutInFigureMinor): "You put in"
// and each account's put in open exactly their moves in the household view,
// whatever view the page is in, and Entries' lead is the amount to the cent
// (Took out of investments when more came out than went in).
test("Investments over time: every put in opens exactly its moves and Entries' total is the figure", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  for (const name of ["Endowus", "IBKR"]) {
    const created = await api("/api/accounts/create", { name, institution: name, kind: "investment", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: TIM });
    assert.equal(created.status, 200, JSON.stringify(created.payload));
  }
  const { accounts } = await get(api, "/api/reference-data");
  const linkedTransfer = async ({ date, amountMinor, from, to }) => {
    const fromEntryId = await createEntry(api, { date, description: `${from} to ${to}`, accountName: from, categoryName: "Transfer", entryType: "transfer", transferDirection: "out", amountMinor });
    const toEntryId = await createEntry(api, { date, description: `${from} to ${to}`, accountName: to, categoryName: "Transfer", entryType: "transfer", transferDirection: "in", amountMinor });
    assert.equal((await api("/api/transfers/link", { fromEntryId, toEntryId })).status, 200);
  };
  await linkedTransfer({ date: "2026-02-10", amountMinor: 200_000, from: "UOB One", to: "Endowus" });
  await linkedTransfer({ date: "2026-08-03", amountMinor: 45_000, from: "Endowus", to: "UOB One" });
  await linkedTransfer({ date: "2026-09-12", amountMinor: 30_000, from: "Endowus", to: "IBKR" });
  await linkedTransfer({ date: "2026-10-01", amountMinor: 70_000, from: "IBKR", to: "UOB One" });
  for (const [name, worth] of [["Endowus", 180_000], ["IBKR", 900_000]]) {
    await db.prepare("INSERT INTO imports (id, household_id, source_type, source_label, status) VALUES (?, 'household-1', 'pdf', ?, 'completed')").bind(`import-${name}`, `${name}.pdf`).run();
    await db.prepare(`INSERT INTO investment_statement_values (id, household_id, account_id, value_month, as_of_date, total_assets_minor, market_value_minor, import_id)
      VALUES (?, 'household-1', (SELECT id FROM accounts WHERE account_name = ?), '2026-09', '2026-09-30', ?, ?, ?)`).bind(`value-${name}`, name, worth, worth, `import-${name}`).run();
  }
  const card = await buildInvestmentsOverTimeDto(db, "household", "2026-11-10");
  assert.deepEqual(card.accounts.map((row) => [row.name, row.putIn.amountMinor]), [["Endowus", 155_000], ["IBKR", -70_000]]);
  const figures = [["You put in", card.putIn], ...card.accounts.map((row) => [row.name, row.putIn])];
  // The page is in Tim's Shared scope, where none of these moves shows: the
  // figure still opens the household view.
  const search = viewSearch(VIEWS[3], "2026-11");
  const period = { startMonth: "2026-01", endMonth: "2026-11" };
  for (const [label, putIn] of figures) {
    const menu = figureMenu({ fig: investmentPutInFigure(putIn.amountMinor), period, search, ids: putIn.ids, view: "household" });
    const { model, derived, params } = await openEntries(api, menu.items[0].location, accounts);
    assert.equal(params.get("view"), "household", label);
    assert.equal(shownTotal(model), Math.abs(putIn.amountMinor), `${label} Entries total`);
    assert.equal(investmentPutInFigureMinor(putIn.ids, derived.filteredEntries, derived.filteredEntries, getInvestmentAccountIds(accounts)), putIn.amountMinor, `${label} rule`);
  }
  // Without the view, the page's Shared scope lists none of them.
  const pageView = figureMenu({ fig: "invested", period, search, ids: card.putIn.ids });
  const { derived: shared } = await openEntries(api, pageView.items[0].location, accounts);
  assert.equal(shared.filteredEntries.length, 0);
});

// Tax reliefs this year (money-figures.ts taxReliefFigureMinor): each amount
// used opens `outflow` narrowed to exactly the entries it counted, in the
// household view, and Entries' total (spent plus transfers out) is the
// amount to the cent, whatever view the page is in.
test("Tax reliefs: every amount used opens exactly its entries and Entries' total is the figure", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  await createEntry(api, { date: "2026-03-15", description: "SRS CONTRIBUTION", categoryName: "SRS top-up", amountMinor: 1_000_000 });
  await createEntry(api, { date: "2026-04-02", description: "CPF BOARD TOPUP", categoryName: "CPF top-up", amountMinor: 800_000 });
  await createEntry(api, { date: "2026-08-02", description: "SRS CONTRIBUTION", categoryName: "SRS top-up", amountMinor: 120_000 });
  await createEntry(api, { date: "2026-06-20", description: "GIVING.SG", categoryName: "Charity gift", amountMinor: 50_000 });
  const out = await createEntry(api, { date: "2026-05-05", description: "TO JOYCE CPF", categoryName: "Transfer", entryType: "transfer", transferDirection: "out", amountMinor: 300_000 });
  assert.equal((await api("/api/accounts/create", { name: "Joyce OCBC", institution: "OCBC", kind: "bank", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-joyce" })).status, 200);
  const into = await createEntry(api, { date: "2026-05-05", description: "FROM TIM", accountName: "Joyce OCBC", ownerName: "Joyce", categoryName: "Transfer", entryType: "transfer", transferDirection: "in", amountMinor: 300_000 });
  assert.equal((await api("/api/transfers/link", { fromEntryId: out, toEntryId: into })).status, 200);
  assert.equal((await api("/api/transfers/purpose", { entryId: out, categoryName: "CPF top-up" })).status, 200);
  const { accounts } = await get(api, "/api/reference-data");
  const card = await buildTaxReliefsDto(db, "household", "2026-11-10");
  const figures = card.people.flatMap((person) => [...person.reliefs, person.charity].filter((figure) => figure.ids.length).map((figure) => [`${person.name}:${figure.amountMinor}`, figure]));
  assert.ok(figures.length >= 3, "SRS, CPF and the gift are all counted");
  const search = viewSearch(VIEWS[3], "2026-11");
  const period = { startMonth: "2026-01", endMonth: "2026-11" };
  for (const [label, figure] of figures) {
    const menu = figureMenu({ fig: "outflow", period, search, ids: figure.ids, view: "household" });
    const { model, derived, params } = await openEntries(api, menu.items[0].location, accounts);
    assert.equal(params.get("view"), "household", label);
    assert.equal(shownTotal(model), figure.amountMinor, `${label} Entries total`);
    assert.equal(taxReliefFigureMinor(figure.ids, derived.filteredEntries), figure.amountMinor, `${label} rule`);
  }
  // Without the view, the page's Shared scope would list none of them.
  const pageView = figureMenu({ fig: "outflow", period, search, ids: figures[0][1].ids });
  const { derived: shared } = await openEntries(api, pageView.items[0].location, accounts);
  assert.equal(shared.filteredEntries.length, 0);
});

// Usually shared on Splits (the `spent` figure narrowed to a group's entry
// ids): each group's amount is the entries it names, so Entries' Spent total
// after "View entries" is that amount to the cent, in every view that lists
// the entries (a Joyce-only view would not list Tim's, as with Subscriptions).
test("Usually shared: a group's amount equals the Entries total behind its figure", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { accounts } = await get(api, "/api/reference-data");
  await api("/api/ask/habits/setting", { enabled: false });
  const today = new Date(`${todayInAppTimeZone()}T00:00:00Z`);
  const ago = (days) => new Date(today.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  for (const [index, days] of [150, 130, 110].entries()) {
    const entryId = await createEntry(api, { date: ago(days), description: "Cold Storage Figure", amountMinor: 2_000 + index });
    const added = await api("/api/splits/expenses/from-entry", { entryId, splitGroupId: "split-group-baby-river" });
    assert.equal(added.status, 200, JSON.stringify(added.payload));
  }
  // Two unsplit entries in different months, so the period spans months.
  await createEntry(api, { date: ago(40), description: "Cold Storage Figure", amountMinor: 1_234 });
  await createEntry(api, { date: ago(3), description: "Cold Storage Figure", amountMinor: 5_678 });
  const { groups } = await get(api, "/api/splits/usually-shared");
  const group = groups.find((candidate) => candidate.shopName === "Cold Storage Figure");
  assert.equal(group.totalMinor, 1_234 + 5_678);
  const dates = group.entries.map((entry) => entry.date).sort();
  const period = { startMonth: dates[0].slice(0, 7), endMonth: dates.at(-1).slice(0, 7) };
  let checked = 0;
  for (const view of VIEWS.filter((candidate) => candidate.scope !== "shared")) {
    const { model, derived } = await viewEntries(api, accounts, "spent", {
      search: viewSearch(view, period.endMonth), period, ids: group.entries.map((entry) => entry.id)
    });
    assert.equal(shownTotal(model), group.totalMinor, `${view.viewId}:${view.scope}`);
    assert.equal(usuallySharedFigureMinor(group.entries.map((entry) => entry.id), derived.filteredEntries), group.totalMinor, `${view.viewId}:${view.scope} (rule)`);
    checked += 1;
  }
  assert.equal(checked, 3);
});

// Miles and cashback (money-figures.ts cardRewardSpendFigureMinor): every
// spending figure on the card (a card's spending this cycle, a bonus's
// eligible spending) opens exactly the card entries the server named, in the
// household view (a bank pays on the whole charge), and Entries' Spent total
// is the figure to the cent. Joyce's split dinner is counted whole.
test("Miles and cashback: every spending figure opens exactly its entries and Entries' total is the figure", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { accounts } = await get(api, "/api/reference-data");
  const thisMonth = todayInAppTimeZone().slice(0, 7);
  const day = `${thisMonth}-01`;
  await createEntry(api, { date: day, description: "AMAZE*SHOPEE SINGAPORE", accountName: "Citi Rewards", categoryName: "Shopping", amountMinor: 31_250, ownerName: "Joyce" });
  await createEntry(api, { date: day, description: "SONG FA BAK KUT TEH", accountName: "UOB Lady's", categoryName: "Food & Drinks", amountMinor: 8_800, ownerName: "Joyce" });
  const shared = await api("/api/entries/create", {
    date: day, description: "DIN TAI FUNG", accountName: "UOB Lady's", categoryName: "Food & Drinks",
    entryType: "expense", amountMinor: 12_000, ownershipType: "shared", ownerName: "Joyce", splitBasisPoints: 6000
  });
  assert.equal(shared.status, 200, JSON.stringify(shared.payload));
  let checked = 0;
  for (const viewId of ["household", "person-joyce"]) {
    const answer = await get(api, `/api/card-rewards?view=${viewId}`);
    const asPeriod = (text) => {
      const [startMonth, endMonth] = text.split(":");
      return { startMonth, endMonth };
    };
    for (const person of answer.people) {
      for (const card of person.cards) {
        const figures = [["card", card.spendMinor, card.ids, card.period], ...card.bonuses.map((bonus) => [`bonus ${bonus.bonusId}`, bonus.eligibleMinor, bonus.eligibleIds, bonus.period])];
        for (const [label, amountMinor, ids, period] of figures) {
          if (!ids.length) continue;
          const menu = figureMenu({ fig: "spent", period: asPeriod(period), search: "", ids, view: "household" });
          const link = menu.items.find((item) => item.action === "entries");
          assert.ok(link, `${card.name} ${label} offers View entries`);
          assert.match(link.location.search, /view=household/);
          const { model, derived } = await openEntries(api, link.location, accounts);
          assert.equal(shownTotal(model), amountMinor, `${viewId} ${card.name} ${label}`);
          assert.equal(cardRewardSpendFigureMinor(ids, derived.filteredEntries), amountMinor, `${viewId} ${card.name} ${label} (rule)`);
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked >= 6, `checked ${checked} figures`);
});

// The month wrap-up (money-figures.ts monthWrapUpFigureMinor): what is left
// in Other, the estimates waiting for their statement and each What changed
// row open exactly the entries the server named, in every view and scope,
// and Entries' Spent total is the figure to the cent.
test("Month wrap-up: Other, estimates and What changed open exactly their entries and Entries' total is the figure", async (t) => {
  const { api, db } = await openSeededDatabase(t, template);
  const { accounts } = await get(api, "/api/reference-data");
  const month = addMonths(todayInAppTimeZone().slice(0, 7), -1);
  await createEntry(api, { date: `${addMonths(month, -1)}-03`, description: "Wrap groceries before", categoryName: "Groceries", amountMinor: 10_000 });
  await createEntry(api, { date: `${month}-03`, description: "Wrap groceries", categoryName: "Groceries", amountMinor: 60_000 });
  await createEntry(api, { date: `${month}-04`, description: "Wrap mystery", categoryName: "Other", amountMinor: 4_321 });
  await createEntry(api, { date: `${month}-05`, description: "Wrap shared mystery", categoryName: "Other", amountMinor: 2_000, ownershipType: "shared" });
  const estimate = await createEntry(api, { date: `${month}-06`, description: "E-MART Yongsan", categoryName: "Groceries", amountMinor: 3_210 });
  await db.prepare("UPDATE transactions SET original_currency = 'KRW', original_amount_minor = 3200000 WHERE id = ?").bind(estimate).run();
  let checked = 0;
  for (const view of VIEWS) {
    const { wrapUp } = await get(api, `/api/month-wrap-up?view=${view.viewId}&scope=${view.scope}&month=${month}`);
    const figures = [
      [wrapUp.other.ids, wrapUp.other.amountMinor, "Other"],
      [wrapUp.estimates.ids, wrapUp.estimates.amountMinor, "estimates"],
      ...(wrapUp.changed?.rows ?? []).filter((row) => row.ids.length).map((row) => [row.ids, row.amountMinor, row.category])
    ];
    for (const [ids, amountMinor, name] of figures.filter((figure) => figure[0].length)) {
      const { model, derived } = await viewEntries(api, accounts, "spent", { search: viewSearch(view, month), period: { startMonth: month, endMonth: month }, ids });
      assert.equal(shownTotal(model), amountMinor, `${view.viewId}:${view.scope} ${name}`);
      assert.equal(monthWrapUpFigureMinor(ids, derived.filteredEntries), amountMinor, `${view.viewId}:${view.scope} ${name} (rule)`);
      checked += 1;
    }
  }
  assert.ok(checked >= 8, `checked ${checked} figures`);
});

// A run of days (money-figures.ts dayRangeSpentMinor; Ask audit B25): an
// Ask answer such as "what did I spend last week" over a week that crosses
// a month, its "Open in Entries" link, and the Entries Spent lead there are
// the same figure to the cent, in the household and a person's view, with a
// payback inside the week and spending just outside it on both sides.
test("A run of days: the Ask answer's total equals the Entries total for the days it opens", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { accounts } = await get(api, "/api/reference-data");
  // Monday 27 April to Sunday 3 May 2026.
  const week = { dayFrom: "2026-04-27", dayTo: "2026-05-03" };
  await createEntry(api, { date: "2026-04-26", description: "Day before figure", categoryName: "Groceries", amountMinor: 9_999 });
  await createEntry(api, { date: "2026-04-27", description: "Week start figure", categoryName: "Groceries", amountMinor: 1_111 });
  await createEntry(api, { date: "2026-04-30", description: "Month end figure", categoryName: "Food & Drinks", amountMinor: 2_345 });
  await createEntry(api, { date: "2026-05-02", description: "Payback figure", categoryName: "Food & Drinks", entryType: "income", amountMinor: 500 });
  await createEntry(api, { date: "2026-05-03", description: "Week end figure", categoryName: "Groceries", amountMinor: 3_210 });
  await createEntry(api, { date: "2026-05-04", description: "Day after figure", categoryName: "Groceries", amountMinor: 8_888 });
  let checked = 0;
  for (const view of [{ viewId: "household", scope: "direct_plus_shared" }, { viewId: TIM, scope: "direct_plus_shared" }]) {
    const filter = { month: MAY, viewId: view.viewId, scope: view.scope, search: "", categories: [], wallets: [], type: "", minAmountMinor: null, maxAmountMinor: null, ...week };
    // Ask: the answer card reads the page of the months the days cover.
    const page = await get(api, `/api/entries-page?view=${view.viewId}&month=${MAY}&from=${APRIL}`);
    const answer = summarizeFilterAnswer(page, filter, { accounts });
    // Entries: the answer's link, read the way the Entries page reads it.
    const params = buildEntriesFilterSearch(filter);
    const { model, derived } = await openEntries(api, { pathname: "/entries", search: `?${params}` }, accounts);
    assert.equal(model.month, "27 Apr to 3 May", `${view.viewId} header`);
    assert.equal(model.spent.amountMinor, answer.lead.amountMinor, `${view.viewId}: Entries = Ask`);
    assert.deepEqual(derived.filteredEntries.map((entry) => entry.id).sort(), [...answer.entryIds].sort(), `${view.viewId}: same rows`);
    assert.ok(derived.filteredEntries.every((entry) => entry.date >= week.dayFrom && entry.date <= week.dayTo));
    // The rule, over every row of the view the page holds, at whole amounts.
    const rows = projectEntriesForView(page.monthPage.entries, view.viewId).aggregateEntries;
    assert.equal(dayRangeSpentMinor(rows, { from: week.dayFrom, to: week.dayTo }), answer.lead.amountMinor, `${view.viewId} (rule)`);
    assert.ok(answer.lead.amountMinor >= 1_111 + 2_345 + 3_210 - 500, `${view.viewId}: the seeded week counts`);
    checked += 1;
  }
  assert.equal(checked, 2);
});

test("Summary's categories over plan: each amount opens its month's plan and Ask, never View entries", () => {
  // An over-plan amount is actual less planned: no list of entries adds up
  // to it, so the menu offers no View entries (money-figures.ts, "plan").
  const period = { startMonth: "2026-05", endMonth: "2026-05" };
  const search = "?view=person-tim&month=2026-05&scope=direct";
  const menu = figureMenu({ fig: "plan", plan: "", name: "Shopping", period, search });
  assert.deepEqual(menu.items.map((item) => item.action), ["plan", "ask"]);
  assert.deepEqual(menu.items[0].location, { pathname: "/month", search: "?view=person-tim&month=2026-05&scope=direct", hash: "#month-plan" });
  assert.deepEqual(menu.title, { name: "Shopping", period: "May 2026" });
  assert.equal(menu.items.some((item) => item.action === "entries"), false);
});
