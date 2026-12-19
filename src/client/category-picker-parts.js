import { moduleLoader } from "./loaded-module";

// The category list's lazy parts (category-picker-host.jsx draws them), kept
// apart so the route warmup can load them ahead (chooser-warmup.js) without
// the first screen importing the host, its Radix dialog and popover. Each is
// a module loader (loaded-module.js): loaded ahead, the list's first open
// neither fetches nor waits on React's 300 ms Suspense hold.
const pickerSheet = moduleLoader(() => import("./picker-sheet"));
const categoryPopoverContent = moduleLoader(() => import("./category-popover-content"));
export const PickerSheet = pickerSheet.Lazy;
export const CategoryPopoverContent = categoryPopoverContent.Lazy;

/**
 * The sheet and the list on a phone, the popover (which holds the list) on
 * a wide screen.
 * @param {boolean} phone
 */
export function preloadCategoryPicker(phone) {
  return phone
    ? pickerSheet.preload().then((module) => module.preloadCategoryPickList())
    : categoryPopoverContent.preload();
}
