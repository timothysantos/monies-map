import assert from "node:assert/strict";
import test from "node:test";

import { buildMonthGauge, daysInMonth, monthGaugeWords, msUntilNextAppDay } from "../src/client/new-look-month-model.js";
import { STRIP_TOP, WORD_SIZE, WORD_WEIGHT, buildStrip, segmentIndexAt, stripShareNumber, stripShareText, stripWordStyle } from "../src/client/new-look-strip-model.js";

test("left to spend is the plan minus what was spent, with an amount a day and the days left", () => {
  // 17 Dec: 15 days left counting today. $4,400 plan, $3,160 spent.
  const gauge = buildMonthGauge({ plannedMinor: 440_000, spentMinor: 316_000, month: "2026-12", today: "2026-12-17" });
  assert.equal(gauge.hasPlan, true);
  assert.equal(gauge.leftMinor, 124_000);
  assert.equal(gauge.isOver, false);
  assert.equal(gauge.daysLeft, 15);
  // $1,240 / 15 = $82.66: rounded down to whole dollars.
  assert.equal(gauge.perDayMinor, 8_200);
  assert.equal(gauge.level, 124_000 / 440_000);
  assert.equal(gauge.day, 17);
  assert.equal(gauge.days, 31);
  // 72% of the money against 55% of the month: 17 points ahead.
  assert.deepEqual(gauge.pace, { verdict: "ahead", points: 17 });
});

test("over plan has nothing a day, an empty number and says so", () => {
  const gauge = buildMonthGauge({ plannedMinor: 100_000, spentMinor: 112_345, month: "2026-12", today: "2026-12-10" });
  assert.equal(gauge.leftMinor, -12_345);
  assert.equal(gauge.isOver, true);
  assert.equal(gauge.level, 0);
  assert.equal(gauge.perDayMinor, null, "no amount a day to spend when the plan is used up");
  assert.equal(gauge.pace.verdict, "ahead");
});

test("a month with no plan shows what was spent, no amount a day and no pace", () => {
  const gauge = buildMonthGauge({ plannedMinor: 0, spentMinor: 50_000, month: "2026-12", today: "2026-12-10" });
  assert.equal(gauge.hasPlan, false);
  assert.equal(gauge.leftMinor, null);
  assert.equal(gauge.perDayMinor, null);
  assert.equal(gauge.pace, null);
  assert.equal(gauge.level, 0);
  assert.equal(gauge.spentMinor, 50_000);
  const missing = buildMonthGauge({ plannedMinor: undefined, spentMinor: undefined, month: "2026-12", today: "2026-12-10" });
  assert.equal(missing.hasPlan, false);
  assert.equal(missing.spentMinor, 0);
});

test("a past month has no days left; the pace reads in step, ahead or behind", () => {
  const past = buildMonthGauge({ plannedMinor: 300_000, spentMinor: 100_000, month: "2026-11", today: "2026-12-17" });
  assert.equal(past.daysLeft, 0);
  assert.equal(past.perDayMinor, null);
  assert.equal(past.day, 30);
  assert.deepEqual(past.pace, { verdict: "behind", points: 67 });
  const inStep = buildMonthGauge({ plannedMinor: 310_000, spentMinor: 160_000, month: "2026-12", today: "2026-12-16" });
  assert.equal(inStep.pace.verdict, "in_step");
  // A month to come has not started: all its days are left and no pace.
  const future = buildMonthGauge({ plannedMinor: 300_000, spentMinor: 0, month: "2027-01", today: "2026-12-17" });
  assert.equal(future.daysLeft, 31);
  assert.equal(future.pace, null);
  assert.equal(daysInMonth("2028-02"), 29);
  assert.equal(daysInMonth("nonsense"), 0);
});

test("the last day of the month still counts as a day to spend", () => {
  const gauge = buildMonthGauge({ plannedMinor: 100_000, spentMinor: 90_000, month: "2026-12", today: "2026-12-31" });
  assert.equal(gauge.daysLeft, 1);
  assert.equal(gauge.perDayMinor, 10_000);
});

const share = (pairs) => pairs.map(([label, valueMinor]) => ({ key: label, label, valueMinor, entryCount: 1 }));

test("seven categories or fewer show as they are, biggest first", () => {
  const strip = buildStrip(share([["Food", 46_300], ["Bills", 90_000], ["Groceries", 70_200], ["Fun", 9_600], ["Transport", 11_800], ["Household", 14_000], ["Other", 36_800]]));
  assert.equal(strip.grouped, false);
  assert.deepEqual(strip.segments.map((item) => item.label), ["Bills", "Groceries", "Food", "Other", "Household", "Transport", "Fun"]);
  assert.equal(strip.totalMinor, 278_700);
  assert.equal(strip.segments[0].share, "32%");
  const widths = strip.segments.reduce((sum, item) => sum + item.width, 0);
  assert.ok(Math.abs(widths - 1) < 1e-9, "the segments fill the bar");
});

test("more than seven: the top six, then +N more, and the zoom shows the rest", () => {
  const many = share([["A", 50_000], ["B", 40_000], ["C", 30_000], ["D", 20_000], ["E", 10_000], ["F", 9_000], ["G", 800], ["H", 700], ["I", 100]]);
  const strip = buildStrip(many);
  assert.equal(strip.grouped, true);
  assert.equal(strip.segments.length, STRIP_TOP + 1);
  const rest = strip.segments.at(-1);
  assert.equal(rest.isRest, true);
  assert.equal(rest.label, "+3 more");
  assert.deepEqual(rest.word, { size: WORD_SIZE.min, weight: WORD_WEIGHT.light }, "a light word");
  assert.equal(rest.count, 3);
  assert.equal(rest.valueMinor, 1_600);
  const zoomed = buildStrip(many, { zoom: true });
  assert.equal(zoomed.zoomed, true);
  assert.deepEqual(zoomed.segments.map((item) => item.label), ["G", "H", "I"]);
  // Shares stay of all the spending when zoomed in.
  assert.equal(zoomed.segments[0].share, "<1%");
  assert.equal(zoomed.totalMinor, strip.totalMinor);
  // Exactly seven is not grouped: no "everything else" with one category in it.
  assert.equal(buildStrip(many.slice(0, 7)).grouped, false);
  assert.equal(buildStrip(many.slice(0, 7), { zoom: true }).zoomed, false, "nothing to zoom into");
});

test("a sliver reads <1% and keeps a width a finger can find; nothing is not a segment", () => {
  assert.equal(stripShareText(9, 1_000), "<1%");
  assert.equal(stripShareText(10, 1_000), "1%");
  assert.equal(stripShareText(994, 1_000), "99%");
  assert.equal(stripShareText(0, 1_000), "");
  assert.equal(stripShareText(5, 0), "");
  const strip = buildStrip(share([["Big", 1_000_000], ["Tiny", 1], ["Refunded", 0], ["Negative", -50]]));
  assert.deepEqual(strip.segments.map((item) => item.label), ["Big", "Tiny"]);
  assert.ok(strip.segments[1].width > 0.01, "a tiny category is still visible");
  assert.deepEqual(buildStrip(null).segments, []);
});

test("the magnifier reads the segment under the thumb", () => {
  const segments = [{ width: 0.5 }, { width: 0.3 }, { width: 0.2 }];
  assert.equal(segmentIndexAt(segments, 0), 0);
  assert.equal(segmentIndexAt(segments, 0.49), 0);
  assert.equal(segmentIndexAt(segments, 0.5), 1);
  assert.equal(segmentIndexAt(segments, 0.95), 2);
  assert.equal(segmentIndexAt(segments, 1.4), 2, "past the end is the last one");
  assert.equal(segmentIndexAt(segments, -1), 0);
  assert.equal(segmentIndexAt([], 0.5), -1);
});

test("each word is sized and weighted by its share on a square-root scale, with its share number", () => {
  assert.deepEqual(stripWordStyle(100, 100, 28, 400), { size: 28, weight: 500 }, "the biggest reads loudest; over 15% of the spending is 500");
  assert.deepEqual(stripWordStyle(25, 100, 28, 400), { size: 22, weight: 300 }, "a quarter of the biggest: half way (square root); 6% stays light");
  assert.deepEqual(stripWordStyle(60, 100, 28, 400), { size: 25, weight: 300 }, "exactly 15% stays light");
  assert.deepEqual(stripWordStyle(0, 100), { size: 15, weight: 300 });
  assert.deepEqual(stripWordStyle(5, 0), { size: 15, weight: 300 }, "nothing to compare with");
  assert.deepEqual(stripWordStyle(200, 100, 28, 200), { size: 28, weight: 500 }, "never past the biggest");
  assert.deepEqual(stripWordStyle(100, 100, 20), { size: 20, weight: 300 }, "Home's one-line strip: smaller words");
  const strip = buildStrip(share([["Bills", 32_000], ["Food", 8_000], ["Fun", 60_000], ["Tiny", 1]]));
  assert.deepEqual(strip.segments.map((item) => [item.label, item.shareNumber, item.word.size, item.word.weight]), [["Fun", "60", 28, 500], ["Bills", "32", 24, 500], ["Food", "8", 20, 300], ["Tiny", "<1", 15, 300]]);
  assert.equal(stripShareNumber(0, 100), "");
});

test("with money hidden the month's words are the same over or under the plan", () => {
  const under = buildMonthGauge({ plannedMinor: 440_000, spentMinor: 316_000, month: "2026-12", today: "2026-12-17" });
  const over = buildMonthGauge({ plannedMinor: 100_000, spentMinor: 112_345, month: "2026-12", today: "2026-12-17" });
  const noPlan = buildMonthGauge({ plannedMinor: 0, spentMinor: 5_000, month: "2026-12", today: "2026-12-17" });
  assert.deepEqual(monthGaugeWords(under, { moneyShown: false }), { label: "hidden", sub: "daysLeft" });
  assert.deepEqual(monthGaugeWords(over, { moneyShown: false }), monthGaugeWords(under, { moneyShown: false }), "nothing shows the sign");
  assert.deepEqual(monthGaugeWords(noPlan, { moneyShown: false }), monthGaugeWords(under, { moneyShown: false }));
  // Shown, each says what happened.
  assert.deepEqual(monthGaugeWords(under, { moneyShown: true }), { label: "left", sub: "perDay" });
  assert.deepEqual(monthGaugeWords(over, { moneyShown: true }), { label: "over", sub: "daysLeft" });
  assert.deepEqual(monthGaugeWords(noPlan, { moneyShown: true }), { label: "spent", sub: "daysLeft" });
});

test("both strips read the same set: spending, without money moved to Savings or Investments", async () => {
  const { spendingCategoryShare } = await import("../src/domain/money-jobs.ts");
  const share = [{ label: "Savings", valueMinor: 500 }, { label: "Food", valueMinor: 100 }, { label: "investments", valueMinor: 300 }, { categoryName: "Bills", label: "Bills", valueMinor: 50 }];
  assert.deepEqual(spendingCategoryShare(share).map((item) => item.label), ["Food", "Bills"]);
  assert.deepEqual(spendingCategoryShare(null), []);
});

test("Home's day turns over at Singapore midnight", () => {
  // 23:59:00 in Singapore is 15:59:00 UTC.
  assert.equal(msUntilNextAppDay(Date.UTC(2026, 11, 18, 15, 59, 0)), 61_000);
  // Just after midnight: nearly a whole day to wait.
  assert.equal(msUntilNextAppDay(Date.UTC(2026, 11, 18, 16, 0, 0)), 24 * 60 * 60 * 1000 + 1_000);
});
