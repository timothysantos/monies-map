// Whether this device has the new look switched on (owner redesign,
// 2026-12-18). TODO(redesign): stub for the Ask threads branch; the shell
// branch owns the real switch and its device-storage key. Merge onto that
// module and drop this one, keeping the `isNewLook()` name.

import { deviceStorage } from "./device-storage";

export const NEW_LOOK_STORAGE_KEY = "monies.newLook.v1";

/** @returns {boolean} */
export function isNewLook() {
  try {
    const value = deviceStorage()?.getItem(NEW_LOOK_STORAGE_KEY);
    return value === "on" || value === "1" || value === "true";
  } catch {
    return false;
  }
}
