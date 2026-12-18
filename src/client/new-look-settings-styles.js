import { isNewLook, useNewLook } from "./new-look-switch";

// The new look's styles for Settings, Help, Ask and Pick a month
// (new-look-settings.css; design.md "New look", "Settings, Help and Ask").
// Asked for only while Settings' "Try the new look" is on, by the pages that
// use them (all lazy routes or sheets), so with the switch off the file is
// never downloaded and the first screen carries none of it.
/** @type {Promise<unknown> | null} */
let loading = null;

/** @param {() => Promise<unknown>} [load] */
export function loadNewLookSettingsStyles(load = () => import("./new-look-settings.css")) {
  // A failed load (offline) tries again next time; the page works unstyled.
  loading ??= load().catch(() => {
    loading = null;
  });
  return loading;
}

/** Starts the styles' load as the page draws, while the new look is on. */
export function useNewLookSettingsStyles() {
  const on = useNewLook();
  if (on) void loadNewLookSettingsStyles();
  return on;
}

// Asked for as soon as a page that uses them is downloaded, so they are
// usually in before it draws.
if (typeof window !== "undefined" && isNewLook()) void loadNewLookSettingsStyles();
