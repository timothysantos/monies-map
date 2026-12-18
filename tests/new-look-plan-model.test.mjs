// The new look's Month page and plan setup, as view-models (design.md "New
// look", "Month"; new-look-plan-model.js) and their save handling
// (new-look-plan-data.js), from GET /api/month-plan/spend answers shaped as
// the server sends them (src/domain/pages/month-spend-plan.ts).
import assert from "node:assert/strict";
import test from "node:test";

import { QueryClient } from "@tanstack/react-query";

import { createSpendPlanSource, loadSpendPlan, saveFunding, savePlanChanges, spendPlanQueryKey } from "../src/client/new-look-plan-data.js";
import {
  asideTotals,
  buildFundingChoices,
  buildMonthEnd,
  buildMonthView,
  buildPlanChanges,
  buildPlanLines,
  chosenFundingMinor,
  fillWithUsual,
  fundingRequest,
  fundingStepAction,
  fundingUnchanged,
  moneyWords,
  openingScreen,
  planReadState,
  parseTypedAmount,
  readSpendPlan,
  rereadReason,
  saveOutcome,
  withSavedLines,
  wordSize
} from "../src/client/new-look-plan-model.js";

// 18 December: 17 days gone, 14 left (today counts).
function december(overrides = {}) {
  return readSpendPlan({
    viewId: "household",
    scope: "direct_plus_shared",
    today: "2026-12-18",
    month: "2026-12",
    clock: { month: "2026-12", stage: "current", daysInMonth: 31, daysGone: 17, daysLeft: 14, daysGoneShare: 0.5484 },
    funding: { source: "salaries", amountMinor: 860_000 },
    setAside: {
      billsMinor: 280_000, savingMinor: 100_000, investingMinor: 40_000, totalMinor: 420_000,
      rows: [
        { id: "rent", label: "Rent", categoryName: "Housing", job: "bill", plannedMinor: 240_000, dueDate: "2026-12-01", coveredMinor: 240_000, status: "paid", overMinor: 0 },
        { id: "phone", label: "Phone", categoryName: "Bills", job: "bill", plannedMinor: 40_000, dueDate: "2026-12-12", coveredMinor: 40_000, status: "paid", overMinor: 0 },
        { id: "save", label: "Savings", categoryName: "Savings", job: "save", plannedMinor: 100_000, coveredMinor: 0 },
        { id: "ifast", label: "iFast", categoryName: "Investments", job: "invest", plannedMinor: 40_000, coveredMinor: 0 }
      ]
    },
    leftToSpendMinor: 440_000,
    leftToSplitMinor: 0,
    categories: [
      { name: "Groceries", rowIds: ["groceries"], plannedMinor: 60_000, spentMinor: 70_200, leftMinor: 0, overMinor: 10_200, usualMinor: 64_000 },
      { name: "Food & Drinks", rowIds: ["food-tim", "food-joyce"], plannedMinor: 40_000, spentMinor: 30_000, leftMinor: 10_000, overMinor: 0, usualMinor: 43_000 },
      { name: "Transport", rowIds: ["transport"], plannedMinor: 20_000, spentMinor: 11_800, leftMinor: 8_200, overMinor: 0, usualMinor: 19_000 }
    ],
    otherCategories: [
      { name: "Fun", spentMinor: 9_600, usualMinor: 30_000 },
      { name: "Gifts", spentMinor: 0, usualMinor: 5_000 }
    ],
    billsOverMinor: 0,
    rails: {
      planMinor: 440_000, spentMinor: 316_000, leftMinor: 124_000, shareLeft: 0.2818, daysInMonth: 31, daysLeft: 14,
      perDayMinor: 8_857, moneyVsMonth: { daysGoneShare: 0.5484, spentShare: 0.7182, differencePoints: 17 }
    },
    monthEnd: null,
    fundingOptions: {
      fundedBy: "2026-11",
      salaries: {
        fundedBy: "2026-11", amountMinor: 860_000, people: [
          { personId: "person-tim", name: "Tim", status: "arrived", amountMinor: 520_000, date: "2026-11-25", matchedLastThree: true, extraMinor: 0, payers: ["Harbourline"] },
          { personId: "person-joyce", name: "Joyce", status: "arrived", amountMinor: 340_000, date: "2026-11-28", matchedLastThree: false, extraMinor: 50_000, payers: ["Lumen"] }
        ]
      },
      usual: { amountMinor: 842_000, months: ["2026-09", "2026-10", "2026-11"] },
      lastMonth: null
    },
    usualMonths: ["2026-09", "2026-10", "2026-11"],
    pace: { month: "2026-12", range: { addLowMinor: 100_000, addHighMinor: 150_000, daysLeft: 14, oneOffs: [] } },
    cashTiming: null,
    ...overrides
  });
}

test("a month with no funding chosen opens on the setup, salaries first, last month not yet", () => {
  const noFunding = december({ funding: null, rails: null, leftToSpendMinor: null, leftToSplitMinor: null });
  assert.equal(openingScreen(noFunding), "setup");
  // The plan as it was (income rows) is not a funding chosen in step 1.
  // A plan that already exists from its income rows opens on the month
  // (owner call, 2026-12-18); step 1 is reached from "change the plan".
  assert.equal(openingScreen(december({ funding: { source: "plan_income", amountMinor: 800_000 } })), "month");
  const choices = buildFundingChoices(noFunding);
  assert.equal(choices.selected, "salaries");
  assert.deepEqual(choices.choices.map((choice) => [choice.basis, choice.amountMinor, choice.available]), [
    ["salaries", 860_000, true],
    ["usual", 842_000, true],
    ["last_month", null, false],
    ["typed", null, true]
  ]);
  assert.deepEqual(choices.people.map((person) => [person.name, person.status, person.amountMinor, person.date, person.matchedLastThree, person.extraMinor]), [
    ["Tim", "arrived", 520_000, "2026-11-25", true, 0],
    ["Joyce", "arrived", 340_000, "2026-11-28", false, 50_000]
  ]);
  assert.equal(choices.typedMinor, null);
  // An option that is not on offer has no amount to save.
  assert.equal(chosenFundingMinor(choices, "last_month", ""), null);
  assert.equal(chosenFundingMinor(choices, "salaries", ""), 860_000);
  // With no salary found the first option on offer is chosen, else typing.
  const noSalaries = buildFundingChoices(december({ funding: null, fundingOptions: { fundedBy: "2026-11", salaries: null, usual: null, lastMonth: null } }));
  assert.equal(noSalaries.selected, "typed");
});

test("a saved funding opens on the month, chosen again in step 1, and an unchanged save is skipped", () => {
  const plan = december({ funding: { source: "usual", amountMinor: 842_000 } });
  assert.equal(openingScreen(plan), "month");
  assert.equal(buildFundingChoices(plan).selected, "usual");
  assert.equal(fundingUnchanged(plan, "usual", 842_000), true);
  assert.equal(fundingUnchanged(plan, "usual", 842_001), false);
  assert.equal(fundingUnchanged(plan, "salaries", 842_000), false);
  assert.deepEqual(fundingRequest(plan, "typed", 750_000), { month: "2026-12", viewId: "household", basis: "typed", amountMinor: 750_000, scope: "direct_plus_shared" });
  // A typed funding fills the field again.
  assert.equal(buildFundingChoices(december({ funding: { source: "typed", amountMinor: 750_000 } })).typedMinor, 750_000);
});

test("the month in progress: left to spend, about a day for the days left, the rails' sentence and the name bars", () => {
  const view = buildMonthView(december(), { moneyShown: true });
  assert.equal(view.hasPlan, true);
  assert.equal(view.over, false);
  assert.equal(view.bigMinor, 124_000);
  assert.equal(view.tone, "left");
  assert.equal(view.level, 0.2818);
  // $88.57 a day: whole dollars, rounded down.
  assert.equal(view.perDayMinor, 8_800);
  assert.equal(view.daysLeft, 14);
  assert.deepEqual([view.day, view.days, view.monthPercent, view.moneyPercent], [18, 31, 55, 72]);
  assert.deepEqual(view.sentence, { verdict: "ahead", points: 17 });
  assert.equal(view.cash, null);
  assert.deepEqual(view.categories.map((line) => [line.name, line.over, line.leftMinor, line.overMinor, Math.round(line.fill * 100)]), [
    ["Groceries", true, 0, 10_200, 100],
    ["Food & Drinks", false, 10_000, 0, 75],
    ["Transport", false, 8_200, 0, 59]
  ]);
  // Only categories with spending show as "not in the plan".
  assert.deepEqual(view.otherCategories, [{ name: "Fun", spentMinor: 9_600 }]);
  assert.equal(view.billsOverMinor, null);
  assert.equal(view.pace.month, "2026-12");
  // The pace counts bills too: its plan is left to spend plus the bills.
  assert.equal(view.pacePlanMinor, 720_000);
  // In step within 4 points either way; behind past that.
  assert.deepEqual(buildMonthView(december({ rails: { ...december().rails, moneyVsMonth: { daysGoneShare: 0.55, spentShare: 0.58, differencePoints: 3 } } }), { moneyShown: true }).sentence, { verdict: "in_step", points: 3 });
  assert.deepEqual(buildMonthView(december({ rails: { ...december().rails, moneyVsMonth: { daysGoneShare: 0.55, spentShare: 0.3, differencePoints: -25 } } }), { moneyShown: true }).sentence, { verdict: "behind", points: 25 });
});

test("over plan: the number is how far over, full and rose, with nothing a day; bills over says so", () => {
  const over = december({
    billsOverMinor: 4_500,
    rails: { ...december().rails, spentMinor: 452_345, leftMinor: -12_345, shareLeft: 0, perDayMinor: 0, moneyVsMonth: { daysGoneShare: 0.5484, spentShare: 1.028, differencePoints: 48 } }
  });
  const view = buildMonthView(over, { moneyShown: true });
  assert.equal(view.over, true);
  // $123.45 over reads $124: rounded up, never less than it is.
  assert.equal(view.bigMinor, 12_400);
  assert.equal(view.tone, "over");
  assert.equal(view.level, 1);
  assert.equal(view.perDayMinor, null, "no amount a day once the plan is used up");
  assert.equal(view.moneyOver, true);
  assert.equal(view.billsOverMinor, 4_500);
});

test("the cash line shows only when the account check sees a shortfall this month, and only for the month in progress", () => {
  assert.equal(buildMonthView(december({ cashTiming: null }), { moneyShown: true }).cash, null);
  const cashTiming = {
    accountId: "uob-one", accountName: "UOB One", statementEndDate: "2026-11-30", balanceMinor: 214_000,
    payments: [{ payee: "Rent", amountMinor: 240_000, dueDate: "2026-12-28" }], firstShortDate: "2026-12-28", shortMinor: 26_000
  };
  assert.deepEqual(buildMonthView(december({ cashTiming }), { moneyShown: true }).cash, {
    accountName: "UOB One", balanceMinor: 214_000, shortMinor: 26_000, firstShortDate: "2026-12-28", payments: ["Rent"]
  });
  const future = december({ cashTiming, clock: { month: "2027-01", stage: "future", daysInMonth: 31, daysGone: 0, daysLeft: 31, daysGoneShare: 0 } });
  const futureView = buildMonthView(future, { moneyShown: true });
  assert.equal(futureView.cash, null);
  assert.equal(futureView.sentence, null, "a month to come has no month gone to compare");
  assert.equal(futureView.pace, null);
});

test("with money hidden the month keeps its shape and loses every amount, tone and sign", () => {
  const over = december({ billsOverMinor: 4_500, rails: { ...december().rails, leftMinor: -12_345, shareLeft: 0, perDayMinor: 0 } });
  const view = buildMonthView(over, { moneyShown: false });
  assert.equal(view.tone, "hidden");
  assert.equal(view.level, 0);
  assert.equal(view.sentence, null);
  assert.equal(view.billsOverMinor, null);
  assert.equal(view.pace, null);
  // The big number's words and its figure menu's title never say "over".
  assert.equal(view.bigWord, "left");
  assert.equal(buildMonthView(over, { moneyShown: true }).bigWord, "over");
  const end = buildMonthEnd(december({ clock: { ...december().clock, stage: "past" }, monthEnd: { keptMinor: 0, overMinor: 5_000, categories: [] } }), { moneyShown: false });
  assert.equal(end.tone, "hidden");
  assert.equal(end.level, 0);
  assert.equal(end.bigWord, "kept");
});

test("a month that ended opens on what was kept, each category under or over its line", () => {
  const ended = december({
    clock: { month: "2026-11", stage: "past", daysInMonth: 30, daysGone: 30, daysLeft: 0, daysGoneShare: 1 },
    monthEnd: {
      keptMinor: 62_050, overMinor: 0,
      categories: [{ name: "Groceries", underMinor: 0, overMinor: 10_200 }, { name: "Food & Drinks", underMinor: 10_000, overMinor: 0 }]
    }
  });
  assert.equal(openingScreen(ended), "end");
  const end = buildMonthEnd(ended, { moneyShown: true });
  assert.deepEqual([end.over, end.bigMinor, end.tone, end.planMinor], [false, 62_000, "kept", 720_000]);
  assert.deepEqual(end.categories.map((line) => [line.name, line.over, line.underMinor, line.overMinor, line.plannedMinor]), [
    ["Groceries", true, 0, 10_200, 60_000],
    ["Food & Drinks", false, 10_000, 0, 40_000]
  ]);
  const overEnd = buildMonthEnd(december({ clock: ended.clock, monthEnd: { keptMinor: 0, overMinor: 12_345, categories: [] } }), { moneyShown: true });
  assert.deepEqual([overEnd.over, overEnd.bigMinor, overEnd.tone, overEnd.bigWord], [true, 12_400, "over", "over"]);
  // Ended with nothing to measure: no month end to show.
  assert.equal(openingScreen(december({ clock: ended.clock, funding: null, rails: null, monthEnd: null })), "none");
  assert.equal(buildMonthEnd(december(), { moneyShown: true }), null);
});

test("a plan made from its income rows offers what it is now first, and Next keeps it without saving", () => {
  const plan = december({ funding: { source: "plan_income", amountMinor: 800_000 } });
  const choices = buildFundingChoices(plan);
  assert.equal(choices.selected, "current");
  assert.deepEqual(choices.choices.map((choice) => [choice.basis, choice.amountMinor, choice.available]), [
    ["current", 800_000, true],
    ["salaries", 860_000, true],
    ["usual", 842_000, true],
    ["last_month", null, false],
    ["typed", null, true]
  ]);
  // Next with what it is now moves on; nothing replaces what the month can spend.
  assert.deepEqual(fundingStepAction({ plan, choices, basis: "current", moneyShown: true }), { kind: "move", amountMinor: 800_000 });
  // Choosing salaries is a real change, saved.
  assert.deepEqual(fundingStepAction({ plan, choices, basis: "salaries", moneyShown: true }), { kind: "save", amountMinor: 860_000 });
  // Negative: a month with a funding chosen in step 1, or none, has no "what it is now".
  assert.equal(buildFundingChoices(december()).choices.some((choice) => choice.basis === "current"), false);
  assert.equal(buildFundingChoices(december({ funding: null })).choices.some((choice) => choice.basis === "current"), false);
  assert.equal(buildFundingChoices(december({ funding: { source: "plan_income", amountMinor: 0 } })).selected, "salaries");
});

test("with money hidden step 1 never saves an amount the person cannot see; moving on without a change still works", () => {
  const incomeRows = december({ funding: { source: "plan_income", amountMinor: 800_000 } });
  const choices = buildFundingChoices(incomeRows);
  assert.equal(fundingStepAction({ plan: incomeRows, choices, basis: "current", moneyShown: false }).kind, "move");
  assert.equal(fundingStepAction({ plan: incomeRows, choices, basis: "salaries", moneyShown: false }).kind, "hidden");
  assert.equal(fundingStepAction({ plan: incomeRows, choices, basis: "usual", moneyShown: false }).kind, "hidden");
  // A saved funding, unchanged, moves on; any other option is held back.
  const saved = december({ funding: { source: "usual", amountMinor: 842_000 } });
  const savedChoices = buildFundingChoices(saved);
  assert.equal(fundingStepAction({ plan: saved, choices: savedChoices, basis: "usual", moneyShown: false }).kind, "move");
  assert.equal(fundingStepAction({ plan: saved, choices: savedChoices, basis: "salaries", moneyShown: false }).kind, "hidden");
  // What this visit saved counts as unchanged too.
  assert.equal(fundingStepAction({ plan: saved, choices: savedChoices, basis: "salaries", savedFunding: { basis: "salaries", amountMinor: 860_000 }, moneyShown: false }).kind, "move");
  // A month with nothing chosen yet cannot be set up with money hidden.
  const none = december({ funding: null });
  assert.equal(fundingStepAction({ plan: none, choices: buildFundingChoices(none), basis: "salaries", moneyShown: false }).kind, "hidden");
  assert.equal(fundingStepAction({ plan: none, choices: buildFundingChoices(none), basis: "typed", typedText: "abc", moneyShown: true }).kind, "invalid");
  // An empty typed amount with money hidden is held back with its reason, not "type an amount".
  assert.equal(fundingStepAction({ plan: none, choices: buildFundingChoices(none), basis: "typed", moneyShown: false }).kind, "hidden");
});

test("with money hidden the month end's list of where it went is A to Z, not by amount", () => {
  const ended = december({
    clock: { month: "2026-11", stage: "past", daysInMonth: 30, daysGone: 30, daysLeft: 0, daysGoneShare: 1 },
    monthEnd: {
      keptMinor: 62_050, overMinor: 0,
      categories: [{ name: "Transport", underMinor: 8_200, overMinor: 0 }, { name: "Groceries", underMinor: 0, overMinor: 10_200 }, { name: "Food & Drinks", underMinor: 10_000, overMinor: 0 }]
    }
  });
  assert.deepEqual(buildMonthEnd(ended, { moneyShown: true }).spent.map((line) => line.name), ["Groceries", "Food & Drinks", "Transport"]);
  assert.deepEqual(buildMonthEnd(ended, { moneyShown: false }).spent.map((line) => line.name), ["Food & Drinks", "Groceries", "Transport"]);
});

test("a typed amount reads dollars with commas and cents; anything else is refused", () => {
  assert.equal(parseTypedAmount("4,400"), 440_000);
  assert.equal(parseTypedAmount("1,234,567.89"), 123_456_789);
  assert.equal(parseTypedAmount("$4400.5"), 440_050);
  assert.equal(parseTypedAmount(" 0 "), 0);
  // Thousands commas only in groups of three; at most two decimals.
  for (const bad of ["", "abc", "-5", "4.567", "4.400", "1e5", "10000001", "1,0,0", "44,00", ",400", "4,400,", "1,2345", "4.", ".5,0"]) {
    assert.equal(parseTypedAmount(bad), null, bad);
  }
});

test("a save's answer: saved, changed since you looked (409), not ready (503) or refused", () => {
  assert.deepEqual(saveOutcome(200, { ok: true }), { kind: "saved", message: "" });
  assert.deepEqual(saveOutcome(409, { ok: false, error: "The salaries that came in changed since you looked. Look again and choose." }), { kind: "changed", message: "The salaries that came in changed since you looked. Look again and choose." });
  assert.deepEqual(saveOutcome(503, { ok: false, error: "What a month can spend can't be saved yet: the database needs its update first." }), { kind: "unavailable", message: "What a month can spend can't be saved yet: the database needs its update first." });
  assert.deepEqual(saveOutcome(400, { ok: false, error: "Give an amount in cents, from $0 to $10,000,000." }), { kind: "refused", message: "Give an amount in cents, from $0 to $10,000,000." });
  assert.deepEqual(saveOutcome(200, { ok: false }), { kind: "refused", message: "" });
});

test("the funding save posts its body and reads 409 and 503; a network failure is refused, never saved", async () => {
  const sent = [];
  const answer = (status, body) => async (path, init) => {
    sent.push([path, JSON.parse(init.body)]);
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  const body = fundingRequest(december(), "salaries", 860_000);
  assert.deepEqual(await saveFunding(body, { fetchImpl: answer(200, { ok: true, saved: true }) }), { kind: "saved", message: "" });
  assert.deepEqual(sent[0], ["/api/month-plan/funding", body]);
  assert.equal((await saveFunding(body, { fetchImpl: answer(409, { ok: false, error: "Changed." }) })).kind, "changed");
  assert.equal((await saveFunding(body, { fetchImpl: answer(503, { ok: false, error: "Not yet." }) })).kind, "unavailable");
  assert.deepEqual(await saveFunding(body, { fetchImpl: async () => { throw new TypeError("offline"); } }), { kind: "refused", message: "" });
  // No change to the lines: nothing is sent.
  sent.length = 0;
  assert.deepEqual(await savePlanChanges("2026-12", [], { fetchImpl: answer(500, {}) }), { kind: "saved", message: "" });
  assert.equal(sent.length, 0);
});

test("the plan read is refused when it is not the plan's answer", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ ok: true, month: "2026-12" }), { status: 200 });
  await assert.rejects(() => loadSpendPlan({ viewId: "household", month: "2026-12", scope: "direct_plus_shared", fetchImpl }), /not readable/);
  const failing = async () => new Response("{}", { status: 500 });
  await assert.rejects(() => loadSpendPlan({ viewId: "household", month: "2026-12", scope: "direct_plus_shared", fetchImpl: failing }), /500/);
});

// The Month page's own view rows (view.monthPage.planSections), as the
// server sends them: a view row's sourcePlannedMinor is its own plannedMinor
// (normalizePlanRowForView), even for a shared row shown at a person's share,
// so a shared row is known by its ownership and splits.
const split = (personId, ratioBasisPoints) => ({ personId, personName: personId, ratioBasisPoints, amountMinor: 0 });
const row = (id, plannedMinor, fields = {}) => ({ id, plannedMinor, sourceRowIds: [id], sourcePlannedMinor: plannedMinor, ownershipType: "direct", splits: [split("person-tim", 10_000)], ...fields });
const SECTIONS = [
  { key: "planned_items", rows: [
    row("rent", 240_000),
    // Tim's half of a shared phone bill.
    row("phone", 40_000, { ownershipType: "shared", splits: [split("person-tim", 5_000), split("person-joyce", 5_000)] })
  ] },
  { key: "budget_buckets", rows: [
    row("save", 100_000),
    row("ifast", 40_000),
    row("groceries", 60_000),
    row("transport", 20_000)
  ] }
];

test("in a person's view a line saves through its one stored row; a shared line and a combined one stay read only", () => {
  const tims = buildPlanLines({ plan: december(), planSections: SECTIONS, viewId: "person-tim", scope: "direct_plus_shared" });
  assert.deepEqual(tims.aside.map((line) => [line.key, line.editable, line.rowId ?? line.reason]), [
    ["rent", true, "rent"], ["phone", false, "shared"], ["save", true, "save"], ["ifast", true, "ifast"]
  ]);
  assert.deepEqual(tims.categories.map((line) => [line.name, line.editable, line.isNew, line.rowId ?? line.reason]), [
    ["Groceries", true, false, "groceries"],
    ["Food & Drinks", false, false, "many"],
    ["Transport", true, false, "transport"],
    // A usual with no line: a new line, Tim's own.
    ["Fun", true, true, undefined],
    ["Gifts", true, true, undefined]
  ]);
  // Shared only: a new line would need its split, so none is added there.
  const shared = buildPlanLines({ plan: december(), planSections: SECTIONS, viewId: "person-tim", scope: "shared" });
  assert.deepEqual(shared.categories.filter((line) => line.isNew).map((line) => line.editable), [false, false]);
});

test("in the household view the category lines stay read only (owner call); its set-aside lines save as stored", () => {
  const household = buildPlanLines({ plan: december(), planSections: SECTIONS, viewId: "household", scope: "direct_plus_shared" });
  assert.deepEqual(household.categories.map((line) => [line.name, line.editable, line.reason]), [
    ["Groceries", false, "household"],
    ["Food & Drinks", false, "household"],
    ["Transport", false, "household"],
    ["Fun", false, "new"],
    ["Gifts", false, "new"]
  ]);
  // The household shows a shared line whole, so it saves as it is stored.
  assert.deepEqual(household.aside.map((line) => [line.key, line.editable]), [["rent", true], ["phone", true], ["save", true], ["ifast", true]]);
});

test("Next and Done send only the changed lines, each with what it held; fill with usual holds, it does not save", () => {
  const lines = buildPlanLines({ plan: december(), planSections: SECTIONS, viewId: "person-tim", scope: "direct_plus_shared" });
  const aside = lines.aside;
  assert.deepEqual(asideTotals(december(), aside, { rent: 250_000 }), {
    fundingMinor: 860_000, billsMinor: 290_000, savingMinor: 100_000, investingMinor: 40_000, totalMinor: 430_000, leftToSpendMinor: 430_000
  });
  // The shared phone line is read only: a held amount for it is never sent.
  assert.deepEqual(buildPlanChanges(aside, { rent: 250_000, phone: 1, save: 100_000 }), [
    { action: "update", rowId: "rent", expectedMinor: 240_000, plannedMinor: 250_000 }
  ]);
  const held = fillWithUsual(lines.categories, {});
  assert.deepEqual(held, { "line:Groceries": 64_000, "line:Transport": 19_000, "new:Fun": 30_000, "new:Gifts": 5_000 });
  let next = 0;
  assert.deepEqual(buildPlanChanges(lines.categories, held, { ownerName: "Tim", newRowId: () => `new-${(next += 1)}` }), [
    { action: "update", rowId: "groceries", expectedMinor: 60_000, plannedMinor: 64_000 },
    { action: "update", rowId: "transport", expectedMinor: 20_000, plannedMinor: 19_000 },
    { action: "create", rowId: "new-1", sectionKey: "budget_buckets", categoryName: "Fun", label: "Fun", plannedMinor: 30_000, ownershipType: "direct", ownerName: "Tim" },
    { action: "create", rowId: "new-2", sectionKey: "budget_buckets", categoryName: "Gifts", label: "Gifts", plannedMinor: 5_000, ownershipType: "direct", ownerName: "Tim" }
  ]);
  // Nothing held, or held at what is saved: nothing to send. A new line at $0 is not created.
  assert.deepEqual(buildPlanChanges(lines.categories, { "line:Groceries": 60_000, "new:Fun": 0 }, { ownerName: "Tim" }), []);
});

test("words grow with their share of the money, never past the cap", () => {
  assert.equal(wordSize(0, 100), 16);
  assert.equal(wordSize(100, 100), 44);
  assert.equal(wordSize(25, 100), 30);
  assert.equal(wordSize(500, 100), 44);
  assert.equal(wordSize(10, 0), 16);
  // A long name grows less.
  assert.equal(wordSize(100, 100, { name: "Kids' enrichment classes and weekend tuition" }), 26);
  assert.equal(wordSize(100, 100, { name: "Groceries" }), 44);
  // Negative: with money hidden every word is one size, whatever it holds.
  assert.equal(wordSize(100, 100, { name: "Groceries", hidden: true }), wordSize(1, 100, { name: "Bills", hidden: true }));
});

test("with money hidden the name bars are not filled, so nothing shows at or over a plan", () => {
  const view = buildMonthView(december(), { moneyShown: false });
  assert.deepEqual(view.categories.map((line) => line.fill), [0, 0, 0]);
  assert.deepEqual(view.categories.map((line) => line.over), [false, false, false]);
  const ended = december({ clock: { ...december().clock, stage: "past" }, monthEnd: { keptMinor: 100, overMinor: 0, categories: [{ name: "Groceries", underMinor: 0, overMinor: 10_200 }] } });
  assert.deepEqual(buildMonthEnd(ended, { moneyShown: false }).categories.map((line) => [line.fill, line.over]), [[0, false]]);
  // Shown, the same bars fill.
  assert.deepEqual(buildMonthView(december(), { moneyShown: true }).categories.map((line) => line.fill > 0), [true, true, true]);
});

test("a category's figure shows cents when it has them, never $13 for $12.60 or +$0 over", () => {
  assert.equal(moneyWords(1_260, { shown: true, exact: true }), "$12.60");
  assert.equal(moneyWords(40, { shown: true, exact: true }), "$0.40");
  assert.equal(moneyWords(60_000, { shown: true, exact: true }), "$600");
  // The big number stays whole dollars; hidden is dots either way.
  assert.equal(moneyWords(1_260, { shown: true }), "$13");
  assert.equal(moneyWords(1_260, { shown: false, exact: true }), "••••");
  const view = buildMonthView(december({ categories: [{ name: "Groceries", rowIds: ["groceries"], plannedMinor: 60_000, spentMinor: 60_040, leftMinor: 0, overMinor: 40, usualMinor: 0 }] }), { moneyShown: true });
  assert.equal(view.categories[0].overMinor, 40);
});

test("a line just saved is held at its saved amount until the plan is read again, so Back then Next sends nothing", () => {
  const lines = buildPlanLines({ plan: december(), planSections: SECTIONS, viewId: "person-tim", scope: "direct_plus_shared" });
  const held = { rent: 250_000, "new:Fun": 30_000 };
  const saved = withSavedLines(lines.aside.concat(lines.categories), held);
  const rent = saved.find((line) => line.key === "rent");
  assert.deepEqual([rent.savedMinor, rent.expectedMinor, rent.editable], [250_000, 250_000, true]);
  const fun = saved.find((line) => line.key === "new:Fun");
  assert.deepEqual([fun.savedMinor, fun.editable, fun.reason], [30_000, false, "added"]);
  assert.deepEqual(buildPlanChanges(saved, held, { ownerName: "Tim" }), []);
  // Changed again after the save: sent with the saved amount as what it held.
  assert.deepEqual(buildPlanChanges(saved, { rent: 260_000 }), [{ action: "update", rowId: "rent", expectedMinor: 250_000, plannedMinor: 260_000 }]);
  // Untouched lines are unchanged.
  assert.equal(saved.find((line) => line.key === "save"), lines.aside.find((line) => line.key === "save"));
});

test("the page shows an error only when the first read failed; a failed refresh keeps the plan on screen", () => {
  assert.equal(planReadState({ plan: null, failed: false }), "loading");
  assert.equal(planReadState({ plan: null, failed: true }), "error");
  assert.equal(planReadState({ plan: december(), failed: true }), "ready");
  assert.equal(planReadState({ plan: december(), failed: false }), "ready");
});

test("the plan is read again when the Month page under it changed, when it was invalidated, or when it is stale", () => {
  const base = { hasPlan: true, invalidated: false, updatedAt: 1_000, now: 2_000, pageSeen: true };
  assert.equal(rereadReason({ ...base, hasPlan: false }), "first");
  assert.equal(rereadReason(base), null);
  assert.equal(rereadReason({ ...base, pageSeen: false }), "page");
  assert.equal(rereadReason({ ...base, invalidated: true }), "invalidated");
  assert.equal(rereadReason({ ...base, now: 1_000 + 30_001 }), "stale");
  assert.equal(rereadReason({ ...base, now: 1_000 + 29_000 }), null);
});

test("the plan read stays while the page watches it, past the cache's clean-up, and through a removal", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 10 } } });
  const key = spendPlanQueryKey("household", "2026-12", "direct_plus_shared");
  const plan = december();
  queryClient.setQueryData(key, plan);
  const source = createSpendPlanSource(queryClient, key);
  let heard = 0;
  const stop = source.subscribe(() => { heard += 1; });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(queryClient.getQueryData(key), plan, "watched, it is not collected");
  assert.equal(source.getSnapshot().plan, plan);
  // Someone removes the family: the page keeps what it showed.
  queryClient.removeQueries({ queryKey: ["new-look-month-plan"] });
  assert.equal(source.getSnapshot().plan, plan);
  // A newer read replaces it and is heard.
  const newer = december({ leftToSpendMinor: 1 });
  queryClient.setQueryData(key, newer);
  assert.equal(source.getSnapshot().plan, newer);
  assert.ok(heard >= 1);
  // Invalidated: still shown, marked for a read.
  await queryClient.invalidateQueries({ queryKey: ["new-look-month-plan"] });
  assert.equal(source.getSnapshot().plan, newer);
  assert.equal(source.getSnapshot().invalidated, true);
  stop();
  // Unwatched, the cache may collect it.
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(queryClient.getQueryData(key), undefined);
});

test("an entry, import or month change marks the month plan reads stale without cancelling one on its way", async () => {
  const { invalidateEntriesMutationQueries, invalidateImportMutationQueries, invalidateMonthQueries } = await import("../src/client/query-mutations.js");
  const key = spendPlanQueryKey("person-tim", "2026-12", "direct_plus_shared");
  for (const invalidate of [
    (client) => invalidateEntriesMutationQueries(client, { monthKey: "2026-12", viewId: "person-tim", scope: "direct_plus_shared" }),
    (client) => invalidateImportMutationQueries(client, { monthKeys: ["2026-12"], viewId: "person-tim", scope: "direct_plus_shared" }),
    (client) => invalidateMonthQueries(client, { month: "2026-12", viewId: "person-tim", scope: "direct_plus_shared" })
  ]) {
    const client = new QueryClient();
    client.setQueryData(key, december());
    await invalidate(client);
    assert.equal(client.getQueryState(key).isInvalidated, true);
    assert.ok(client.getQueryData(key), "the plan on screen stays until it is read again");
  }
});
