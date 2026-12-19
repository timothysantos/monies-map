import { useSyncExternalStore } from "react";

// The new look on a computer (design.md "New Look", "Desktop"; the owner's
// V8desk mocks): from 761 px the word bar is a rail at the left beside the
// page; from 1100 px a right column joins them, where whatever is open shows
// (a sheet, a dialog, Ask's thread, Home's cards) while the page stays in
// view. The widths match new-look-desk.css, and NEW_LOOK_DESK_MIN_WIDTH in
// new-look-switch.js (which this chunk must not import: a first-screen
// module shared with it would be split into a file of its own).
export const RAIL_QUERY = "(min-width: 761px)";
export const DESK_QUERY = "(min-width: 1100px)";

/**
 * Which layout a width gets: "phone" (the word bar at the foot), "rail"
 * (the rail and the page; sheets open over the page as before) or "desk"
 * (the rail, the page and the right column).
 * @param {{ rail: boolean, desk: boolean }} matches
 * @returns {"phone" | "rail" | "desk"}
 */
export function deskLayoutFor({ rail, desk }) {
  if (desk) return "desk";
  return rail ? "rail" : "phone";
}

function mediaStore(query) {
  const list = () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query) : null);
  return {
    subscribe(onChange) {
      const media = list();
      media?.addEventListener?.("change", onChange);
      return () => media?.removeEventListener?.("change", onChange);
    },
    getSnapshot: () => list()?.matches ?? false,
    getServerSnapshot: () => false
  };
}

const railStore = mediaStore(RAIL_QUERY);
const deskStore = mediaStore(DESK_QUERY);

/** The layout for the window's width now, following resizes. */
export function useDeskLayout() {
  const rail = useSyncExternalStore(railStore.subscribe, railStore.getSnapshot, railStore.getServerSnapshot);
  const desk = useSyncExternalStore(deskStore.subscribe, deskStore.getSnapshot, deskStore.getServerSnapshot);
  return deskLayoutFor({ rail, desk });
}

/** The layout for the window's width at this moment (effects and handlers). */
export function deskLayoutNow() {
  return deskLayoutFor({ rail: railStore.getSnapshot(), desk: deskStore.getSnapshot() });
}

// The right column's slot, where a page puts what it shows there (Home's
// cards). The shell sets it while the column is on screen.
/** @type {HTMLElement | null} */
let sideSlot = null;
const slotListeners = new Set();

/** @param {HTMLElement | null} node */
export function setDeskSideSlot(node) {
  if (sideSlot === node) return;
  sideSlot = node;
  for (const listener of [...slotListeners]) listener();
}

function subscribeSlot(listener) {
  slotListeners.add(listener);
  return () => slotListeners.delete(listener);
}

const readSlot = () => sideSlot;
const noSlot = () => null;

/** The right column's slot while the desk shows it, else null. */
export function useDeskSideSlot() {
  const layout = useDeskLayout();
  const slot = useSyncExternalStore(subscribeSlot, readSlot, noSlot);
  return layout === "desk" ? slot : null;
}
