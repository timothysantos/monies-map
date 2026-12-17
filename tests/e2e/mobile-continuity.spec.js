import { expect, test } from "@playwright/test";

import { gotoPageAfterApi, reseedDemo } from "./helpers";

const mobileViewport = { width: 390, height: 844 };

test.describe("mobile continuity", () => {
  test.beforeEach(async ({ page }) => {
    await reseedDemo(page);
    await page.setViewportSize(mobileViewport);
  });

  test("summary page stays readable on mobile", async ({ page }) => {
    await gotoPageAfterApi(
      page,
      "/summary?view=household&month=2026-04&scope=direct_plus_shared&summary_start=2025-06&summary_end=2026-04",
      "/api/summary-page",
      () => page.getByRole("heading", { name: "Summary" })
    );
    await expect(page.getByRole("heading", { name: "Summary" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Spending mix" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Plan vs actual" })).toBeVisible({ timeout: 60_000 });
  });

  test("month page stays readable on mobile", async ({ page }) => {
    await gotoPageAfterApi(
      page,
      "/month?view=person-tim&month=2026-04&scope=direct_plus_shared",
      "/api/month-page",
      () => page.getByRole("heading", { name: "Monthly Note" })
    );
    await expect(page.getByRole("heading", { name: "Monthly Note" })).toBeVisible({ timeout: 60_000 });
  });

  test("splits page stays readable on mobile", async ({ page }) => {
    await gotoPageAfterApi(
      page,
      "/splits?view=person-tim&month=2026-04&scope=direct_plus_shared",
      "/api/splits-page",
      () => page.getByRole("button", { name: "Non-group expenses" })
    );
    await expect(page.getByRole("button", { name: "Non-group expenses" })).toBeVisible({ timeout: 60_000 });
  });

  test("imports page stays readable on mobile", async ({ page }) => {
    await gotoPageAfterApi(
      page,
      "/imports",
      "/api/imports-page",
      () => page.getByRole("heading", { name: "Import and certify", exact: true })
    );
    await expect(page.getByRole("heading", { name: "Import and certify", exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Paste rows or set defaults" })).toBeVisible({ timeout: 60_000 });
  });

  test("settings page stays readable on mobile", async ({ page }) => {
    await gotoPageAfterApi(
      page,
      "/settings",
      "/api/settings-page",
      () => page.getByRole("heading", { name: "Settings" })
    );
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: /People/ })).toBeVisible({ timeout: 60_000 });
  });

  // The floating View and scope bar names the person and the whole scope on
  // Month, Entries and Summary alike, without cutting either short, and stays
  // a comfortable tap target on the narrowest supported phone.
  test("the View and scope bar shows the full scope on Month, Entries and Summary at 375 px", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const pages = [
      ["/month?view=person-tim&month=2026-04&scope=direct_plus_shared", "/api/month-page"],
      ["/entries?view=person-tim&month=2026-04&entries_scope=direct_plus_shared", "/api/entries-page"],
      ["/summary?view=person-tim&month=2026-04&scope=direct_plus_shared&summary_start=2025-06&summary_end=2026-04", "/api/summary-page"]
    ];

    for (const [path, apiPath] of pages) {
      const trigger = page.locator(".mobile-context-sticky-wrap .mobile-context-trigger");
      await gotoPageAfterApi(page, path, apiPath, () => trigger);
      await expect(trigger.locator(".mobile-context-person-chip"), path).toHaveText("Tim");
      await expect(trigger.locator(".mobile-context-scope"), path).toHaveText("Direct + Shared");
      await expect(trigger, path).toHaveAccessibleName("Tim · Direct + Shared View and scope");

      // The trigger is swapped for an identical one in one commit when the
      // shell overlays' chunk arrives (shell-overlays-loader.js); a measure
      // taken on the outgoing node reads 0, so measure until it is the
      // connected one.
      let fit;
      await expect.poll(async () => {
        fit = await trigger.evaluate((element) => {
          // The hint beside the Summary tab's month control is screen-reader
          // only on purpose; nothing visible may be cut short.
          const clipped = [element, ...element.querySelectorAll("*:not(.is-screen-reader-only)")]
            .filter((node) => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight)
            .map((node) => node.className);
          const box = element.getBoundingClientRect();
          return { clipped, height: box.height, left: box.left, right: box.right, viewport: window.innerWidth };
        });
        return fit.height;
      }, { message: path }).toBeGreaterThan(0);
      expect(fit.clipped, path).toEqual([]);
      expect(fit.height, path).toBeGreaterThanOrEqual(44);
      expect(fit.left, path).toBeGreaterThanOrEqual(0);
      expect(fit.right, path).toBeLessThanOrEqual(fit.viewport);

      // The floating money toggle sits above the bar, not over its caret or arrows.
      const barBox = await page.locator(".mobile-context-sticky-bar").boundingBox();
      const toggleBox = await page.locator(".totals-visibility-toggle--floating").boundingBox();
      expect(toggleBox.y + toggleBox.height, path).toBeLessThanOrEqual(barBox.y);
    }
  });

  test("entries page stays inside the viewport on narrow and tablet screens", async ({ page }) => {
    const assertEntriesViewportFits = async () => {
      await gotoPageAfterApi(
        page,
        "/entries?view=person-joyce&month=2026-06&entries_scope=direct_plus_shared",
        "/api/entries-page",
        () => page.getByRole("heading", { name: "Entries" })
      );
      await expect(page.getByRole("heading", { name: "Entries" })).toBeVisible({ timeout: 60_000 });

      const overflow = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        overflowingRows: Array.from(document.querySelectorAll(".entry-row-main")).filter((row) => {
          const rect = row.getBoundingClientRect();
          return rect.left < -1 || rect.right > window.innerWidth + 1;
        }).length
      }));

      expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth + 1);
      expect(overflow.overflowingRows).toBe(0);
    };

    await assertEntriesViewportFits();
    await page.setViewportSize({ width: 1024, height: 900 });
    await assertEntriesViewportFits();
  });
});
