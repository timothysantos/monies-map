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

// The pace spec's fixture (pace-line.spec.js): 3 complete months of everyday
// spending, a salary, Netflix, and two entries this month, placed relative
// to the household's real today.
const TODAY = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
const THIS_MONTH = TODAY.slice(0, 7);
const QUIET = Number(TODAY.slice(8, 10)) <= 5;
function monthsAgo(count) {
  const [year, month] = THIS_MONTH.split("-").map(Number);
  const at = new Date(Date.UTC(year, month - 1 - count, 1));
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}
const monthName = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
async function addHistory(page) {
  const expense = (date, description, amountMinor, categoryName = "Food & Drinks") => postJson(page, "/api/entries/create", {
    date, description, accountName: "UOB One", categoryName, entryType: "expense", ownershipType: "direct", ownerName: "Tim", amountMinor
  });
  const shops = ["KOPI CORNER", "TOAST HOUSE", "NOODLE BAR", "RICE STALL"];
  for (let back = 3; back >= 1; back -= 1) {
    for (const [index, day] of [3, 10, 17, 24].entries()) await expense(`${monthsAgo(back)}-${String(day).padStart(2, "0")}`, `${shops[index]} ${back}`, 25_000);
  }
  for (let back = 5; back >= 1; back -= 1) await expense(`${monthsAgo(back)}-28`, "NETFLIX.COM 866-579-7172", 1_998, "Entertainment");
  for (const back of [2, 1]) {
    await postJson(page, "/api/entries/create", {
      date: `${monthsAgo(back)}-25`, description: "ACME PTE LTD SALARY", accountName: "UOB One", categoryName: "Salary", entryType: "income", ownershipType: "direct", ownerName: "Tim", amountMinor: 600_000
    });
  }
  await expense(`${THIS_MONTH}-01`, "BAKERY ONE", 10_000);
  await expense(TODAY, "BAKERY TWO", 10_000);
}

test.describe("Summary opens on this month", () => {
  // The owner wants Summary to open on this month without losing its
  // history: a default visit keeps 12 months (the pace, the history-based
  // Money insights, Ask's brief) and its lead shows this month alone.
  test("a default visit: the lead is this month, and the pace and the history-based insights stay", async ({ page }) => {
    await reseedDemo(page);
    await addHistory(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    const pageResponse = page.waitForResponse((response) => response.url().includes("/api/summary-page"));
    await page.goto("/?view=household");
    const { summaryPage } = await (await pageResponse).json();
    expect(summaryPage.rangeMonths.length).toBeGreaterThanOrEqual(4);
    expect(summaryPage.focusMonth).toBe(THIS_MONTH);
    expect(summaryPage.rangeEndMonth).toBe(THIS_MONTH);

    // The lead: this month alone, its figure this month's spending.
    const lead = page.locator(".summary-lead-group").first();
    await expect(lead).toContainText(new RegExp(monthName(THIS_MONTH), "i"), { timeout: 30_000 });
    await expect(lead).not.toContainText(new RegExp(monthName(monthsAgo(3)), "i"));
    const thisMonthRow = summaryPage.months.find((month) => month.month === THIS_MONTH);
    await expect(lead.locator(".summary-lead-spent")).toBeVisible();
    expect(thisMonthRow.realExpensesMinor).toBeLessThan(summaryPage.metricCards.find((card) => card.label === "Actual spend").amountMinor);

    // The month chart and the pace stay, from the history.
    await expect(page.locator("[data-earned-spent-chart]")).toBeVisible({ timeout: 30_000 });
    if (QUIET) {
      await expect(page.locator("[data-pace-quiet]")).toBeVisible({ timeout: 30_000 });
    } else {
      await expect(page.locator(".pace-line")).toBeVisible({ timeout: 30_000 });
      await expect(page.locator(".pace-line [data-fig='pace']")).toContainText("If this keeps up");
    }

    // Money insights read the same 12 months (which lines the history makes
    // possible is proved in tests/summary-focus-month.test.mjs).
    await expect(page.locator(".financial-insight-summary .checkin-fact")).toBeVisible({ timeout: 30_000 });
  });

  test("a range in the URL wins and has no focus: the lead is the range", async ({ page }) => {
    await reseedDemo(page);
    await page.goto(`/summary?summary_start=2025-06&summary_end=${MAY}`);
    await expect(page.locator(".summary-lead-group").first()).toContainText(/Jun 2025/i, { timeout: 30_000 });
    await expect(page.locator("[data-summary-over-plan]")).toHaveCount(0);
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

test.describe("A one-month Summary on a phone and a settle-up being changed", () => {
  test("the phone month control names the one month instead of All months", async ({ page }) => {
    await reseedDemo(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/summary?view=household&summary_start=${MAY}&summary_end=${MAY}`);
    const control = page.locator(".mobile-month-choice-all");
    await expect(control).toHaveText(/May 2026/, { timeout: 30_000 });
    await expect(control).not.toContainText("All months");
    // A longer range still offers All months.
    await page.goto(`/summary?view=household&summary_start=2025-06&summary_end=${MAY}`);
    await expect(control).toContainText("All months", { timeout: 30_000 });
  });

  test("changing a recorded settle-up says Save, not Settle up, and does not describe a new payment", async ({ page }) => {
    await reseedDemo(page);
    // A phone opens a recorded settle-up in the sheet (a wide screen edits it
    // in the list, whose button already says Save).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/splits?view=person-tim&month=2026-05");
    await page.locator(".split-activity-card").filter({ hasText: "Joyce paid Tim" }).first().click({ timeout: 30_000 });
    const editor = page.getByRole("dialog", { name: "Edit split" });
    await expect(editor).toBeVisible();
    await expect(editor).toContainText("Change who paid, how much or when for this settle-up.");
    await expect(editor).not.toContainText("only. This closes its current batch");
    await expect(editor.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(editor.getByRole("button", { name: "Settle up", exact: true })).toHaveCount(0);
  });
});
