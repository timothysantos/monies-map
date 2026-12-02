import { mkdirSync } from "node:fs";

import { devices, expect, test } from "@playwright/test";

import { categoryList, categoryOption, fillImportField, postJson, reseedDemo } from "./helpers";

// "Say what this is" and "Who you pay" (DOMAIN.md "Payee Rule";
// docs/flows/check-flow.md "Say what this is"), at a desktop width and at
// 390 px:
// - on Check my books a transfer out with no other side offers "Say what this
//   is"; the sheet says what the payments are, files every one of them and
//   the card leaves the list;
// - Settings, Category matching lists what was remembered under "Who you
//   pay", where it can be changed (the same sheet) or forgotten;
// - a later file's payment from the same account with the same bank words
//   arrives filed as before, says so, and changing the row is the person's.
// Set WHO_YOU_PAY_FRAMES=<directory> to save the screenshots the review keeps.

const DESKTOP = { width: 1280, height: 900 };
const PHONE = devices["iPhone 12 Pro"].viewport;
const FRAMES_DIR = process.env.WHO_YOU_PAY_FRAMES ?? "";
const KOPI = "FAST PAYMENT via PayNow-UEN to KOPI CORNER PTE LTD";
const ACCOUNT = "UOB Savings";

function isoDay(offsetDays) {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function shortDay(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  const label = new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-SG", { day: "numeric", month: "short", timeZone: "UTC" });
  return year === new Date().getFullYear() ? label : `${label} ${year}`;
}

async function frame(page, name, { fullPage = false } = {}) {
  if (!FRAMES_DIR) return;
  mkdirSync(FRAMES_DIR, { recursive: true });
  await page.screenshot({ path: `${FRAMES_DIR}/${name}.png`, fullPage });
}

const transferOut = (page, body) => postJson(page, "/api/entries/create", {
  ownershipType: "direct", ownerName: "Tim", categoryName: "Transfer", entryType: "transfer", transferDirection: "out", accountName: ACCOUNT, ...body
});

// Four $18.40 PayNow payments to a coffee shop, a week apart, older than a
// week: one Check card. A bill payment to a card the household does not keep.
async function seedPayments(page) {
  const dates = [-12, -19, -26, -33].map(isoDay);
  for (const date of dates) {
    await transferOut(page, { date, description: KOPI, amountMinor: 1840 });
  }
  await transferOut(page, { date: isoDay(-15), description: "BILL PAYMENT HB PLATINUM CARD", amountMinor: 21_235 });
  return dates;
}

const card = (page, words) => page.locator(".check-item[data-kind='unmatched_transfer']").filter({ hasText: words });

async function openCheckCard(page, words) {
  const answered = page.waitForResponse((response) => response.url().includes("/api/ledger-checkup") && response.request().method() === "GET");
  await page.goto("/check?view=household");
  await answered;
  const group = page.locator("[data-group='note:transfers']");
  await expect(group).toBeVisible();
  if ((await group.getAttribute("data-open")) !== "true") {
    await group.getByRole("button", { name: /^Transfers waiting for their other side/ }).click();
  }
  const row = card(page, words).first();
  await expect(row).toBeVisible();
  return row;
}

for (const [label, viewport, phone] of [["desktop", DESKTOP, false], ["390 px phone", PHONE, true]]) {
  test.describe(`Who you pay, on ${label}`, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
      await page.goto("/");
      await reseedDemo(page);
    });

    test("say what payments with no other side are, remember it, change it in Settings, and file a later import as before", async ({ page }) => {
      test.setTimeout(180_000);
      const name = phone ? "phone" : "desktop";
      const dates = await seedPayments(page);

      // ---- Check my books: the card offers "Say what this is" -------------
      const row = await openCheckCard(page, "KOPI CORNER");
      await expect(row.locator(".check-item-actions button")).toHaveText(["Say what this is", "Open in Entries", "This is fine"]);
      await row.scrollIntoViewIfNeeded();
      await frame(page, `${name}-1-check`);

      await row.getByRole("button", { name: /^Say what this is/ }).click();
      const sheet = page.getByRole("dialog", { name: "What are these payments?" });
      await expect(sheet).toBeVisible();
      await expect(sheet.locator(".lsd-title")).toHaveText("Kopi Corner");
      await expect(sheet.locator(".lsd-subtitle")).toHaveText(`4 payments from ${ACCOUNT}, the latest on ${shortDay(dates[0])}`);
      await expect(sheet.locator(".lsd-chips")).toContainText("Tim");
      await expect(sheet.locator(".lsd-chips")).toContainText("Transfer");
      await expect(sheet.locator(".payee-sheet-hint").first()).toHaveText(`The bank's words: ${KOPI}`);
      const radios = sheet.getByRole("radio");
      await expect(radios).toHaveCount(3);
      await expect(sheet.getByRole("radio", { name: /^Spending/ })).toHaveAttribute("aria-checked", "true");
      await expect(sheet.getByRole("radio", { name: /^Investing Counts as invested, not spent\./ })).toBeVisible();
      await expect(sheet.getByRole("radio", { name: /^Another card or account of yours Stays a move of your own money and is not counted as spent\. You won't be asked about it again\./ })).toBeVisible();
      const remember = sheet.getByRole("switch", { name: "File later payments to Kopi Corner the same way" });
      await expect(remember).toHaveAttribute("aria-checked", "true");
      await expect(sheet).toContainText(`Only payments from ${ACCOUNT} with these bank words. Change or forget it in Settings, Category matching.`);
      await expect(sheet).toContainText("This changes the 4 payments above. The bank's dates, amounts and words stay as they are.");

      // The category comes from the one category list.
      await sheet.locator("[data-row='category']").click();
      await expect(categoryList(page)).toBeVisible();
      await categoryOption(page, "Food & Drinks").click();
      await expect(sheet.locator("[data-row='category']")).toContainText("Food & Drinks");
      await frame(page, `${name}-2-sheet`);
      if (phone) {
        await sheet.locator(".payee-sheet-body > .payee-sheet-hint").last().scrollIntoViewIfNeeded();
        await frame(page, `${name}-2b-sheet-switch`);
      }

      const saved = page.waitForResponse((response) => response.url().endsWith("/api/payee-rules/save") && response.request().method() === "POST");
      await sheet.getByRole("button", { name: "Save" }).click();
      expect((await saved).ok()).toBe(true);
      await expect(sheet).toBeHidden();
      await expect(card(page, "KOPI CORNER")).toHaveCount(0);
      await expect(page.locator(".check-context")).toContainText(/^Fixed\. \d+ things? left\.$/);

      // The bill payment's own card stays: only the payments shown changed.
      await expect(card(page, "HB PLATINUM")).toHaveCount(1);

      // ---- Settings, Category matching: Who you pay -----------------------
      await page.goto("/settings?view=household");
      await page.getByRole("button", { name: /^Category matching/ }).click();
      const block = page.locator("[data-who-you-pay]");
      await expect(block).toBeVisible();
      await expect(block.locator(".settings-habit-heading")).toHaveText("Who you pay");
      await expect(block).toContainText("Payments you told us about. Later payments from the same account with the same bank words are filed this way when you import.");
      const ruleRow = block.locator("[data-payee-rule]");
      await expect(ruleRow).toHaveCount(1);
      await expect(ruleRow.locator("strong")).toHaveText("Kopi Corner");
      await expect(ruleRow.locator("small")).toHaveText(`Spending · Food & Drinks · from ${ACCOUNT}`);
      await block.scrollIntoViewIfNeeded();
      await frame(page, `${name}-3-settings`);

      // ---- A later file: filed as before -----------------------------------
      await page.goto("/imports?view=household");
      await fillImportField(page, "Source label", "Savings November");
      await fillImportField(page, "CSV content", [
        "type,account,amount,date,description",
        `transfer,${ACCOUNT},-18.40,${isoDay(-2)},${KOPI}`,
        `expense,${ACCOUNT},-64.25,${isoDay(-3)},NTUC FAIRPRICE TAMPINES`
      ].join("\n"));
      await page.getByRole("button", { name: "Preview import" }).click();
      const strip = page.locator("[data-filed-as-before]").first();
      await expect(strip).toHaveText("1 row filed as you said before");
      if (phone) {
        const filedRow = page.locator(".import-row-item").filter({ hasText: "KOPI CORNER" }).first();
        await expect(filedRow.locator("small")).toHaveText(/ · Food & Drinks · as before$/);
        await frame(page, `${name}-4-import`);
        await filedRow.click();
        const edit = page.getByRole("dialog", { name: "Edit row" });
        await expect(edit).toBeVisible();
        await expect(edit.locator(".lsd-chip").filter({ hasText: "As you said before" })).toBeVisible();
        await expect(edit.locator("[data-filed-as-before]")).toHaveText("You said payments to Kopi Corner are spending on Food & Drinks. Changing this row changes only this row; change it for later payments in Settings, Category matching.");
        await frame(page, `${name}-5-import-row`);
        await edit.getByRole("button", { name: "Done" }).click();
        await expect(edit).toHaveCount(0);
      } else {
        await frame(page, `${name}-4-import`);
      }

      // ---- Change it, then forget it, in Settings --------------------------
      await page.goto("/settings?view=household");
      await page.getByRole("button", { name: /^Category matching/ }).click();
      await page.locator("[data-payee-rule] .settings-row-main").click();
      const change = page.getByRole("dialog", { name: "What are these payments?" });
      await expect(change).toBeVisible();
      await expect(change.getByRole("switch")).toHaveCount(0);
      await change.getByRole("radio", { name: /^Investing/ }).click();
      await frame(page, `${name}-6-settings-change`);
      await change.getByRole("button", { name: "Save" }).click();
      await expect(change).toBeHidden();
      await expect(page.locator("[data-payee-rule] small")).toHaveText(`Investing · from ${ACCOUNT}`);

      await page.getByRole("button", { name: "Forget this: Kopi Corner" }).click();
      const prompt = page.getByRole("dialog").filter({ hasText: "Monies Map will ask about Kopi Corner again. Your entries are not changed." });
      await expect(prompt).toBeVisible();
      await prompt.getByRole("button", { name: "Forget this" }).click();
      await expect(page.locator("[data-who-you-pay]")).toHaveCount(0);
    });

    test("the sheet in the dark", async ({ page }) => {
      test.skip(!FRAMES_DIR, "set WHO_YOU_PAY_FRAMES to take the review screenshots");
      await page.emulateMedia({ colorScheme: "dark" });
      await seedPayments(page);
      const row = await openCheckCard(page, "KOPI CORNER");
      await row.getByRole("button", { name: /^Say what this is/ }).click();
      const sheet = page.getByRole("dialog", { name: "What are these payments?" });
      await expect(sheet.locator(".lsd-title")).toHaveText("Kopi Corner");
      await page.waitForTimeout(300);
      await frame(page, `${phone ? "phone" : "desktop"}-8-sheet-dark`);
    });

    test("a name the bank hides part of cannot be remembered; Cancel changes nothing", async ({ page }) => {
      await transferOut(page, { date: isoDay(-12), description: "FAST PAYMENT via PayNow-Mobile to TAN ** LI**", amountMinor: 5000 });
      await transferOut(page, { date: isoDay(-20), description: "FAST PAYMENT via PayNow-Mobile to TAN ** LI**", amountMinor: 5000 });
      const before = await (await page.request.get("/api/ledger-checkup")).json();
      const row = await openCheckCard(page, "TAN");
      await row.getByRole("button", { name: /^Say what this is/ }).click();
      const sheet = page.getByRole("dialog", { name: "What are these payments?" });
      await expect(sheet.locator(".lsd-title")).toHaveText("Tan Li");
      const remember = sheet.getByRole("switch", { name: "File later payments to Tan Li the same way" });
      await expect(remember).toHaveAttribute("aria-checked", "false");
      await expect(remember).toBeDisabled();
      await expect(sheet).toContainText("The bank hides part of this name, so later payments can't be matched safely. Only these 2 payments change.");
      await frame(page, `${phone ? "phone" : "desktop"}-7-sheet-masked`);
      await sheet.getByRole("button", { name: "Cancel" }).first().click();
      await expect(sheet).toBeHidden();
      const after = await (await page.request.get("/api/ledger-checkup")).json();
      expect(after.tierCounts).toEqual(before.tierCounts);
      expect((await (await page.request.get("/api/payee-rules")).json()).rules).toEqual([]);
    });
  });
}
