// The repeating charge engine's second round (owner decision, 2026-12-02,
// "Category says what the money is for. Repeating says how it behaves"):
// every 3 and every 6 months, a stricter yearly rule, series of one amount
// inside a busy payee, amounts that change (might repeat), and charges the
// household says repeat by hand. Near-real statement lines (sanitized), with
// the rows grouped as the page's SQL groups them (one row per description
// and month, each charge named in `parts`).
import assert from "node:assert/strict";
import test from "node:test";

import { findRepeatingCharges, upcomingCharges } from "../src/domain/repeating-charges.ts";
import { seriesCharges } from "../src/domain/pages/reminders.ts";
import { priceChangeReminders } from "../src/domain/reminders/price-change-reminders.ts";

const TODAY = "2026-11-10";
let counter = 0;
const charge = (date, description, amountMinor, extra = {}) => ({
  id: extra.id ?? `c${(counter += 1)}`,
  date,
  description,
  amountMinor,
  accountId: extra.accountId ?? "citi",
  categoryName: extra.categoryName ?? "Shopping",
  isForeign: extra.isForeign ?? false
});

// As REPEATING_CHARGES_SQL groups them: one row per description and month.
function rowsOf(charges) {
  const groups = new Map();
  for (const item of charges) {
    const key = `${item.description}|${item.date.slice(0, 7)}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((list) => {
    list.sort((left, right) => left.date.localeCompare(right.date));
    return {
      ids: list.map((item) => item.id).sort(),
      date: list[0].date,
      description: list[0].description,
      amountMinor: list.reduce((sum, item) => sum + item.amountMinor, 0),
      accountId: list[0].accountId,
      categoryName: list[0].categoryName,
      entryType: "expense",
      isForeign: list.some((item) => item.isForeign),
      ...(list.length > 1 ? { parts: list.map((item) => ({ id: item.id, date: item.date, amountMinor: item.amountMinor })) } : {})
    };
  });
}

const monthKey = (firstMonth, index) => {
  const [year, month] = firstMonth.split("-").map(Number);
  const at = new Date(Date.UTC(year, month - 1 + index, 1));
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
};
// One charge every `step` months on `day`, one per amount.
const every = (step, description, amounts, { firstMonth, day, ...extra }) => amounts.map((amount, index) => (
  charge(`${monthKey(firstMonth, index * step)}-${String(day).padStart(2, "0")}`, description, amount, extra)
));
const reach = { citi: "2026-11-08", uob: "2026-11-08", ocbc: "2026-11-08" };
const find = (charges, extra = {}) => findRepeatingCharges({ today: TODAY, rows: rowsOf(charges), accountLatestDate: reach, ...extra });
const keys = (list) => list.map((series) => series.seriesKey);
const asSource = (item) => ({ ...item, key: item.seriesKey, kind: item.amountKind, lowMinor: item.lastThree.lowMinor, highMinor: item.lastThree.highMinor });

// ---- Every 3 and every 6 months -------------------------------------------

test("a charge every 3 months on the same day is listed every 3 months, with its totals and next date", () => {
  const charges = every(3, "M1 LIMITED QUARTERLY BILL", [4815, 4815, 4815, 4815], { firstMonth: "2025-11", day: 6, categoryName: "Bills" });
  const { series, mightRepeat } = find(charges);
  assert.deepEqual(mightRepeat, []);
  assert.equal(series.length, 1);
  const [m1] = series;
  assert.equal(m1.seriesKey, "M1 LIMITED QUARTERLY BILL|quarterly");
  assert.equal(m1.period, "quarterly");
  assert.equal(m1.runLength, 4);
  assert.equal(m1.nextDate, "2026-11-06");
  // A month's total counts a charge only in the month it falls.
  assert.deepEqual(m1.focus, { amountMinor: 0, ids: [] });
  // The 12 months (Nov 2025 to Oct 2026) count what was charged: 4 charges.
  assert.equal(m1.year.amountMinor, 4 * 4815);
  assert.deepEqual(m1.year.ids, charges.map((item) => item.id));
  // Due 6 Nov: 10 days' grace have not passed yet.
  assert.equal(m1.status, "active");
});

test("every 3 months: nothing in between, 3 charges at least, and the same day", () => {
  const base = every(3, "STARHUB QUARTERLY", [6420, 6420, 6420], { firstMonth: "2026-02", day: 20, categoryName: "Bills" });
  const listed = find(base);
  assert.deepEqual(keys(listed.series), ["STARHUB QUARTERLY|quarterly"]);
  assert.equal(listed.series[0].nextDate, "2026-11-20");
  assert.equal(listed.series[0].status, "active");
  // Two charges are not enough.
  assert.deepEqual(find(base.slice(1)).series, []);
  // Another charge from the payee in between: not a quarterly bill.
  assert.deepEqual(find([...base, charge("2026-06-02", "STARHUB QUARTERLY", 1200)]).series, []);
  // A day that wanders by more than a week.
  const wandering = [base[0], base[1], charge("2026-08-05", "STARHUB QUARTERLY", 6420, { categoryName: "Bills" })];
  assert.deepEqual(find(wandering).series, []);
});

test("every 6 months is its own rhythm, coming up on its next date only", () => {
  const charges = every(6, "PRUDENTIAL ASSURANCE GIRO", [61850, 61850, 61850], { firstMonth: "2025-06", day: 1, categoryName: "Insurance" });
  const { series } = find(charges, { today: "2026-11-25", accountLatestDate: { citi: "2026-11-24" } });
  assert.deepEqual(keys(series), ["PRUDENTIAL ASSURANCE GIRO|half_yearly"]);
  assert.equal(series[0].nextDate, "2026-12-01");
  assert.deepEqual(upcomingCharges(series.map(asSource), "2026-11-25"), [
    { key: "PRUDENTIAL ASSURANCE GIRO|half_yearly", date: "2026-12-01", lowMinor: 61850, highMinor: 61850 }
  ]);
  // Not in December 2026's month after the next one: only one date.
  assert.equal(upcomingCharges(series.map(asSource), "2026-11-25", 200).length, 1);
});

test("the price change rule reads every 3 months: two at the old amount, then the new one", () => {
  const charges = every(3, "STARHUB QUARTERLY", [6420, 6420, 6420, 6960], { firstMonth: "2026-01", day: 2, categoryName: "Bills" });
  const [starhub] = find(charges).series;
  assert.equal(starhub.period, "quarterly");
  assert.equal(starhub.priceable, true);
  assert.deepEqual(starhub.wentUp, {
    fromMinor: 6420,
    toMinor: 6960,
    firstNewDate: "2026-10-02",
    lastOldDate: "2026-07-02",
    fromIds: [charges[2].id],
    toIds: [charges[3].id]
  });
});

// The price change reminder reads the engine's series, in any category
// (never a category's name), with the same guards.
test("the reminder and the card agree: any category, every rhythm, never might repeat, taken off or another currency", () => {
  const account = { id: "citi", name: "Citi", kind: "credit_card", currency: "SGD", isActive: true, isJoint: false, checkpoints: [] };
  const remind = (result, today = TODAY) => priceChangeReminders({ today, viewId: "household", accounts: [account], charges: seriesCharges(result) });
  const charges = [
    // Quarterly in Bills, went up in October.
    ...every(3, "STARHUB QUARTERLY", [6420, 6420, 6420, 6960], { firstMonth: "2026-01", day: 2, categoryName: "Bills" }),
    // Monthly in any category (it used to need a subscription category).
    ...every(1, "SPOTIFY", [1598, 1598, 1598, 1798], { firstMonth: "2026-07", day: 7, categoryName: "Entertainment" }),
    // Two months only: might repeat, so no reminder.
    ...every(1, "DISNEY PLUS", [1198, 1398], { firstMonth: "2026-09", day: 20, categoryName: "Entertainment" }),
    // In another currency: never read.
    ...every(1, "CHATGPT SUBSCRIPTION", [2600, 2600, 2600, 2900], { firstMonth: "2026-07", day: 3, isForeign: true })
  ];
  const result = find(charges);
  const reminders = remind(result);
  assert.deepEqual(reminders.map((item) => [item.key, item.period, item.payeeName, item.fromMinor, item.toMinor]), [
    ["price:quarterly|STARHUB QUARTERLY:2026-10-02", "quarterly", "Starhub Quarterly", 6420, 6960],
    ["price:monthly|SPOTIFY:2026-10-07", "monthly", "Spotify", 1598, 1798]
  ]);
  // Each one is the card's own "went up".
  for (const reminder of reminders) {
    const series = result.series.find((item) => item.name === reminder.payeeName);
    assert.equal(series.wentUp.fromMinor, reminder.fromMinor);
    assert.equal(series.wentUp.toMinor, reminder.toMinor);
    assert.equal(series.wentUp.firstNewDate, reminder.firstNewChargeDate);
  }
  // Taken off the list: the card and the reminder both go quiet.
  const takenOff = find(charges, { choices: { "SPOTIFY|monthly": { choice: "not_repeating", displayName: null } } });
  assert.deepEqual(remind(takenOff).map((item) => item.key), ["price:quarterly|STARHUB QUARTERLY:2026-10-02"]);
  // A rename shows in the reminder too.
  const renamed = find(charges, { choices: { "SPOTIFY|monthly": { choice: null, displayName: "Spotify family" } } });
  assert.equal(remind(renamed).find((item) => item.period === "monthly").payeeName, "Spotify family");
});

// ---- Yearly: the owner's false hits and true yearly charges ---------------

// The shapes that used to list as yearly ("2 charges 11 to 13 months apart
// at a similar amount"), as they sit in a real ledger: a shop visited more
// than once a year, the same week of a trip a year apart, a cash withdrawal.
const FALSE_HITS = [
  // Takashimaya: a year-end shop and a visit in between.
  charge("2025-12-14", "TAKASHIMAYA S.C. SINGAPORE SG", 25800),
  charge("2026-05-03", "TAKASHIMAYA S.C. SINGAPORE SG", 4290),
  charge("2026-12-13", "TAKASHIMAYA S.C. SINGAPORE SG", 26100),
  // Watsons: several visits a year, two at the same amount a year apart.
  charge("2025-10-21", "WATSONS-TAMPINES MALL SINGAPORE SG", 1890),
  charge("2026-02-09", "WATSONS-TAMPINES MALL SINGAPORE SG", 3240),
  charge("2026-06-30", "WATSONS-TAMPINES MALL SINGAPORE SG", 1150),
  charge("2026-10-20", "WATSONS-TAMPINES MALL SINGAPORE SG", 1890),
  // NTUC FairPrice: a weekly shop.
  ...["2025-11-08", "2025-11-15", "2026-03-07", "2026-07-11", "2026-11-07"].map((date, index) => charge(date, "NTUC FP-TAMPINES 1 SINGAPORE SG", [8650, 9120, 7430, 10210, 8800][index], { categoryName: "Groceries" })),
  // A cash withdrawal of the same $100 a year apart, others between.
  charge("2025-11-02", "ATM CASH WITHDRAWAL 0042 OCBC TAMPINES", 10000, { categoryName: "Cash" }),
  charge("2026-04-18", "ATM CASH WITHDRAWAL 0042 OCBC TAMPINES", 20000, { categoryName: "Cash" }),
  charge("2026-11-03", "ATM CASH WITHDRAWAL 0042 OCBC TAMPINES", 10000, { categoryName: "Cash" }),
  // Lawson and 7-Eleven through Amaze, in Japan the same week two years running.
  charge("2025-11-03", "AMAZE* LAWSON SHINJUKU TOKYO JP", 1120, { isForeign: true, categoryName: "Food & Drinks" }),
  charge("2025-11-06", "AMAZE* LAWSON SHINJUKU TOKYO JP", 1060, { isForeign: true, categoryName: "Food & Drinks" }),
  charge("2026-11-05", "AMAZE* LAWSON SHINJUKU TOKYO JP", 1100, { isForeign: true, categoryName: "Food & Drinks" }),
  charge("2025-11-04", "AMAZE* 7-ELEVEN NAMBA OSAKA JP", 860, { isForeign: true, categoryName: "Food & Drinks" }),
  charge("2025-11-05", "AMAZE* 7-ELEVEN NAMBA OSAKA JP", 1430, { isForeign: true, categoryName: "Food & Drinks" }),
  charge("2026-11-06", "AMAZE* 7-ELEVEN NAMBA OSAKA JP", 880, { isForeign: true, categoryName: "Food & Drinks" }),
  // Two restaurants: one visited in between, one a birthday dinner a year
  // apart but not on the same day.
  charge("2025-12-24", "TSUTA JAPANESE SOBA PTE SINGAPORE SG", 6480, { categoryName: "Food & Drinks" }),
  charge("2026-04-11", "TSUTA JAPANESE SOBA PTE SINGAPORE SG", 3920, { categoryName: "Food & Drinks" }),
  charge("2026-12-23", "TSUTA JAPANESE SOBA PTE SINGAPORE SG", 6350, { categoryName: "Food & Drinks" }),
  charge("2025-09-27", "SUSHI TEI PARAGON SINGAPORE SG", 14230, { categoryName: "Food & Drinks" }),
  charge("2026-09-12", "SUSHI TEI PARAGON SINGAPORE SG", 14650, { categoryName: "Food & Drinks" })
];

const TRUE_YEARLY = [
  charge("2024-11-28", "GOOGLE *Google One g.co/helppay#", 1390, { categoryName: "Apps and software" }),
  charge("2025-11-28", "GOOGLE *Google One g.co/helppay#", 1390, { categoryName: "Apps and software" }),
  charge("2025-04-19", "Amazon Prime*2K4LH81Q3 Amzn.com/billWA", 4900, { categoryName: "Apps and software" }),
  charge("2026-04-19", "Amazon Prime*7Y0PZ23R1 Amzn.com/billWA", 4900, { categoryName: "Apps and software" }),
  charge("2024-03-12", "INCOME INSURANCE LTD GIRO 2203998", 124800, { categoryName: "Insurance" }),
  charge("2025-03-11", "INCOME INSURANCE LTD GIRO 2203998", 124800, { categoryName: "Insurance" }),
  charge("2026-03-12", "INCOME INSURANCE LTD GIRO 2203998", 124800, { categoryName: "Insurance" })
];

test("the owner's yearly false hits are not listed, and none is counted", () => {
  const result = find(FALSE_HITS, { today: "2026-12-28", accountLatestDate: { citi: "2026-12-27" } });
  assert.deepEqual(result.series, []);
  // Only the dinner a year apart on a different day "might repeat"; every
  // shop visited in between is nothing at all.
  assert.deepEqual(keys(result.mightRepeat), ["SUSHI TEI PARAGON SINGAPORE SG|yearly"]);
  assert.equal(result.mightRepeat[0].status, "might_repeat");
});

test("true yearly charges are listed yearly, next a year on", () => {
  const result = find([...TRUE_YEARLY, ...FALSE_HITS]);
  assert.deepEqual(keys(result.series).sort(), [
    "AMAZON PRIME AMZN COM BILLWA|yearly",
    "GOOGLE GOOGLE ONE G CO HELPPAY|yearly",
    "INCOME INSURANCE LTD GIRO|yearly"
  ]);
  const byKey = Object.fromEntries(result.series.map((series) => [series.seriesKey, series]));
  assert.equal(byKey["GOOGLE GOOGLE ONE G CO HELPPAY|yearly"].nextDate, "2026-11-28");
  assert.equal(byKey["AMAZON PRIME AMZN COM BILLWA|yearly"].nextDate, "2027-04-19");
  assert.equal(byKey["INCOME INSURANCE LTD GIRO|yearly"].year.amountMinor, 124800);
});

test("a kept yearly charge stays listed on the old rule", () => {
  const dinner = FALSE_HITS.filter((item) => item.description.startsWith("SUSHI TEI"));
  const kept = find(dinner, { choices: { "SUSHI TEI PARAGON SINGAPORE SG|yearly": { choice: "kept", displayName: null } } });
  assert.deepEqual(keys(kept.series), ["SUSHI TEI PARAGON SINGAPORE SG|yearly"]);
  assert.deepEqual(kept.mightRepeat, []);
});

// A known weakness, kept on purpose (docs/audits/reminders.md, "Known
// limits"): a restaurant visited once a year on the same date at a similar
// bill (an anniversary dinner) passes the yearly rule. "Not a subscription
// or bill" takes it off for good: the next year's dinner keeps the same
// series and stays off, so the card never lists it again.
test("a yearly anniversary dinner lists as yearly, and Not a subscription or bill takes it off for good", () => {
  const dinners = [
    charge("2024-11-08", "LES AMIS PTE LTD SINGAPORE SG", 38600, { categoryName: "Food & Drinks" }),
    charge("2025-11-08", "LES AMIS PTE LTD SINGAPORE SG", 41200, { categoryName: "Food & Drinks" })
  ];
  const key = "LES AMIS PTE LTD SINGAPORE SG|yearly";
  assert.deepEqual(keys(find(dinners).series), [key]);

  const choices = { [key]: { choice: "not_repeating", displayName: null } };
  const takenOff = find(dinners, { choices });
  assert.deepEqual([keys(takenOff.series), keys(takenOff.mightRepeat), keys(takenOff.takenOff)], [[], [], [key]]);
  // A year on, the third dinner: still off the list, never back on it.
  const nextYear = [...dinners, charge("2026-11-08", "LES AMIS PTE LTD SINGAPORE SG", 40100, { categoryName: "Food & Drinks" })];
  const later = findRepeatingCharges({ today: "2026-11-20", rows: rowsOf(nextYear), accountLatestDate: { citi: "2026-11-19" }, choices });
  assert.deepEqual([keys(later.series), keys(later.mightRepeat), keys(later.takenOff)], [[], [], [key]]);
});

// ---- A payee charged several times a month --------------------------------

// Apple's bill: iCloud $4.48 on the 3rd, Apple Music $10.98 on the 9th, and
// app purchases of changing amounts on changing days.
function appleBill() {
  const charges = [];
  for (let index = 0; index < 6; index += 1) {
    const month = monthKey("2026-05", index);
    charges.push(charge(`${month}-03`, "APPLE.COM/BILL ITUNES.COM SG", 448, { categoryName: "Apps and software" }));
    charges.push(charge(`${month}-${index % 2 ? "10" : "09"}`, "APPLE.COM/BILL ITUNES.COM SG", 1098, { categoryName: "Apps and software" }));
  }
  charges.push(charge("2026-06-17", "APPLE.COM/BILL ITUNES.COM SG", 298, { categoryName: "Apps and software" }));
  charges.push(charge("2026-08-25", "APPLE.COM/BILL ITUNES.COM SG", 1398, { categoryName: "Apps and software" }));
  charges.push(charge("2026-10-14", "APPLE.COM/BILL ITUNES.COM SG", 598, { categoryName: "Apps and software" }));
  return charges;
}

test("a busy payee's charges of one amount on about the same day are each their own series", () => {
  const charges = appleBill();
  const { series, mightRepeat } = find(charges);
  assert.deepEqual(keys(series), ["APPLE COM BILL ITUNES COM SG|monthly|1098", "APPLE COM BILL ITUNES COM SG|monthly|448"]);
  const [music, icloud] = series;
  assert.equal(icloud.amountTag, 448);
  assert.equal(icloud.name, "Apple Itunes");
  assert.equal(icloud.runLength, 6);
  assert.equal(icloud.usualDay, 3);
  assert.equal(icloud.nextDate, "2026-11-03");
  assert.deepEqual(icloud.focus.ids, [charges.find((item) => item.date === "2026-10-03").id]);
  assert.equal(icloud.year.amountMinor, 6 * 448);
  assert.equal(music.amountTag, 1098);
  assert.equal(music.year.amountMinor, 6 * 1098);
  // The one-off app purchases are no series.
  assert.deepEqual(mightRepeat, []);
});

test("rides and groceries never list, even with a fare that comes back", () => {
  const charges = [];
  // Grab: several rides a month, changing fares, one $12.40 fare most months
  // but on changing days and sometimes twice.
  const fares = [[1240, 860, 2310], [1240, 1240, 1570], [930, 1240, 2040], [1240, 1880], [1120, 1240, 760]];
  const days = [[2, 14, 26], [7, 8, 19], [3, 22, 29], [16, 27], [5, 11, 30]];
  fares.forEach((list, monthIndex) => list.forEach((amount, index) => {
    charges.push(charge(`${monthKey("2026-06", monthIndex)}-${String(days[monthIndex][index]).padStart(2, "0")}`, "GRAB* A-5X7KQ2ZWGWL7AV SINGAPORE SG", amount, { categoryName: "Transport" }));
  }));
  // FairPrice twice a month at changing amounts.
  ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10"].forEach((month, index) => {
    charges.push(charge(`${month}-04`, "NTUC FP-TAMPINES 1 SINGAPORE SG", 8650 + index * 410, { categoryName: "Groceries" }));
    charges.push(charge(`${month}-19`, "NTUC FP-TAMPINES 1 SINGAPORE SG", 6120 - index * 230, { categoryName: "Groceries" }));
  });
  const result = find(charges);
  assert.deepEqual(result.series, []);
  assert.deepEqual(result.mightRepeat, []);
});

test("two charges of one amount in one month are not one charge a month", () => {
  const charges = [];
  for (let index = 0; index < 4; index += 1) {
    const month = monthKey("2026-07", index);
    charges.push(charge(`${month}-05`, "GOOGLE*GOOGLE PLAY APP G.CO/HELPPAY#", 298));
    charges.push(charge(`${month}-06`, "GOOGLE*GOOGLE PLAY APP G.CO/HELPPAY#", 298));
  }
  assert.deepEqual(find(charges).series, []);
});

// ---- Amounts that change --------------------------------------------------

test("a usage bill charged once a month in another currency might repeat, never counted until kept", () => {
  const amounts = [691, 1184, 742, 1520, 905];
  const charges = every(1, "CLOUDFLARE CLOUDFLARE.COM US", amounts, { firstMonth: "2026-06", day: 2, isForeign: true, categoryName: "Apps and software" });
  const result = find(charges);
  assert.deepEqual(result.series, []);
  assert.deepEqual(keys(result.mightRepeat), ["CLOUDFLARE CLOUDFLARE COM US|monthly"]);
  assert.equal(result.mightRepeat[0].amountKind, "varies");
  assert.equal(result.mightRepeat[0].runLength, 5);
  const kept = find(charges, { choices: { "CLOUDFLARE CLOUDFLARE COM US|monthly": { choice: "kept", displayName: null } } });
  assert.deepEqual(keys(kept.series), ["CLOUDFLARE CLOUDFLARE COM US|monthly"]);
  assert.equal(kept.series[0].priceable, false, "never read for a price change: another currency");
  // More than double the middle is still never one bill.
  assert.deepEqual(find(every(1, "CLOUDFLARE CLOUDFLARE.COM US", [500, 4100, 742, 1520], { firstMonth: "2026-07", day: 2, isForeign: true })).mightRepeat, []);
});

// ---- Said by hand ---------------------------------------------------------

test("said by hand: one charge is enough, and it beats the rules' own period", () => {
  const single = [charge("2026-10-15", "SG POWER GRID TOWN COUNCIL", 8350, { categoryName: "Bills" })];
  assert.deepEqual(find(single).series, []);
  const marked = find(single, { marks: [{ payeeKey: "SG POWER GRID TOWN COUNCIL", amountMinor: null, period: "quarterly", endsMonth: null }] });
  assert.deepEqual(keys(marked.series), ["SG POWER GRID TOWN COUNCIL|quarterly"]);
  const [council] = marked.series;
  assert.equal(council.handMarked, true);
  assert.equal(council.kept, true);
  assert.equal(council.nextDate, "2027-01-15");
  assert.deepEqual(council.focus, { amountMinor: 8350, ids: [single[0].id] });

  // A monthly charge the household says is yearly: only the yearly one.
  const netflix = every(1, "NETFLIX.COM 866-579-7172", [1998, 1998, 1998, 1998], { firstMonth: "2026-07", day: 14 });
  const asYearly = find(netflix, { marks: [{ payeeKey: "NETFLIX COM", amountMinor: null, period: "yearly", endsMonth: null }] });
  assert.deepEqual(keys(asYearly.series), ["NETFLIX COM|yearly"]);
  assert.deepEqual(asYearly.mightRepeat, []);
  // Taken off the list before: a hand mark still lists it.
  const takenOff = find(single, {
    marks: [{ payeeKey: "SG POWER GRID TOWN COUNCIL", amountMinor: null, period: "quarterly", endsMonth: null }],
    choices: { "SG POWER GRID TOWN COUNCIL|quarterly": { choice: "not_repeating", displayName: "Town council" } }
  });
  assert.deepEqual(takenOff.takenOff, []);
  assert.equal(takenOff.series[0].name, "Town council");
});

test("said to end: never late before its last month, gone quietly after it, and nothing comes after it", () => {
  const gym = every(1, "ANYTIME FITNESS TAMPINES", [8800, 8800, 8800], { firstMonth: "2026-05", day: 1 });
  // Last charge 1 Jul; the statement is in to 8 Nov: the rules call it stopped.
  assert.equal(find(gym).series[0].status, "stopped");
  const ending = find(gym, { marks: [{ payeeKey: "ANYTIME FITNESS TAMPINES", amountMinor: null, period: "monthly", endsMonth: "2026-12" }] });
  assert.equal(ending.series[0].status, "active");
  assert.equal(ending.series[0].endsMonth, "2026-12");
  assert.equal(ending.series[0].lastSeenMonth, undefined);
  // Past its last month: not listed, not "might repeat", not taken off.
  const ended = find(gym, { marks: [{ payeeKey: "ANYTIME FITNESS TAMPINES", amountMinor: null, period: "monthly", endsMonth: "2026-10" }] });
  assert.deepEqual([ended.series, ended.mightRepeat, ended.takenOff], [[], [], []]);

  // Coming up stops at the last month.
  const phone = every(1, "SINGTEL MOBILE 8123", [3890, 3890, 3890, 3890], { firstMonth: "2026-07", day: 22, categoryName: "Bills" });
  const { series } = find(phone, { marks: [{ payeeKey: "SINGTEL MOBILE", amountMinor: null, period: "monthly", endsMonth: "2026-11" }] });
  assert.deepEqual(upcomingCharges(series.map(asSource), TODAY, 60).map((item) => item.date), ["2026-11-22"]);
  const open = find(phone).series;
  assert.deepEqual(upcomingCharges(open.map(asSource), TODAY, 60).map((item) => item.date), ["2026-11-22", "2026-12-22"]);
});

test("said by hand on a busy payee: only charges of that amount, and the rules keep the rest", () => {
  const charges = appleBill();
  // Apple One family at $37.95 started in October: one charge so far.
  charges.push(charge("2026-10-21", "APPLE.COM/BILL ITUNES.COM SG", 3795, { categoryName: "Apps and software" }));
  const result = find(charges, { marks: [{ payeeKey: "APPLE COM BILL ITUNES COM SG", amountMinor: 3795, period: "monthly", endsMonth: null }] });
  assert.deepEqual(keys(result.series).sort(), [
    "APPLE COM BILL ITUNES COM SG|monthly|1098",
    "APPLE COM BILL ITUNES COM SG|monthly|3795",
    "APPLE COM BILL ITUNES COM SG|monthly|448"
  ]);
  const one = result.series.find((series) => series.amountTag === 3795);
  assert.equal(one.handMarked, true);
  assert.deepEqual(one.charges.map((item) => item.amountMinor), [3795]);
});
