import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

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
