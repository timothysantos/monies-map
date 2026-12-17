import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check";
import { reseedDemo } from "./helpers";

// On a phone the money-privacy eye and the receipt (+) button float over the
// Splits page at the right edge. The lead card keeps its title, balance,
// caption and chips out of that column, as Money insights do (design.md
// "Money insights"), so the balance is never cut by a button, at rest or
// while the page scrolls.
const SIZES = [
  { width: 320, height: 568 },
  { width: 375, height: 557 },
  { width: 390, height: 844 },
  { width: 390, height: 664 }
];

function measure(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0;
    };
    const buttons = [...document.querySelectorAll(".totals-visibility-toggle--floating, .splits-fab")]
      .filter(visible)
      .map((element) => ({ name: element.className, left: element.getBoundingClientRect().left }));
    const lead = document.querySelector(".panel-splits .splits-lead");
    const lines = [];
    for (const part of lead.querySelectorAll(".lsd-hero, .lsd-chips")) {
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width > 0 && rect.height > 0) lines.push({ text: node.textContent.trim().slice(0, 40), right: rect.right });
        }
      }
      // The chips' own pills, not only their text.
      for (const chip of part.matches(".lsd-chips") ? part.children : []) {
        lines.push({ text: `chip ${chip.textContent.trim().slice(0, 30)}`, right: chip.getBoundingClientRect().right });
      }
    }
    return { buttons, lines };
  });
}

test.describe("phone Splits lead and the floating buttons", () => {
  test.use({ hasTouch: true, isMobile: true });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  });

  test("the lead's balance and chips stay out of the floating buttons' column", async ({ page }) => {
    await page.goto("/");
    await reseedDemo(page);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.goto("/splits?view=person-tim&month=2025-10");
      await expect(page.locator(".panel-splits .splits-lead .lsd-amount")).toBeVisible();
      await expect(page.locator(".totals-visibility-toggle--floating:visible")).toHaveCount(1);
      const { buttons, lines } = await measure(page);
      expect(buttons.length, "the eye and the receipt button show").toBeGreaterThanOrEqual(2);
      const column = Math.min(...buttons.map((button) => button.left));
      const label = `${size.width}x${size.height}`;
      expect(lines.filter((line) => line.right > column).map((line) => line.text), `${label}: lead text in the buttons' column`).toEqual([]);
      if (size.height !== 664) await expectFits(page);
    }
  });
});
