// Shapes the repeating charge rules met on a real household's ledger
// (2026-12-03, sanitized): shops visited a year apart, amounts that only
// look like one price change, and a payee whose bank wording changes part
// way through. Statement lines keep their real structure.
import assert from "node:assert/strict";
import test from "node:test";

import { findRepeatingCharges } from "../src/domain/repeating-charges.ts";

const TODAY = "2026-12-03";
let counter = 0;
const charge = (date, description, amountMinor, extra = {}) => ({
  id: `r${(counter += 1)}`, date, description, amountMinor,
  accountId: extra.accountId ?? "citi", categoryName: extra.categoryName ?? "Shopping", isForeign: extra.isForeign ?? false
});
function rowsOf(charges) {
  const groups = new Map();
  for (const item of charges) {
    const key = `${item.description}|${item.accountId}|${item.date.slice(0, 7)}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((list) => {
    list.sort((left, right) => left.date.localeCompare(right.date));
    return {
      ids: list.map((item) => item.id).sort(), date: list[0].date, description: list[0].description,
      amountMinor: list.reduce((sum, item) => sum + item.amountMinor, 0), accountId: list[0].accountId,
      categoryName: list[0].categoryName, entryType: "expense", isForeign: list.some((item) => item.isForeign),
      ...(list.length > 1 ? { parts: list.map((item) => ({ id: item.id, date: item.date, amountMinor: item.amountMinor })) } : {})
    };
  });
}
const reach = { citi: "2026-12-02", uob: "2026-12-02", uobcard: "2026-12-02", ocbc: "2026-12-02" };
const find = (charges, extra = {}) => findRepeatingCharges({ today: TODAY, rows: rowsOf(charges), accountLatestDate: reach, ...extra });
const names = (list) => list.map((series) => `${series.name} ${series.period} ${series.runLength}`);

test("two visits to a shop a year apart at different amounts are not a yearly charge, listed or might", () => {
  const result = find([
    charge("2025-11-22", "AMAZE* LAWSON", 153, { categoryName: "Travel" }),
    charge("2026-11-21", "AMAZE* LAWSON", 2_078, { categoryName: "Travel" }),
    charge("2025-10-29", "CASIOSINGAPORE", 9_500),
    charge("2026-10-28", "CASIOSINGAPORE", 19_900),
    charge("2025-06-30", "NTUC FP-BUKIT HO SWEE SINGAPORE", 479, { categoryName: "Groceries", accountId: "uobcard" }),
    charge("2026-06-30", "NTUC FP-BUKIT HO SWEE SINGAPORE", 95, { categoryName: "Groceries", accountId: "uobcard" })
  ]);
  assert.deepEqual(names(result.series), []);
  assert.deepEqual(names(result.mightRepeat), []);
});

test("the guard: a premium at one amount on the same day a year apart is still listed as yearly", () => {
  const result = find([
    charge("2025-04-28", "Inward DR - GIRO INSU SINGAPORE LIFE LTD", 304_810, { categoryName: "Insurance", accountId: "uob" }),
    charge("2026-04-27", "Inward DR - GIRO INSU SINGAPORE LIFE LTD", 304_810, { categoryName: "Insurance", accountId: "uob" })
  ]);
  assert.deepEqual(result.series.map((series) => [series.period, series.runLength, series.latest.amountMinor]), [["yearly", 2, 304_810]]);
});

test("two charges a month apart might repeat only at one amount", () => {
  const result = find([
    charge("2026-10-19", "GUARDIAN GREAT WORLD SINGAPORE", 460, { categoryName: "Groceries" }),
    charge("2026-11-19", "GUARDIAN GREAT WORLD SINGAPORE", 950, { categoryName: "Groceries" }),
    charge("2026-10-22", "GOMO BY SINGTEL SINGAPORE", 1_099, { categoryName: "Bills" }),
    charge("2026-11-22", "GOMO BY SINGTEL SINGAPORE", 1_099, { categoryName: "Bills" })
  ]);
  assert.deepEqual(names(result.series), []);
  assert.deepEqual(names(result.mightRepeat), ["Gomo By monthly 2"]);
});

test("three visits a month apart at three amounts are not one charge with a price change", () => {
  const result = find([
    charge("2026-09-21", "AU VALLEY POINT SINGAPORE", 580, { categoryName: "Other" }),
    charge("2026-10-21", "AU VALLEY POINT SINGAPORE", 651, { categoryName: "Other" }),
    charge("2026-11-21", "AU VALLEY POINT SINGAPORE", 686, { categoryName: "Other" })
  ]);
  assert.deepEqual(names(result.series), []);
});

test("the guard: a price that rose after three months at one amount is still one listed charge", () => {
  const result = find([
    charge("2026-08-07", "SPOTIFY STOCKHOLM SE", 1_598),
    charge("2026-09-07", "SPOTIFY STOCKHOLM SE", 1_598),
    charge("2026-10-07", "SPOTIFY STOCKHOLM SE", 1_598),
    charge("2026-11-07", "SPOTIFY STOCKHOLM SE", 1_798)
  ]);
  assert.deepEqual(names(result.series), ["Spotify Stockholm monthly 4"]);
  assert.equal(result.series[0].wentUp?.toMinor, 1_798);
});

test("a payee whose bank wording changed is one charge, not a stopped one and a new one", () => {
  const cloudflare = [
    charge("2026-08-22", "CLOUDFLARESANFRANCISCOUS", 438, { isForeign: true, categoryName: "Other" }),
    charge("2026-09-11", "CLOUDFLARESANFRANCISCOUS", 713, { isForeign: true, categoryName: "Other" }),
    charge("2026-10-11", "CLOUDFLARESANFRANCISCOUS", 721, { isForeign: true, categoryName: "Other" }),
    charge("2026-11-11", "CLOUDFLARE SAN FRANCISCOUS XXXX-XXXX-XXXX- USD 5.45 USD 5.45", 721, { isForeign: true, categoryName: "Other" })
  ];
  const result = find(cloudflare);
  assert.deepEqual(result.series.map((series) => [series.period, series.runLength, series.status, series.latest.date]), [["monthly", 3, "active", "2026-11-11"]]);
  assert.deepEqual(names(result.mightRepeat), []);
});

test("four wordings of one bike pass, with odd rides between, are one listed charge at its amount", () => {
  const pass = (date, description, extra) => charge(date, description, 990, { categoryName: "Public Transport", ...extra });
  const result = find([
    pass("2026-01-27", "www.anywheel."), pass("2026-02-26", "www.anywheel."),
    pass("2026-03-28", "www.anywheel.sg XXXX-XXXX-XXXX-1479"),
    pass("2026-04-27", "www.anywheel."), pass("2026-05-27", "www.anywheel."), pass("2026-06-26", "www.anywheel."),
    charge("2026-07-04", "www.anywheel.sg Singapore", 1_000, { accountId: "uobcard", categoryName: "Public Transport" }),
    charge("2026-07-08", "www.anywheel.sg Singapore", 1_000, { accountId: "uobcard", categoryName: "Public Transport" }),
    pass("2026-07-26", "www.anywheel."),
    pass("2026-08-25", "www.anywheel.sg"), pass("2026-09-24", "www.anywheel.sg"),
    charge("2026-10-14", "www.anywheel.sg", 140, { categoryName: "Public Transport" }),
    pass("2026-10-24", "www.anywheel.sg"),
    charge("2026-11-03", "www.anywheel.sg", 200, { categoryName: "Public Transport" }),
    pass("2026-11-23", "www.anywheel.sg XXXX-XXXX-XXXX-1479")
  ]);
  assert.equal(result.series.length, 1, names(result.series).join(" | "));
  const [series] = result.series;
  assert.deepEqual([series.period, series.status, series.latest.date, series.latest.amountMinor], ["monthly", "active", "2026-11-23", 990]);
  assert.ok(series.runLength >= 5, `run ${series.runLength}`);
  assert.ok(series.charges.every((item) => item.amountMinor === 990));
});

test("a monthly gift keeps going through three wordings; another person's gift to the same payee stays apart", () => {
  const tim = (date, description, amount = 76_200) => charge(date, description, amount, { accountId: "uob", categoryName: "Church" });
  const result = find([
    tim("2026-06-02", "PAYNOW-FAST PIB2605040206333250 NEW CREATION CHURCH OTHR 81255873 Tim Santos"),
    tim("2026-07-01", "PAYNOW-FAST PIB2605040206340241 NEW CREATION CHURCH OTHR 81255873 Tim Santos"),
    tim("2026-08-01", "PAYNOW-FAST PIB2605040206344587 NEW CREATION CHURCH OTHR 81255873 Tim Santos"),
    tim("2026-08-03", "PAYNOW-FAST PIB2608030206344999 NEW CREATION CHURCH OTHR 90991884 Joyce Li", 100_000),
    tim("2026-09-01", "PAYNOW-FAST PIB2605040206405550 NEW CREATION CHURCH OTHR 81255873"),
    tim("2026-10-01", "PAYNOW-FAST PIB2605040206405552 NEW CREATION CHURCH OTHR 81255873"),
    tim("2026-10-12", "PAYNOW-FAST PIB2610120206405999 NEW CREATION CHURCH OTHR Transfer - UEN", 100_000),
    tim("2026-11-02", "PAYNOW-FAST OTHR 81255873 PIB2605040206405553 NEW CREATION CHURCH"),
    tim("2026-11-10", "PAYNOW-FAST OTHR 90991884 Joyce Li PIB2611082536723494 NEW CREATION CHURCH", 100_000),
    tim("2026-12-01", "PAYNOW-FAST OTHR 81255873 PIB2605040206405555 NEW CREATION CHURCH")
  ]);
  assert.equal(result.series.length, 1, names(result.series).join(" | "));
  const [series] = result.series;
  assert.deepEqual([series.status, series.runLength, series.latest.date], ["active", 7, "2026-12-01"]);
  assert.ok(series.charges.every((item) => item.amountMinor === 76_200));
});

test("the guard: like-named payees on another account or at another amount are not joined", () => {
  const result = find([
    charge("2026-06-05", "NETFLIX.COM", 1_598), charge("2026-07-05", "NETFLIX.COM", 1_598), charge("2026-08-05", "NETFLIX.COM", 1_598),
    charge("2026-09-05", "NETFLIX.COM", 1_598), charge("2026-10-05", "NETFLIX.COM", 1_598), charge("2026-11-05", "NETFLIX.COM", 1_598),
    // Another card while the first keeps charging: someone else's plan.
    charge("2026-09-05", "NETFLIX.COM SINGAPORE", 1_598, { accountId: "ocbc" }),
    charge("2026-10-05", "NETFLIX.COM SINGAPORE", 1_598, { accountId: "ocbc" }),
    // The same card at twice the amount.
    charge("2026-09-06", "NETFLIX.COM LOS GATOS", 3_198), charge("2026-10-06", "NETFLIX.COM LOS GATOS", 3_198)
  ]);
  assert.deepEqual(result.series.map((series) => series.runLength), [6], names(result.series).join(" | "));
  assert.ok(!result.mightRepeat.some((series) => series.runLength > 2));
});

test("a payee the household already chose for is never joined to another wording", () => {
  const rows = [
    charge("2026-08-25", "www.anywheel.", 990), charge("2026-09-24", "www.anywheel.", 990), charge("2026-10-24", "www.anywheel.", 990),
    charge("2026-11-23", "www.anywheel.sg", 990)
  ];
  const result = find(rows, { choices: { "WWW ANYWHEEL|monthly": { choice: "not_repeating" } } });
  assert.deepEqual(names(result.takenOff), ["Www Anywheel monthly 3"]);
  assert.deepEqual(names(result.series), []);
});

// A shop the household drops into (2026-12-03, second pass on the live list).
const FOOD = { categoryName: "Food & Drinks" };
test("a café visited on three cards is not a monthly charge because three of its visits fall a month apart", () => {
  const result = find([
    charge("2026-07-12", "AU-VALLEY POINT SINGAPORE", 830, { ...FOOD, accountId: "uobcard" }),
    charge("2026-07-20", "AU-VALLEY POINT SINGAPORE", 651, { ...FOOD, accountId: "citi" }),
    charge("2026-08-20", "AU-VALLEY POINT SINGAPORE", 940, { ...FOOD, accountId: "ocbc" }),
    charge("2026-08-22", "AU-VALLEY POINT SINGAPORE", 580, { ...FOOD, accountId: "ocbc" }),
    charge("2026-09-13", "AU-VALLEY POINT SINGAPORE", 336, { ...FOOD, accountId: "ocbc" }),
    charge("2026-09-13", "AU-VALLEY POINT SINGAPORE", 546, { ...FOOD, accountId: "uobcard" }),
    charge("2026-09-16", "AU-VALLEY POINT SINGAPORE", 2_010, { ...FOOD, accountId: "ocbc" }),
    charge("2026-09-21", "AU-VALLEY POINT SINGAPORE", 686, { ...FOOD, accountId: "ocbc" }),
    charge("2026-11-10", "AU-VALLEY POINT SINGAPORE", 360, { ...FOOD, accountId: "uobcard" }),
    charge("2026-11-17", "AU-VALLEY POINT SINGAPORE SG", 360, { ...FOOD, accountId: "uobcard" })
  ]);
  assert.deepEqual(names(result.series), []);
  assert.deepEqual(names(result.mightRepeat), []);
});

test("a ride app with dozens of rides is not a monthly charge when three fares fall a month apart", () => {
  const rides = [
    ["2026-04-02", 1_181], ["2026-04-04", 1_885], ["2026-04-09", 1_100], ["2026-04-09", 1_008], ["2026-04-11", 1_059],
    ["2026-04-19", 1_385], ["2026-04-23", 1_824], ["2026-04-30", 1_334], ["2026-05-01", 1_385], ["2026-05-06", 1_079],
    ["2026-05-10", 1_293], ["2026-05-16", 1_650], ["2026-05-23", 1_079], ["2026-05-24", 1_171], ["2026-06-06", 967],
    ["2026-06-29", 1_038], ["2026-07-01", 1_273], ["2026-07-01", 1_059], ["2026-08-15", 1_079], ["2026-08-15", 1_161],
    ["2026-08-25", 1_426], ["2026-09-30", 1_324], ["2026-10-20", 998], ["2026-11-16", 1_038]
  ].map(([date, amount], index) => charge(date, `WWW.TADA.G* N019D${index}B95E SINGAPORE`, amount, { categoryName: "Public Transport", accountId: "uobcard" }));
  const result = find(rides);
  assert.deepEqual(names(result.series), []);
  assert.deepEqual(names(result.mightRepeat), []);
});

test("a ride app is not a monthly charge when three fares at one price fall a month apart among near-priced rides", () => {
  const uob = [
    ["2025-11-02", 1_170], ["2025-11-15", 1_290], ["2025-11-19", 980], ["2025-12-04", 2_000], ["2025-12-05", 2_760],
    ["2025-12-07", 1_660], ["2025-12-07", 1_070], ["2025-12-12", 940], ["2025-12-31", 1_930], ["2026-01-18", 2_220],
    ["2026-01-18", 1_450], ["2026-02-01", 1_260], ["2026-02-20", 1_370], ["2026-02-20", 1_350], ["2026-02-20", 980],
    ["2026-02-22", 1_360], ["2026-02-23", 1_620],
    ["2026-04-04", 1_680], ["2026-04-05", 1_270], ["2026-04-10", 1_970], ["2026-04-12", 1_400], ["2026-04-18", 1_030],
    ["2026-04-19", 1_110], ["2026-04-26", 1_540], ["2026-05-01", 1_120], ["2026-05-03", 1_250], ["2026-05-13", 1_400],
    ["2026-05-23", 980], ["2026-06-06", 1_560], ["2026-06-09", 1_250], ["2026-06-09", 1_280], ["2026-06-15", 1_230],
    ["2026-06-16", 1_400], ["2026-06-20", 1_170], ["2026-06-20", 970], ["2026-06-22", 740], ["2026-06-28", 810]
  ].map(([date, amount]) => charge(date, "Gopay-Gojek SINGAPORE", amount, { categoryName: "Taxi", accountId: "uobcard" }));
  const citi = [
    ["2025-12-17", 1_080], ["2026-02-11", 1_410], ["2026-02-15", 1_430], ["2026-03-27", 870], ["2026-04-02", 1_090], ["2026-04-23", 970], ["2026-04-25", 1_220], ["2026-04-30", 1_020],
    ["2026-05-26", 870], ["2026-05-28", 920], ["2026-05-28", 1_020], ["2026-05-29", 1_030], ["2026-06-01", 910], ["2026-07-03", 1_010]
  ].map(([date, amount]) => charge(date, "Gopay-Gojek", amount, { categoryName: "Taxi", accountId: "citi" }));
  const result = find([...uob, ...citi]);
  assert.deepEqual(names(result.series), []);
  assert.deepEqual(names(result.mightRepeat), []);
});

test("two lunches a month apart at the same price do not 'might repeat' when the days differ or the stall is a regular stop", () => {
  const result = find([
    charge("2026-11-03", "PAYNOW-FAST OTHR curry PIB2611030000 TOXX MEX YIXX", 1_350, { ...FOOD, accountId: "uob" }),
    charge("2026-12-01", "PAYNOW-FAST OTHR curry PIB2612010000 TOXX MEX YIXX", 1_350, { ...FOOD, accountId: "uob" }),
    charge("2025-12-18", "SWEET SPRINKLES PTE LT SINGAPORE", 1_350, { ...FOOD, accountId: "ocbc" }),
    charge("2026-01-17", "SWEET SPRINKLES PTE LT SINGAPORE", 1_250, { ...FOOD, accountId: "ocbc" }),
    charge("2026-04-28", "SWEET SPRINKLES PTE LT SINGAPORE", 1_350, { ...FOOD, accountId: "ocbc" }),
    charge("2026-05-05", "SWEET SPRINKLES PTE LT SINGAPORE", 1_350, { ...FOOD, accountId: "ocbc" }),
    charge("2026-08-14", "SWEET SPRINKLES PTE LT SINGAPORE", 2_130, { ...FOOD, accountId: "ocbc" }),
    charge("2026-11-03", "SWEET SPRINKLES PTE LT SINGAPORE", 1_300, { ...FOOD, accountId: "ocbc" }),
    charge("2026-12-01", "SWEET SPRINKLES PTE LT SINGAPORE", 1_300, { ...FOOD, accountId: "ocbc" }),
    charge("2026-10-08", "PAYNOW-FAST FUN TEA PTE. LTD. MBK", 250, { ...FOOD, accountId: "uob" }),
    charge("2026-10-12", "PAYNOW-FAST FUN TEA PTE. LTD. MBK", 250, { ...FOOD, accountId: "uob" }),
    charge("2026-11-16", "PAYNOW-FAST FUN TEA PTE. LTD. MBK", 250, { ...FOOD, accountId: "uob" })
  ]);
  assert.deepEqual(names(result.series), []);
  assert.deepEqual(names(result.mightRepeat), []);
});

test("the guards: a membership on the same day each month inside a busy shop stays listed, and a new plan two months in still might repeat", () => {
  const shop = { categoryName: "Shopping", accountId: "ocbc" };
  const result = find([
    charge("2026-06-26", "SHOPEE SG MP", 399, shop), charge("2026-07-25", "SHOPEE SG MP", 399, shop),
    charge("2026-08-25", "SHOPEE SG MP", 399, shop), charge("2026-08-25", "SHOPEE SG MP", 4_433, shop),
    charge("2026-09-21", "SHOPEE SG MP", 2_928, shop), charge("2026-09-25", "SHOPEE SG MP", 399, shop),
    charge("2026-10-14", "SHOPEE SG MP", 4_579, shop),
    charge("2026-10-22", "GOMO BY SINGTEL SINGAPORE", 1_099, { categoryName: "Bills", accountId: "citi" }),
    charge("2026-11-21", "GOMO BY SINGTEL SINGAPORE", 1_099, { categoryName: "Bills", accountId: "citi" })
  ]);
  assert.deepEqual(result.series.map((series) => [series.runLength, series.latest.amountMinor]), [[4, 399]]);
  assert.deepEqual(result.mightRepeat.map((series) => [series.runLength, series.latest.amountMinor]), [[2, 1_099]]);
});

// Real shape: one $3.99 membership on the 25th. It moved from one card to
// another in June and the bank reworded it twice after that.
const membership = () => {
  const old = { categoryName: "Shopping", accountId: "uobcard" };
  const now = { categoryName: "Shopping", accountId: "ocbc" };
  return [
    charge("2025-12-25", "SHOPEE SINGAPORE MP SINGAPORE", 399, old), charge("2026-01-25", "SHOPEE SINGAPORE MP SINGAPORE", 399, old),
    charge("2026-02-25", "SHOPEE SINGAPORE MP SINGAPORE", 399, old), charge("2026-03-25", "SHOPEE SINGAPORE MP SINGAPORE", 399, old),
    charge("2026-03-02", "SHOPEE SINGAPORE MP SINGAPORE", 2_150, old),
    // Shopping from the same shop on the membership's own day, and one
    // purchase within a dollar of its price earlier in a month.
    charge("2026-01-25", "SHOPEE SINGAPORE MP SINGAPORE", 6_153, old), charge("2026-03-25", "SHOPEE SINGAPORE MP SINGAPORE", 4_790, old),
    charge("2026-04-25", "SHOPEE SINGAPORE MP SINGAPORE", 16_670, old), charge("2026-05-20", "SHOPEE SINGAPORE MP SINGAPORE", 369, old),
    charge("2026-05-28", "SHOPEE SINGAPORE MP SINGAPORE", 6_366, old), charge("2026-06-01", "SHOPEE SINGAPORE MP SINGAPORE", 1_605, old),
    charge("2026-04-25", "SHOPEE SINGAPORE MP SINGAPORE", 399, old), charge("2026-05-25", "SHOPEE SINGAPORE MP SINGAPORE", 399, old),
    charge("2026-06-26", "SHOPEE SG MP", 399, now), charge("2026-07-25", "SHOPEE SG MP", 399, now),
    charge("2026-08-25", "SHOPEE SG MP", 399, now), charge("2026-08-25", "SHOPEE SG MP", 4_433, now),
    charge("2026-09-21", "SHOPEE SG MP", 2_928, now), charge("2026-09-25", "SHOPEE SG MP", 399, now),
    charge("2026-10-14", "SHOPEE SG MP", 4_579, now),
    charge("2026-10-25", "SHOPEE SG SHOPEEVIP", 399, now), charge("2026-11-25", "SHOPEE SG SHOPEEVIPSINGAPORE", 399, now)
  ];
};

test("a charge that moved to another card and was reworded is one listed charge, not a stopped one, a late one and a new one", () => {
  const result = find(membership());
  assert.deepEqual(result.series.map((series) => [series.runLength, series.latest.amountMinor, series.latest.date, series.status]), [[12, 399, "2026-11-25", "active"]]);
  assert.deepEqual(names(result.mightRepeat), []);
});

test("the guards: another card's charge is not joined on another day, at another price, after a gap, or under a payment word", () => {
  const old = { categoryName: "Shopping", accountId: "uobcard" };
  const now = { categoryName: "Shopping", accountId: "ocbc" };
  const first = (description = "SHOPEE SINGAPORE MP SINGAPORE") => ["2026-03-25", "2026-04-25", "2026-05-25"].map((date) => charge(date, description, 399, old));
  const second = (dates, amount, description = "SHOPEE SG MP") => dates.map((date) => charge(date, description, amount, now));
  const lengths = (charges) => find(charges).series.map((series) => series.runLength).sort();
  // The guard itself: these two are joined.
  assert.deepEqual(lengths([...first(), ...second(["2026-06-25", "2026-07-25", "2026-08-25", "2026-09-25", "2026-10-25", "2026-11-25"], 399)]), [9]);
  // Another day of the month.
  assert.deepEqual(lengths([...first(), ...second(["2026-06-12", "2026-07-12", "2026-08-12", "2026-09-12", "2026-10-12", "2026-11-12"], 399)]), [3, 6]);
  // Another price.
  assert.deepEqual(lengths([...first(), ...second(["2026-06-25", "2026-07-25", "2026-08-25", "2026-09-25", "2026-10-25", "2026-11-25"], 599)]), [3, 6]);
  // A month with no charge between them.
  assert.deepEqual(lengths([...first(), ...second(["2026-07-25", "2026-08-25", "2026-09-25", "2026-10-25", "2026-11-25"], 399)]), [3, 5]);
  // Both still charging: two memberships, not one that moved.
  assert.deepEqual(lengths([
    ...["2026-03-25", "2026-04-25", "2026-05-25", "2026-06-25", "2026-07-25", "2026-08-25", "2026-09-25", "2026-10-25", "2026-11-25"].map((date) => charge(date, "SHOPEE SINGAPORE MP SINGAPORE", 399, old)),
    ...second(["2026-06-25", "2026-07-25", "2026-08-25", "2026-09-25", "2026-10-25", "2026-11-25"], 399)
  ]), [6, 9]);
  // Two people paid by PayNow share only the payment word.
  assert.deepEqual(lengths([
    ...first("PAYNOW-FAST TAN AH KOW OTHR"),
    ...second(["2026-06-25", "2026-07-25", "2026-08-25", "2026-09-25", "2026-10-25", "2026-11-25"], 399, "PAYNOW-FAST LIM BEE HOON OTHR")
  ]), [3, 6]);
});
