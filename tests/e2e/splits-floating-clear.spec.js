import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check";
import { reseedDemo } from "./helpers";

// On a phone Splits' add button is "Add expense" with its receipt, in one
// row with the person bar just above the bottom dock (design.md "Phone
// Chrome", 2026-12-18). Nothing floats over the middle of the lead card any
// more (the money eye moved to the ••• menu), so the lead's balance and
// chips use the card's whole width; the button and the person bar never
// overlap, and the button says what it does.
const SIZES = [
  { width: 320, height: 568 },
  { width: 375, height: 557 },
  { width: 390, height: 844 },
  { width: 390, height: 664 }
];

test.describe("phone Splits lead and the floating buttons", () => {
  test.use({ hasTouch: true, isMobile: true });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  });

  test("Add expense is named, sits beside the person bar, and the lead keeps its width", async ({ page }) => {
    await page.goto("/");
    await reseedDemo(page);
    for (const size of SIZES) {
      const label = `${size.width}x${size.height}`;
      await page.setViewportSize(size);
      await page.goto("/splits?view=person-tim&month=2025-10");
      await expect(page.locator(".panel-splits .splits-lead .lsd-amount")).toBeVisible();
      await expect(page.locator(".totals-visibility-toggle--floating")).toHaveCount(0);

      const add = page.locator(".splits-fab");
      await expect(add, label).toHaveText("Add expense");
      await expect(add, label).toHaveAccessibleName("+ Add expense");
      const addBox = await add.boundingBox();
      const personBox = await page.locator(".mobile-context-sticky-wrap .mobile-context-sticky-bar").boundingBox();
      expect(addBox.height, label).toBeGreaterThanOrEqual(44);
      expect(addBox.x + addBox.width, label).toBeLessThanOrEqual(size.width - 12 + 0.5);
      expect(addBox.x - (personBox.x + personBox.width), `${label}: gap to the person bar`).toBeGreaterThanOrEqual(8);
      expect(Math.abs((addBox.y + addBox.height / 2) - (personBox.y + personBox.height / 2)), `${label}: one row`).toBeLessThanOrEqual(2);
      // Its words are never cut.
      expect(await add.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), label).toBe(true);

      // The lead no longer reserves a column for floating buttons.
      const padding = await page.locator(".panel-splits .splits-lead > .lsd-hero").evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingInlineEnd));
      expect(padding, label).toBeLessThan(40);
      if (size.height !== 664) await expectFits(page);
    }
  });
});
