// Friction fixes 1 and 2: a whole folder of bank files is chosen at once
// (its other files left out and named), a file of a new kind asks for its
// account once and the next one of that kind goes there by itself ("✓
// remembered", with Change), and a visit that saved two or more files ends
// on one card for the whole visit. Uses the sanitized two-card UOB statement
// printed to a real PDF and the sanitized OCBC 360 activity export.
import { expect, test } from "@playwright/test";
import { copyFile, mkdir, writeFile } from "node:fs/promises";

import { postJson } from "./helpers.js";
import { expectFits } from "./fit-check.js";
import { seedStressHousehold, STRESS } from "./fit-stress-fixture.js";
import { LADYS_CARD, ONE_CARD, moveEntriesAndConfirm, setUpWrongCardLedger, writeStatementPdf } from "./uob-wrong-card-statement.js";

const OCBC_360 = new URL("../fixtures/ocbc-activity/TransactionHistory_20260628140517-ocbc-360-sanitized.csv", import.meta.url);
const OCBC_360_PARTNER = new URL("../fixtures/ocbc-activity/TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv", import.meta.url);
const JOYCE_OCBC = "Joyce OCBC 360";
const PHONES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }];

const queue = (page) => page.locator(".import-intake-section");
const queueRow = (page, text) => page.locator(".import-intake-row").filter({ hasText: text });
const commitButton = (page) => page.locator(".import-commit-bar .import-commit-button");
const visitCard = (page) => page.locator(".import-visit");

async function createOcbcAccount(page, name, ownerPersonId = "person-joyce") {
  return (await postJson(page, "/api/accounts/create", {
    name,
    institution: "OCBC",
    kind: "bank",
    currency: "SGD",
    openingBalanceMinor: 0,
    ownerPersonId,
    isJoint: false
  })).accountId;
}

async function writeFolder(testInfo, name, files) {
  const folder = testInfo.outputPath(name);
  await mkdir(folder, { recursive: true });
  for (const [fileName, source] of files) {
    const target = `${folder}/${fileName}`;
    if (source instanceof URL) {
      await copyFile(source, target);
    } else {
      await writeFile(target, source);
    }
  }
  return folder;
}

// "Choose a folder" opens the system's folder chooser.
async function chooseFolder(page, folder) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose a folder" }).click();
  await (await chooser).setFiles(folder);
}

async function rememberedAccounts(page) {
  const response = await page.request.get("/api/imports/account-memory");
  expect(response.ok()).toBeTruthy();
  return (await response.json()).remembered;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
});

test("a folder's bank files queue under its name, a new kind asks once, the visit ends on one card and the next file is remembered", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUpWrongCardLedger(page);
  const joyceOcbcId = await createOcbcAccount(page, JOYCE_OCBC);
  const folder = await writeFolder(testInfo, "December statements", [
    ["TransactionHistory_20260628140517-ocbc-360-sanitized.csv", OCBC_360],
    ["notes.txt", "remember to pay the card"],
    ["IMG_2041.HEIC", "not a photo"]
  ]);
  await writeStatementPdf(page, `${folder}/eStatement_UOB_Cards_12May2026.pdf`);
  expect(await rememberedAccounts(page)).toEqual([]);

  await page.goto("/imports");
  const dropzone = page.locator(".import-dropzone");
  await expect(dropzone).toContainText("Drop your bank files, or the whole folder");
  await expect(dropzone).toContainText("Files stay in this browser. Anything that isn't a bank file is left out.");
  await expect(dropzone.getByRole("button", { name: "Choose files" })).toBeVisible();
  await expect(dropzone.getByRole("button", { name: "Choose a folder" })).toBeVisible();
  await chooseFolder(page, folder);

  // The folder's two bank files, under its name; the others named once.
  await expect(page.locator(".import-intake-row")).toHaveCount(2, { timeout: 60_000 });
  await expect(queue(page).locator(".section-head h3")).toHaveText("2 files from “December statements”");
  await expect(queue(page).locator(".section-head .panel-context")).toHaveText("1 needs an account once.");
  await expect(queue(page).locator(".import-intake-left-out")).toHaveText("Left out, not bank files: IMG_2041.HEIC, notes.txt");
  // The statement names its cards; the OCBC export asks for its account once.
  await expect(queueRow(page, "eStatement_UOB_Cards").locator(".import-intake-accounts")).toHaveText(`UOB card statement → ${ONE_CARD} - Tim and ${LADYS_CARD} - Tim`);
  const ocbcRow = queueRow(page, "TransactionHistory");
  await expect(ocbcRow).toHaveClass(/needs-account/);
  await expect(ocbcRow.locator(".import-intake-ask-account")).toHaveText("OCBC account activity export, account ending 0000. Which account is this? We'll remember.");
  await expect(ocbcRow.getByRole("button", { name: "Choose account" })).toBeVisible();
  await expect(ocbcRow.locator(".import-intake-remembered")).toHaveCount(0);
  await queue(page).screenshot({ path: testInfo.outputPath("queue-folder.png") });

  // The statement first; balanced, it opens the OCBC export next.
  await queue(page).getByRole("button", { name: "Review the first file" }).click();
  const ladysCard = page.locator(".statement-reconciliation-row").filter({ hasText: `${LADYS_CARD} • May 2026` });
  await moveEntriesAndConfirm(page, ladysCard, "Move 2 entries to UOB One Card", { timeout: 60_000 });
  await expect(page.locator(".statement-review-actions .pill")).toHaveText("Both cards balance");
  await expect(commitButton(page)).toHaveText("Commit and open next");
  await commitButton(page).click();

  // The export: its account is chosen once.
  const mapping = page.locator("[data-import-target='account-mapping'] select").first();
  await expect(mapping).toBeVisible({ timeout: 60_000 });
  await mapping.selectOption(joyceOcbcId);
  await expect(page.locator(".import-preview-status-row")).toContainText("will import", { timeout: 60_000 });
  await expect(commitButton(page)).toBeEnabled();
  await commitButton(page).click();

  // One card for the visit, not the last file's Done card.
  const card = visitCard(page);
  await expect(card.locator("h3")).toHaveText("This visit: 2 files saved", { timeout: 60_000 });
  await expect(page.locator(".import-done-card")).toHaveCount(0);
  await expect(card.locator(".import-visit-time")).toHaveText(/^\d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} (am|pm)$/);
  await expect(card.locator(".import-visit-head p")).toHaveText(/^\d+ entr(y|ies) added, \d+ of your own entr(y|ies) confirmed by the bank\. (\d+ things? left, listed below\.|Nothing left to look at\.)$/);
  const rows = card.locator(".import-visit-row:not(.is-head)");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: `${ONE_CARD} - Tim` }).locator(".import-visit-statement")).toHaveText(/^✓ Adds up to \d{1,2} [A-Z][a-z]{2} 2026$/);
  await expect(rows.filter({ hasText: `${LADYS_CARD} - Tim` }).locator(".import-visit-statement")).toHaveText(/^✓ Adds up to /);
  await expect(rows.filter({ hasText: `${JOYCE_OCBC} - Joyce` }).locator(".import-visit-statement")).toHaveText("Activity only, no statement");
  // Whatever the check finds is listed with the file it came from.
  const items = card.locator(".import-visit-item");
  for (const chip of await items.locator(".import-visit-file-chip").allTextContents()) {
    expect(["UOB cards May", "OCBC activity"]).toContain(chip);
  }
  await expect(card.getByRole("button", { name: "Recent imports" })).toBeVisible();
  await expect(card.locator(".import-visit-skipped")).toHaveCount(0);
  await card.screenshot({ path: testInfo.outputPath("visit-card.png") });

  // The household remembers where the export went, never its file name.
  await expect.poll(() => rememberedAccounts(page)).toContainEqual({ key: "ocbc_360_activity_csv|last4:0000", accountId: joyceOcbcId });
  expect(JSON.stringify(await rememberedAccounts(page))).not.toContain("TransactionHistory");

  await card.getByRole("button", { name: "Done" }).click();
  await expect(visitCard(page)).toHaveCount(0);

  // Next time: the same kind of file goes there by itself, and Change opens
  // its account choice.
  const nextFolder = await writeFolder(testInfo, "January statements", [
    ["TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv", OCBC_360_PARTNER]
  ]);
  await chooseFolder(page, nextFolder);
  // With nothing else to look at it waits under Save all (lever 3), still
  // saying where it goes, with Change; the queue has nothing left to list.
  const readyCard = page.locator(".import-ready-section");
  await expect(readyCard.locator("h3")).toHaveText("This file looks right", { timeout: 60_000 });
  const remembered = readyCard.locator(".import-ready-row").filter({ hasText: "TransactionHistory_20261015085450" });
  await expect(remembered.locator(".import-intake-accounts-text")).toHaveText(`OCBC account activity export → ${JOYCE_OCBC} - Joyce`, { timeout: 60_000 });
  await expect(remembered.locator(".import-intake-remembered")).toHaveText("✓ remembered");
  await expect(queue(page)).toHaveCount(0);
  await readyCard.screenshot({ path: testInfo.outputPath("ready-remembered.png") });
  await remembered.getByRole("button", { name: "Change" }).click();
  await expect(mapping).toBeVisible({ timeout: 60_000 });
  await expect(mapping).toHaveValue(joyceOcbcId);
  await expect(mapping).toBeFocused();
});

test("one file saved keeps today's Done card", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUpWrongCardLedger(page);
  const csvPath = testInfo.outputPath("one-card-activity.csv");
  await writeFile(csvPath, ["date,description,amount,account,category", `2026-05-15,GRAB RIDES SINGAPORE,-12.30,${ONE_CARD},Other`].join("\n"));
  await page.goto("/imports");
  await page.locator("input[type=file]").setInputFiles(csvPath);
  await page.getByRole("button", { name: "Preview import" }).click();
  await expect(commitButton(page)).toHaveText("Commit import to ledger", { timeout: 60_000 });
  await commitButton(page).click();
  await expect(page.locator(".import-done-card:not(.is-compact)")).toContainText("one-card-activity.csv saved", { timeout: 60_000 });
  await expect(visitCard(page)).toHaveCount(0);
});

test("on a phone the queue rows and the visit card fit the screen with the heavy household", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  await page.setViewportSize(PHONES[0]);
  await seedStressHousehold(page);
  const longName = "Joyce's OCBC 360 Everyday Account With Bonus Interest";
  const accountId = await createOcbcAccount(page, longName);
  // An earlier save remembered where OCBC 360 exports go.
  const preview = await postJson(page, "/api/imports/preview", {
    sourceLabel: "Earlier OCBC export",
    sourceType: "csv",
    csv: ["date,description,amount,account,category", `2026-01-05,EARLIER EXPORT,-1.00,${longName},Other`].join("\n"),
    ownershipType: "direct",
    ownerName: STRESS.joyce
  });
  await postJson(page, "/api/imports/commit", {
    sourceLabel: "Earlier OCBC export",
    sourceType: "csv",
    parserKey: "ocbc_360_activity_csv",
    rows: preview.preview.previewRows,
    accountMemory: [{ key: "ocbc_360_activity_csv|last4:0000", accountId }]
  });
  const folder = await writeFolder(testInfo, "Statements from the bank for the whole household", [
    ["TransactionHistory_20260628140517-ocbc-360-sanitized.csv", OCBC_360],
    ["TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv", OCBC_360_PARTNER],
    ["a-very-long-note-file-name-that-is-not-a-bank-file.txt", "notes"]
  ]);

  await page.goto("/imports");
  await chooseFolder(page, folder);
  // Both exports look right (lever 3): they wait under Save all, with the
  // file left out of the folder named there.
  const readyCard = page.locator(".import-ready-section");
  await expect(readyCard.locator(".import-ready-row")).toHaveCount(2, { timeout: 60_000 });
  await expect(readyCard.locator(".import-intake-remembered")).toHaveCount(2);
  await expect(readyCard.locator(".import-intake-left-out")).toHaveText("Left out, not bank files: a-very-long-note-file-name-that-is-not-a-bank-file.txt");
  for (const size of PHONES) {
    await page.setViewportSize(size);
    await expectFits(page, { root: ".import-ready-section" });
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await readyCard.getByRole("button", { name: "Save all 2" }).click();
  await expect(visitCard(page).locator("h3")).toHaveText("This visit: 2 files saved", { timeout: 60_000 });
  for (const size of PHONES) {
    await page.setViewportSize(size);
    await visitCard(page).scrollIntoViewIfNeeded();
    await expectFits(page, { root: ".import-visit" });
  }
  await page.screenshot({ path: testInfo.outputPath("visit-card-phone.png"), fullPage: false });
});
