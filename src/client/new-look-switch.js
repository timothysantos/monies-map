import { use, useSyncExternalStore } from "react";

import { deviceStorage } from "./device-storage";
import { useMediaQuery } from "./use-viewport";

// Settings > "Try the new look" (owner decision, 2026-12-18; design.md "New
// look"): one switch per device, off unless the person turned it on here.
// This is the only new-look code the first screen carries: the shell, Home,
// the strip and their styles load with a dynamic import of new-look.jsx,
// and only while the switch is on (tests/first-screen-structure.test.mjs).
// The two page-group stylesheets that pages ask for themselves (Imports and
// the checks; Settings, Help and Ask) are asked for through this module too,
// so a page with the switch off downloads nothing of the new look.
// Storage is read through deviceStorage(), so a blocked or full store means
// "off", never an app that does not draw.
// The same key and words as the Ask threads branch reads (isNewLook).
export const NEW_LOOK_STORAGE_KEY = "monies.newLook.v1";
const ON = "on";
const ON_WORDS = new Set(["on", "1", "true"]);

/** @param {Storage | null} [storage] */
export function readNewLook(storage = deviceStorage()) {
  try {
    return ON_WORDS.has(String(storage?.getItem(NEW_LOOK_STORAGE_KEY) ?? ""));
  } catch {
    return false;
  }
}

/** Whether this device shows the new look, read now (outside React). */
export function isNewLook() {
  return newLookStore.getSnapshot();
}

/** @param {boolean} on @param {Storage | null} [storage] */
export function writeNewLook(on, storage = deviceStorage()) {
  try {
    if (on) storage?.setItem(NEW_LOOK_STORAGE_KEY, ON);
    else storage?.removeItem(NEW_LOOK_STORAGE_KEY);
  } catch {
    // Not remembered on this device: it lasts for this visit only.
  }
}

/**
 * html[data-new-look], which every new-look stylesheet is scoped under. The
 * switch owns it, so it is set before the first render (no page draws a
 * frame in the old look while the shell loads) and follows every change.
 * @param {boolean} on
 * @param {{ setAttribute: Function, removeAttribute: Function } | null} root
 */
function markNewLook(on, root) {
  if (on) root?.setAttribute("data-new-look", "");
  else root?.removeAttribute("data-new-look");
}

/**
 * The switch as a small store, so turning it on in Settings changes the app
 * at once (no reload), and another tab of the same browser follows. With
 * the switch on it marks `root` as it is created, so the module marks the
 * page at boot.
 * @param {{ storage?: () => Storage | null, target?: { addEventListener: Function, removeEventListener: Function } | null, root?: { setAttribute: Function, removeAttribute: Function } | null }} [options]
 */
export function createNewLookStore({
  storage = deviceStorage,
  target = typeof window === "undefined" ? null : window,
  root = typeof document === "undefined" ? null : document.documentElement
} = {}) {
  /** @type {boolean | null} */
  let snapshot = null;
  const listeners = new Set();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const onStorage = (event) => {
    if (event?.key !== NEW_LOOK_STORAGE_KEY && event?.key !== null) return;
    snapshot = readNewLook(storage());
    markNewLook(snapshot, root);
    notify();
  };
  if (root) {
    snapshot = readNewLook(storage());
    if (snapshot) markNewLook(true, root);
  }
  return {
    getSnapshot() {
      if (snapshot === null) snapshot = readNewLook(storage());
      return snapshot;
    },
    /** @param {() => void} listener */
    subscribe(listener) {
      if (!listeners.size) target?.addEventListener("storage", onStorage);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) target?.removeEventListener("storage", onStorage);
      };
    },
    /** @param {boolean} on */
    set(on) {
      writeNewLook(Boolean(on), storage());
      snapshot = Boolean(on);
      markNewLook(snapshot, root);
      notify();
    }
  };
}

export const newLookStore = createNewLookStore();
const serverSnapshot = () => false;

/** Whether this device shows the new look. */
export function useNewLook() {
  return useSyncExternalStore(newLookStore.subscribe, newLookStore.getSnapshot, serverSnapshot);
}

// ---- The desk ------------------------------------------------------------
// From this width the new look is three columns (design.md "New Look",
// "Desktop"): the word rail, the page, and the right column where sheets,
// dialogs and Ask open beside the page instead of over it. The same number
// is in new-look-desk.css and new-look-desk.js (the new look's chunk imports
// no first-screen module).
export const NEW_LOOK_DESK_MIN_WIDTH = 1100;
export const NEW_LOOK_DESK_QUERY = `(min-width: ${NEW_LOOK_DESK_MIN_WIDTH}px)`;

/**
 * Whether a sheet or dialog opens in the desk's right column: the new look
 * is on and the screen is desk wide. Such a sheet takes no backdrop and no
 * scroll lock, so the page beside it stays usable.
 */
export function useNewLookDesk() {
  const on = useNewLook();
  const wide = useMediaQuery(NEW_LOOK_DESK_QUERY);
  return on && wide;
}

// ---- Page-group styles that pages ask for ---------------------------------
// Each is one shared load that never rejects: a page without its new-look
// styles still works in the old ones. A failed load (offline at boot, a
// missing chunk) is remembered for this visit as an answer React already
// holds, so a page that waits on it renders in the old styles once instead of
// waiting forever on a fresh attempt each render. Turning the switch on again
// (or the next boot) tries again. new-look.jsx starts both with the shell.

/**
 * A promise React's `use` reads without waiting: it checks these fields
 * before it suspends.
 * @param {unknown} value
 */
function settledPromise(value) {
  const promise = /** @type {Promise<unknown> & { status?: string, value?: unknown }} */ (Promise.resolve(value));
  promise.status = "fulfilled";
  promise.value = value;
  return promise;
}

/** @param {() => Promise<unknown>} defaultLoad */
function sharedStylesLoad(defaultLoad) {
  /** @type {Promise<unknown> | null} */
  let pending = null;
  let failed = false;
  return {
    /** @param {() => Promise<unknown>} [load] */
    load(load = defaultLoad) {
      if (!pending) {
        const attempt = Promise.resolve()
          .then(load)
          .catch(() => {
            if (pending === attempt) {
              failed = true;
              pending = settledPromise(null);
            }
            return null;
          });
        pending = attempt;
      }
      return pending;
    },
    /** Forgets a failed load so the next ask tries again (never one in flight or loaded). */
    retryAfterFailure() {
      if (!failed) return;
      failed = false;
      pending = null;
    },
    reset() {
      failed = false;
      pending = null;
    }
  };
}

// Imports, Check my books, Subscriptions and bills, the month wrap-up and the
// statement check (new-look-imports.css; design.md "New look", "Imports and
// checks").
const importsStyles = sharedStylesLoad(() => import("./new-look-imports.css"));

/** The Imports group's stylesheet, loaded once. @param {() => Promise<unknown>} [load] */
export function loadNewLookImportsStyles(load) {
  return importsStyles.load(load);
}

/** Test seam: forget the shared load. */
export function resetNewLookImportsStyles() {
  importsStyles.reset();
}

/** Forgets a failed Imports styles load, so the next ask tries again. */
export function retryNewLookImportsStyles() {
  importsStyles.retryAfterFailure();
}

/**
 * With the switch on, waits (through the nearest Suspense) until the Imports
 * group's styles are in, so the page never draws a frame in the old look
 * first. With it off, it does nothing.
 */
export function useNewLookImportsStyles() {
  const newLook = useNewLook();
  if (newLook) use(loadNewLookImportsStyles());
  return newLook;
}

// Settings, Help, Ask, the thread lists, Pick a month and the login sheet
// (new-look-settings.css; design.md "New look", "Settings, Help and Ask").
const settingsStyles = sharedStylesLoad(() => import("./new-look-settings.css"));

/** The Settings group's stylesheet, loaded once. @param {() => Promise<unknown>} [load] */
export function loadNewLookSettingsStyles(load) {
  return settingsStyles.load(load);
}

/** Forgets a failed Settings styles load, so the next ask tries again. */
export function retryNewLookSettingsStyles() {
  settingsStyles.retryAfterFailure();
}

/** Starts the Settings group's styles as the page draws, while the new look is on. */
export function useNewLookSettingsStyles() {
  const on = useNewLook();
  if (on) void loadNewLookSettingsStyles();
  return on;
}

// With the switch on, both start at boot and whenever it is turned on, beside
// the shell (App loads new-look.jsx at boot), so no page draws a frame in the
// old look while they arrive. new-look.jsx does not ask for them itself:
// importing this module there would split its small imports out of the
// first screen's files (npm run check:bundle counts them).
function preloadPageGroupStyles() {
  if (!newLookStore.getSnapshot()) return;
  // A load that failed earlier in this visit gets one new try per turn-on;
  // this runs outside any render, so nothing waits on it.
  importsStyles.retryAfterFailure();
  settingsStyles.retryAfterFailure();
  void loadNewLookImportsStyles();
  void loadNewLookSettingsStyles();
}
if (typeof window !== "undefined") {
  preloadPageGroupStyles();
  newLookStore.subscribe(preloadPageGroupStyles);
}
