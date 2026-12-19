import { preloadableLazy } from "./preloadable-lazy";

// The category list's lazy parts (category-picker-host.jsx draws them), kept
// apart so the route warmup can load them ahead (chooser-warmup.js) without
// the first screen importing the host, its Radix dialog and popover. Each is
// a preloadable lazy component (preloadable-lazy.js): loaded ahead, the
// list's first open neither fetches nor suspends.
export const PickerSheet = preloadableLazy(() => import("./picker-sheet"));
export const CategoryPopoverContent = preloadableLazy(() => import("./category-popover-content"));

/**
 * The sheet and the list on a phone, the popover (which holds the list) on
 * a wide screen.
 * @param {boolean} phone
 */
export function preloadCategoryPicker(phone) {
  return phone
    ? PickerSheet.preload().then((module) => /** @type {any} */ (module).preloadCategoryPickList?.())
    : CategoryPopoverContent.preload();
}
