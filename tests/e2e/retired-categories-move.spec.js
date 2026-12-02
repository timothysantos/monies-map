import { expect, test } from "@playwright/test";

import { gotoPageAfterApi, postJson, reseedDemo } from "./helpers";
import { expectFits } from "./fit-check.js";
import { seedRetiredCategories } from "../support/retired-categories-seed.mjs";

// Moving the two old subscription categories (owner decision, 2026-12-02;
// design.md "Moving the old subscription categories"). A household that
// still has them sees the proposal in Settings > Categories, can change a
// destination from the one category list, sees its plan's months folded
// away, and moves everything with one Confirm. A household without them
// sees nothing. Screenshots for the owner when RETIRED_SHOTS is a folder.

const SHOTS = process.env.RETIRED_SHOTS ?? "";
const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/stage3-${name}.png`, fullPage: false });
};
const panelShot = async (page, name) => {
  if (SHOTS) await page.locator(".settings-retired-move-panel").screenshot({ path: `${SHOTS}/stage3-${name}.png` });
};

async function openCategories(page) {
  await gotoPageAfterApi(page, "/settings?view=person-tim", "/api/settings-page", () => page.getByRole("heading", { name: "Settings" }));
  await page.getByRole("button", { name: /^Categories/ }).first().click();
}

for (const viewport of [
  { name: "desktop", size: { width: 1280, height: 900 }, phone: false },
  { name: "phone", size: { width: 390, height: 844 }, phone: true }
]) {
  test.describe(`moving the old subscription categories (${viewport.name})`, () => {
    test.use({ viewport: viewport.size });

    test("the proposal lists each payee, folds the plan, and moves everything on Confirm", async ({ page }) => {
      test.setTimeout(180_000);
      await reseedDemo(page);
      await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
      await seedRetiredCategories((path, body) => postJson(page, path, body), (path) => page.request.get(path).then((response) => response.json()));
      await openCategories(page);

      const panel = page.locator(".settings-retired-move-panel");
      await expect(panel).toBeVisible({ timeout: 30_000 });
      await expect(panel.locator(".settings-panel-head strong")).toHaveText("Move entries out of Subscriptions MO and Subscriptions YR");
      await expect(panel.locator(".meta-chip, .lsd-chip").first()).toContainText("15 entries");
      const netflix = panel.locator(".lsd-row").filter({ hasText: "Netflix Com · 3 entries" });
      await expect(netflix).toContainText("Entertainment");
      await expect(panel.locator(".lsd-row").filter({ hasText: "Anywheel Sg · 3 entries" })).toContainText("Public Transport");
      await expect(panel.locator(".lsd-row").filter({ hasText: "Notion Labs · 1 entry" })).toContainText("Apps and software");
      await expect(panel).toContainText("The reward settings for UOB Lady's use Subscriptions MO and Subscriptions YR. After the move they use Apps and software instead. You can change that in Cards and rewards.");
      // The plan is folded: its months show only when opened.
      const planToggle = panel.getByRole("button", { name: "Your plan in 4 months" });
      await expect(planToggle).toHaveAttribute("aria-expanded", "false");
      await expect(panel.locator(".settings-retired-move-months")).toHaveCount(0);
      await panel.scrollIntoViewIfNeeded();
      await panelShot(page, `panel-collapsed-${viewport.name}`);
      if (viewport.phone) {
        // No category name is cut short on a phone, at any of the fit sizes.
        for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
          await page.setViewportSize(size);
          await expectFits(page, { root: ".settings-retired-move-panel" });
          const cut = await panel.locator(".lsd-row-text").evaluateAll((spans) => spans.filter((span) => span.scrollWidth > span.clientWidth + 1).map((span) => span.textContent));
          expect(cut, `${size.width}px`).toEqual([]);
        }
        await page.setViewportSize(viewport.size);
      }

      // Change Notion to Education from the one category list.
      await panel.locator(".lsd-row").filter({ hasText: "Notion Labs · 1 entry" }).click();
      const search = page.getByRole("searchbox").or(page.getByPlaceholder(/search/i)).first();
      await expect(search).toBeVisible();
      await search.fill("Education");
      await page.getByRole("option", { name: /Education/ }).first().click();
      await expect(panel.locator(".lsd-row").filter({ hasText: "Notion Labs · 1 entry" })).toContainText("Education");

      await planToggle.click();
      const months = panel.locator(".settings-retired-move-months li");
      await expect(months).toHaveCount(4);
      const march = months.filter({ hasText: "Mar 2026" });
      await expect(march).toContainText("Now Subscriptions MO $58.98");
      await expect(march).toContainText("After Entertainment $31.77 · Apps and software $12.39 · Education $9.44 · Public Transport $5.38");
      await expect(months.filter({ hasText: "May 2026" })).toContainText("After Apps and software $40.00");
      await panelShot(page, `panel-expanded-${viewport.name}`);

      // Nothing moved yet.
      const before = await page.request.get("/api/categories/retired-move").then((response) => response.json());
      expect(before.move.entryCount).toBe(15);

      await panel.getByRole("button", { name: "Move 15 entries" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText("15 entries, 6 plan lines");
      await expect(dialog).toContainText("This can't be undone in one tap. You can still change any entry's category by hand.");
      await shot(page, `confirm-${viewport.name}`);
      if (viewport.phone) await expectFits(page);
      const moved = page.waitForResponse((response) => response.url().includes("/api/categories/retired-move") && response.request().method() === "POST");
      await dialog.getByRole("button", { name: "Move them" }).click();
      expect((await moved).status()).toBe(200);
      await expect(panel).toContainText("Moved 15 entries. Subscriptions MO and Subscriptions YR are gone.", { timeout: 30_000 });
      await panelShot(page, `panel-after-${viewport.name}`);

      // The category list no longer has them, and has Apps and software.
      const rows = page.locator(".settings-category-row");
      await expect(rows.filter({ hasText: "Apps and software" })).toHaveCount(1);
      await expect(rows.filter({ hasText: /Subscriptions (MO|YR)/ })).toHaveCount(0);
      await shot(page, `categories-after-${viewport.name}`);
      const after = await page.request.get("/api/categories/retired-move").then((response) => response.json());
      expect(after.move).toBeNull();

      if (SHOTS) {
        await page.goto("/entries?view=person-tim&month=2026-03");
        await expect(page.locator(".entry-row").filter({ hasText: "NOTION" }).first()).toBeVisible({ timeout: 45_000 });
        await shot(page, `entries-after-${viewport.name}`);
        await page.addInitScript(() => {
          window.localStorage.setItem("monies-map:lead-view", "plan");
          window.localStorage.setItem("monies-map:plan-mode", "tables");
        });
        await page.goto("/month?view=person-tim&month=2026-03");
        await expect(page.locator(".month-table-wrap").first()).toBeVisible({ timeout: 45_000 });
        await page.locator("tr").filter({ hasText: "Apps and streaming" }).first().scrollIntoViewIfNeeded();
        await shot(page, `plan-after-${viewport.name}`);
      }
    });

    test("a household with neither old category sees no proposal", async ({ page }) => {
      await reseedDemo(page);
      const requests = [];
      page.on("request", (request) => {
        if (request.url().includes("/api/categories/retired-move")) requests.push(request.url());
      });
      await openCategories(page);
      await expect(page.locator(".settings-category-row").filter({ hasText: "Apps and software" })).toHaveCount(1);
      await expect(page.locator(".settings-retired-move-panel")).toHaveCount(0);
      // Its chunk never loads, so it never asks.
      expect(requests).toEqual([]);
    });
  });
}

test("dark: the proposal on a phone", async ({ page }) => {
  test.skip(!SHOTS, "screenshots only");
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await reseedDemo(page);
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  await seedRetiredCategories((path, body) => postJson(page, path, body), (path) => page.request.get(path).then((response) => response.json()));
  await openCategories(page);
  const panel = page.locator(".settings-retired-move-panel");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await panel.getByRole("button", { name: "Your plan in 4 months" }).click();
  await panelShot(page, "panel-expanded-phone-dark");
});
