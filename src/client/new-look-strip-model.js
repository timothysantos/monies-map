// The strip (design.md "New look", "The strip"): the donut's job as one thin
// bar split into category colours, with name pills and shares under it. It
// reads the category share the page already has (Summary's
// categoryShareByMonth, Entries' expense breakdown); nothing is fetched.
// Pure, so the grouping and the share words are tested on their own.

// More than this many categories: the biggest six, then "everything else".
export const STRIP_TOP = 6;
const STRIP_MAX_PLAIN = STRIP_TOP + 1;
// Even a tiny category keeps a sliver a finger can find.
const MIN_SEGMENT_SHARE = 1 / 60;
export const REST_KEY = "everything-else";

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
      ? [...head, { key: REST_KEY, label: "everything else", categoryName: "", categoryId: undefined, valueMinor: tail.reduce((sum, item) => sum + item.valueMinor, 0), entryCount: 0, count: tail.length, isRest: true }]
      : head;
  const shownTotal = shown.reduce((sum, item) => sum + item.valueMinor, 0);
  const floor = shownTotal * MIN_SEGMENT_SHARE;
  const weights = shown.map((item) => Math.max(item.valueMinor, floor));
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0) || 1;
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
      share: stripShareText(item.valueMinor, totalMinor)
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
