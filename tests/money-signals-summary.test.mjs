// Summary's check-in signals: each fires with its numbers and the approved
// wording, and stays silent when its condition is not met.
import assert from "node:assert/strict";
import test from "node:test";

import { formatCurrencyMinor } from "../src/domain/split-currency.ts";
import {
  anniversaryTrivia,
  buildSummarySignals,
  categoryCreepSignal,
  categoryFractionTrivia,
  chineseNewYearSignal,
  cushionSignal,
  keepRateSignal,
  lastYearTopTrivia,
  monthsUnderPlanSignal,
  sameSeasonSignal,
  spendingAboveIncomeSignal,
  subscriptionsSignal,
  yearRecapTrivia
} from "../src/domain/money-signals/summary-signals.ts";
import { statementGapSignal } from "../src/domain/money-signals/shared-signals.ts";

const sgd = (minor) => formatCurrencyMinor(minor, "SGD");
const facts = (signal) => signal.phrasings.map((phrasing) => phrasing.fact);

function month(key, { income = 1_000_000, spend = 600_000, plan = 700_000 } = {}) {
  return { month: key, plannedIncomeMinor: income, actualIncomeMinor: income, estimatedExpensesMinor: plan, realExpensesMinor: spend };
}

const RANGE = ["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"];

function input(overrides = {}) {
  return {
    audience: "household",
    viewLabel: "Household",
    today: "2026-09-27",
    focusMonth: "",
    months: RANGE.map((key) => month(key)),
    categoryShareByMonth: [],
    accountPills: [],
    accountKinds: {},
    availableMonths: RANGE,
    formatMoney: sgd,
    ...overrides
  };
}

test("statement gap: the wallet furthest from its statement, named for the view", () => {
  const pills = [
    { accountId: "acct-uob", accountName: "UOB One Account", ownerLabel: "Serene", reconciliationStatus: "matched", latestCheckpointDeltaMinor: 0 },
    { accountId: "acct-ocbc-365", accountName: "OCBC 365 Card", ownerLabel: "Serene", reconciliationStatus: "mismatch", latestCheckpointMonth: "2026-07", latestCheckpointDeltaMinor: -4_280 },
    { accountId: "acct-citi", accountName: "Citi Cash Back Card", ownerLabel: "Ethan", reconciliationStatus: "mismatch", latestCheckpointMonth: "2026-07", latestCheckpointDeltaMinor: 1_000 }
  ];
  const household = statementGapSignal({ accountPills: pills, audience: "household", viewLabel: "Household", formatMoney: sgd });
  assert.equal(household.key, "statement-gap:acct-ocbc-365");
  assert.equal(household.kind, "quick_fix");
  assert.equal(household.weight, 4_280);
  assert.deepEqual(facts(household), [
    "Serene's OCBC 365 Card statement differs from what's recorded here by $42.80.",
    "The July statement for Serene's OCBC 365 Card is $42.80 different from what's recorded here.",
    "Serene's OCBC 365 Card doesn't match its bank statement yet: the two are $42.80 apart.",
    "There's a $42.80 difference between Serene's OCBC 365 Card statement and what's recorded here."
  ]);
  assert.equal(household.phrasings[0].think, "The statement is the bank's own monthly list of payments. A gap like this is usually one payment missing here or recorded twice.");
  assert.deepEqual(household.action, { id: "review-statement", label: "Compare with the statement" });
  assert.deepEqual(household.sorted, { fact: "Sorted: Serene's OCBC 365 Card now matches its bank statement.", think: "The totals here for that account now agree with the bank." });

  // On Summary the statement gap keeps its Quick fix rank.
  assert.equal(household.yieldsToBiggerQuestion, undefined);

  const serene = statementGapSignal({ accountPills: pills, audience: "person", viewLabel: "Serene", formatMoney: sgd });
  assert.equal(facts(serene)[0], "Your OCBC 365 Card statement differs from what's recorded here by $42.80.");
  assert.equal(facts(serene)[2], "Your OCBC 365 Card doesn't match its bank statement yet: the two are $42.80 apart.");

  // Matched wallets, or a mismatch of zero, say nothing.
  assert.equal(statementGapSignal({ accountPills: [pills[0], { ...pills[1], latestCheckpointDeltaMinor: 0 }], audience: "household", viewLabel: "Household", formatMoney: sgd }), null);
  assert.equal(statementGapSignal({ accountPills: null, audience: "household", viewLabel: "Household", formatMoney: sgd }), null);
});

test("spending above income: three or more complete months in a row", () => {
  const months = RANGE.map((key, index) => month(key, index >= 8 ? { income: 500_000, spend: 620_000 } : {}));
  // Jun, Jul, Aug spent above income; Sep is in progress and not counted.
  const signal = spendingAboveIncomeSignal(input({ months }));
  assert.equal(signal.kind, "bigger_question");
  assert.equal(signal.weight, 360_000);
  assert.deepEqual(facts(signal), [
    "Spending has been higher than income for 3 months in a row.",
    "For 3 months in a row, more went out than came in: $3,600.00 more in all.",
    "In each of the last 3 months, spending was higher than income. Together that's $3,600.00 more out than in."
  ]);
  assert.equal(signal.phrasings[0].think, "Changing one category is easier than changing everything. Which one matters least to you?");

  // Two months is not a pattern; a range with no income at all says nothing.
  assert.equal(spendingAboveIncomeSignal(input({ months: RANGE.map((key, index) => month(key, index >= 9 ? { income: 500_000, spend: 620_000 } : {})) })), null);
  assert.equal(spendingAboveIncomeSignal(input({ months: RANGE.map((key) => month(key, { income: 0 })) })), null);
});

function shares(byMonth) {
  return Object.entries(byMonth).map(([key, data]) => ({ month: key, data: Object.entries(data).map(([label, valueMinor]) => ({ label, valueMinor, entryCount: 10 })) }));
}

test("category creep: risen several months in a row and well above its average", () => {
  const dining = { "2025-10": 42_000, "2025-11": 41_000, "2025-12": 43_000, "2026-01": 40_000, "2026-02": 42_000, "2026-03": 41_000, "2026-04": 43_000, "2026-05": 42_000, "2026-06": 44_000, "2026-07": 50_000, "2026-08": 60_000, "2026-09": 70_000 };
  const byMonth = Object.fromEntries(Object.entries(dining).map(([key, value]) => [key, { "Food & Drinks": value, Savings: value * 3, Groceries: 50_000 }]));
  // Aug is the latest complete month: 3 rises (May→Jun→Jul→Aug).
  const signal = categoryCreepSignal(input({ categoryShareByMonth: shares(byMonth) }));
  assert.equal(signal.key, "category-creep:Food & Drinks");
  assert.equal(signal.kind, "worth_a_look");
  assert.deepEqual(facts(signal), [
    "Food & Drinks spending has gone up 3 months in a row. The latest month was $172 more than its average over the 10 months before.",
    "Food & Drinks spending was $172 more than in a typical month, after going up 3 months in a row.",
    "3 months ago, Food & Drinks spending was $420 for the month. It has gone up every month since, to $600."
  ]);
  assert.equal(signal.phrasings[0].think, "Rises like this often happen without anyone choosing them. If it's spending you enjoy, it can stay. It just helps to choose it.");

  // Savings rising is not lifestyle creep; a flat category says nothing.
  const flat = Object.fromEntries(RANGE.map((key) => [key, { "Food & Drinks": 42_000 }]));
  assert.equal(categoryCreepSignal(input({ categoryShareByMonth: shares(flat) })), null);
  const onlySavings = Object.fromEntries(Object.entries(dining).map(([key, value]) => [key, { Savings: value * 3 }]));
  assert.equal(categoryCreepSignal(input({ categoryShareByMonth: shares(onlySavings) })), null);
});

// The Subscriptions and bills card's answer (GET /api/repeating-charges
// `months`), as Money insights reads it.
const card = (months, fromMonth = "2025-09", toMonth = "2026-09") => ({
  viewId: "household", scope: "direct_plus_shared", fromMonth, toMonth,
  months: Object.entries(months).map(([month, amountMinor]) => ({ month, amountMinor, ids: [`e-${month}-1`, `e-${month}-2`] }))
});

test("subscriptions and bills: the card's month total at its yearly and daily cost, opening exactly its charges", () => {
  const repeating = card({ "2026-08": 7_609, "2026-09": 7_609 });
  const signal = subscriptionsSignal(input({ repeating }));
  assert.equal(signal.weight, 91_308);
  assert.equal(signal.numbers.primaryMinor, 7_609);
  assert.deepEqual(facts(signal), [
    "Subscriptions and bills came to $76.09 in August. That's about $913 a year.",
    "About $913 a year goes on subscriptions and bills. Is there one you no longer need?",
    "Your subscriptions and bills cost about $2.50 a day."
  ]);
  assert.equal(signal.phrasings[0].think, "Automatic payments are easy to stop noticing. Looking at each one's yearly cost makes it easier to judge.");
  assert.equal(signal.phrasings[1].think, "Automatic payments are easy to stop noticing.");
  // It opens exactly the card's charges that month.
  assert.deepEqual(signal.basis.entries, { entryIds: ["e-2026-08-1", "e-2026-08-2"], month: "2026-08" });
  assert.deepEqual(signal.basis.lines.map((line) => line.label), ["Subscriptions and bills in August 2026", "Subscriptions and bills in July 2026", "A year at this month's amount"]);
  // A focused month speaks about that month.
  assert.match(facts(subscriptionsSignal(input({ focusMonth: "2026-09", repeating })))[0], /in September/);
  // Nothing that month, no card answer yet, or a month the answer does not cover: silent.
  assert.equal(subscriptionsSignal(input({ repeating: card({ "2026-09": 7_609 }) })), null);
  assert.equal(subscriptionsSignal(input({})), null);
  assert.equal(subscriptionsSignal(input({ repeating: card({ "2026-08": 7_609 }, "2026-09", "2026-10") })), null);
  // A category named "Subscriptions" no longer counts by its name.
  assert.equal(subscriptionsSignal(input({ categoryShareByMonth: shares({ "2026-08": { Subscriptions: 7_609 } }) })), null);
});

test("months under plan: most of the last 12 complete months", () => {
  const months = RANGE.map((key, index) => month(key, index === 9 ? { spend: 1_012_814, plan: 700_000 } : { spend: 600_000, plan: 700_000 }));
  const signal = monthsUnderPlanSignal(input({ months }));
  assert.equal(signal.kind, "going_well");
  assert.deepEqual(facts(signal), [
    "In 10 of the last 11 months, spending stayed at or below what you planned.",
    "Spending stayed within what you planned in 10 of the last 11 months, $10,000.00 under in all.",
    "Across 10 of the last 11 months, spending came to $10,000.00 less than planned."
  ]);
  assert.equal(signal.phrasings[0].think, "Keeping to the plan most months matters more than any single month. It means your plans fit how you really spend.");
  const mostlyOver = RANGE.map((key, index) => month(key, index % 2 ? { spend: 800_000 } : {}));
  assert.equal(monthsUnderPlanSignal(input({ months: mostlyOver })), null);
  assert.equal(monthsUnderPlanSignal(input({ months: RANGE.map((key) => month(key, { plan: 0 })) })), null);
});

test("keep rate: the share of income kept, with the amount beside the percentage", () => {
  const signal = keepRateSignal(input());
  assert.equal(signal.kind, "long_view");
  assert.deepEqual(facts(signal), [
    "Over the last 11 months, the household kept 40% of what came in: $44,000.00 that wasn't spent.",
    "Of every $10 that came in over the last 11 months, about $4 was kept (not spent).",
    "$44,000.00 of what came in over the last 11 months wasn't spent. One expensive month barely changes that.",
    "Left over after spending in the last 11 months: $44,000.00, about 40% of what came in."
  ]);
  assert.equal(signal.phrasings[0].think, "One expensive month barely changes a figure like this. That makes it a fair measure of how things are going.");
  assert.match(facts(keepRateSignal(input({ audience: "person", viewLabel: "Ethan" })))[0], /^Over the last 11 months, you kept 40%/);
  // The "of every $10" line keeps its cents: 18% kept is $1.80.
  assert.equal(facts(keepRateSignal(input({ months: RANGE.map((key) => month(key, { spend: 820_000 })) })))[1], "Of every $10 that came in over the last 11 months, about $1.80 was kept (not spent).");
  // Under half a percent kept rounds to $0 in $10, so that line is left out.
  const barely = keepRateSignal(input({ months: RANGE.map((key) => month(key, { spend: 999_000 })) }));
  assert.equal(barely.phrasings.length, 3);
  assert.ok(facts(barely).every((fact) => !fact.startsWith("Of every")));
  // Nothing kept, or no income: silent.
  assert.equal(keepRateSignal(input({ months: RANGE.map((key) => month(key, { spend: 1_100_000 })) })), null);
  assert.equal(keepRateSignal(input({ months: RANGE.map((key) => month(key, { income: 0 })) })), null);
});

test("cushion: bank accounts only, against the range's usual spending", () => {
  const pills = [
    { accountId: "bank-1", accountName: "OCBC 360 Account", balanceMinor: 9_000_000 },
    { accountId: "bank-2", accountName: "POSB Joint Account", balanceMinor: 3_600_000 },
    { accountId: "card-1", accountName: "Citi Cash Back Card", balanceMinor: -250_000 }
  ];
  const kinds = { "bank-1": "bank", "bank-2": "bank", "card-1": "credit_card" };
  const signal = cushionSignal(input({ accountPills: pills, accountKinds: kinds }));
  assert.equal(signal.kind, "long_view");
  assert.deepEqual(facts(signal), [
    "Your bank balances would cover about 21 months of what you usually spend (about $6,000 a month).",
    "At your usual spending of about $6,000 a month, the money in your bank accounts would last about 21 months.",
    "$126,000 in your bank accounts is about 21 months of spending, at your usual $6,000 a month.",
    "Your bank accounts hold $126,000. At about $6,000 a month of spending, that is about 21 months."
  ]);
  // A plain fact: no think line, no caveat sentence after it.
  assert.ok(signal.phrasings.every((phrasing) => phrasing.think === "" && phrasing.thinks.length === 0));
  assert.deepEqual(signal.basis.lines, [
    { label: "Bank balances", amountMinor: 12_600_000 },
    { label: "Usual spending a month", amountMinor: 600_000 },
    { label: "Months it would cover", text: "21" }
  ]);
  // No bank balance, only cards, or no spending: silent.
  assert.equal(cushionSignal(input({ accountPills: [pills[2]], accountKinds: kinds })), null);
  assert.equal(cushionSignal(input({ accountPills: pills, accountKinds: {} })), null);
  assert.equal(cushionSignal(input({ accountPills: pills, accountKinds: kinds, months: RANGE.map((key) => month(key, { spend: 0 })) })), null);
});

test("same season: only when last year's month is already in the range", () => {
  const months = [month("2025-08", { spend: 651_230 }), ...RANGE.map((key) => month(key, key === "2026-08" ? { spend: 542_230 } : {}))];
  const signal = sameSeasonSignal(input({ months }));
  assert.deepEqual(facts(signal), [
    "Spending in August 2026 was about $1,090 lower than in August 2025.",
    "Compared with the same month a year earlier, August 2026 spending was about $1,090 lower.",
    "Spending in August 2025: $6,512.30. A year later, in August 2026: $5,422.30."
  ]);
  assert.equal(signal.phrasings[0].think, "The same month a year earlier is the fair comparison, because holidays, bonuses and school terms line up.");
  // No August 2025 in a 12-month range: silent (no extra month is fetched).
  assert.equal(sameSeasonSignal(input()), null);
  // The month in progress is never compared.
  assert.equal(sameSeasonSignal(input({ months: [month("2025-09"), ...months], focusMonth: "2026-09" })), null);
});

test("Chinese New Year: last year's festive month, in the month before or of the new year", () => {
  const months = [month("2026-02", { spend: 812_300 }), month("2026-12"), month("2027-01")];
  const signal = chineseNewYearSignal(input({ today: "2027-01-12", months }));
  assert.equal(signal.key, "chinese-new-year:2027");
  assert.equal(signal.moment, true);
  assert.equal(facts(signal)[0], "Chinese New Year falls in February. Last year it fell in February 2026, when spending came to $8,123.00.");
  assert.equal(chineseNewYearSignal(input({ today: "2026-09-27", months })), null);
  assert.equal(chineseNewYearSignal(input({ today: "2027-01-12", months: [month("2026-12")] })), null);
});

test("trivia: a category as a plain fraction, last year's top category, a year recap and an anniversary", () => {
  const byMonth = {
    "2025-08": { Travel: 300_000, Groceries: 50_000 },
    "2026-08": { Groceries: 72_600, Housing: 30_000, "Food & Drinks": 60_000, Transport: 50_000, Travel: 40_000, Shopping: 40_000, Utilities: 30_000, Health: 20_000, Other: 257_400 }
  };
  const months = [month("2025-08"), ...RANGE.map((key) => month(key))];
  const fraction = categoryFractionTrivia(input({ categoryShareByMonth: shares(byMonth), months }));
  assert.equal(fraction.kind, "just_for_fun");
  // Other is the largest here, but "went to other" says nothing: Groceries
  // at 12.1% is about one in every eight dollars.
  assert.deepEqual(facts(fraction), ["About one in every eight dollars spent in August went on groceries."]);
  // A loan is not a fun fact: the next category is used.
  assert.deepEqual(facts(categoryFractionTrivia(input({ categoryShareByMonth: shares({ "2026-08": { Loans: 40_000, Dining: 35_000, Groceries: 25_000 } }) }))), ["About one in every three dollars spent in August went on dining."]);
  // More than half in one category is not "one in every N".
  assert.equal(categoryFractionTrivia(input({ categoryShareByMonth: shares({ "2026-08": { Travel: 90_000, Groceries: 10_000 } }) })), null);

  assert.deepEqual(facts(lastYearTopTrivia(input({ categoryShareByMonth: shares(byMonth) }))), ["A year ago, in August 2025, you spent more on Travel than on any other category."]);
  assert.equal(lastYearTopTrivia(input({ categoryShareByMonth: shares({ "2026-08": { Groceries: 1 } }) })), null);

  const recapShares = shares({ "2026-01": { Groceries: 50_000 }, "2026-02": { Groceries: 50_000, Travel: 10_000 }, "2026-03": { Travel: 20_000 } });
  // A moment only for a range that ends in December, so at most one
  // period in any twelve.
  const toDecember = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"].map((key) => month(key));
  const recap = yearRecapTrivia(input({ today: "2027-01-05", months: toDecember, categoryShareByMonth: recapShares }));
  assert.deepEqual(facts(recap), ["2026 in numbers: 40 costs recorded, and more went on Groceries than on anything else."]);
  assert.equal(recap.moment, true);
  assert.equal(yearRecapTrivia(input({ today: "2026-12-05", categoryShareByMonth: recapShares })), null);
  assert.equal(yearRecapTrivia(input({ today: "2027-01-05", months: toDecember, categoryShareByMonth: recapShares.slice(0, 2) })), null);

  assert.deepEqual(facts(anniversaryTrivia(input({ availableMonths: ["2025-09", "2025-10"] }))), ["A year of Monie's Map: your records here begin in September 2025."]);
  assert.equal(anniversaryTrivia(input({ availableMonths: ["2025-10"] })), null);
  // Only on a range that ends this month.
  assert.equal(anniversaryTrivia(input({ today: "2026-10-02", availableMonths: ["2025-10"] })), null);
});

test("buildSummarySignals returns only the signals that fire", () => {
  const signals = buildSummarySignals(input());
  assert.deepEqual(signals.filter((signal) => signal.kind !== "just_for_fun").map((signal) => signal.key), ["months-under-plan", "keep-rate"]);
  // Twelve identical months tie for biggest, quietest and busiest, so only
  // the trivia that needs no winner fires.
  assert.deepEqual(signals.filter((signal) => signal.kind === "just_for_fun").map((signal) => signal.triviaType), ["average-month", "daily-average", "range-total", "income-months"]);
});
