import { devices, expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check.js";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture.js";
import { postJson, reseedDemo } from "./helpers.js";

// Correct a saved statement in the app (Settings › Accounts › Reconcile ›
// Edit checkpoint): the minimum payment and payment due date the import
// read can be corrected, the change is saved in the account's history, and
// Undo puts it back. Then the dialog with the new fields on small phones
// with the heavy household, keyboard down and up.

const CARD = "acct-citi-rewards";

// A screenshot for the owner's review, only when FIT_SHOTS names a folder.
async function shot(page, name) {
  if (process.env.FIT_SHOTS) await page.screenshot({ path: `${process.env.FIT_SHOTS}/${name}.png` });
}

// A month after any demo statement, so it is the account's latest.
function nextMonth() {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1));
  return next.toISOString().slice(0, 7);
}

async function savedTerms(page, accountId, month) {
  const response = await page.request.get("/api/settings-page?view=household");
  const data = await response.json();
  const checkpoint = data.settingsPage.accounts.find((account) => account.id === accountId)
    ?.checkpointHistory?.find((item) => item.month === month);
  return { minimumPaymentMinor: checkpoint?.minimumPaymentMinor ?? null, paymentDueDate: checkpoint?.paymentDueDate ?? null };
}

async function openReconcile(page, accountName) {
  await page.goto("/settings?view=household");
  await page.getByRole("button", { name: /Accounts/ }).first().click({ timeout: 60_000 });
  await page.locator(".settings-account-row").filter({ hasText: accountName }).first().getByRole("button", { name: "Reconcile" }).click();
  const dialog = page.getByRole("dialog", { name: "Statement checkpoint" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Correct a saved statement", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  });

  test("edit the minimum payment, save, see it saved, and Undo puts the statement's value back", async ({ page }) => {
    test.setTimeout(180_000);
    await reseedDemo(page);
    const month = nextMonth();
    // The statement as the import read it: a wrong minimum of 4,912.30.
    await postJson(page, "/api/accounts/reconcile", {
      accountId: CARD, checkpointMonth: month, statementStartDate: `${month}-01`, statementEndDate: `${month}-12`,
      statementBalanceMinor: 84216, minimumPaymentMinor: 491230, paymentDueDate: `${month}-28`, note: ""
    });

    const dialog = await openReconcile(page, "Citi Rewards");
    const minimum = dialog.getByRole("textbox", { name: "Minimum payment" });
    const due = dialog.getByLabel("Payment due");
    await expect(minimum).toHaveValue("4912.30");
    await expect(due).toHaveValue(`${month}-28`);
    await expect(dialog.locator(".checkpoint-terms-hint")).toHaveText(["From the statement", "From the statement"]);
    await expect(dialog.getByText("Saved in this account's history, with Undo.")).toBeVisible();

    // Changed in the field: the line under it says what it was.
    await minimum.fill("0.00");
    await expect(dialog.locator("#checkpoint-terms-hint-minimum")).toHaveText("Was $4,912.30");
    await expect(dialog.locator("#checkpoint-terms-hint-due")).toHaveText("From the statement");
    await shot(page, "edit-checkpoint-desktop");

    // Negative: a minimum below zero is refused in the dialog, and nothing is saved.
    await minimum.fill("-5");
    await dialog.getByRole("button", { name: "Save checkpoint" }).click();
    await expect(dialog.getByText("The minimum payment must be an amount of zero or more.")).toBeVisible();
    expect(await savedTerms(page, CARD, month)).toEqual({ minimumPaymentMinor: 491230, paymentDueDate: `${month}-28` });

    await minimum.fill("0.00");
    const saved = page.waitForResponse((response) => response.url().includes("/api/accounts/reconcile") && response.ok());
    await dialog.getByRole("button", { name: "Save checkpoint" }).click();
    await saved;
    await expect(dialog).toBeHidden();
    const notice = page.locator("[data-checkpoint-undo]");
    await expect(notice).toContainText("Citi Rewards:");
    await expect(notice).toContainText("statement saved.");
    await notice.scrollIntoViewIfNeeded();
    await shot(page, "edit-checkpoint-saved-notice");
    expect(await savedTerms(page, CARD, month)).toEqual({ minimumPaymentMinor: 0, paymentDueDate: `${month}-28` });

    // The saved value is what the dialog shows next time.
    const reopened = await openReconcileAgain(page, "Citi Rewards");
    await expect(reopened.getByRole("textbox", { name: "Minimum payment" })).toHaveValue("0.00");
    await reopened.getByRole("button", { name: "Cancel" }).click();
    await expect(reopened).toBeHidden();

    const undone = page.waitForResponse((response) => response.url().includes("/api/accounts/checkpoints/restore") && response.ok());
    await notice.getByRole("button", { name: "Undo" }).click();
    await undone;
    await expect(notice).toHaveText("Citi Rewards: put back as it was.");
    expect(await savedTerms(page, CARD, month)).toEqual({ minimumPaymentMinor: 491230, paymentDueDate: `${month}-28` });
    const afterUndo = await openReconcileAgain(page, "Citi Rewards");
    await expect(afterUndo.getByRole("textbox", { name: "Minimum payment" })).toHaveValue("4912.30");
  });
});

// The dialog again on the same page (Settings already open on Accounts).
async function openReconcileAgain(page, accountName) {
  await page.locator(".settings-account-row").filter({ hasText: accountName }).first().getByRole("button", { name: "Reconcile" }).click();
  const dialog = page.getByRole("dialog", { name: "Statement checkpoint" });
  await expect(dialog).toBeVisible();
  return dialog;
}

const PHONES = [
  { width: 320, height: 568, keyboard: 260 },
  { width: 375, height: 557, keyboard: 291 },
  { width: 390, height: 844, keyboard: 336 }
];
const { defaultBrowserType: _browser, viewport: _viewport, ...iPhone13 } = devices["iPhone 13"];

test.describe("Edit checkpoint on a phone", () => {
  test.use({ ...iPhone13, viewport: { width: 375, height: 557 } });

  test("the minimum payment and payment due fit with the heavy household, keyboard down and up", async ({ page }) => {
    test.skip(process.platform !== "darwin", "Pixel-exact text fits are checked with the Mac's fonts (phone-fit.spec.js).");
    test.setTimeout(240_000);
    await fakeKeyboard(page);
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    const { walletIds } = await seedStressHousehold(page);
    const cardName = STRESS.wallets[1];
    const month = nextMonth();
    await postJson(page, "/api/accounts/reconcile", {
      accountId: walletIds[1], checkpointMonth: month, statementStartDate: `${month}-01`, statementEndDate: `${month}-12`,
      statementBalanceMinor: 12_345_678, minimumPaymentMinor: 1_234_567, paymentDueDate: `${month}-28`, note: ""
    });
    const dialog = await openReconcile(page, cardName);
    const minimum = dialog.getByRole("textbox", { name: "Minimum payment" });
    await minimum.fill("0.00");
    await expect(dialog.locator("#checkpoint-terms-hint-minimum")).toHaveText("Was $12,345.67");

    for (const phone of PHONES) {
      await page.setViewportSize({ width: phone.width, height: phone.height });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(phone.width);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expectFits(page);
      await minimum.focus();
      await setKeyboard(page, phone.keyboard);
      await expectFits(page, { mustSee: [":focus", "#checkpoint-terms-hint-minimum"] });
      await shot(page, `edit-checkpoint-phone-${phone.width}-keyboard`);
      await setKeyboard(page, 0);
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    }
  });
});
