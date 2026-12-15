// Check my books, "Not in any bank file" (friction fix 3, DOMAIN.md "Not In
// Any Bank File"): two entries added by hand on a card whose statement came in
// without them. One has the bank's row of the same purchase on another card
// ("Move to {card}", then Undo); the other has none ("Remove", the Entries
// delete question). Heavy household, phone sizes. Statements go through the
// real import, dated relative to today (the Worker's today is the real one).
// CHECK_UNLISTED_SHOT_DIR saves the owner's screenshots.
import { expect, test } from "@playwright/test";
import path from "node:path";

import { expectFits } from "./fit-check.js";
import { seedStressHousehold } from "./fit-stress-fixture.js";
import { postJson } from "./helpers.js";

const SHOT_DIR = process.env.CHECK_UNLISTED_SHOT_DIR ?? "";
const SIZES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }, { width: 1440, height: 900 }];

function isoDay(offsetDays) {
  const date = new Date(Date.now() + 8 * 3_600_000);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

async function importStatement(page, { accountId, accountName, rows }) {
  const end = isoDay(-10);
  const checkpoint = {
    accountId,
    accountName,
    checkpointMonth: end.slice(0, 7),
    statementStartDate: isoDay(-40),
    statementEndDate: end,
    statementBalanceMinor: rows.reduce((sum, row) => sum + Math.round(Number(row.expense) * 100), 0),
    note: `Imported from ${accountName} statement`
  };
  const fileRows = rows.map((row) => ({ income: "", account: accountName, category: "Food & Drinks", type: "expense", note: "", ...row }));
  const preview = await postJson(page, "/api/imports/preview", {
    sourceLabel: `${accountName} statement`, sourceType: "pdf", rows: fileRows, ownershipType: "direct", ownerName: "Tim", statementCheckpoints: [checkpoint]
  });
  await postJson(page, "/api/imports/commit", {
    sourceLabel: `${accountName} statement`,
    sourceType: "pdf",
    parserKey: "ocbc_365_credit_card_pdf",
    statementCheckpoints: [checkpoint],
    statementControlRows: preview.preview.previewRows,
    statementReconciliations: preview.preview.statementReconciliations,
    rows: preview.preview.previewRows.filter((row) => row.commitStatus === "included")
  });
}

async function makeCard(page, name) {
  const { accountId } = await postJson(page, "/api/accounts/create", {
    name, institution: "Synthetic Test Bank", kind: "credit_card", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false
  });
  return accountId;
}

async function openCheck(page) {
  const answered = page.waitForResponse((response) => response.url().includes("/api/ledger-checkup") && response.request().method() === "GET");
  await page.goto("/check?view=household");
  await answered;
  const group = page.locator('[data-group="note:unlisted"]');
  await expect(group).toBeVisible({ timeout: 60_000 });
  const toggle = group.locator(".check-group-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return group;
}

test("an entry no statement lists is a heads-up in Check my books: Move to the card whose statement has it (with Undo), or Remove; it fits a phone", async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  await seedStressHousehold(page);
  const lady = await makeCard(page, "Test Lady's Card");
  const one = await makeCard(page, "Test One Card");
  await importStatement(page, { accountId: lady, accountName: "Test Lady's Card", rows: [{ date: isoDay(-30), description: "GRAB RIDES", expense: "10.00" }] });
  await importStatement(page, { accountId: one, accountName: "Test One Card", rows: [{ date: isoDay(-24), description: "SABAI SABAI", expense: "6.05" }] });
  // Added by hand afterwards, on the card whose statement is already in.
  const added = (fields) => postJson(page, "/api/entries/create", {
    accountName: "Test Lady's Card", categoryName: "Food & Drinks", entryType: "expense", ownershipType: "direct", ownerName: "Timothy Bartholomew Lim", ...fields
  });
  await added({ date: isoDay(-25), description: "Sabai Sabai", amountMinor: 605, note: "Pad thai" });
  await added({ date: isoDay(-20), description: "Kopi Tiam", amountMinor: 420 });

  const group = await openCheck(page);
  await expect(group.getByRole("heading", { name: /Not in any bank file/ })).toBeVisible();
  await expect(group.locator(".check-group-intro")).toHaveText("These came from Apple Pay or were added by hand. The statement for that card and date is in, and it doesn't list them. Usually the tap was on another card, or the shop cancelled it.");
  const sabai = group.locator(".check-unlisted").filter({ hasText: "Sabai Sabai" });
  await expect(sabai.locator(".check-item-title")).toHaveText(/^Sabai Sabai · \$6\.05 · \d+ \w{3}( \d{4})?$/);
  await expect(sabai.locator(".check-unlisted-source")).toHaveText("Added by hand, on Test Lady's Card · Food & Drinks");
  await expect(sabai.locator(".check-unlisted-match")).toHaveText(/^Test One Card's statement has \$6\.05 at SABAI SABAI on \d+ \w{3}( \d{4})?\.$/);
  await expect(sabai.getByRole("button")).toHaveText(["Move to Test One Card", "Move to another card", "This is fine"]);
  await expect(sabai.locator(".check-unlisted-note")).toHaveText("Moving keeps its category, note and split, and confirms it against Test One Card's row.");
  const kopi = group.locator(".check-unlisted").filter({ hasText: "Kopi Tiam" });
  await expect(kopi.locator(".check-item-summary")).toHaveText("No other file lists $4.20 near that day.");
  await expect(kopi.getByRole("button")).toHaveText(["Move to another card", "Remove", "This is fine"]);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await group.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (size.width < 760) await expectFits(page);
    if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, `check-unlisted-${size.width}x${size.height}.png`), fullPage: false });
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // Move: the row leaves, the bank row takes the note, and Undo brings it back.
  await sabai.getByRole("button", { name: /^Move to Test One Card/ }).click();
  await expect(page.locator(".check-moved")).toContainText("Moved to Test One Card.");
  await expect(sabai).toHaveCount(0);
  const month = isoDay(-24).slice(0, 7);
  const afterMove = (await (await page.request.get(`/api/entries-page?view=household&month=${month}`)).json()).monthPage.entries;
  expect(afterMove.filter((entry) => /sabai/i.test(entry.description)).map((entry) => [entry.description, entry.note ?? ""])).toEqual([["SABAI SABAI", "Pad thai"]]);
  if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, "check-unlisted-moved-390x844.png") });
  await page.locator(".check-moved").getByRole("button", { name: "Undo moving to Test One Card" }).click();
  await expect(page.locator(".check-moved")).toHaveCount(0);
  await expect(group.locator(".check-unlisted").filter({ hasText: "Sabai Sabai" })).toBeVisible({ timeout: 30_000 });
  const afterUndo = (await (await page.request.get(`/api/entries-page?view=household&month=${month}`)).json()).monthPage.entries;
  expect(afterUndo.filter((entry) => /sabai/i.test(entry.description)).map((entry) => entry.description).sort()).toEqual(["SABAI SABAI", "Sabai Sabai"]);

  // Remove: the Entries delete question, then the row leaves.
  await kopi.getByRole("button", { name: /^Remove/ }).click();
  const dialog = page.getByRole("dialog", { name: "Delete entry?" });
  await expect(dialog).toBeVisible();
  await expectFits(page);
  await dialog.getByRole("button", { name: "Delete entry" }).click();
  await expect(kopi).toHaveCount(0);

  // Move to another card opens the entry, where its Wallet is chosen.
  await group.locator(".check-unlisted").filter({ hasText: "Sabai Sabai" }).getByRole("button", { name: /^Move to another card/ }).click();
  await expect(page).toHaveURL(/\/entries\?.*editing_entry=/);
});
