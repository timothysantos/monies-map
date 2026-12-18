import { use } from "react";

import { useNewLook } from "./new-look-switch";

// The new look's styles for Imports, Check my books, Subscriptions and
// bills, the month wrap-up and the statement check (design.md "New look",
// "Imports and checks"). They are scoped under html[data-new-look] and load
// only while Settings' "Try the new look" is on, so with the switch off
// these pages download and draw exactly as before.

/** @type {Promise<unknown> | null} */
let pending = null;

/**
 * The stylesheet's one load, shared by every page and dialog that asks.
 * A failed load is forgotten, so the next ask tries again; it never rejects,
 * because a page without its new-look styles still works in the old ones.
 * @param {() => Promise<unknown>} [load]
 */
export function loadNewLookImportsStyles(load = () => import("./new-look-imports.css")) {
  if (!pending) {
    const attempt = Promise.resolve()
      .then(load)
      .catch(() => {
        if (pending === attempt) pending = null;
        return null;
      });
    pending = attempt;
  }
  return pending;
}

/** Test seam: forget the shared load. */
export function resetNewLookImportsStyles() {
  pending = null;
}

/**
 * With the switch on, waits (through the nearest Suspense) until the styles
 * are in, so the page never draws a frame in the old look first. With it
 * off, it does nothing.
 */
export function useNewLookImportsStyles() {
  const newLook = useNewLook();
  if (newLook) use(loadNewLookImportsStyles());
  return newLook;
}
