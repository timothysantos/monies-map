import { useSyncExternalStore } from "react";

import { deviceStorage } from "./device-storage";

// Settings > "Try the new look" (owner decision, 2026-12-18; design.md "New
// look"): one switch per device, off unless the person turned it on here.
// This is the only new-look code the first screen carries: the shell, Home,
// the strip and their styles load with a dynamic import of new-look.jsx,
// and only while the switch is on (tests/first-screen-structure.test.mjs).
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
 * The switch as a small store, so turning it on in Settings changes the app
 * at once (no reload), and another tab of the same browser follows.
 * @param {{ storage?: () => Storage | null, target?: { addEventListener: Function, removeEventListener: Function } | null }} [options]
 */
export function createNewLookStore({ storage = deviceStorage, target = typeof window === "undefined" ? null : window } = {}) {
  /** @type {boolean | null} */
  let snapshot = null;
  const listeners = new Set();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const onStorage = (event) => {
    if (event?.key !== NEW_LOOK_STORAGE_KEY && event?.key !== null) return;
    snapshot = readNewLook(storage());
    notify();
  };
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
