// The strip (design.md "New look", "The strip"): the donut's job as one thin
// bar split into category colours, with name pills and shares under it. It
// reads the category share the page already has (Summary's
// categoryShareByMonth, Entries' expense breakdown); nothing is fetched.
// Pure, so the grouping and the share words are tested on their own.

// More than this many categories: the biggest six, then "+N more".
export const STRIP_TOP = 6;
// Even a tiny category keeps a sliver a finger can find.
const MIN_SEGMENT_SHARE = 1 / 60;
export const REST_KEY = "everything-else";

// The words under the bar (owner change, 2026-12-18): each category's name
// in its colour, sized and weighted by its share on a square-root scale, so
// the biggest reads loudest and a sliver still reads.
export const WORD_SIZE = { min: 15, max: 28 };
// Light words (owner decision, 2026-12-18, the calm home): 300, and 500 for
// a category over 15% of the spending.
export const WORD_WEIGHT = { light: 300, strong: 500, strongShare: 0.15 };

/** A word's size (px) and weight for its value against the biggest shown. */
export function stripWordStyle(valueMinor, biggestMinor, maxSize = WORD_SIZE.max, totalMinor = 0) {
  const scale = biggestMinor > 0 && valueMinor > 0 ? Math.sqrt(Math.min(1, valueMinor / biggestMinor)) : 0;
  return {
    size: Math.round(WORD_SIZE.min + (maxSize - WORD_SIZE.min) * scale),
    weight: totalMinor > 0 && valueMinor / totalMinor > WORD_WEIGHT.strongShare ? WORD_WEIGHT.strong : WORD_WEIGHT.light
  };
}

/** The small number after a word: "32", "<1" under 1%, "" for nothing. */
export function stripShareNumber(valueMinor, totalMinor) {
  return stripShareText(valueMinor, totalMinor).replace("%", "");
}

/** "<1%" for a sliver, else the whole percent; "" when there is nothing. */
export function stripShareText(valueMinor, totalMinor) {
  if (!(totalMinor > 0) || !(valueMinor > 0)) return "";
  const percent = (100 * valueMinor) / totalMinor;
  return percent < 1 ? "<1%" : `${Math.round(percent)}%`;
}

// The share as the strip orders it: spending only, biggest first, a tie by
// name.
function stripItems(share) {
  return (Array.isArray(share) ? share : [])
    .filter((item) => item && typeof item.label === "string" && item.valueMinor > 0)
    .map((item) => ({
      key: item.key ?? item.label,
      label: item.label,
      categoryName: item.categoryName ?? item.label,
      categoryId: item.categoryId,
      valueMinor: item.valueMinor,
      entryCount: item.entryCount ?? 0,
      count: 0,
      isRest: false
    }))
    .sort((left, right) => right.valueMinor - left.valueMinor || left.label.localeCompare(right.label));
}

/**
 * The strip's segments. Shares are always of all the spending, so zooming
 * into "everything else" does not change a category's words.
 * @param {Array<{ key?: string, label: string, valueMinor: number, categoryId?: string, entryCount?: number, categoryName?: string }>} share
 * @param {{ zoom?: boolean, zoomFrom?: number | null, top?: number, wordMax?: number }} [options]
 *   zoom: the categories inside "+N more"; zoomFrom: where the zoom starts
 *   in the strip's order when it is not at `top` (Entries opened from
 *   Home's "+N more", whose four words leave more behind it); top: how many
 *   words before "+N more" (Home's one-line strip shows 4); wordMax: the
 *   biggest word's size
 */
export function buildStrip(share, { zoom = false, zoomFrom = null, top = STRIP_TOP, wordMax = WORD_SIZE.max } = {}) {
  const items = stripItems(share);
  const totalMinor = items.reduce((sum, item) => sum + item.valueMinor, 0);
  const grouped = items.length > top + 1;
  const head = grouped ? items.slice(0, top) : items;
  const tail = grouped ? items.slice(top) : [];
  const zoomStart = zoom ? (Number.isInteger(zoomFrom) ? zoomFrom : top) : -1;
  const zoomTail = zoomStart >= 1 && items.length - zoomStart >= 2 ? items.slice(zoomStart) : null;
  const shown = zoomTail
    ? zoomTail
    : grouped
      ? [...head, { key: REST_KEY, label: `+${tail.length} more`, categoryName: "", categoryId: undefined, valueMinor: tail.reduce((sum, item) => sum + item.valueMinor, 0), entryCount: 0, count: tail.length, isRest: true }]
      : head;
  const shownTotal = shown.reduce((sum, item) => sum + item.valueMinor, 0);
  const floor = shownTotal * MIN_SEGMENT_SHARE;
  const weights = shown.map((item) => Math.max(item.valueMinor, floor));
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  const biggest = Math.max(0, ...shown.filter((item) => !item.isRest).map((item) => item.valueMinor));
  return {
    totalMinor,
    shownTotalMinor: shownTotal,
    grouped,
    zoomed: Boolean(zoomTail),
    restCount: tail.length,
    segments: shown.map((item, index) => ({
      ...item,
      isRest: Boolean(item.isRest),
      // The segment's width as a share of the bar.
      width: weights[index] / weightTotal,
      share: stripShareText(item.valueMinor, totalMinor),
      shareNumber: stripShareNumber(item.valueMinor, totalMinor),
      // "+N more" is a plain light word; a category's word follows its share.
      word: item.isRest ? { size: WORD_SIZE.min, weight: WORD_WEIGHT.light } : stripWordStyle(item.valueMinor, biggest, wordMax, totalMinor)
    }))
  };
}

// A category's colour as the colour preset shows it (palette-colour.js),
// read from the category list. Written here rather than imported: a module
// the first screen and this lazy chunk both import is split into a
// first-screen file of its own (scripts/check-initial-bundle.mjs).
export function categoryColour(categories, name) {
  const hex = (categories ?? []).find((category) => category.name === name)?.colorHex;
  return typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `var(--cat-${hex.slice(1).toLowerCase()}, ${hex})` : "var(--muted)";
}

// --- The strip as the Entries category filter (owner decision, 2026-12-19) ---
// With the new look on, the strip always changes what the list shows: "+N
// more" filters to those N smaller categories, a word inside narrows to
// that one, "all ›" clears it. These read the zoom back from the filter so
// the strip and the filters sheet agree both ways.

/** The names behind the strip's "+N more" (none when it has none). */
export function restCategoryNames(share, top = STRIP_TOP) {
  const items = stripItems(share);
  return items.length > top + 1 ? items.slice(top).map((item) => item.categoryName) : [];
}

/** The smaller categories from a place in the strip's order onwards. */
export function smallerCategoryNames(share, from) {
  return stripItems(share).slice(from).map((item) => item.categoryName);
}

/**
 * Where a category filter of exactly the smaller categories starts in the
 * strip's order (the tail a "+N more" stands for, on Entries or on Home),
 * or null: at least two, the biggest left out, starting no later than `top`.
 * @param {any[]} share
 * @param {string[]} categories the Entries category filter
 */
export function smallerCategoriesFrom(share, categories, top = STRIP_TOP) {
  const names = new Set(Array.isArray(categories) ? categories : []);
  if (names.size < 2) return null;
  const items = stripItems(share);
  const from = items.length - names.size;
  if (from < 1 || from > top) return null;
  return items.slice(from).every((item) => names.has(item.categoryName)) ? from : null;
}

/**
 * The strip's zoom read from the category filter (the sync rule): zoomed
 * when the filter is the smaller categories, or one of them picked inside
 * the zoom (`lastFrom`: where the last zoom started, so one picked from
 * Home's longer "+N more" stays in it), or one category that only shows
 * inside "+N more". `picked` is that one category, "" for all of them.
 * @returns {{ from: number, picked: string } | null}
 */
export function stripZoomForFilter(share, categories, { lastFrom = null, top = STRIP_TOP } = {}) {
  const list = Array.isArray(categories) ? categories : [];
  const from = smallerCategoriesFrom(share, list, top);
  if (from !== null) return { from, picked: "" };
  if (list.length !== 1) return null;
  const items = stripItems(share);
  const index = items.findIndex((item) => item.categoryName === list[0]);
  const inTail = (start) => Number.isInteger(start) && start >= 1 && start <= top && items.length - start >= 2 && index >= start;
  if (inTail(lastFrom)) return { from: lastFrom, picked: list[0] };
  if (items.length > top + 1 && inTail(top)) return { from: top, picked: list[0] };
  return null;
}

/**
 * The next category filter for a tap on the Entries strip. "+N more": its
 * N smaller categories. Inside the zoom a word narrows to that one, and the
 * same word again goes back to the N. Outside it a word is added or taken
 * away, as before.
 * @param {{ share: any[], categories: string[], zoom: { from: number, picked: string } | null, tap: { rest?: boolean, back?: boolean, categoryName?: string }, top?: number }} input
 * @returns {{ categories: string[], from: number | null }}
 */
export function nextStripFilter({ share, categories, zoom, tap, top = STRIP_TOP }) {
  const list = Array.isArray(categories) ? categories : [];
  if (tap.back) return { categories: [], from: null };
  if (tap.rest) return { categories: restCategoryNames(share, top), from: top };
  const name = tap.categoryName ?? "";
  if (zoom) {
    return zoom.picked === name
      ? { categories: smallerCategoryNames(share, zoom.from), from: zoom.from }
      : { categories: [name], from: zoom.from };
  }
  return { categories: list.includes(name) ? list.filter((item) => item !== name) : [...list, name], from: null };
}

/**
 * What the filters row says the category filter is: the smaller
 * categories' count, or the one category by name; null otherwise (the row
 * then counts the filters as before).
 * @returns {{ smaller: number } | { name: string } | null}
 */
export function describeStripFilter(share, categories, top = STRIP_TOP) {
  const list = Array.isArray(categories) ? categories : [];
  if (smallerCategoriesFrom(share, list, top) !== null) return { smaller: new Set(list).size };
  return list.length === 1 ? { name: list[0] } : null;
}

/**
 * How many whole words Home's one-line strip shows before "+N more" (owner
 * decision, 2026-12-19: no word is cut short). `rights` are the words' right
 * edges laid out in one line from 0, biggest first; `restWidth` is the
 * widest "+N more"; `gap` the space between words. As many as fit with
 * "+N more" after them, at most `max` (where Entries' zoom starts). Two
 * or more on any phone line; only a second word too long for the line
 * leaves one, rather than a word cut short. Every word when all of them fit
 * without "+N more", which always stands for two or more.
 * @param {{ rights: number[], gap: number, restWidth: number, available: number, max?: number }} input
 */
export function fitWordCount({ rights, gap, restWidth, available, max = STRIP_TOP }) {
  const count = rights.length;
  if (count === 0) return 0;
  if (rights[count - 1] <= available) return count;
  const most = Math.max(1, Math.min(max, count - 2));
  for (let shown = most; shown >= 1; shown -= 1) {
    if (rights[shown - 1] + gap + restWidth <= available) return shown;
  }
  return 1;
}

/**
 * The strip opened into a donut (owner decision, 2026-12-19): the slices in
 * the strip's order (its words and "everything else", hatched), each an arc
 * of the whole by its spending, and every category under it. With a
 * category filter (`picked`) it shows the selection: the picked slices and
 * rows, and the picked total (`pickedMinor`, the same rows as the list
 * shows) over the whole. "Everything else" is picked when any category in
 * it is.
 * @param {any[]} share
 * @param {number} [top]
 * @param {string[]} [picked] the category filter
 */
export function buildDonut(share, top = STRIP_TOP, picked = []) {
  const strip = buildStrip(share, { top });
  const items = stripItems(share);
  const names = new Set(Array.isArray(picked) ? picked : []);
  const restNames = strip.grouped ? items.slice(top).map((item) => item.categoryName) : [];
  const filtered = items.some((item) => names.has(item.categoryName));
  let start = 0;
  const slices = strip.segments.map((segment) => {
    const part = strip.totalMinor > 0 ? segment.valueMinor / strip.totalMinor : 0;
    const isPicked = filtered && (segment.isRest ? restNames.some((name) => names.has(name)) : names.has(segment.categoryName));
    const slice = { key: segment.key, label: segment.label, categoryName: segment.categoryName, isRest: segment.isRest, picked: isPicked, start, end: start + part };
    start += part;
    return slice;
  });
  const pickedMinor = filtered ? items.filter((item) => names.has(item.categoryName)).reduce((sum, item) => sum + item.valueMinor, 0) : strip.totalMinor;
  return {
    totalMinor: strip.totalMinor,
    filtered,
    pickedMinor,
    pickedShare: stripShareText(pickedMinor, strip.totalMinor),
    slices,
    rows: items.map((item) => ({ key: item.key, label: item.label, categoryName: item.categoryName, valueMinor: item.valueMinor, share: stripShareText(item.valueMinor, strip.totalMinor), picked: filtered && names.has(item.categoryName) }))
  };
}

/**
 * The segment under a point along the bar (0 at its left edge), for the
 * magnifier: the readout follows the thumb.
 * @param {Array<{ width: number }>} segments
 * @param {number} fraction 0..1 along the bar
 */
export function segmentIndexAt(segments, fraction) {
  if (!segments.length) return -1;
  const at = Math.max(0, Math.min(1, Number(fraction) || 0));
  let edge = 0;
  for (let index = 0; index < segments.length; index += 1) {
    edge += segments[index].width;
    if (at < edge) return index;
  }
  return segments.length - 1;
}
