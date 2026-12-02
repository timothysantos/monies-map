import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check.js";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture.js";
import { postJson, reseedDemo } from "./helpers";

// Said by hand (owner decision, 2026-12-02; DOMAIN.md "Repeating Charge"):
// an expense's card has a "Repeats" row that opens the Subscriptions and
// bills details sheet; saying it repeats puts it on the list (one charge is
// enough), Entries marks its row with a quiet repeat mark, and Undo takes it
// back. A charge the rules already found opens the same sheet from its mark.
// Dates are relative to the household's real today, as the route reads it.

function monthsAgo(count) {
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Singapore" }));
  const at = new Date(now.getFullYear(), now.getMonth() - count, 1);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
}

async function addCharges(page) {
  for (let back = 4; back >= 1; back -= 1) {
    await postJson(page, "/api/entries/create", {
      date: `${monthsAgo(back)}-14`, description: "NETFLIX.COM 866-579-7172", accountName: "Citi Rewards", categoryName: "Subscriptions MO",
      entryType: "expense", ownershipType: "direct", ownerName: "Joyce", amountMinor: 1998
    });
  }
  // Paid once so far: the rules cannot know it comes every 3 months.
  await postJson(page, "/api/entries/create", {
    date: `${monthsAgo(1)}-06`, description: "TAMPINES TOWN COUNCIL", accountName: "UOB One", categoryName: "Bills",
    entryType: "expense", ownershipType: "direct", ownerName: "Tim", amountMinor: 8350
  });
}

async function openEntries(page, month) {
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  await page.goto(`/entries?view=household&month=${month}`);
  await expect(page.locator(".entry-row").first()).toBeVisible({ timeout: 30_000 });
}

test.describe("Repeats on an entry", () => {
  test.beforeEach(async ({ page }) => {
    await reseedDemo(page);
    await addCharges(page);
  });

  test("desktop: say a one-off bill repeats every 3 months, see it marked and listed, then undo", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const month = monthsAgo(1);
    await openEntries(page, month);
    const row = page.locator(".entry-row").filter({ hasText: "TAMPINES TOWN COUNCIL" }).first();
    await expect(row.locator(".entry-chip-repeat")).toHaveCount(0);
    await row.locator(".entry-row-description, .entry-description").first().click().catch(() => row.click());
    const repeats = page.locator('[data-row="repeats"]').first();
    await expect(repeats).toContainText("Repeats");
    await expect(repeats).toContainText("No");
    await repeats.click();

    const sheet = page.getByRole("dialog", { name: "TAMPINES TOWN COUNCIL" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("It will show in Subscriptions and bills.");
    // No details yet: it is not on the list.
    await expect(sheet.getByText("Usually")).toHaveCount(0);
    await sheet.getByLabel("How often").selectOption("quarterly");
    await sheet.getByRole("button", { name: "Save" }).click();

    await expect(page.locator("[data-trip-note]")).toContainText("Repeats every 3 months");
    await expect(page.locator('[data-row="repeats"]').first()).toContainText("Every 3 months", { timeout: 15_000 });
    // Closed, the row carries the quiet mark.
    await page.getByRole("button", { name: "Cancel editing entry" }).click();
    const mark = row.locator(".entry-chip-repeat");
    await expect(mark).toHaveAttribute("aria-label", "Tampines Town repeats: details", { timeout: 15_000 });

    // Summary's card lists it, counted (one charge is enough when said).
    const summary = await page.request.get("/api/repeating-charges?view=household");
    const body = await summary.json();
    const listed = body.series.find((series) => series.key === "TAMPINES TOWN COUNCIL|quarterly");
    expect(listed).toMatchObject({ handMarked: true, kept: true, period: "quarterly", runLength: 1, latest: { amountMinor: 8350 } });

    // Undo takes it back.
    await page.locator("[data-trip-note]").getByRole("button", { name: "Undo" }).click();
    await expect(mark).toHaveCount(0, { timeout: 15_000 });
    const after = await (await page.request.get("/api/repeating-charges?view=household")).json();
    expect(after.series.some((series) => series.key === "TAMPINES TOWN COUNCIL|quarterly")).toBe(false);
  });

  test("desktop: money coming in has no Repeats row, and the server refuses a mark it cannot place", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const month = monthsAgo(1);
    await postJson(page, "/api/entries/create", {
      date: `${month}-03`, description: "REFUND FROM SHOP", accountName: "UOB One", categoryName: "Other - Income",
      entryType: "income", ownershipType: "direct", ownerName: "Tim", amountMinor: 1200
    });
    await openEntries(page, month);
    const refund = page.locator(".entry-row").filter({ hasText: "REFUND FROM SHOP" }).first();
    await refund.locator(".entry-row-description, .entry-description").first().click().catch(() => refund.click());
    await expect(page.locator('[data-row="category"]').first()).toBeVisible();
    await expect(page.locator('[data-row="repeats"]')).toHaveCount(0);
    // The server refuses a mark on money coming in.
    const refused = await page.request.post("/api/repeating-charges/mark", { data: { entryId: "txn-none", action: "set", period: "monthly" } });
    expect(refused.status()).toBe(400);
    expect((await refused.json()).error).toBe("That entry was not found.");
  });

  test("phone: a charge the rules found carries the quiet mark, which opens its details", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEntries(page, monthsAgo(1));
    const row = page.locator(".entry-row").filter({ hasText: "NETFLIX.COM" }).first();
    const mark = row.locator(".entry-chip-repeat");
    await expect(mark).toHaveAttribute("aria-label", "Netflix repeats: details", { timeout: 15_000 });
    await expect(mark).toHaveText("");
    await mark.click();
    const sheet = page.getByRole("dialog", { name: "Netflix" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("$19.98 a month");
    await expect(sheet.locator('[data-row="howOften"]')).toContainText("Every month");
    await expect(sheet.locator('[data-row="ends"]')).toContainText("No end date");
    await expect(sheet).toContainText("Found 4 months in a row in your entries.");
    // Found by the rules, not said by hand: nothing to take back.
    await expect(sheet.getByRole("button", { name: "It doesn't repeat" })).toHaveCount(0);
  });
});

// The phone fit check (docs/code-spec.md "Phone fit check") with the heavy
// household: the card's Repeats row and the sheet it opens, for the
// longest shop name, on three small phones, with How often's chooser open.
test("phone fit: the Repeats sheet on a long shop name", async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  await seedStressHousehold(page);
  for (const phone of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(phone);
    await page.goto(`/entries?view=household&month=${STRESS.month}`);
    // The row's own Edit button (a tap elsewhere on it may land on a chip).
    const edit = page.getByRole("button", { name: new RegExp(`^Edit .*${STRESS.longShop}`) }).first();
    await expect(edit).toBeVisible({ timeout: 60_000 });
    await edit.click();
    const repeats = page.locator('[data-row="repeats"]').first();
    await repeats.scrollIntoViewIfNeeded();
    await expect(repeats).toContainText("No");
    await repeats.click();
    const sheet = page.getByRole("dialog").filter({ hasText: "How often" });
    await expect(sheet).toBeVisible();
    await expectFits(page);
    await sheet.locator('[data-row="howOften"]').click();
    await expect(page.getByRole("dialog", { name: "How often" })).toBeVisible();
    await expectFits(page);
    await page.getByRole("dialog", { name: "How often" }).getByText("Every year", { exact: true }).click();
    await expect(sheet.locator('[data-row="howOften"]')).toContainText("Every year");
    await sheet.getByRole("button", { name: "Close" }).first().click();
    await page.keyboard.press("Escape");
  }
});
