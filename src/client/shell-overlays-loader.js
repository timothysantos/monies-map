import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { moduleLoader } from "./loaded-module";

// The shell's popovers and its View and scope dialog (Radix Popover, Dialog
// and their positioning and focus code, about a seventh of the first
// screen's script) are not needed to paint a page. They load in one chunk,
// shell-overlays.jsx, once the page is usable (use-route-warmup.js) or the
// moment a trigger is used, whichever comes first. Until then each trigger is
// the same button with the same attributes, and a tap on it opens its
// overlay as soon as the chunk arrives. The promise is shared; a failed load
// is forgotten so the next tap tries again.
/** @type {null | typeof import("./shell-overlays.jsx")} */
let overlays = null;
/** @type {null | Promise<typeof import("./shell-overlays.jsx")>} */
let pending = null;
const listeners = new Set();

// View and scope's inside (App.jsx renders `mobileContextSheet.Lazy`). With
// the new look on a phone, where the floating bar offers it, it is asked for
// ahead as optional work (use-route-warmup.js, through the warmup scheduler),
// so its first open draws at once instead of waiting for the chunk and
// React's 300 ms Suspense hold (loaded-module.js; about 400 ms at 4x CPU
// before). With the switch off it loads on first use, as it always did.
export const mobileContextSheet = moduleLoader(() => import("./mobile-context-sheet.jsx"));

export function loadShellOverlays() {
  pending ??= import("./shell-overlays.jsx").then(
    (module) => {
      overlays = module;
      listeners.forEach((listener) => listener());
      return module;
    },
    (error) => {
      pending = null;
      throw error;
    }
  );
  return pending;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getOverlays = () => overlays;

/**
 * The loaded overlays module, or null while it is on its way. Asking while
 * `open` is true starts the load.
 * @param {boolean} open
 */
export function useShellOverlays(open) {
  const module = useSyncExternalStore(subscribe, getOverlays, getOverlays);
  if (open && !module) loadShellOverlays().catch(() => {});
  return module;
}

// Props for a trigger button before its overlay has loaded: the attributes
// Radix gives its trigger, and a tap that loads the overlay and asks it to
// open. When the loaded trigger replaces this one, focus moves to it if this
// one had it (`buttonRef` is attached to both).
/**
 * @param {{ open: boolean, onOpen: () => void, loaded: boolean, buttonRef: { current: HTMLElement | null } }} options
 */
export function useOverlayTriggerFallback({ open, onOpen, loaded, buttonRef }) {
  const swapRef = useRef({ loaded, refocus: false });
  if (loaded && !swapRef.current.loaded) {
    // Read before the commit replaces the button.
    swapRef.current = { loaded, refocus: typeof document !== "undefined" && buttonRef.current !== null && document.activeElement === buttonRef.current };
  }
  useLayoutEffect(() => {
    if (!loaded || !swapRef.current.refocus) return;
    swapRef.current.refocus = false;
    buttonRef.current?.focus();
  }, [loaded, buttonRef]);
  return {
    "aria-haspopup": /** @type {"dialog"} */ ("dialog"),
    "aria-expanded": open,
    "data-state": open ? "open" : "closed",
    onClick: () => {
      loadShellOverlays().catch(() => {});
      onOpen();
    }
  };
}
