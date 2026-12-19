import assert from "node:assert/strict";
import test from "node:test";

import { stripFilterWords } from "../src/client/new-look-strip-filter.jsx";
import {
  STRIP_TOP,
  buildDonut,
  buildStrip,
  describeStripFilter,
  fitWordCount,
  flooredParts,
  nextStripFilter,
  restCategoryNames,
  smallerCategoriesFrom,
  stripZoomForFilter
} from "../src/client/new-look-strip-model.js";

// The new look's strip as the Entries category filter (owner decision,
// 2026-12-19): "+N more" filters to the smaller categories, a word inside
// narrows to one, "all ›" clears, and the zoom is read back from the filter.

const share = (pairs) => pairs.map(([label, valueMinor]) => ({ key: label, label, valueMinor, entryCount: 1 }));
// 17 categories: the top six and "+11 more", like a busy month.
const NAMES = "Bills Groceries Food Travel Health Church Fun Transport Household Gifts Pets Books Phone Hair Coffee Parking Stamps".split(" ");
const BUSY = share(NAMES.map((name, index) => [name, 100_000 - index * 5_000]));
const SMALLER = NAMES.slice(STRIP_TOP);

test("+N more filters to exactly the smaller categories behind it", () => {
  assert.deepEqual(restCategoryNames(BUSY), SMALLER);
  assert.equal(SMALLER.length, 11);
  const next = nextStripFilter({ share: BUSY, categories: [], zoom: null, tap: { rest: true } });
  assert.deepEqual(next, { categories: SMALLER, from: STRIP_TOP });
  // Seven or fewer have no "+N more" and nothing behind it.
  assert.deepEqual(restCategoryNames(BUSY.slice(0, 7)), []);
});

test("the smaller categories are recognised in any order, and nothing else is", () => {
  assert.equal(smallerCategoriesFrom(BUSY, [...SMALLER].reverse()), STRIP_TOP);
  // Home's one-line strip shows four words: its "+13 more" is a tail too.
  assert.equal(smallerCategoriesFrom(BUSY, NAMES.slice(4)), 4);
  // Not a tail: one missing, one extra big one, the whole list, a single one.
  assert.equal(smallerCategoriesFrom(BUSY, SMALLER.slice(1)), null);
  assert.equal(smallerCategoriesFrom(BUSY, [...SMALLER.slice(1), "Bills"]), null);
  assert.equal(smallerCategoriesFrom(BUSY, NAMES), null);
  assert.equal(smallerCategoriesFrom(BUSY, ["Stamps"]), null);
  // The last two alone start after the sixth word: not a "+N more".
  assert.equal(smallerCategoriesFrom(BUSY, NAMES.slice(-2)), null);
});

test("the filters row names the filter: N smaller categories, one name, or its own words", () => {
  assert.equal(stripFilterWords(BUSY, SMALLER, 1), "11 smaller categories");
  assert.equal(stripFilterWords(BUSY, ["Groceries"], 1), "Groceries");
  // Cleared: the row's own words ("All entries").
  assert.equal(describeStripFilter(BUSY, []), null);
  assert.equal(stripFilterWords(BUSY, [], 0), "");
  // Two picked words are not the smaller categories: the row's own count.
  assert.equal(describeStripFilter(BUSY, ["Bills", "Food"]), null);
  assert.equal(stripFilterWords(BUSY, ["Bills", "Food"], 1), "");
  // With another filter on too the row counts them.
  assert.equal(stripFilterWords(BUSY, SMALLER, 2), "");
});

test("inside the zoom a word narrows to one, the same word goes back to the N", () => {
  const zoom = stripZoomForFilter(BUSY, SMALLER);
  assert.deepEqual(zoom, { from: STRIP_TOP, picked: "" });
  const one = nextStripFilter({ share: BUSY, categories: SMALLER, zoom, tap: { categoryName: "Pets" } });
  assert.deepEqual(one, { categories: ["Pets"], from: STRIP_TOP });
  const zoomOnOne = stripZoomForFilter(BUSY, one.categories, { lastFrom: one.from });
  assert.deepEqual(zoomOnOne, { from: STRIP_TOP, picked: "Pets" }, "still zoomed, Pets picked");
  // Another word moves the pick; the same word goes back to all of them.
  assert.deepEqual(nextStripFilter({ share: BUSY, categories: ["Pets"], zoom: zoomOnOne, tap: { categoryName: "Hair" } }).categories, ["Hair"]);
  assert.deepEqual(nextStripFilter({ share: BUSY, categories: ["Pets"], zoom: zoomOnOne, tap: { categoryName: "Pets" } }).categories, SMALLER);
  // "all ›" clears the category filter.
  assert.deepEqual(nextStripFilter({ share: BUSY, categories: ["Pets"], zoom: zoomOnOne, tap: { back: true } }), { categories: [], from: null });
});

test("the sync rule: the strip zooms from the filter and out when it is cleared", () => {
  assert.equal(stripZoomForFilter(BUSY, []), null, "cleared in the filters sheet: zoomed out");
  assert.equal(stripZoomForFilter(BUSY, ["Bills"]), null, "a top word: not zoomed");
  assert.equal(stripZoomForFilter(BUSY, ["Bills", "Food"]), null);
  // One small category picked in the sheet only shows inside "+N more".
  assert.deepEqual(stripZoomForFilter(BUSY, ["Stamps"]), { from: STRIP_TOP, picked: "Stamps" });
  // From Home's "+13 more": zoomed from the fifth word, and one picked
  // inside it stays there.
  assert.deepEqual(stripZoomForFilter(BUSY, NAMES.slice(4)), { from: 4, picked: "" });
  assert.deepEqual(stripZoomForFilter(BUSY, ["Health"], { lastFrom: 4 }), { from: 4, picked: "Health" });
  assert.equal(stripZoomForFilter(BUSY, ["Health"]), null, "without that zoom Health is a top word");
  // The zoom shows the same categories the filter holds.
  const strip = buildStrip(BUSY, { zoom: true, zoomFrom: 4 });
  assert.equal(strip.zoomed, true);
  assert.deepEqual(strip.segments.map((segment) => segment.label), NAMES.slice(4));
  // Few categories: nothing to zoom into.
  assert.equal(stripZoomForFilter(BUSY.slice(0, 7), ["Fun"]), null);
});

test("outside the zoom a word is added or taken away as before", () => {
  assert.deepEqual(nextStripFilter({ share: BUSY, categories: [], zoom: null, tap: { categoryName: "Food" } }).categories, ["Food"]);
  assert.deepEqual(nextStripFilter({ share: BUSY, categories: ["Food", "Bills"], zoom: null, tap: { categoryName: "Food" } }).categories, ["Bills"]);
});

// Home's one line (owner decision, 2026-12-19): whole words only.
test("Home's strip shows as many whole words as fit with +N more", () => {
  // Words 60 wide with 6 between: right edges 60, 126, 192, 258, ...
  const rights = Array.from({ length: 10 }, (_, index) => 60 * (index + 1) + 6 * index);
  const fit = (available) => fitWordCount({ rights, gap: 6, restWidth: 70, available });
  // 320: four words (258) + gap + "+N more" (70) = 334 does not fit; three do.
  assert.equal(fit(320), 3);
  assert.equal(fit(340), 4);
  // Two short words always fit a phone; a second word too long for the
  // line leaves one rather than a word cut short.
  assert.equal(fit(210), 2);
  const long = [60, 66 + 400, 66 + 400 + 66, 66 + 400 + 132];
  assert.equal(fitWordCount({ rights: long, gap: 6, restWidth: 70, available: 320 }), 1);
  // Never more than six before "+N more" (the Entries zoom starts there).
  assert.equal(fit(600), 6);
  // All of them fit: every word and no "+N more".
  assert.equal(fit(rights.at(-1)), 10);
  // "+N more" always stands for two or more: seven of eight never, even
  // when seven and a short "+1 more" would fit.
  assert.equal(fitWordCount({ rights: rights.slice(0, 8), gap: 6, restWidth: 20, available: rights[6] + 6 + 20, max: 10 }), 6);
  assert.equal(fitWordCount({ rights: [], gap: 0, restWidth: 0, available: 300 }), 0);
});

test("the donut: one slice per category in the strip's order, closing the ring, every category listed", () => {
  const donut = buildDonut(BUSY);
  // No "everything else" lump (owner decision, 2026-12-19): all 17 are
  // slices of their own, the 11 smaller ones too.
  assert.equal(donut.slices.length, NAMES.length);
  assert.deepEqual(donut.slices.map((slice) => slice.categoryName), NAMES);
  assert.ok(donut.slices.every((slice) => !("isRest" in slice)), "no slice stands for a group");
  assert.equal(donut.slices[0].start, 0);
  assert.ok(Math.abs(donut.slices.at(-1).end - 1) < 1e-9, "the slices close the ring");
  for (let index = 1; index < donut.slices.length; index += 1) assert.equal(donut.slices[index].start, donut.slices[index - 1].end);
  assert.deepEqual(donut.rows.map((row) => row.label), NAMES);
  assert.equal(donut.totalMinor, BUSY.reduce((sum, item) => sum + item.valueMinor, 0));
  assert.match(donut.rows[0].share, /^\d+%$/);
  // A bigger category keeps the bigger arc.
  const arc = (slice) => slice.end - slice.start;
  for (let index = 1; index < donut.slices.length; index += 1) assert.ok(arc(donut.slices[index - 1]) >= arc(donut.slices[index]));
  // Nothing spent: no slices.
  assert.deepEqual(buildDonut([]).slices, []);
});

test("a tiny category keeps a least arc of its own in the donut, and its row still says <1%", () => {
  const donut = buildDonut(share([["Rent", 1_000_000], ["Food", 400_000], ["Stamps", 5], ["Coins", 1]]));
  const arc = (slice) => slice.end - slice.start;
  assert.deepEqual(donut.slices.map((slice) => slice.label), ["Rent", "Food", "Stamps", "Coins"]);
  // 7.5 degrees each, not a hairline (5 and 1 of 1.4 million).
  assert.ok(Math.abs(arc(donut.slices[2]) - 1 / 48) < 1e-9);
  assert.ok(Math.abs(arc(donut.slices[3]) - 1 / 48) < 1e-9);
  assert.deepEqual(donut.rows.slice(2).map((row) => row.share), ["<1%", "<1%"]);
  // The big ones give up only what the floor takes, in their own ratio.
  assert.ok(Math.abs(arc(donut.slices[0]) / arc(donut.slices[1]) - 2.5) < 1e-9);
  assert.ok(Math.abs(donut.slices.at(-1).end - 1) < 1e-9);
  // Many tiny ones together never take more than 30% of the ring.
  const crowd = buildDonut(share([["Big", 1_000_000], ...Array.from({ length: 20 }, (_, index) => [`Tiny ${index}`, 1])]));
  assert.ok(crowd.slices.slice(1).reduce((sum, slice) => sum + arc(slice), 0) <= 0.3 + 1e-9);
  assert.equal(crowd.slices.length, 21);
});

test("flooredParts: none under the floor, adding up to 1, order kept", () => {
  const parts = flooredParts([1000, 10, 1], 0.1);
  assert.deepEqual(parts.map((part) => Math.round(part * 1000) / 1000), [0.8, 0.1, 0.1]);
  assert.deepEqual(flooredParts([3, 1], 0.01), [0.75, 0.25], "no sliver: plain shares");
  assert.deepEqual(flooredParts([], 0.1), []);
  // A floor bigger than an even share falls back to even shares.
  assert.deepEqual(flooredParts([5, 1, 1], 0.5).map((part) => Math.round(part * 1000) / 1000), [0.333, 0.333, 0.333]);
});

test("the strip's bar colours every category, while its words still group the smaller ones behind +N more", () => {
  const strip = buildStrip(BUSY);
  // The words: the top six and "+11 more".
  assert.equal(strip.segments.length, STRIP_TOP + 1);
  assert.equal(strip.segments.at(-1).isRest, true);
  // The bar: all 17, none a group, the 11 behind "+N more" marked as such.
  assert.deepEqual(strip.bar.map((part) => part.categoryName), NAMES);
  assert.ok(strip.bar.every((part) => !part.isRest));
  assert.deepEqual(strip.bar.map((part) => part.inRest), NAMES.map((_, index) => index >= STRIP_TOP));
  assert.ok(Math.abs(strip.bar.reduce((sum, part) => sum + part.width, 0) - 1) < 1e-9);
  // Zoomed into the smaller ones: the bar is those alone.
  const zoomed = buildStrip(BUSY, { zoom: true });
  assert.deepEqual(zoomed.bar.map((part) => part.categoryName), SMALLER);
  assert.ok(zoomed.bar.every((part) => !part.inRest));
  // Seven or fewer: every word shows, nothing is behind "+N more".
  assert.ok(buildStrip(BUSY.slice(0, 7)).bar.every((part) => !part.inRest));
});

test("a filtered donut shows the selection: picked slices and rows, the picked total over the whole", () => {
  const whole = BUSY.reduce((sum, item) => sum + item.valueMinor, 0);
  const smaller = buildDonut(BUSY, SMALLER);
  assert.equal(smaller.filtered, true);
  assert.equal(smaller.pickedMinor, BUSY.slice(STRIP_TOP).reduce((sum, item) => sum + item.valueMinor, 0));
  assert.equal(smaller.totalMinor, whole);
  // Each smaller category's own slice is in colour; the six top ones fade.
  assert.deepEqual(smaller.slices.map((slice) => slice.picked), NAMES.map((_, index) => index >= STRIP_TOP));
  assert.deepEqual(smaller.rows.filter((row) => row.picked).map((row) => row.label), SMALLER);
  const one = buildDonut(BUSY, ["Food"]);
  assert.equal(one.pickedMinor, 90_000);
  assert.equal(one.pickedShare, `${Math.round((100 * 90_000) / whole)}%`);
  assert.deepEqual(one.slices.filter((slice) => slice.picked).map((slice) => slice.label), ["Food"]);
  // No filter (or one that names no category here): as before, nothing faded.
  for (const picked of [[], ["Nowhere"]]) {
    const plain = buildDonut(BUSY, picked);
    assert.equal(plain.filtered, false);
    assert.equal(plain.pickedMinor, whole);
    assert.ok(plain.slices.every((slice) => !slice.picked));
  }
});
