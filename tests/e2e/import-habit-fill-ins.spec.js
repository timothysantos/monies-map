import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check.js";
import { categoryList, fillImportField, pickCategory, postJson, reseedDemo } from "./helpers";

// Habits fill in a saved file's new entries (owner decision 2026-12-17;
// docs/flows/ask-flow.md "Hands-off", "Imports"), in a real browser on a real
// local Worker: the Imports done card's sky line with See them and Undo all,
// and Done for you in Ask listing the file as one row that opens to its
// lines. No AI is involved.

const MONTH = "2026-04";
// Set to a folder to keep screenshots of each state for the owner's review.
const SHOTS = process.env.HABITS_SHOT_DIR ?? "";

async function shot(page, name) {
  if (SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}.png` });
  }
}
const LABEL = "Habit fill-in activity";

// Confirmed habits through the real commands: three Quoll Kiosk entries in
// Food & Drinks, each added to Splits half each; three Wombat Depot entries
// in Groceries.
async function teachHabits(page) {
  for (let index = 0; index < 3; index += 1) {
    const kiosk = await postJson(page, "/api/entries/create", {
      date: `${MONTH}-0${index + 1}`, description: "QUOLL KIOSK", accountName: "UOB One", categoryName: "Food & Drinks",
      amountMinor: 1_100 + index, entryType: "expense", ownershipType: "direct", ownerName: "Tim"
    });
    await postJson(page, "/api/splits/expenses/from-entry", { entryId: kiosk.entryId, splitGroupId: null, splitBasisPoints: 5000 });
    await postJson(page, "/api/entries/create", {
      date: `${MONTH}-0${index + 1}`, description: "WOMBAT DEPOT", accountName: "UOB One", categoryName: "Groceries",
      amountMinor: 2_100 + index, entryType: "expense", ownershipType: "direct", ownerName: "Tim"
    });
  }
}

async function commitFile(page, { beforeCommit = async () => {} } = {}) {
  await page.goto("/imports");
  await fillImportField(page, "Source label", LABEL);
  await fillImportField(page, "CSV content", [
    "category,account,note,amount,date,description",
    `Other,UOB One,,-14.20,${MONTH}-20,QUOLL KIOSK`,
    `Other,UOB One,,-31.40,${MONTH}-21,WOMBAT DEPOT`,
    `Other,UOB One,,-5.10,${MONTH}-22,NUMBAT NOOK`
  ].join("\n"));
  await page.getByRole("button", { name: "Preview import" }).click();
  const commit = page.getByRole("button", { name: "Commit import" }).first();
  await expect(commit).toBeEnabled({ timeout: 30_000 });
  await beforeCommit();
  await commit.click();
}

async function entryFacts(page) {
  const body = await (await page.request.get(`/api/entries-page?view=person-tim&month=${MONTH}`)).json();
  return body.monthPage.entries
    .filter((entry) => ["QUOLL KIOSK", "WOMBAT DEPOT", "NUMBAT NOOK"].includes(entry.description) && entry.date >= `${MONTH}-20`)
    .map((entry) => [entry.description, entry.categoryName, Boolean(entry.linkedSplitExpenseId)])
    .sort();
}

const line = (page) => page.locator("[data-import-habit-fill-ins]");

test.describe("habits fill in a saved file", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await reseedDemo(page);
    await teachHabits(page);
  });

  test("the done card says what was filled in, fits a phone, and See them opens Done for you on the file", async ({ page }) => {
    test.setTimeout(120_000);
    await commitFile(page);

    await expect(page.getByText(`File imported: ${LABEL}`, { exact: false })).toBeVisible({ timeout: 30_000 });
    await expect(line(page).locator("strong")).toHaveText("Filled in from your habits: 2 categories, 1 added to Splits.");
    await expect(line(page)).toContainText("Only entries that would have stayed in Other, and only shops you've confirmed 3 times or more.");
    await expect(line(page)).toHaveCSS("background-color", "rgb(216, 230, 227)");
    expect(await entryFacts(page)).toEqual([
      ["NUMBAT NOOK", "Other", false],
      ["QUOLL KIOSK", "Food & Drinks", true],
      ["WOMBAT DEPOT", "Groceries", false]
    ]);

    // The new line fits each phone size.
    for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      await line(page).scrollIntoViewIfNeeded();
      await expect(line(page).getByRole("button", { name: "Undo all" })).toBeVisible();
      await expectFits(page, { root: "#import-history" });
      await shot(page, `imports-done-${size.width}x${size.height}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    await line(page).getByRole("button", { name: "See them" }).click();
    await expect(page).toHaveURL(/\/ask\?.*done=done-group-/);
    const group = page.locator("[data-done-group]");
    await expect(group.locator(".ask-done-group-toggle strong")).toHaveText(`2 entries from ${LABEL}`, { timeout: 30_000 });
    await expect(group.locator(".ask-done-group-toggle small")).toContainText("2 categories, 1 added to Splits");
    await expect(group.locator(".ask-done-group-toggle")).toHaveAttribute("aria-expanded", "true");
    const lines = (await group.locator(".ask-done-group-lines .ask-done-main strong").allTextContents()).sort();
    expect(lines).toEqual(["Added to splits half each with Joyce", "Category set to Food & Drinks", "Category set to Groceries"]);
    await group.scrollIntoViewIfNeeded();
    await shot(page, "ask-done-for-you-group");
  });

  test("Undo all on the done card puts every fill-in back", async ({ page }) => {
    test.setTimeout(120_000);
    await commitFile(page);
    await expect(line(page).locator("strong")).toHaveText("Filled in from your habits: 2 categories, 1 added to Splits.", { timeout: 30_000 });

    await line(page).getByRole("button", { name: "Undo all" }).click();

    await expect(line(page)).toContainText("Undone");
    await expect(line(page).getByRole("button", { name: "Undo all" })).toHaveCount(0);
    await line(page).scrollIntoViewIfNeeded();
    await shot(page, "imports-done-undone");
    expect(await entryFacts(page)).toEqual([
      ["NUMBAT NOOK", "Other", false],
      ["QUOLL KIOSK", "Other", false],
      ["WOMBAT DEPOT", "Other", false]
    ]);
  });

  test("a category the person picks in review, even Other, is never filled in", async ({ page }) => {
    test.setTimeout(120_000);
    await commitFile(page, {
      // Wombat Depot's row: moved to Bills and back to Other in the review.
      beforeCommit: async () => {
        const row = page.getByRole("row", { name: /WOMBAT DEPOT/ });
        await pickCategory(page, row.getByRole("button", { name: /^By category, Other/ }), "Bills");
        await expect(categoryList(page)).toHaveCount(0);
        await pickCategory(page, row.getByRole("button", { name: /^By category, Bills/ }), "Other");
        await expect(row.getByRole("button", { name: /^By category, Other/ })).toBeVisible();
      }
    });

    await expect(line(page).locator("strong")).toHaveText("Filled in from your habits: 1 category, 1 added to Splits.", { timeout: 30_000 });
    expect(await entryFacts(page)).toEqual([
      ["NUMBAT NOOK", "Other", false],
      ["QUOLL KIOSK", "Food & Drinks", true],
      ["WOMBAT DEPOT", "Other", false]
    ]);
  });
});
