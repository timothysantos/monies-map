// The words for the new rhythms and for "said by hand" (owner decision,
// 2026-12-02): Subscriptions and bills' rows and sheet, Entries' "Repeats"
// row and note, and the price change reminder. Plain words only ("every 3
// months", never "quarterly" or "recurring").
import assert from "node:assert/strict";
import test from "node:test";

import { subscriptionsCopy as copy } from "../src/client/copy/subscriptions-copy.js";
import { repeatsMessages } from "../src/client/copy/en-SG-entries.js";
import { remindersCopy } from "../src/client/copy/reminders-copy.js";
import { buildSubsGlance, buildSubscriptionsModel, endsMonthOptions } from "../src/client/subscriptions-model.js";

const series = (extra) => ({
  key: "STARHUB QUARTERLY|quarterly", name: "Starhub", period: "quarterly", kind: "fixed", status: "active", category: "Bills", account: "UOB One • Tim",
  usualDay: 2, nextDate: "2027-01-02", runLength: 4, latest: { date: "2026-10-02", amountMinor: 6960, ids: ["a"] },
  focus: { amountMinor: 6960, ids: ["a"] }, year: { amountMinor: 26220, ids: ["a", "b", "c", "d"] }, lowMinor: 6420, highMinor: 6960, ...extra
});

test("every 3 and 6 months read in plain words on the row and in the sheet", () => {
  assert.equal(copy.per(series()), "every 3 months");
  assert.equal(copy.per(series({ period: "half_yearly" })), "every 6 months");
  assert.equal(copy.per(series({ period: "yearly" })), "a year");
  assert.equal(copy.per(series({ period: "monthly" })), "a month");
  assert.equal(copy.meta(series()), "Bills · every 3 months, around 2 Jan · UOB One • Tim");
  assert.equal(copy.metaPhone(series()), "Every 3 months · around 2 Jan");
  assert.equal(copy.metaPhone(series({ period: "monthly" })), "Monthly · around the 2nd");
  assert.equal(copy.found(series()), "Found 4 in a row, every 3 months, in your entries.");
  assert.equal(copy.found(series({ period: "monthly", runLength: 13 })), "Found 13 months in a row in your entries.");
});

test("said by hand: the sheet says who said it and until when", () => {
  assert.equal(copy.found(series({ handMarked: true, runLength: 1 })), "You said this repeats every 3 months.");
  assert.equal(copy.found(series({ handMarked: true, period: "monthly", endsMonth: "2027-06" })), "You said this repeats every month, until Jun 2027.");
  assert.equal(copy.found(series({ handMarked: true, period: "yearly" })), "You said this repeats every year.");
  assert.equal(copy.repeatsValue(series({ endsMonth: "2027-06" })), "Every 3 months, until Jun 2027");
  assert.deepEqual(endsMonthOptions("2026-11").slice(0, 3), [
    { value: "", label: "No end date" },
    { value: "2026-11", label: "Nov 2026" },
    { value: "2026-12", label: "Dec 2026" }
  ]);
  assert.equal(endsMonthOptions("2026-11").length, 38);
});

test("Entries' row, mark and note", () => {
  assert.equal(repeatsMessages.value({ period: "half_yearly" }), "Every 6 months");
  assert.equal(repeatsMessages.value({ period: "monthly", endsMonth: "2027-01" }), "Every month, until Jan 2027");
  assert.equal(repeatsMessages.mark("Netflix"), "Netflix repeats: details");
  assert.equal(repeatsMessages.done({ period: "quarterly", endsMonth: null }), "Repeats every 3 months");
  assert.equal(repeatsMessages.done(null), "No longer repeats");
  // No app jargon in any of it.
  const words = [copy.found(series()), copy.meta(series()), repeatsMessages.value({ period: "quarterly" }), repeatsMessages.done({ period: "yearly" })].join(" ");
  assert.doesNotMatch(words, /recurring|series|cadence|quarterly|tag/i);
});

test("the price change reminder names every rhythm", () => {
  const { title, sentence } = remindersCopy.price;
  assert.equal(title({ payeeName: "Starhub", newText: "$69.60", period: "quarterly" }), "Starhub now costs $69.60 every 3 months");
  assert.equal(title({ payeeName: "Prudential", newText: "$618.50", period: "half_yearly" }), "Prudential now costs $618.50 every 6 months");
  assert.equal(title({ payeeName: "Spotify", newText: "$17.98", period: "monthly" }), "Spotify now costs $17.98 a month");
  assert.equal(sentence({ oldText: "$64.20", higher: true, priorCount: 3, period: "quarterly", dateText: "2 Oct" }), "Up from $64.20, its price for the 3 charges before. First new charge on 2 Oct.");
  assert.equal(sentence({ oldText: "$288", higher: true, priorCount: 2, period: "yearly", dateText: "21 Sep" }), "Up from $288, its price for the 2 yearly charges before. First new charge on 21 Sep.");
});

test("the wide card's bar keeps every 3 or 6 months apart from monthly and yearly", () => {
  const model = buildSubscriptionsModel({
    today: "2026-11-10", focusMonth: "2026-10", yearStartMonth: "2025-11", focusBeforeMinor: 0,
    series: [series(), series({ key: "N|monthly", period: "monthly", year: { amountMinor: 12000, ids: [] } }), series({ key: "G|yearly", period: "yearly", year: { amountMinor: 1390, ids: [] } })],
    mightRepeat: [], takenOff: []
  });
  const glance = buildSubsGlance(model, null);
  assert.deepEqual(glance.kinds.map((kind) => [kind.key, kind.minor]), [["monthly", 12000], ["spaced", 26220], ["yearly", 1390]]);
  assert.equal(copy.kindLabel.spaced, "Every 3 or 6 months");
});
