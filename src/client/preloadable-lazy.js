import { createElement, lazy, useRef } from "react";

// React.lazy with a way to load ahead (design.md "New look", the category
// list). A lazy component that suspends on its first render waits for
// React's fallback throttle (about 300 ms) even when its file is already
// here, once for each lazy level: the category list's first open spent
// ~450 ms of its ~950 ms in two such waits. Loaded ahead through
// `preload()`, the component renders the loaded module straight away and
// never suspends. Not loaded, it is React.lazy as before. A failed load is
// forgotten, so the next preload or render tries again.

/**
 * @template {import("react").ComponentType<any>} T
 * @param {() => Promise<{ default: T }>} load
 */
export function preloadableLazy(load) {
  /** @type {{ default: T } | null} */
  let loaded = null;
  /** @type {Promise<{ default: T }> | null} */
  let pending = null;
  const preload = () => {
    pending ??= load().then(
      (module) => {
        loaded = module;
        return module;
      },
      (error) => {
        pending = null;
        throw error;
      }
    );
    return pending;
  };
  const Lazy = lazy(preload);
  /** @param {any} props */
  function Preloadable(props) {
    // Decided once per mount: a list first drawn through React.lazy keeps it
    // (by then resolved), so a load finishing later never swaps the
    // component and remounts it (losing what was typed).
    const viaLazy = useRef(!loaded);
    return viaLazy.current || !loaded ? createElement(Lazy, props) : createElement(loaded.default, props);
  }
  Preloadable.preload = preload;
  return Preloadable;
}
