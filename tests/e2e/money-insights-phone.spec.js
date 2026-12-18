import { expect, test } from "@playwright/test";

import { reseedDemo } from "./helpers";

// On a phone nothing floats over the middle of the page any more: the money
// eye moved into the ••• menu (design.md "Phone Chrome", 2026-12-18), so
// Money insights no longer keep a column clear for it and use the card's
// whole width. Every floating control sits in the bottom dock (the tab bar,
// the Support bar beside it, and the + or Add expense beside that). Tagged
// @webkit: `npm run test:e2e:webkit` runs it in WebKit with the iPhone 13
// profile; the default suite runs it at iPhone width.
const IPHONE_13 = { width: 390, height: 664 };

const PAGES = [
  ["Summary", "/summary?view=household&month=2026-05&scope=direct_plus_shared"],
  ["Month", "/month?view=person-tim&month=2026-05&scope=direct_plus_shared"],
  ["Entries", "/entries?view=household&month=2026-05&scope=direct_plus_shared"],
  ["Splits", "/splits?view=person-tim&month=2026-05"]
];

test.describe("money insights on a phone", { tag: "@webkit" }, () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("monies-map:money-totals-visible", "true");
      window.localStorage.setItem("monies-map:money-insights-phone", "true");
    });
    await page.setViewportSize(IPHONE_13);
    await reseedDemo(page);
  });

  for (const [heading, path] of PAGES) {
    test(`${heading}: no money button floats over the insights, and they keep the card's width`, async ({ page }) => {
      await page.goto(path);
      await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 30_000 }).toBe(true);
      const insight = page.locator(".financial-insight").first();
      await expect(insight.locator(".financial-insight-narrative")).toBeVisible();
      await expect(page.locator(".totals-visibility-toggle--floating")).toHaveCount(0);

      // No reserved column: the content's end padding is the card's own,
      // not the 56 px the eye used to need.
      const endPadding = await insight.locator(".financial-insight-content").first()
        .evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingInlineEnd));
      expect(endPadding).toBeLessThan(40);

      // Every fixed control on the page sits in the bottom dock: its top is
      // within the bottom 210 px (Splits' person bar and Add expense are the
      // highest, above Splits' own group bar).
      const tops = await page.evaluate(() => [...document.querySelectorAll("body *")]
        .filter((element) => getComputedStyle(element).position === "fixed" && element.getClientRects().length)
        .filter((element) => !element.closest("[role='dialog']") && !element.matches(".scroll-direction-fab, .environment-banner"))
        .map((element) => ({ name: element.className, top: element.getBoundingClientRect().top, height: element.getBoundingClientRect().height }))
        .filter(({ height }) => height > 0 && height < 200));
      for (const { name, top } of tops) {
        expect(IPHONE_13.height - top, `${heading}: ${name}`).toBeLessThanOrEqual(210);
      }
    });
  }
});
