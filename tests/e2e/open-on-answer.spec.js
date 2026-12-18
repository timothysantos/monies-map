import { expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check.js";
import { seedStressHousehold, STRESS } from "./fit-stress-fixture.js";
import { postJson, reseedDemo } from "./helpers";

// Every screen opens on its answer (owner decision, 2026-12-18; the
// "zero-work" sweep, lever 5). Summary opens on this month, with the
// categories over plan under its lead; Splits says who owes whom at the
// top; Entries keeps its search in view.

const MAY = "2026-05";
const PHONES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }];
const menu = (page) => page.locator("[data-figure-menu]");

// Money shows, as a person who reads their figures has it.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.sessionStorage.getItem("money-shown")) {
      window.sessionStorage.setItem("money-shown", "1");
      window.localStorage.setItem("monies-map:money-totals-visible", "true");
    }
  });
});

test.describe("Summary opens on this month", () => {
  test("a fresh visit shows one month; a range in the URL wins and ‹ steps one month", async ({ page }) => {
    await reseedDemo(page);
    await page.goto("/summary");
    // The demo's latest month with data is May 2026: the range is that month alone.
    await expect(page.locator(".summary-lead-spent")).toBeVisible({ timeout: 30_000 });
    const pageResponse = page.waitForResponse((response) => response.url().includes("/api/summary-page"));
    await page.reload();
    const { summaryPage } = await (await pageResponse).json();
    expect(summaryPage.rangeMonths).toEqual([MAY]);
    expect(summaryPage.rangeStartMonth).toBe(MAY);
    await expect(page.locator(".summary-lead-group").first()).toContainText(/May 2026/i);
    await expect(page.locator(".summary-lead-group").first()).not.toContainText(/Jun 2025/i);

    // A range the URL names still wins, whatever the default.
    await page.goto(`/summary?summary_start=2025-06&summary_end=${MAY}`);
    await expect(page.locator(".summary-lead-group").first()).toContainText(/Jun 2025/i, { timeout: 30_000 });

    // ‹ on a one-month range moves to the month before, still one month.
    await page.goto("/summary");
    await expect(page.locator(".summary-lead-spent")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Previous period" }).first().click();
    await expect(page).toHaveURL(/summary_start=2025-10&summary_end=2025-10/);
  });
});

test.describe("Summary names the categories over plan under its lead", () => {
  test("the top 3 over plan, rose text, each opening Open plan; none in Simple, hidden money or a long range", async ({ page }) => {
    await reseedDemo(page);
    await page.goto(`/summary?month=${MAY}`);
    const line = page.locator("[data-summary-over-plan]");
    await expect(line).toBeVisible({ timeout: 30_000 });
    // The Month page's own over-plan rows for May 2026, furthest over first.
    await expect(line).toHaveText("Over plan:Shopping $474.96Groceries $102.51Food $63.19");
    const figures = line.locator("[data-fig='plan']");
    await expect(figures).toHaveCount(3);
    for (const figure of await figures.all()) {
      await expect(figure).toHaveClass(/money-short/);
    }
    await figures.first().click();
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toContainText("Shopping");
    await expect(menu(page).getByRole("link", { name: "Open plan" }).or(menu(page).getByRole("button", { name: "Open plan" }))).toBeVisible();
    // An over-plan amount is no entries total: no View entries.
    await expect(menu(page).getByText("View entries")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Simple leaves the plan out.
    await page.getByRole("radio", { name: "Simple" }).first().click();
    await expect(line).toHaveCount(0);
    await page.getByRole("radio", { name: "Plan" }).first().click();
    await expect(line).toBeVisible();

    // Hidden money: "over plan" would tell which side of the plan it fell.
    await page.getByRole("button", { name: "Hide money totals" }).first().click();
    await expect(line).toHaveCount(0);
    await page.getByRole("button", { name: "Show money totals" }).first().click();

    // A range of several months has no line.
    await page.goto(`/summary?summary_start=2025-06&summary_end=${MAY}`);
    await expect(page.locator(".summary-lead-spent")).toBeVisible({ timeout: 30_000 });
    await expect(line).toHaveCount(0);
  });

  test("the line fits a phone with the heavy household", async ({ page }) => {
    await seedStressHousehold(page);
    // Two long-named category budgets this month, both over plan.
    for (const [index, categoryName] of ["Kids' enrichment classes and weekend tuition", "Food & Drinks"].entries()) {
      await postJson(page, "/api/month-plan/save", {
        rowId: `over-plan-fit-${index}-${Date.now()}`, month: STRESS.month, sectionKey: "budget_buckets", categoryName, label: categoryName,
        plannedMinor: 100, note: "", ownershipType: "direct", ownerName: STRESS.tim
      });
    }
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await page.goto("/summary");
      const line = page.locator("[data-summary-over-plan]");
      await expect(line).toBeVisible({ timeout: 30_000 });
      await expect(line).toContainText("Kids' enrichment classes and weekend tuition");
      await line.scrollIntoViewIfNeeded();
      await expectFits(page);
    }
  });
});

test.describe("Entries keeps its one search in view", () => {
  for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    test(`at ${size.width} px the search is above the totals, on screen without a scroll, and the only one`, async ({ page }) => {
      await reseedDemo(page);
      await page.setViewportSize(size);
      await page.goto(`/entries?view=household&month=${MAY}`);
      await expect(page.locator(".entry-row").first()).toBeVisible({ timeout: 30_000 });
      const search = page.locator(".entries-search-row").getByRole("combobox", { name: "Search" });
      await expect(search).toBeInViewport();
      const [searchBox, totalsBox] = [await search.boundingBox(), await page.locator(".entries-totals").boundingBox()];
      expect(searchBox.y + searchBox.height).toBeLessThanOrEqual(totalsBox.y);
      expect(searchBox.y + searchBox.height).toBeLessThanOrEqual(size.height);
      // One search on the page: the filter bar has none of its own.
      await expect(page.getByRole("combobox", { name: "Search" })).toHaveCount(1);
      await expect(page.locator(".entries-filter-bar .search-filter-input")).toHaveCount(0);
      await expect(search).toHaveAttribute("placeholder", "Shop, note or amount");
      await search.fill("iCloud");
      await expect(page).toHaveURL(/entry_search=iCloud/);
      await expect(page.locator(".entry-row").first()).toContainText("iCloud");
    });
  }

  test("the search fits a phone with the heavy household, with the keyboard up", async ({ page }) => {
    await seedStressHousehold(page);
    await fakeKeyboard(page);
    // The entry rows' day refresh and category buttons were small targets
    // before the search moved (found on a 390x844 screen, where rows show
    // under the top); they are left to their own fix, not this check.
    const ignore = [".entries-date-refresh-button", ".entry-row-category-button"];
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await page.goto("/entries?view=household");
      const search = page.locator(".entries-search-row").getByRole("combobox", { name: "Search" });
      await expect(search).toBeVisible({ timeout: 30_000 });
      await expectFits(page, { ignore });
      await search.focus();
      await setKeyboard(page, Math.round(size.height * 0.42));
      await search.fill(STRESS.longShop);
      await expectFits(page, { ignore, mustSee: [".entries-search-row .search-filter-input"] });
      await setKeyboard(page, 0);
    }
  });
});
