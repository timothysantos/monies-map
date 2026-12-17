import { devices, expect, test } from "@playwright/test";

import { reseedDemo } from "./helpers";

// A phone sheet's round close button sits wholly inside the sheet: its
// drawn circle (the button's border box, where its tint is painted) stays
// within the sheet's scroll area and the screen, so nothing clips it. The
// shared dialog sheet (sheet-dialog.jsx, Add account here) and the Month
// plan-row sheet (month-plan-sheet.jsx) both draw a 44px round X.
const { defaultBrowserType: _browser, ...iPhone13 } = devices["iPhone 13"];

async function expectCloseInside(page, sheet, label) {
  const close = sheet.locator(".entry-composer-close");
  await expect(close).toBeVisible();
  const geometry = await close.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const scroll = element.closest(".entry-mobile-sheet-scroll") ?? element.closest(".entry-mobile-sheet");
    const area = scroll.getBoundingClientRect();
    const style = getComputedStyle(scroll);
    return {
      button: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
      // The scroll area clips at its padding box.
      area: { left: area.left, right: area.right - (parseFloat(style.borderRightWidth) || 0), top: area.top, bottom: area.bottom },
      screen: window.innerWidth
    };
  });
  const { button, area, screen } = geometry;
  expect(button.right, `${label}: close right edge inside the sheet`).toBeLessThanOrEqual(area.right);
  expect(button.right, `${label}: close right edge on screen`).toBeLessThanOrEqual(screen);
  expect(button.top, `${label}: close top inside the sheet`).toBeGreaterThanOrEqual(area.top);
  // A round 44px button: as wide as it is tall, not padded into an oval.
  expect(Math.round(button.width), `${label}: close width`).toBe(44);
  expect(Math.round(button.height), `${label}: close height`).toBe(44);
}

test.describe("phone sheet close buttons", () => {
  test.use(iPhone13);

  test("the shared dialog sheet and the Month plan sheet keep their close button inside", async ({ page }) => {
    await page.goto("/");
    await reseedDemo(page);

    await page.goto("/settings?view=household");
    const toggle = page.locator(".settings-section-toggle").filter({ has: page.getByRole("heading", { name: "Accounts", exact: true }) }).first();
    await toggle.click();
    await page.getByRole("button", { name: "+ Add account" }).first().click();
    const dialogSheet = page.locator(".entry-mobile-sheet.is-dialog-sheet");
    await expect(dialogSheet).toBeVisible();
    await expectCloseInside(page, dialogSheet, "Add account");

    await page.goto("/month?view=person-tim&month=2026-05&scope=direct_plus_shared");
    await page.locator("tr").filter({ hasText: "Groceries" }).first().locator(".month-cell-item").click();
    const planSheet = page.locator(".entry-mobile-sheet.month-plan-sheet-dialog");
    await expect(planSheet).toBeVisible();
    await expectCloseInside(page, planSheet, "Month plan row");
  });
});
