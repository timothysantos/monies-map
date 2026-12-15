// Charged again at a different amount on Imports (src/client/import-charged-
// again.jsx). An Apple Pay tap of $48.20 at Babes N Tots, split evenly with
// Joyce; the card's activity file does not list it and lists BABES N TOTS a
// day later at $52.70 (the shop cancelled the first charge and charged
// again). The review shows the pair with "Use the bank's charge" and "Keep
// both". Using the bank's charge replaces the tap at commit, moving its
// note and split (Joyce's share becomes $26.35); keeping both, the default,
// leaves the tap and adds the row. Phone fit check at the three phone sizes
// with the heavy household.
import { writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check.js";
import { seedStressHousehold, STRESS } from "./fit-stress-fixture.js";
import { postJson, reseedDemo } from "./helpers.js";
import { uploadAndPreview } from "./wrong-card-apple-pay.js";

const CARD = "Recharge Card";
const SHORTCUT_TOKEN = "mm_e2e_key";
const TITLE = "Charged again at a different amount";
const SENTENCE = "Same shop, a day later, $4.50 more. The shop probably cancelled the first charge and charged again.";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
});

async function setUpTap(page, { seed = reseedDemo } = {}) {
  await seed(page);
  const { accountId } = await postJson(page, "/api/accounts/create", {
    name: CARD, institution: "Synthetic Test Bank", kind: "credit_card", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false
  });
  const settings = await (await page.request.get("/api/settings-page?view=household")).json();
  const activeIds = settings.settingsPage.accounts.filter((account) => account.isActive).map((account) => account.id);
  await postJson(page, "/api/settings/shortcuts/save", { apiKey: SHORTCUT_TOKEN, defaultAccountPriorityIds: activeIds });
  const response = await page.request.post("/api/shortcuts/entries/create", {
    headers: { "X-Monies-Shortcut-Token": SHORTCUT_TOKEN },
    data: { amount: "48.20", description: "Babes N Tots", accountName: CARD, date: "2026-12-03", categoryName: "Groceries", requestId: `e2e-recharge-${Date.now()}` }
  });
  const body = await response.json();
  expect(response.ok(), JSON.stringify(body)).toBeTruthy();
  const { splitExpenseId } = await postJson(page, "/api/splits/expenses/from-entry", { entryId: body.entryId, splitGroupId: null });
  return { accountId, entryId: body.entryId, splitExpenseId };
}

async function openActivityFile(page, testInfo) {
  const csvPath = testInfo.outputPath("ACCT_349_14_12_2026.csv");
  await writeFile(csvPath, [
    "date,description,amount,account,category,note",
    `2026-12-01,KOPI CORNER,-4.20,${CARD},Other,`,
    `2026-12-04,BABES N TOTS,-52.70,${CARD},Other,`,
    `2026-12-09,TOAST HOUSE,-6.80,${CARD},Other,`
  ].join("\n"));
  await uploadAndPreview(page, csvPath);
  const card = page.locator(".charged-again-card");
  await expect(card).toBeVisible({ timeout: 60_000 });
  return card;
}

async function cardEntries(page) {
  const response = await page.request.get("/api/entries-page?view=household&month=2026-12");
  const body = await response.json();
  expect(response.ok(), JSON.stringify(body).slice(0, 300)).toBeTruthy();
  return body.monthPage.entries.filter((entry) => entry.accountName === CARD);
}

async function commitImport(page) {
  const committed = page.waitForResponse((response) => response.url().includes("/api/imports/commit"));
  await page.getByRole("button", { name: "Commit import to ledger" }).first().click();
  const response = await committed;
  expect(response.ok(), await response.text()).toBeTruthy();
  await expect(page.locator(".import-file-card")).toHaveCount(0, { timeout: 60_000 });
}

test("the review shows the tap beside the bank's charge, and Use the bank's charge replaces it at commit", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const { entryId } = await setUpTap(page);
  const card = await openActivityFile(page, testInfo);

  await expect(card).toContainText(`${TITLE}1`);
  await expect(card).toContainText("Your Apple Pay tap · not in this file");
  await expect(card).toContainText("Babes N Tots · $48.20");
  await expect(card).toContainText("3 Dec 2026 · Groceries · split with Joyce");
  await expect(card).toContainText("The bank's charge");
  await expect(card).toContainText("BABES N TOTS · $52.70");
  await expect(card).toContainText(SENTENCE);
  await expect(card).toContainText("The tap's category, note and split move to the $52.70 charge, and Joyce's share becomes $26.35.");
  const useBank = card.getByRole("button", { name: "Use the bank's charge" });
  const keepBoth = card.getByRole("button", { name: "Keep both" });
  // Keeping both is what happens until the person picks.
  await expect(useBank).toHaveAttribute("aria-pressed", "false");
  await expect(keepBoth).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".import-commit-bar-summary")).not.toContainText("will be removed");
  await card.screenshot({ path: "test-results/import-charged-again/desktop-card.png" });

  await useBank.click();
  await expect(useBank).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => window.scrollBy(0, 200));
  await page.screenshot({ path: "test-results/import-charged-again/desktop-use-bank.png" });
  await expect(page.locator(".import-commit-bar-summary")).toContainText("1 entry will be removed");
  await commitImport(page);

  const entries = await cardEntries(page);
  expect(entries.some((entry) => entry.id === entryId)).toBe(false);
  const charge = entries.find((entry) => entry.description === "BABES N TOTS");
  expect(charge.amountMinor).toBe(5270);
  expect(charge.categoryName).toBe("Groceries");
  expect(entries.filter((entry) => /babes/i.test(entry.description))).toHaveLength(1);
});

test("Keep both leaves the tap and adds the bank's charge as a new entry", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const { entryId } = await setUpTap(page);
  const card = await openActivityFile(page, testInfo);
  await card.getByRole("button", { name: "Use the bank's charge" }).click();
  await card.getByRole("button", { name: "Keep both" }).click();
  await expect(card.getByRole("button", { name: "Keep both" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".import-commit-bar-summary")).not.toContainText("will be removed");
  await commitImport(page);

  const entries = await cardEntries(page);
  expect(entries.some((entry) => entry.id === entryId)).toBe(true);
  expect(entries.filter((entry) => /babes/i.test(entry.description)).map((entry) => entry.amountMinor).sort()).toEqual([4820, 5270]);
});

// The phone fit check (docs/code-spec.md), with the heavy household: long
// names and many accounts, at the three phone sizes.
for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`on a ${size.width}x${size.height} phone the charged-again card fits the screen`, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await page.setViewportSize(size);
    await setUpTap(page, { seed: seedStressHousehold });
    const card = await openActivityFile(page, testInfo);
    await expect(card).toContainText(`split with ${STRESS.joyce}`);
    await card.scrollIntoViewIfNeeded();
    await expectFits(page, { root: ".charged-again-card" });
    if (size.width === 390) {
      await card.screenshot({ path: "test-results/import-charged-again/phone-card.png" });
    }
  });
}
