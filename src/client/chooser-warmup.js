// The new look's category list loads ahead (design.md "New look", the
// category list; "Category list" for its chunks). Its files are lazy
// chunks fetched only when a list opens, which made the first open about
// 930 ms at a 4x slower CPU. On the pages where a category is chosen most
// (Entries, Ask, Splits) they are asked for once the page is usable and
// quiet, as optional work through the warmup scheduler's gates
// (use-route-warmup.js, route-warmup-scheduler.js offerChunk): the
// sheet and the list on a phone, the popover and the list on a wide
// screen, through the picker's module loaders (category-picker-parts.js,
// loaded-module.js), so the first open neither fetches nor waits. Never on the first screen's path, never with the switch off, never
// with Save-Data or offline, and once a visit. A failed load is forgotten,
// so the list's own open tries again.

export const CHOOSER_ROUTES = Object.freeze(["entries", "ask", "splits"]);

/** @type {Promise<unknown> | null} */
let warming = null;

/**
 * @param {{ routeId: string, newLook: boolean, phone: boolean, saveData?: boolean, online?: boolean }} context
 * @returns {boolean} whether the load was started now
 */
export function shouldWarmChoosers({ routeId, newLook, saveData = false, online = true }) {
  return Boolean(newLook && online && !saveData && CHOOSER_ROUTES.includes(routeId));
}

/**
 * The loaders come from the caller (use-route-warmup.js hands in
 * category-picker-host.jsx's preload), so this module imports nothing and
 * no dynamic import of a first-screen module splits the first screen.
 * @param {{ routeId: string, newLook: boolean, phone: boolean, saveData?: boolean, online?: boolean }} context
 * @param {{ sheet: () => Promise<unknown>, popover: () => Promise<unknown>, list?: () => Promise<unknown> }} loaders
 */
export function warmChoosers(context, loaders) {
  if (warming || !shouldWarmChoosers(context)) {
    return false;
  }
  const { sheet, popover, list = () => Promise.resolve() } = loaders;
  warming = Promise.all([context.phone ? sheet() : popover(), list()]).catch(() => {
    warming = null;
  });
  return true;
}

/** The load warmChoosers started (null before, or after a failure). */
export function chooserWarmup() {
  return warming;
}

/** Tests only: forget that a visit warmed the lists. */
export function resetChooserWarmup() {
  warming = null;
}
