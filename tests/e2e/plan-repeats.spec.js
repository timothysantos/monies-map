import { expect, test } from "@playwright/test";

import { postJson, reseedDemo } from "./helpers";

// "$X of this repeats" on a plan line (owner decision, 2026-12-02, stage 2):
// on the Month plan's tables, a line whose category is the only one of its
// kind in the plan shows how much of it is charges that come back, as a
// quiet openable figure; View entries lists exactly those charges and its
// total is the figure. Hidden money hides it.

const money = (minor) => `$${(minor / 100).toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// A plan line whose category has no other line this month, and a charge in
// that category on the 1st of the demo's plan month and the four before it
// (a past month: the figure is what was recorded).
const PLAN_MONTHS = ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04"];
async function seed(page, plannedMinor = 5000) {
  await reseedDemo(page);
  const month = PLAN_MONTHS.at(-1);
  // The demo month has no plan: one line, the only one for its category.
  const line = { label: "Streaming and apps", categoryName: "Entertainment", plannedMinor };
  await postJson(page, "/api/month-plan/save", {
    rowId: `repeats-line-${Date.now()}`, month, sectionKey: "planned_items", categoryName: line.categoryName, label: line.label,
    planDate: `${month}-20`, accountName: "UOB One", plannedMinor: line.plannedMinor, note: "", ownershipType: "direct", ownerName: "Tim"
  });
  for (const chargeMonth of PLAN_MONTHS) {
    await postJson(page, "/api/entries/create", {
      date: `${chargeMonth}-01`, description: "REPEAT CHECK SERVICES", accountName: "UOB One", categoryName: line.categoryName,
      entryType: "expense", ownershipType: "direct", ownerName: "Tim", amountMinor: 1234
    });
  }
  return { line, month };
}

test.describe("Of this repeats on a plan line", () => {
  test("desktop tables: the figure shows under the planned amount and opens exactly its charges", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const { line, month } = await seed(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("monies-map:money-totals-visible", "true");
      window.localStorage.setItem("monies-map:lead-view", "plan");
      window.localStorage.setItem("monies-map:plan-mode", "tables");
    });
    await page.goto(`/month?view=person-tim&month=${month}`);
    const figure = page.locator(".month-plan-repeats").filter({ hasText: "of this repeats" }).first();
    await expect(figure).toBeVisible({ timeout: 45_000 });
    const lineRow = page.locator("tr").filter({ has: page.locator(".month-plan-repeats") }).filter({ hasText: line.label || line.categoryName }).first();
    await expect(lineRow.locator(".month-plan-repeats")).toHaveText(`${money(1234)} of this repeats`);
    await expect(lineRow.locator(".month-plan-repeats")).toHaveAttribute("data-fig", "spent");
    // The planned amount is untouched: information only.
    await expect(lineRow).toContainText(money(line.plannedMinor));

    await lineRow.locator(".month-plan-repeats").click();
    const menu = page.locator(".figure-menu");
    await expect(menu).toBeVisible();
    await menu.getByRole("button", { name: "View entries" }).click();
    await expect(page.locator(".entries-totals-lead .lsd-amount")).toHaveText(money(1234), { timeout: 30_000 });
    await expect(page.locator(".entry-row").filter({ hasText: "REPEAT CHECK SERVICES" })).toHaveCount(1);
  });

  test("desktop tables: a line that is all repeating charges says All of this repeats and still opens them", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const { line, month } = await seed(page, 1234);
    await page.addInitScript(() => {
      window.localStorage.setItem("monies-map:money-totals-visible", "true");
      window.localStorage.setItem("monies-map:lead-view", "plan");
      window.localStorage.setItem("monies-map:plan-mode", "tables");
    });
    await page.goto(`/month?view=person-tim&month=${month}`);
    const lineRow = page.locator("tr").filter({ has: page.locator(".month-plan-repeats") }).filter({ hasText: line.label }).first();
    await expect(lineRow.locator(".month-plan-repeats")).toHaveText("All of this repeats", { timeout: 45_000 });
    await expect(lineRow.locator(".month-plan-repeats")).toHaveAttribute("data-fig", "spent");
    await lineRow.locator(".month-plan-repeats").click();
    await page.locator(".figure-menu").getByRole("button", { name: "View entries" }).click();
    await expect(page.locator(".entries-totals-lead .lsd-amount")).toHaveText(money(1234), { timeout: 30_000 });
  });

  test("hidden money: no figure at all", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const { month } = await seed(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("monies-map:money-totals-visible", "false");
      window.localStorage.setItem("monies-map:lead-view", "plan");
      window.localStorage.setItem("monies-map:plan-mode", "tables");
    });
    await page.goto(`/month?view=person-tim&month=${month}`);
    await expect(page.locator(".month-table-wrap").first()).toBeVisible({ timeout: 45_000 });
    await page.waitForTimeout(2500);
    await expect(page.locator(".month-plan-repeats")).toHaveCount(0);
  });
});
