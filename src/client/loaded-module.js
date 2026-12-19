import { lazy, useEffect, useState } from "react";

// A lazy chunk that draws the moment it is in, without React.lazy and a
// Suspense boundary. React holds back a Suspense boundary's content for
// 300 ms after its fallback shows (FALLBACK_THROTTLE_MS), so a sheet whose
// inside is React.lazy waited about 300 ms on its first open even when its
// chunk was already loaded (docs/audits/new-look-sheets.md). With this:
// - `preload()` fetches the chunk once (warmup, or the overlay it belongs
//   to); a failed load is forgotten so the next ask tries again;
// - `useLoadedModule(active)` returns the module at once when it is in,
//   else null while it is on its way (draw a placeholder), then the module.
//   A failed load is thrown at render, so the nearest error boundary shows
//   it as React.lazy's did.
// - `Lazy` is a React.lazy of the module's default export for a caller
//   that keeps its Suspense boundary: once `preload()` has the module, its
//   first render does not suspend (it hands React a thenable that answers
//   at once), so it shows with no fallback and no 300 ms hold.

/**
 * @template T
 * @param {() => Promise<T>} load
 */
export function moduleLoader(load) {
  /** @type {T | null} */
  let loaded = null;
  /** @type {Promise<T> | null} */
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

  // A thenable that answers at once: React.lazy reads it as already resolved.
  const Lazy = lazy(() => /** @type {Promise<any>} */ (loaded
    ? /** @type {unknown} */ ({ then: (resolve) => resolve(loaded) })
    : preload()));

  /** @param {boolean} [active] start the load (the overlay is open) */
  function useLoadedModule(active = true) {
    const [state, setState] = useState(() => ({ module: loaded, error: /** @type {unknown} */ (null) }));
    const module = state.module ?? loaded;
    useEffect(() => {
      if (!active || module) return undefined;
      let live = true;
      preload().then(
        (next) => { if (live) setState({ module: next, error: null }); },
        (error) => { if (live) setState({ module: null, error }); }
      );
      return () => { live = false; };
    }, [active, module]);
    if (state.error) throw state.error;
    return module;
  }

  return {
    preload,
    useLoadedModule,
    Lazy,
    /** The module if it is in, else null. */
    peek: () => loaded
  };
}
