# New look: how fast the sheets open (2026-12-19)

The owner's rule for the new look's sheets: a sheet opens in 120 ms or
less, with no slow animation (design.md "New Look", "Sheets, dialogs and
buttons"). This note records how the six most-used sheets were measured,
what changed and what is still over.

## Method

- The built client behind the test Worker (`scripts/run-performance-worker.mjs`,
  demo data), Chromium, 390 x 844 with touch, the new look on, CPU throttled
  4x.
- Timed inside the page: from a dispatched tap to the animation frame after
  the sheet's first control is drawn. Playwright's own polling is not in the
  number.
- Cold: the first open in a fresh visit, after the page is usable and the
  network is idle. Warm: the second open in the same visit.
- Before and after were run interleaved (one before visit, then one after
  visit, three times per sheet), so a busy machine slows both alike. The
  figure is the median of 3.
- Repeatable with `npx playwright test --config=playwright.performance.config.js tests/performance/sheet-open.spec.js`
  (it records and never asserts timing, as the other harness specs do).

## Results [measured]

| Sheet | Cold before | Cold after | Warm before | Warm after |
|---|---|---|---|---|
| Entry sheet (row tap) | 148 ms | 152 ms | 64 ms | 63 ms |
| Add (+ to the Just paid pad) | 275 ms | 265 ms | 110 ms | 118 ms |
| A split's sheet | 115 ms | 114 ms | 67 ms | 68 ms |
| Settle up | 111 ms | 120 ms | 69 ms | 67 ms |
| View and scope | 396 ms | **148 ms** | 104 ms | 104 ms |
| Category list (row label) | 669 ms | **439 ms** | 109 ms | 106 ms |

Every sheet opens in one frame once it is warm. The frame itself costs
nothing measurable: the flat scrim (no `backdrop-filter` blur) and the
square frame open as fast as the old ones.

## What was slow: React's 300 ms Suspense hold [measured, code]

View and scope and the category list waited on more than their chunk.
React holds a Suspense boundary's content back for 300 ms after its
fallback shows (`FALLBACK_THROTTLE_MS`, React 19.2: "globalMostRecentFallbackTime
+ 300" in `react-dom-client`). A sheet whose inside is `React.lazy` shows the
fallback on its first open, so it waited about 300 ms even when the chunk was
already in the browser: loading the chunk early alone does not help, because
`React.lazy` still suspends once.

The fix (`src/client/loaded-module.js`, `moduleLoader`):

- `useLoadedModule` draws a placeholder while the chunk is on its way and
  the module the moment it is in, with no Suspense boundary, so there is no
  hold. The picker sheet's category list uses it.
- `Lazy` is a `React.lazy` that is handed an already-answered thenable once
  `preload()` has the module, so its first render does not suspend. View and
  scope's inside uses it, and loads with the shell's overlays on a phone
  (`shell-overlays-loader.js`), after the page is usable.

## Still over 120 ms [measured; assessed causes]

- Category list cold, 439 ms: the picker sheet itself is still a
  `React.lazy` inside a Suspense boundary in `category-picker-host.jsx`, so
  it takes one 300 ms hold; the list also waits up to 350 ms for its best
  guess (an owner rule). Using `moduleLoader` there (and warming the chunks
  through `use-route-warmup.js`) removes the hold. Owned by the lists
  package.
- Add, 265 ms cold and 118 ms warm: the pad comes with the whole Ask panel
  chunk and three reads. Owned by the cash pad package.
- Entry sheet, split sheet and Settle up cold, 114 to 152 ms: no chunk and
  no hold; this is the first mount of each editor's component tree at 4x
  CPU. Warm, each is under 70 ms.

## Not measured

- A real phone over 4G: a sheet whose chunk is not yet in waits for the
  network as well.
- Safari: the timings are Chromium's.
