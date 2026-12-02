// "$48 of this repeats" on a plan line (owner decision, 2026-12-02, stage 2):
// which of a month's listed repeating charges a plan line shows, from the
// engine (planRepeatingCharges) to the line (repeatsByPlanLine). Pure; today
// is fixed. Information only: nothing here changes a planned amount.
import assert from "node:assert/strict";
import test from "node:test";

import { findRepeatingCharges, planRepeatingCharges } from "../src/domain/repeating-charges.ts";
import { repeatsByPlanLine, repeatsWords } from "../src/client/plan-repeats-model.js";
import { monthMessages } from "../src/client/copy/en-SG-month.js";
import { planStudioCopy } from "../src/client/copy/plan-studio-copy.js";

const TODAY = "2026-11-10";
let counter = 0;
const row = (date, description, amountMinor, categoryName) => ({
  ids: [`p${(counter += 1)}`], date, description, amountMinor, accountId: "citi", categoryName, entryType: "expense", isForeign: false
});
const monthly = (description, amount, day, categoryName, months) => months.map((month) => row(`${month}-${String(day).padStart(2, "0")}`, description, amount, categoryName));
const MONTHS = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10"];

function household(extraRows = []) {
  const rows = [
    // Charged on the 5th, already in November.
    ...monthly("SINGTEL MOBILE", 3890, 5, "Bills", [...MONTHS, "2026-11"]),
    // On the 18th: still to come in November, inside Coming up's 30 days.
    ...monthly("STARHUB FIBRE", 4990, 18, "Bills", MONTHS),
    // Netflix and Spotify share a category.
    ...monthly("NETFLIX.COM", 1898, 9, "Entertainment", [...MONTHS, "2026-11"]),
    ...monthly("SPOTIFY", 1198, 7, "Entertainment", [...MONTHS, "2026-11"]),
    // Stopped in August: never "due".
    ...monthly("ANYTIME FITNESS", 8800, 1, "Health", ["2026-04", "2026-05", "2026-06", "2026-07"]),
    ...extraRows
  ];
  return findRepeatingCharges({ today: TODAY, rows, accountLatestDate: { citi: "2026-11-09" } });
}

test("the month's recorded charges by their category, and ones Coming up places in it at their latest amount", () => {
  const result = household();
  const parts = planRepeatingCharges(result, "2026-11", TODAY);
  assert.deepEqual(parts.map(({ seriesKey, category, amountMinor, month, expected }) => [seriesKey, category, amountMinor, month, expected]), [
    ["SINGTEL MOBILE|monthly", "Bills", 3890, "2026-11", false],
    ["STARHUB FIBRE|monthly", "Bills", 4990, "2026-10", true],
    ["NETFLIX COM|monthly", "Entertainment", 1898, "2026-11", false],
    ["SPOTIFY|monthly", "Entertainment", 1198, "2026-11", false]
  ]);
  const starhub = result.series.find((series) => series.seriesKey === "STARHUB FIBRE|monthly");
  assert.deepEqual(parts[1].ids, starhub.latest.ids, "a charge still to come opens its latest recorded charge");
  // Stopped: not due at all, not even in a month it used to come.
  assert.equal(parts.some((part) => part.seriesKey.startsWith("ANYTIME")), false);
});

test("never further ahead than Coming up, and a past month is what was recorded", () => {
  const result = household();
  // December's 18th is beyond 30 days from 10 Nov; the 5th, 7th and 9th are in it.
  const december = planRepeatingCharges(result, "2026-12", TODAY);
  assert.deepEqual(december.map((part) => part.seriesKey).sort(), ["NETFLIX COM|monthly", "SINGTEL MOBILE|monthly", "SPOTIFY|monthly"]);
  assert.ok(december.every((part) => part.expected));
  assert.deepEqual(planRepeatingCharges(result, "2027-03", TODAY), []);
  const august = planRepeatingCharges(result, "2026-08", TODAY);
  assert.ok(august.every((part) => !part.expected));
  assert.equal(august.find((part) => part.seriesKey === "STARHUB FIBRE|monthly").amountMinor, 4990);
  // Might repeat is never counted.
  const twice = household(monthly("DISNEY PLUS", 1198, 20, "Entertainment", ["2026-09", "2026-10"]));
  assert.equal(planRepeatingCharges(twice, "2026-11", TODAY).some((part) => part.seriesKey.startsWith("DISNEY")), false);
});

test("a category's only plan line shows all of it; lines that share a category show only what each matched", () => {
  const result = household();
  const parts = planRepeatingCharges(result, "2026-11", TODAY);
  const netflixId = result.series.find((series) => series.seriesKey === "NETFLIX COM|monthly").latest.ids[0];
  const lines = repeatsByPlanLine([
    { id: "bills", categoryName: "Bills", actualEntryIds: [] },
    { id: "netflix", categoryName: "Entertainment", actualEntryIds: [netflixId] },
    { id: "spotify", categoryName: "Entertainment", actualEntryIds: [] },
    { id: "groceries", categoryName: "Groceries", actualEntryIds: [] }
  ], parts, "2026-11");
  assert.deepEqual(lines.get("bills"), {
    amountMinor: 3890 + 4990,
    ids: [...parts[0].ids, ...parts[1].ids],
    period: "2026-10:2026-11"
  });
  assert.deepEqual(lines.get("netflix"), { amountMinor: 1898, ids: [netflixId], period: "2026-11:2026-11" });
  // Spotify's line matched nothing itself: no figure (one charge is never on two lines).
  assert.equal(lines.has("spotify"), false);
  assert.equal(lines.has("groceries"), false);
  // No answer yet: nothing shown.
  assert.equal(repeatsByPlanLine([{ id: "bills", categoryName: "Bills" }], undefined, "2026-11").size, 0);
});

test("All of this repeats only when the charges are the whole planned amount to the cent", () => {
  const money = (minor) => `$${(minor / 100).toFixed(2)}`;
  for (const words of [monthMessages.table, planStudioCopy.row]) {
    assert.equal(repeatsWords({ amountMinor: 30000 }, 30000, words, money), "All of this repeats");
    // One cent apart either way keeps the amount.
    assert.equal(repeatsWords({ amountMinor: 29999 }, 30000, words, money), "$299.99 of this repeats");
    assert.equal(repeatsWords({ amountMinor: 30001 }, 30000, words, money), "$300.01 of this repeats");
    // No planned amount known: the amount, never "All".
    assert.equal(repeatsWords({ amountMinor: 4800 }, undefined, words, money), "$48.00 of this repeats");
  }
});
