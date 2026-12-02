// Retiring the two subscription categories (owner decision, 2026-12-02):
// where each payee's charges go, and what happens to the plan's lines, as the
// Settings proposal shows it and the server writes it. Pure.
import assert from "node:assert/strict";
import test from "node:test";

import {
  APPS_AND_SOFTWARE,
  guessHome,
  isRetiredSubscriptionCategory,
  moveFingerprint,
  moveRewardRuleNames,
  planRetiredMove,
  splitByWeights
} from "../src/domain/retired-subscription-categories.ts";

const HOUSEHOLD = ["Entertainment", "Church", "Public Transport", "Shopping", "Apps and software", "Bills", "Food & Drinks"];

test("each payee goes where its money is for, and one with no home goes to Apps and software", () => {
  const cases = [
    ["NETFLIX.COM LOS GATOS NL", "Entertainment"],
    ["HBO GO SG", "Entertainment"],
    ["GOOGLE*YOUTUBEPREMIUM G.CO/HELPPAY#", "Entertainment"],
    ["DISNEY PLUS", "Entertainment"],
    ["SPOTIFY SINGAPORE", "Entertainment"],
    ["JOSEPHPRINCE.COM SG", "Church"],
    ["ANYWHEEL SG", "Public Transport"],
    ["HELLO RIDE SG", "Public Transport"],
    ["Amazon Prime*2K4LH81Q3 Amzn.com/billWA", "Shopping"],
    ["APPLE.COM/BILL ITUNES.COM SG", APPS_AND_SOFTWARE],
    ["OPENAI *CHATGPT SUBSCR", APPS_AND_SOFTWARE],
    ["CURSOR.COM AI POWERED IDE", APPS_AND_SOFTWARE],
    ["CAPCUT SINGAPORE", APPS_AND_SOFTWARE],
    ["CLOUDFLARE SAN FRANCISCO", APPS_AND_SOFTWARE],
    ["GOOGLE *Google One g.co/helppay#", APPS_AND_SOFTWARE],
    ["NOTION LABS INC", APPS_AND_SOFTWARE]
  ];
  for (const [description, home] of cases) {
    assert.equal(guessHome(description, HOUSEHOLD), home, description);
  }
  // A home the household does not have (it deleted Church): Apps and software.
  assert.equal(guessHome("JOSEPHPRINCE.COM SG", HOUSEHOLD.filter((name) => name !== "Church")), APPS_AND_SOFTWARE);
  // Shared bikes go to Public Transport; a household without it gets Apps
  // and software, never a guess such as Taxi.
  for (const bikes of ["ANYWHEEL SG", "HELLO RIDE SG", "ANYWHERE SG"]) {
    assert.equal(guessHome(bikes, HOUSEHOLD), "Public Transport", bikes);
    assert.equal(guessHome(bikes, [...HOUSEHOLD.filter((name) => name !== "Public Transport"), "Taxi"]), APPS_AND_SOFTWARE, bikes);
  }
  // The household's own spelling of a home is kept.
  assert.equal(guessHome("NETFLIX.COM", ["entertainment"]), "entertainment");
});

test("only the two old names count as retired, in any case", () => {
  assert.equal(isRetiredSubscriptionCategory("Subscriptions MO"), true);
  assert.equal(isRetiredSubscriptionCategory(" subscriptions yr "), true);
  assert.equal(isRetiredSubscriptionCategory("Subscriptions"), false);
  assert.equal(isRetiredSubscriptionCategory("Apps and software"), false);
  assert.equal(isRetiredSubscriptionCategory(null), false);
});

test("an amount splits by weights to the cent and always adds back", () => {
  assert.deepEqual(splitByWeights(10_000, new Map([["Entertainment", 1], ["Apps and software", 2]])), [
    { categoryName: "Apps and software", plannedMinor: 6_667 },
    { categoryName: "Entertainment", plannedMinor: 3_333 }
  ]);
  const odd = splitByWeights(101, new Map([["A", 1], ["B", 1], ["C", 1]]));
  assert.equal(odd.reduce((sum, part) => sum + part.plannedMinor, 0), 101);
  assert.deepEqual(odd.map((part) => part.plannedMinor), [34, 34, 33]);
  // Nothing to weigh by: nothing.
  assert.deepEqual(splitByWeights(500, new Map([["A", 0]])), []);
});

const destinations = { "NETFLIX COM": "Entertainment", "APPLE COM BILL ITUNES COM SG": APPS_AND_SOFTWARE, "SPOTIFY SINGAPORE": "Entertainment", "AMAZON PRIME": "Shopping" };
const destinationOf = (key) => destinations[key] ?? APPS_AND_SOFTWARE;

test("plan lines: a matched line follows its charges, others follow the month's charges, an empty month goes to Apps and software", () => {
  const weights = [
    // March: Tim's Netflix $18.98 and Apple $4.48; Serene's Spotify $11.98.
    { month: "2026-03", personId: "tim", payeeKey: "NETFLIX COM", amountMinor: 1_898 },
    { month: "2026-03", personId: "tim", payeeKey: "APPLE COM BILL ITUNES COM SG", amountMinor: 448 },
    { month: "2026-03", personId: "serene", payeeKey: "SPOTIFY SINGAPORE", amountMinor: 1_198 },
    // April: Amazon Prime, Serene's, once a year.
    { month: "2026-04", personId: "serene", payeeKey: "AMAZON PRIME", amountMinor: 4_900 }
  ];
  const lines = [
    // Matched to the Netflix charge: all of it to Entertainment.
    { id: "l-netflix", month: "2026-03", personId: "tim", categoryName: "Subscriptions MO", label: "Netflix", plannedMinor: 1_898, linked: [{ payeeKey: "NETFLIX COM", amountMinor: 1_898 }] },
    // Tim's budget for the rest: by Tim's own charges that month (Netflix and Apple).
    { id: "l-tim", month: "2026-03", personId: "tim", categoryName: "Subscriptions MO", label: "Subscriptions", plannedMinor: 3_000, linked: [] },
    // Serene's yearly line in April: her Amazon Prime.
    { id: "l-yearly", month: "2026-04", personId: "serene", categoryName: "Subscriptions YR", label: "Yearly", plannedMinor: 5_000, linked: [] },
    // A person with no charges that month: the household's charges.
    { id: "l-joint", month: "2026-04", personId: null, categoryName: "Subscriptions MO", label: "Joint", plannedMinor: 1_000, linked: [] },
    // A month with a line and no charges at all.
    { id: "l-empty", month: "2026-05", personId: "tim", categoryName: "Subscriptions MO", label: "Subscriptions", plannedMinor: 2_500, linked: [] }
  ];
  const { lines: results, months } = planRetiredMove(lines, weights, destinationOf);
  assert.deepEqual(results, [
    { id: "l-netflix", month: "2026-03", parts: [{ categoryName: "Entertainment", plannedMinor: 1_898 }] },
    // 3000 × 448/2346 = 572.89 → 573; 3000 × 1898/2346 = 2427.11 → 2427.
    { id: "l-tim", month: "2026-03", parts: [{ categoryName: "Apps and software", plannedMinor: 573 }, { categoryName: "Entertainment", plannedMinor: 2_427 }] },
    { id: "l-yearly", month: "2026-04", parts: [{ categoryName: "Shopping", plannedMinor: 5_000 }] },
    { id: "l-joint", month: "2026-04", parts: [{ categoryName: "Shopping", plannedMinor: 1_000 }] },
    { id: "l-empty", month: "2026-05", parts: [{ categoryName: "Apps and software", plannedMinor: 2_500 }] }
  ]);
  assert.deepEqual(months, [
    { month: "2026-03", before: [{ categoryName: "Subscriptions MO", plannedMinor: 4_898 }], after: [{ categoryName: "Entertainment", plannedMinor: 4_325 }, { categoryName: "Apps and software", plannedMinor: 573 }] },
    { month: "2026-04", before: [{ categoryName: "Subscriptions YR", plannedMinor: 5_000 }, { categoryName: "Subscriptions MO", plannedMinor: 1_000 }], after: [{ categoryName: "Shopping", plannedMinor: 6_000 }] },
    { month: "2026-05", before: [{ categoryName: "Subscriptions MO", plannedMinor: 2_500 }], after: [{ categoryName: "Apps and software", plannedMinor: 2_500 }] }
  ]);
  // Every month's plan total is the same before and after.
  for (const month of months) {
    const total = (parts) => parts.reduce((sum, part) => sum + part.plannedMinor, 0);
    assert.equal(total(month.after), total(month.before), month.month);
  }
});

test("a matched line stays one line and goes where most of its charges' money goes", () => {
  const lines = [
    { id: "both", month: "2026-03", personId: "tim", categoryName: "Subscriptions MO", label: "Apple and Netflix", plannedMinor: 2_500, linked: [
      { payeeKey: "NETFLIX COM", amountMinor: 1_898 },
      { payeeKey: "APPLE COM BILL ITUNES COM SG", amountMinor: 448 }
    ] },
    // Matched to a charge already filed elsewhere: the line follows it there.
    { id: "elsewhere", month: "2026-03", personId: "tim", categoryName: "Subscriptions YR", label: "Mobile", plannedMinor: 3_890, linked: [
      { payeeKey: "SINGTEL", amountMinor: 3_890, categoryName: "Bills" }
    ] }
  ];
  const { lines: results } = planRetiredMove(lines, [], destinationOf);
  assert.deepEqual(results.map((line) => [line.id, line.parts]), [
    ["both", [{ categoryName: "Entertainment", plannedMinor: 2_500 }]],
    ["elsewhere", [{ categoryName: "Bills", plannedMinor: 3_890 }]]
  ]);
});

test("a changed destination moves the plan with it", () => {
  const weights = [{ month: "2026-03", personId: "tim", payeeKey: "NETFLIX COM", amountMinor: 1_898 }];
  const lines = [{ id: "l", month: "2026-03", personId: "tim", categoryName: "Subscriptions MO", label: "TV", plannedMinor: 2_000, linked: [] }];
  const moved = planRetiredMove(lines, weights, () => "Bills");
  assert.deepEqual(moved.lines[0].parts, [{ categoryName: "Bills", plannedMinor: 2_000 }]);
});

test("the fingerprint changes when an entry or a plan line changes, and not when the order does", () => {
  const entries = [{ id: "e1", categoryId: "mo" }, { id: "e2", categoryId: "yr" }];
  const lines = [{ id: "p1", plannedMinor: 500, categoryName: "Subscriptions MO" }];
  const base = moveFingerprint(entries, lines);
  assert.equal(moveFingerprint([...entries].reverse(), lines), base);
  assert.notEqual(moveFingerprint([...entries, { id: "e3", categoryId: "mo" }], lines), base);
  assert.notEqual(moveFingerprint([{ id: "e1", categoryId: "yr" }, entries[1]], lines), base);
  assert.notEqual(moveFingerprint(entries, [{ ...lines[0], plannedMinor: 600 }]), base);
});

test("a card's reward rules name Apps and software where they named an old category, once, and nothing else changes", () => {
  const rules = {
    unit: "miles", baseRate: 0.4, presetKey: "uob-ladys",
    bonuses: [{ id: "chosen", categories: ["Subscriptions MO", "Apps and software", "Food & Drinks"], exceptCategories: ["Subscriptions YR"], rate: 4 }],
    excludedCategories: ["Tax", "subscriptions yr"]
  };
  assert.deepEqual(moveRewardRuleNames(rules), {
    ...rules,
    bonuses: [{ id: "chosen", categories: ["Apps and software", "Food & Drinks"], exceptCategories: ["Apps and software"], rate: 4 }],
    excludedCategories: ["Tax", "Apps and software"]
  });
  // Rules that name neither: nothing to write.
  assert.equal(moveRewardRuleNames({ bonuses: [{ categories: ["Shopping"], exceptCategories: [] }], excludedCategories: ["Tax"] }), null);
  assert.equal(moveRewardRuleNames(null), null);
});
