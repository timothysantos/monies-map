// The calendar month plan's rules (DOMAIN.md "Month Spend Plan",
// src/domain/month-spend-plan.ts): salaries found in last month's entries,
// what the month can spend, set aside first, left to spend and left to
// split, the per-day amount, money against the month and the month-end kept.
// Pure: every input is built here.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildMonthSpendPlan,
  categoryUsuals,
  detectSalaries,
  fundingOptionAmount,
  fundingOptions,
  monthClock,
  planReadMonths
} from "../src/domain/month-spend-plan.ts";
import { isoDateInAppTimeZone } from "../src/lib/app-calendar.ts";
import { derivePlanRowActuals } from "../src/domain/month-projection.ts";

const TIM = { id: "person-tim", name: "Tim" };
const JOYCE = { id: "person-joyce", name: "Joyce" };
const SAM = { id: "person-sam", name: "Sam" };
const PEOPLE = [TIM, JOYCE, SAM];

let next = 0;
const entry = (date, amountMinor, fields = {}) => ({
  id: `e${(next += 1)}`,
  date,
  description: "SHOP",
  amountMinor,
  entryType: "expense",
  categoryName: "Groceries",
  ownershipType: "direct",
  ownerName: "Tim",
  ...fields
});
const timPay = (date, amountMinor = 600_000, fields = {}) => entry(date, amountMinor, { entryType: "income", categoryName: "Salary", description: "SALARY HARBOURLINE LOGISTICS PTE LTD", ...fields });
// Joyce's pay is filed under Income, not Salary: it counts as the regular
// income the account routines recognise (the same payer, $500 or more, in
// months in a row).
const joycePay = (date, amountMinor = 400_000) => entry(date, amountMinor, { entryType: "income", categoryName: "Income", ownerName: "Joyce", description: `IBG GIRO SALA LUMEN STUDIO P00${date.slice(5, 7)}1234` });

const salaryMonths = (pay, day, months, amount) => months.map((month) => pay(`${month}-${day}`, amount));

const TODAY = "2026-12-18";

test("each person's salary is found in last month's entries, with its day and whether it matched the 3 months before", () => {
  const entries = [
    ...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10", "2026-11"]),
    ...salaryMonths(joycePay, "28", ["2026-08", "2026-09", "2026-10", "2026-11"]),
    // Interest is income too, but small and not a salary.
    entry("2026-11-30", 412, { entryType: "income", categoryName: "Income", ownerName: "Sam", description: "INTEREST CREDIT" })
  ];
  const salaries = detectSalaries({ month: "2026-12", today: TODAY, people: PEOPLE, entries });
  assert.equal(salaries.fundedBy, "2026-11");
  assert.equal(salaries.amountMinor, 1_000_000);
  const [tim, joyce, sam] = salaries.people;
  assert.deepEqual(
    { status: tim.status, amountMinor: tim.amountMinor, date: tim.date, matched: tim.matchedLastThree, extra: tim.extraMinor, payers: tim.payers },
    { status: "arrived", amountMinor: 600_000, date: "2026-11-25", matched: true, extra: 0, payers: ["Harbourline Logistics"] }
  );
  assert.deepEqual({ status: joyce.status, amountMinor: joyce.amountMinor, date: joyce.date, matched: joyce.matchedLastThree }, { status: "arrived", amountMinor: 400_000, date: "2026-11-28", matched: true });
  // Someone with no salary is listed as none, never as $0 arrived.
  assert.deepEqual({ status: sam.status, amountMinor: sam.amountMinor, matched: sam.matchedLastThree, payers: sam.payers }, { status: "none", amountMinor: 0, matched: false, payers: [] });
});

test("a bonus from the same payer is extra, never part of the salary; a pay rise does not match the months before", () => {
  const bonus = [
    ...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10", "2026-11"]),
    timPay("2026-11-25", 1_200_000)
  ];
  const [tim] = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM], entries: bonus }).people;
  assert.deepEqual({ amountMinor: tim.amountMinor, extraMinor: tim.extraMinor, matched: tim.matchedLastThree }, { amountMinor: 600_000, extraMinor: 1_200_000, matched: true });

  const rise = [...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10"]), timPay("2026-11-25", 630_000)];
  const [raised] = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM], entries: rise }).people;
  assert.equal(raised.amountMinor, 630_000);
  assert.equal(raised.matchedLastThree, false, "5% more is not the same salary");

  // Within 1% is the same salary (a small CPF change).
  const wobble = [...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10"]), timPay("2026-11-25", 604_000)];
  assert.equal(detectSalaries({ month: "2026-12", today: TODAY, people: [TIM], entries: wobble }).people[0].matchedLastThree, true);
});

test("a salary that did not come last month is missing; one whose month is still going is due on its usual day", () => {
  const entries = [
    ...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10", "2026-11"]),
    ...salaryMonths(joycePay, "28", ["2026-08", "2026-09", "2026-10"])
  ];
  const december = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM, JOYCE], entries });
  const joyce = december.people[1];
  assert.deepEqual({ status: joyce.status, amountMinor: joyce.amountMinor, usualMinor: joyce.usualMinor, usualDay: joyce.usualDay, matched: joyce.matchedLastThree }, { status: "missing", amountMinor: 0, usualMinor: 400_000, usualDay: 28, matched: false });
  assert.equal(december.amountMinor, 600_000, "only what came in funds the month");

  // Planning January on 18 December: December's pay is still to come.
  const january = detectSalaries({ month: "2027-01", today: TODAY, people: [TIM, JOYCE], entries });
  assert.equal(january.fundedBy, "2026-12");
  assert.deepEqual(january.people.map((person) => [person.status, person.usualDay]), [["due", 25], ["due", 28]]);
  // After its usual day it is missing, not due.
  assert.equal(detectSalaries({ month: "2027-01", today: "2026-12-27", people: [TIM], entries }).people[0].status, "missing");
});

test("two people with different paydays, including one paid on the 1st, each fund the month after the one it came in", () => {
  // Joyce is paid on the 1st: her December pay (1 Dec) funds January, not December.
  const entries = [
    ...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10", "2026-11"]),
    ...salaryMonths(joycePay, "01", ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"])
  ];
  const december = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM, JOYCE], entries });
  assert.deepEqual(december.people.map((person) => person.date), ["2026-11-25", "2026-11-01"]);
  const january = detectSalaries({ month: "2027-01", today: TODAY, people: [TIM, JOYCE], entries });
  assert.deepEqual(january.people.map((person) => [person.status, person.date ?? null]), [["due", null], ["arrived", "2026-12-01"]]);
  assert.equal(january.amountMinor, 400_000);
});

test("only direct income with a known owner can be a salary; a one-off big payment is not regular income", () => {
  const entries = [
    // A shared (joint) credit, a payback under a spending category and a
    // single large transfer in from a friend: none is a salary.
    entry("2026-11-02", 800_000, { entryType: "income", categoryName: "Income", ownershipType: "shared", ownerName: undefined, description: "GIRO SALA JOINT" }),
    entry("2026-11-03", 90_000, { entryType: "income", categoryName: "Dining", description: "PAYNOW FROM ALEX" }),
    entry("2026-11-04", 300_000, { entryType: "income", categoryName: "Income", description: "PAYNOW FROM ALEX" })
  ];
  const salaries = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM], entries });
  assert.equal(salaries.people[0].status, "none");
  assert.equal(fundingOptions({ month: "2026-12", today: TODAY, people: [TIM], entries, earliestEntryDate: "2026-11-02" }).salaries, null);
});

test("what usually comes in, last month's income and the salaries are the funding options", () => {
  const entries = [
    ...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10", "2026-11"]),
    entry("2026-10-10", 30_000, { entryType: "income", categoryName: "Extra Income", description: "SIDE JOB" }),
    entry("2026-11-05", 2_000, { entryType: "expense" })
  ];
  const options = fundingOptions({ month: "2026-12", today: TODAY, people: [TIM], entries, earliestEntryDate: "2026-08-25" });
  assert.equal(options.fundedBy, "2026-11");
  assert.equal(options.salaries.amountMinor, 600_000);
  assert.deepEqual(options.usual, { amountMinor: 610_000, months: ["2026-09", "2026-10", "2026-11"] });
  assert.deepEqual(options.lastMonth, { amountMinor: 600_000, month: "2026-11" });
  assert.equal(fundingOptionAmount(options, "usual"), 610_000);
  assert.equal(fundingOptionAmount(options, "last_month"), 600_000);
  assert.equal(fundingOptionAmount(options, "salaries"), 600_000);

  // Last month only once it was recorded from its first day.
  const lateStart = fundingOptions({ month: "2026-12", today: TODAY, people: [TIM], entries: entries.filter((item) => item.date >= "2026-11-10"), earliestEntryDate: "2026-11-10" });
  assert.equal(lateStart.lastMonth, null);
  // Next month's "last month" is this month, still going: not offered.
  assert.equal(fundingOptions({ month: "2027-01", today: TODAY, people: [TIM], entries, earliestEntryDate: "2026-08-25" }).lastMonth, null);
  // The usual months count only months that have entries.
  const gap = fundingOptions({ month: "2026-12", today: TODAY, people: [TIM], entries: entries.filter((item) => !item.date.startsWith("2026-10")), earliestEntryDate: "2026-08-25" });
  assert.deepEqual(gap.usual, { amountMinor: 600_000, months: ["2026-09", "2026-11"] });
  // Nothing recorded: no options at all.
  const empty = fundingOptions({ month: "2026-12", today: TODAY, people: [TIM], entries: [], earliestEntryDate: null });
  assert.deepEqual({ salaries: empty.salaries, usual: empty.usual, lastMonth: empty.lastMonth }, { salaries: null, usual: null, lastMonth: null });
  assert.equal(fundingOptionAmount(empty, "usual"), null);
});

test("planReadMonths covers the salary history and the usual months", () => {
  assert.deepEqual(planReadMonths("2026-12", TODAY), ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(planReadMonths("2027-01", TODAY), ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01"]);
  assert.deepEqual(planReadMonths("2026-06", TODAY), ["2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]);
});

test("a category's usual is its average spending over the last 3 complete months, paybacks lowering it", () => {
  const entries = [
    entry("2026-09-03", 30_000), entry("2026-10-03", 60_000), entry("2026-11-03", 30_000),
    // A payback lowers Dining; money moved to Investments is not spending.
    entry("2026-11-04", 12_000, { categoryName: "Dining" }), entry("2026-11-05", 3_000, { categoryName: "Dining", entryType: "income" }),
    entry("2026-11-06", 100_000, { categoryName: "Investments" }),
    // This month's spending is not part of the usual.
    entry("2026-12-02", 99_000)
  ];
  const { months, usual } = categoryUsuals({ month: "2026-12", today: TODAY, entries, earliestEntryDate: "2026-08-01" });
  assert.deepEqual(months, ["2026-09", "2026-10", "2026-11"]);
  assert.equal(usual.get("groceries").usualMinor, 40_000);
  assert.equal(usual.get("dining").usualMinor, 3_000);
  assert.equal(usual.has("investments"), false);
});

test("the month's clock counts days in the household's day, today still to spend", () => {
  assert.deepEqual(monthClock("2026-12", "2026-12-01"), { month: "2026-12", stage: "current", daysInMonth: 31, daysGone: 0, daysLeft: 31, daysGoneShare: 0 });
  assert.deepEqual(monthClock("2026-12", "2026-12-31"), { month: "2026-12", stage: "current", daysInMonth: 31, daysGone: 30, daysLeft: 1, daysGoneShare: 0.9677 });
  assert.equal(monthClock("2028-02", "2028-02-29").daysLeft, 1, "a leap February has 29 days");
  assert.deepEqual(monthClock("2026-11", "2026-12-01"), { month: "2026-11", stage: "past", daysInMonth: 30, daysGone: 30, daysLeft: 0, daysGoneShare: 1 });
  assert.deepEqual(monthClock("2027-01", "2026-12-18"), { month: "2027-01", stage: "future", daysInMonth: 31, daysGone: 0, daysLeft: 31, daysGoneShare: 0 });
  // 30 Nov 16:30 UTC is already 1 December in Singapore: December's first day.
  const today = isoDateInAppTimeZone(new Date("2026-11-30T16:30:00Z"));
  assert.equal(today, "2026-12-01");
  assert.equal(monthClock("2026-12", today).daysLeft, 31);
  assert.equal(monthClock("2026-11", today).stage, "past");
});

const row = (id, section, categoryName, label, plannedMinor, fields = {}) => ({
  id, section, categoryName, label, plannedMinor, actualMinor: 0, ownershipType: "direct", splits: [], linkedEntryIds: [], actualEntryIds: [], ...fields
});

const PLAN_ROWS = [
  row("rent", "planned_items", "Housing", "Rent", 200_000, { planDate: "2026-12-01" }),
  row("save", "budget_buckets", "Savings", "Savings", 150_000),
  row("invest", "planned_items", "Investments", "Index fund", 50_000, { planDate: "2026-12-05" }),
  row("groceries", "budget_buckets", "Groceries", "Groceries", 60_000),
  row("dining", "budget_buckets", "Dining", "Eating out", 40_000)
];
const DECEMBER = [
  entry("2026-12-01", 200_000, { categoryName: "Housing", description: "RENT" }),
  entry("2026-12-03", 30_000),
  entry("2026-12-04", 50_000, { categoryName: "Dining" }),
  entry("2026-12-05", 20_000, { categoryName: "Transport" }),
  entry("2026-12-05", 50_000, { categoryName: "Investments", description: "INDEX FUND" })
];
const USUAL = new Map([["groceries", { name: "Groceries", usualMinor: 55_000 }], ["transport", { name: "Transport", usualMinor: 18_000 }]]);

test("set aside first: left to spend is the funding less bills, saving and investing; left to split is what no category got", () => {
  const plan = buildMonthSpendPlan({ month: "2026-12", today: TODAY, stored: { basis: "typed", amountMinor: 1_000_000 }, plannedIncomeMinor: 900_000, planRows: PLAN_ROWS, entries: DECEMBER, usual: USUAL });
  assert.deepEqual(plan.funding, { source: "typed", amountMinor: 1_000_000 }, "the stored funding wins over the income rows");
  assert.deepEqual({ ...plan.setAside, rows: plan.setAside.rows.map((item) => [item.id, item.job, item.coveredMinor]) }, {
    billsMinor: 200_000, savingMinor: 150_000, investingMinor: 50_000, totalMinor: 400_000,
    rows: [["rent", "bill", 200_000], ["save", "save", 0], ["invest", "invest", 0]]
  });
  assert.equal(plan.leftToSpendMinor, 600_000);
  assert.equal(plan.leftToSplitMinor, 500_000);
  assert.deepEqual(plan.categories.map((line) => [line.name, line.plannedMinor, line.spentMinor, line.leftMinor, line.overMinor, line.usualMinor]), [
    ["Groceries", 60_000, 30_000, 30_000, 0, 55_000],
    ["Dining", 40_000, 50_000, 0, 10_000, 0]
  ]);
  // Transport has spending and a usual but no line; the rent paid its bill,
  // so Housing has no everyday spending.
  assert.deepEqual(plan.otherCategories, [{ name: "Transport", spentMinor: 20_000, usualMinor: 18_000 }]);

  // Everyday spent: groceries, dining and transport (the rent went to its
  // bill, the index fund is investing, not spending).
  const { rails } = plan;
  assert.equal(rails.planMinor, 600_000);
  assert.equal(rails.spentMinor, 100_000);
  assert.equal(rails.leftMinor, 500_000);
  assert.equal(rails.shareLeft, 0.8333);
  assert.equal(rails.daysLeft, 14);
  assert.equal(rails.perDayMinor, Math.floor(500_000 / 14));
  // 17 of 31 days gone (54.84%) against 16.67% of the money: 38 points behind the month.
  assert.deepEqual(rails.moneyVsMonth, { daysGoneShare: 0.5484, spentShare: 0.1667, differencePoints: -38 });
  assert.equal(plan.monthEnd, null, "no kept figure while the month is going");
});

test("a month with no funding falls back to its planned income rows; with neither it has no plan to measure", () => {
  const fromRows = buildMonthSpendPlan({ month: "2026-12", today: TODAY, stored: null, plannedIncomeMinor: 900_000, planRows: PLAN_ROWS, entries: DECEMBER, usual: USUAL });
  assert.deepEqual(fromRows.funding, { source: "plan_income", amountMinor: 900_000 });
  assert.equal(fromRows.leftToSpendMinor, 500_000);

  const none = buildMonthSpendPlan({ month: "2026-12", today: TODAY, stored: null, plannedIncomeMinor: 0, planRows: [], entries: DECEMBER, usual: USUAL });
  assert.deepEqual({ funding: none.funding, left: none.leftToSpendMinor, split: none.leftToSplitMinor, rails: none.rails, monthEnd: none.monthEnd }, { funding: null, left: null, split: null, rails: null, monthEnd: null });
  assert.equal(none.categories.length, 0);
  assert.ok(none.otherCategories.some((line) => line.name === "Groceries" && line.spentMinor === 30_000));
});

test("over plan: left goes below zero, the per-day amount is 0 and the money is ahead of the month", () => {
  const plan = buildMonthSpendPlan({ month: "2026-12", today: "2026-12-10", stored: { basis: "usual", amountMinor: 480_000 }, plannedIncomeMinor: 0, planRows: PLAN_ROWS, entries: [...DECEMBER, entry("2026-12-09", 90_000, { categoryName: "Shopping" })], usual: USUAL });
  // 480,000 - 400,000 set aside = 80,000 to spend; 190,000 spent.
  assert.equal(plan.rails.planMinor, 80_000);
  assert.equal(plan.rails.leftMinor, -110_000);
  assert.equal(plan.rails.shareLeft, 0);
  assert.equal(plan.rails.perDayMinor, 0);
  assert.equal(plan.leftToSplitMinor, -20_000, "the categories got more than there was");
  // 9 of 31 days (29.03%) against 237.5% of the money.
  assert.deepEqual(plan.rails.moneyVsMonth, { daysGoneShare: 0.2903, spentShare: 2.375, differencePoints: 208 });

  // Set aside more than comes in: nothing to spend, everything spent is over.
  const short = buildMonthSpendPlan({ month: "2026-12", today: "2026-12-10", stored: { basis: "typed", amountMinor: 300_000 }, plannedIncomeMinor: 0, planRows: PLAN_ROWS, entries: DECEMBER, usual: USUAL });
  assert.equal(short.leftToSpendMinor, -100_000);
  assert.deepEqual({ share: short.rails.shareLeft, perDay: short.rails.perDayMinor, spentShare: short.rails.moneyVsMonth.spentShare }, { share: 0, perDay: 0, spentShare: 1 });
});

test("a bill is covered by its linked entries; what it costs over its plan counts as everyday spending", () => {
  const rows = [
    row("power", "planned_items", "Utilities", "SP bill", 15_000, { planDate: "2026-12-12", linkedEntryIds: ["sp"], actualEntryIds: ["sp"], actualMinor: 18_000 }),
    row("utilities", "budget_buckets", "Utilities", "Other utilities", 5_000)
  ];
  const entries = [entry("2026-12-12", 18_000, { id: "sp", categoryName: "Utilities", description: "SP SERVICES" }), entry("2026-12-13", 2_000, { categoryName: "Utilities" })];
  const plan = buildMonthSpendPlan({ month: "2026-12", today: TODAY, stored: { basis: "typed", amountMinor: 100_000 }, plannedIncomeMinor: 0, planRows: rows, entries, usual: new Map() });
  assert.equal(plan.setAside.rows[0].coveredMinor, 15_000);
  // 20,000 spent less the 15,000 the bill covered: the 3,000 over and the 2,000 other.
  assert.equal(plan.rails.spentMinor, 5_000);
  // The linked entry is not the category's: only the other 2,000 is.
  assert.deepEqual(plan.categories.map((line) => [line.name, line.spentMinor]), [["Utilities", 2_000]]);
});

test("a bill with nothing linked is paid by the one entry that matches it, and a category line never counts that entry", () => {
  const rows = [
    row("phone", "planned_items", "Utilities", "Phone", 5_000, { planDate: "2026-12-08" }),
    row("utilities", "budget_buckets", "Utilities", "Utilities", 10_000)
  ];
  const entries = [entry("2026-12-08", 5_000, { categoryName: "Utilities", description: "SINGTEL" }), entry("2026-12-09", 4_000, { categoryName: "Utilities" })];
  const plan = buildMonthSpendPlan({ month: "2026-12", today: TODAY, stored: { basis: "typed", amountMinor: 100_000 }, plannedIncomeMinor: 0, planRows: rows, entries, usual: new Map() });
  assert.equal(plan.setAside.rows[0].coveredMinor, 5_000);
  assert.equal(plan.categories[0].spentMinor, 4_000);
  assert.equal(plan.rails.spentMinor, 4_000);
});

test("month end: kept is the plan for spending less what was spent, with each category under or over", () => {
  const november = DECEMBER.map((item) => ({ ...item, date: item.date.replace("2026-12", "2026-11") }));
  const rows = PLAN_ROWS.map((item) => ({ ...item, ...(item.planDate ? { planDate: item.planDate.replace("2026-12", "2026-11") } : {}) }));
  const plan = buildMonthSpendPlan({ month: "2026-11", today: TODAY, stored: { basis: "salaries", amountMinor: 1_000_000 }, plannedIncomeMinor: 0, planRows: rows, entries: november, usual: USUAL });
  // 600,000 to spend + 200,000 rent planned - 300,000 spent (rent 200,000, 100,000 everyday).
  assert.deepEqual(plan.monthEnd, {
    keptMinor: 500_000,
    overMinor: 0,
    categories: [{ name: "Groceries", underMinor: 30_000, overMinor: 0 }, { name: "Dining", underMinor: 0, overMinor: 10_000 }]
  });
  assert.equal(plan.rails.perDayMinor, null, "no per-day amount once the month ended");
  assert.equal(plan.rails.daysLeft, 0);
  assert.equal(plan.rails.moneyVsMonth.daysGoneShare, 1);

  // A bill that never came stays kept; spending past the plan is over.
  const over = buildMonthSpendPlan({ month: "2026-11", today: TODAY, stored: { basis: "typed", amountMinor: 450_000 }, plannedIncomeMinor: 0, planRows: rows, entries: november.filter((item) => item.description !== "RENT"), usual: USUAL });
  // 50,000 to spend + 200,000 rent - 100,000 everyday: 150,000 kept (the rent never left).
  assert.deepEqual({ kept: over.monthEnd.keptMinor, over: over.monthEnd.overMinor }, { kept: 150_000, over: 0 });
  const overspent = buildMonthSpendPlan({ month: "2026-11", today: TODAY, stored: { basis: "typed", amountMinor: 400_000 }, plannedIncomeMinor: 0, planRows: rows, entries: november, usual: USUAL });
  assert.deepEqual({ kept: overspent.monthEnd.keptMinor, over: overspent.monthEnd.overMinor }, { kept: 0, over: 100_000 });
});

test("a future month divides its whole plan by its days and has nothing spent yet", () => {
  const plan = buildMonthSpendPlan({ month: "2027-01", today: TODAY, stored: { basis: "typed", amountMinor: 710_000 }, plannedIncomeMinor: 0, planRows: PLAN_ROWS, entries: [], usual: USUAL });
  assert.equal(plan.rails.planMinor, 310_000);
  assert.equal(plan.rails.perDayMinor, 10_000);
  assert.deepEqual(plan.rails.moneyVsMonth, { daysGoneShare: 0, spentShare: 0, differencePoints: 0 });
  // Entries of another month never count towards this one.
  const leaked = buildMonthSpendPlan({ month: "2027-01", today: TODAY, stored: { basis: "typed", amountMinor: 710_000 }, plannedIncomeMinor: 0, planRows: PLAN_ROWS, entries: DECEMBER, usual: USUAL });
  assert.equal(leaked.rails.spentMinor, 0);
});

// --- Review fixes (2026-12-18) ---------------------------------------------

test("a recurring expense claim under $500 from the employer is never the salary", () => {
  const entries = ["2026-08", "2026-09", "2026-10", "2026-11"].flatMap((month) => [
    timPay(`${month}-25`),
    timPay(`${month}-12`, 8_000, { description: "HARBOURLINE CLAIM" })
  ]);
  const [tim] = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM], entries }).people;
  assert.deepEqual({ amountMinor: tim.amountMinor, extraMinor: tim.extraMinor, matched: tim.matchedLastThree, date: tim.date }, { amountMinor: 600_000, extraMinor: 0, matched: true, date: "2026-11-25" });
});

test("pay that arrives twice a month is added up, not halved", () => {
  const entries = ["2026-08", "2026-09", "2026-10", "2026-11"].flatMap((month) => [timPay(`${month}-10`, 300_000), timPay(`${month}-25`, 300_000)]);
  const [tim] = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM], entries }).people;
  assert.deepEqual({ amountMinor: tim.amountMinor, extraMinor: tim.extraMinor, matched: tim.matchedLastThree, date: tim.date }, { amountMinor: 600_000, extraMinor: 0, matched: true, date: "2026-11-25" });
});

test("a 13th-month payment the same size as the salary is extra, not a second salary", () => {
  const entries = [...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10", "2026-11"]), timPay("2026-11-28", 600_000)];
  const [tim] = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM], entries }).people;
  assert.deepEqual({ amountMinor: tim.amountMinor, extraMinor: tim.extraMinor, matched: tim.matchedLastThree }, { amountMinor: 600_000, extraMinor: 600_000, matched: true });
});

test("after a job change only the current employer counts: the new one arrived, the old one dropped out", () => {
  const entries = [
    ...salaryMonths((date, amount) => timPay(date, amount, { description: "SALARY OLDCO HOLDINGS" }), "25", ["2026-08", "2026-09"], 550_000),
    timPay("2026-11-28", 700_000, { description: "SALARY NEWCO VENTURES" })
  ];
  const [tim] = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM], entries }).people;
  assert.deepEqual({ status: tim.status, amountMinor: tim.amountMinor, payers: tim.payers, matched: tim.matchedLastThree }, { status: "arrived", amountMinor: 700_000, payers: ["Newco Ventures"], matched: false });
});

test("money from another person of the household is never a salary, so the household never counts it twice", () => {
  const entries = [
    ...salaryMonths(timPay, "25", ["2026-08", "2026-09", "2026-10", "2026-11"]),
    ...["2026-08", "2026-09", "2026-10", "2026-11"].map((month) => entry(`${month}-26`, 100_000, { entryType: "income", categoryName: "Income", ownerName: "Joyce", description: "PAYNOW TRANSFER FROM TIM" })),
    ...["2026-08", "2026-09", "2026-10", "2026-11"].map((month) => entry(`${month}-27`, 80_000, { entryType: "income", categoryName: "Income", ownerName: "Joyce", description: "FAST PAYMENT", linkedTransfer: { id: "t", accountName: "UOB One" } }))
  ];
  const salaries = detectSalaries({ month: "2026-12", today: TODAY, people: [TIM, JOYCE], entries });
  assert.deepEqual(salaries.people.map((person) => [person.name, person.status, person.amountMinor]), [["Tim", "arrived", 600_000], ["Joyce", "none", 0]]);
  assert.equal(salaries.amountMinor, 600_000);
  // In Joyce's own view Tim is still household: still not a salary.
  const joyce = detectSalaries({ month: "2026-12", today: TODAY, people: [JOYCE], householdPeople: [TIM, JOYCE], entries });
  assert.equal(joyce.people[0].status, "none");
});

test("what usually comes in averages only months recorded from their first day", () => {
  const entries = [timPay("2026-10-25"), timPay("2026-11-25"), entry("2026-10-15", 1_000)];
  const options = fundingOptions({ month: "2026-12", today: TODAY, people: [TIM], entries, earliestEntryDate: "2026-10-15" });
  assert.deepEqual(options.usual, { amountMinor: 600_000, months: ["2026-11"] });
  const none = fundingOptions({ month: "2026-12", today: TODAY, people: [TIM], entries: [timPay("2026-11-25")], earliestEntryDate: "2026-11-25" });
  assert.equal(none.usual, null, "no complete month: no usual");
});

const DINNER_ROWS = [
  row("dining", "budget_buckets", "Dining", "Eating out", 60_000),
  row("anniversary", "planned_items", "Dining", "Anniversary dinner", 20_000, { planDate: "2026-12-28" })
];
const DINNER_ENTRIES = [entry("2026-12-10", 25_000, { categoryName: "Dining", description: "ORDINARY DINNER" })];

test("a bill is only paid by an entry that matches it: ordinary spending in its category stays everyday spending", () => {
  const plan = buildMonthSpendPlan({ month: "2026-12", today: TODAY, stored: { basis: "typed", amountMinor: 300_000 }, plannedIncomeMinor: 0, planRows: DINNER_ROWS, entries: DINNER_ENTRIES, usual: new Map() });
  assert.deepEqual(plan.categories.map((line) => [line.name, line.spentMinor, line.leftMinor]), [["Dining", 25_000, 35_000]]);
  const [bill] = plan.setAside.rows;
  assert.deepEqual({ covered: bill.coveredMinor, status: bill.status }, { covered: 0, status: "not_paid_yet" });
  assert.equal(plan.rails.spentMinor, 25_000);
  // The Month page's Dining line counts the same 25,000.
  const monthPage = derivePlanRowActuals(DINNER_ROWS, DINNER_ENTRIES, "household").find((item) => item.id === "dining");
  assert.equal(plan.categories[0].spentMinor, monthPage.actualMinor);

  // The dinner itself: $210 on the 27th matches it (within 10% and 7 days).
  const paid = buildMonthSpendPlan({ month: "2026-12", today: "2026-12-29", stored: { basis: "typed", amountMinor: 300_000 }, plannedIncomeMinor: 0, planRows: DINNER_ROWS, entries: [...DINNER_ENTRIES, entry("2026-12-27", 21_000, { categoryName: "Dining", description: "ANNIVERSARY" })], usual: new Map() });
  assert.deepEqual({ covered: paid.setAside.rows[0].coveredMinor, status: paid.setAside.rows[0].status, over: paid.setAside.rows[0].overMinor }, { covered: 20_000, status: "paid", over: 1_000 });
  assert.equal(paid.categories[0].spentMinor, 25_000);
  assert.equal(paid.rails.spentMinor, 26_000);
});

test("every line adds up to the everyday spent figure, a bill's overage as its own line", () => {
  const rows = [
    row("power", "planned_items", "Utilities", "SP bill", 15_000, { planDate: "2026-12-12", linkedEntryIds: ["sp"], actualEntryIds: ["sp"], actualMinor: 18_000 }),
    row("groceries", "budget_buckets", "Groceries", "Groceries", 60_000)
  ];
  const entries = [entry("2026-12-12", 18_000, { id: "sp", categoryName: "Utilities" }), entry("2026-12-03", 30_000), entry("2026-12-04", 7_000, { categoryName: "Transport" })];
  const plan = buildMonthSpendPlan({ month: "2026-12", today: TODAY, stored: { basis: "typed", amountMinor: 300_000 }, plannedIncomeMinor: 0, planRows: rows, entries, usual: new Map() });
  assert.equal(plan.billsOverMinor, 3_000);
  const lines = plan.categories.reduce((sum, line) => sum + line.spentMinor, 0) + plan.otherCategories.reduce((sum, line) => sum + line.spentMinor, 0) + plan.billsOverMinor;
  assert.equal(lines, plan.rails.spentMinor);
  assert.equal(plan.rails.spentMinor, 40_000);
});

test("a category's usual leaves out the entries that paid this month's bills", () => {
  const entries = ["2026-09", "2026-10", "2026-11"].flatMap((month) => [
    entry(`${month}-01`, 200_000, { categoryName: "Housing", description: "RENT" }),
    entry(`${month}-15`, 9_000, { categoryName: "Housing", description: "PLUMBER" }),
    entry(`${month}-03`, 30_000)
  ]);
  const bills = [{ categoryName: "Housing", plannedMinor: 200_000, dueDay: 1 }];
  const { usual } = categoryUsuals({ month: "2026-12", today: TODAY, entries, earliestEntryDate: "2026-08-01", bills });
  assert.equal(usual.get("housing").usualMinor, 9_000);
  assert.equal(usual.get("groceries").usualMinor, 30_000);
});

test("a saved basis read in another scope shows as the amount it was saved at", () => {
  const stored = { basis: "salaries", amountMinor: 600_000, scope: "direct" };
  const same = buildMonthSpendPlan({ month: "2026-12", today: TODAY, scope: "direct", stored, plannedIncomeMinor: 0, planRows: [], entries: [], usual: new Map() });
  assert.deepEqual(same.funding, { source: "salaries", amountMinor: 600_000 });
  const other = buildMonthSpendPlan({ month: "2026-12", today: TODAY, scope: "direct_plus_shared", stored, plannedIncomeMinor: 0, planRows: [], entries: [], usual: new Map() });
  assert.deepEqual(other.funding, { source: "typed", amountMinor: 600_000 });
});
