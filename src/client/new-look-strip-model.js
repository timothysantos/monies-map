// The strip (design.md "New look", "The strip"): the donut's job as one thin
// bar split into category colours, with name pills and shares under it. It
// reads the category share the page already has (Summary's
// categoryShareByMonth, Entries' expense breakdown); nothing is fetched.
// Pure, so the grouping and the share words are tested on their own.

// More than this many categories: the biggest six, then "+N more".
export const STRIP_TOP = 6;
const STRIP_MAX_PLAIN = STRIP_TOP + 1;
// Even a tiny category keeps a sliver a finger can find.
const MIN_SEGMENT_SHARE = 1 / 60;
export const REST_KEY = "everything-else";

// The words under the bar (owner change, 2026-12-18): each category's name
// in its colour, sized and weighted by its share on a square-root scale, so
// the biggest reads loudest and a sliver still reads.
export const WORD_SIZE = { min: 15, max: 28 };
export const WORD_WEIGHT = { min: 300, max: 800 };

/** A word's size (px) and weight for its value against the biggest shown. */
export function stripWordStyle(valueMinor, biggestMinor) {
  const scale = biggestMinor > 0 && valueMinor > 0 ? Math.sqrt(Math.min(1, valueMinor / biggestMinor)) : 0;
  return {
    size: Math.round(WORD_SIZE.min + (WORD_SIZE.max - WORD_SIZE.min) * scale),
    weight: Math.round((WORD_WEIGHT.min + (WORD_WEIGHT.max - WORD_WEIGHT.min) * scale) / 100) * 100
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

/**
 * The strip's segments. Shares are always of all the spending, so zooming
 * into "everything else" does not change a category's words.
 * @param {Array<{ key?: string, label: string, valueMinor: number, categoryId?: string, entryCount?: number, categoryName?: string }>} share
 * @param {{ zoom?: boolean }} [options] zoom: the categories inside "everything else"
 */
export function buildStrip(share, { zoom = false } = {}) {
  const items = (Array.isArray(share) ? share : [])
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
  const totalMinor = items.reduce((sum, item) => sum + item.valueMinor, 0);
  const grouped = items.length > STRIP_MAX_PLAIN;
  const head = grouped ? items.slice(0, STRIP_TOP) : items;
  const tail = grouped ? items.slice(STRIP_TOP) : [];
  const shown = zoom && grouped
    ? tail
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
    zoomed: Boolean(zoom && grouped),
    restCount: tail.length,
    segments: shown.map((item, index) => ({
      ...item,
      isRest: Boolean(item.isRest),
      // The segment's width as a share of the bar.
      width: weights[index] / weightTotal,
      share: stripShareText(item.valueMinor, totalMinor),
      shareNumber: stripShareNumber(item.valueMinor, totalMinor),
      // "+N more" is a plain light word; a category's word follows its share.
      word: item.isRest ? { size: WORD_SIZE.min, weight: WORD_WEIGHT.min } : stripWordStyle(item.valueMinor, biggest)
    }))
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
