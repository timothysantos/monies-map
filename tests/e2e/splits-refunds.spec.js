import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { postJson } from "./helpers";

// Splits: refunds of shared purchases not on Splits yet (DOMAIN.md "Split
// Refund"). The "Things to check" line names the refund and the purchase it
// refunds; Add to Splits credits it with the purchase's shares and Undo takes
// it back off. The card fits a phone with the heavy household.

const daysAgo = (days) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
};

async function seedRefund(page) {
  await page.request.post("/api/ask/habits/setting", { data: { enabled: false } });
  const purchase = await postJson(page, "/api/entries/create", {
    date: daysAgo(30), description: STRESS.longShop, accountName: "UOB One", categoryName: "Food & Drinks",
    amountMinor: 12_345_678, entryType: "expense", ownershipType: "direct", ownerName: STRESS.tim
  });
  await postJson(page, "/api/splits/expenses/from-entry", { entryId: purchase.entryId, splitGroupId: null });
  await postJson(page, "/api/entries/create", {
    date: daysAgo(3), description: `${STRESS.longShop} REFUND`, accountName: "UOB One", categoryName: "Food & Drinks",
    amountMinor: 9_876_543, entryType: "income", ownershipType: "direct", ownerName: STRESS.tim
  });
}

async function openRefunds(page) {
  await page.goto("/splits?view=person-tim&split_group=split-group-none");
  await expect(page.locator("article.panel-splits")).toBeVisible({ timeout: 60_000 });
  const checks = page.locator("details.split-checks");
  if (await checks.count()) {
    if (!(await checks.evaluate((node) => node.open))) await checks.locator("summary").click();
  }
  const refunds = page.locator("[data-split-refunds]");
  await expect(refunds).toBeVisible();
  return refunds;
}

test("a refund of a shared purchase is named on Things to check; Add to Splits credits it and Undo takes it back", async ({ page }) => {
  await page.goto("/");
  await seedStressHousehold(page);
  await seedRefund(page);
  const refunds = await openRefunds(page);
  await expect(refunds.getByText("Refunds not on Splits yet")).toBeVisible();
  const row = refunds.locator(".split-refund-row", { hasText: `${STRESS.longShop} REFUND` });
  await expect(row.getByText(`Refund of ${STRESS.longShop} on`)).toBeVisible();
  await expect(row.getByText("shared half each.", { exact: false })).toBeVisible();

  for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(size.width);
    await row.scrollIntoViewIfNeeded();
    await expectFits(page, { root: "[data-split-refunds]" });
  }

  await row.getByRole("button", { name: "Add to Splits" }).click();
  const notice = page.getByRole("status").filter({ hasText: "Added the refund to Splits." });
  await expect(notice).toBeVisible();
  await expect(page.locator(".split-refund-row", { hasText: `${STRESS.longShop} REFUND` })).toHaveCount(0);
  await expect(page.getByText(`got a refund of`, { exact: false }).first()).toBeVisible();

  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Taken back off Splits." })).toBeVisible();
  await expect(page.locator(".split-refund-row", { hasText: `${STRESS.longShop} REFUND` })).toBeVisible();
});
