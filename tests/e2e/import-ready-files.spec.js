// Lever 3, files that look right (DOMAIN.md "Ready File"): when several
// files wait, each is checked in the background with the preview its review
// would make; the ones with nothing to look at wait under one "Save all",
// the rest below for their review one by one. Save all saves each through
// the review's own commit and fill-in requests; a failure stops it with the
// earlier files saved and the rest still waiting. Uses the sanitized OCBC
// 360 activity exports (their account remembered from an earlier save, as
// after the first import of that kind) and the sanitized two-card UOB
// statement printed to a real PDF, whose wrong-card entries need the person.
import { expect, test } from "@playwright/test";
import { copyFile, mkdir } from "node:fs/promises";

import { postJson } from "./helpers.js";
import { expectFits } from "./fit-check.js";
import { seedStressHousehold, STRESS } from "./fit-stress-fixture.js";
import { setUpWrongCardLedger, writeStatementPdf } from "./uob-wrong-card-statement.js";

const OCBC_360 = new URL("../fixtures/ocbc-activity/TransactionHistory_20260628140517-ocbc-360-sanitized.csv", import.meta.url);
const OCBC_360_PARTNER = new URL("../fixtures/ocbc-activity/TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv", import.meta.url);
const OCBC_FILES = [
  ["TransactionHistory_20260628140517-ocbc-360-sanitized.csv", OCBC_360],
  ["TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv", OCBC_360_PARTNER]
];
const PHONES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }];
// Set to a folder to also keep the screenshots for the owner's review.
const SHOT_DIR = process.env.READY_FILES_SHOT_DIR;

const ready = (page) => page.locator(".import-ready-section");
const readyRows = (page) => ready(page).locator(".import-ready-row");
const saveAll = (page) => ready(page).locator(".import-commit-button");
const queue = (page) => page.locator(".import-intake-section");

// The account the person chose for OCBC 360 exports when one was last
// saved: the next exports of that kind go there for sure.
async function rememberOcbcAccount(page, { name, ownerName }) {
  const accountId = (await postJson(page, "/api/accounts/create", {
    name,
    institution: "OCBC",
    kind: "bank",
    currency: "SGD",
    openingBalanceMinor: 0,
    ownerPersonId: "person-joyce",
    isJoint: false
  })).accountId;
  const preview = await postJson(page, "/api/imports/preview", {
    sourceLabel: "Earlier OCBC export",
    sourceType: "csv",
    csv: ["date,description,amount,account,category", `2026-01-05,EARLIER EXPORT,-1.00,${name},Other`].join("\n"),
    ownershipType: "direct",
    ownerName
  });
  await postJson(page, "/api/imports/commit", {
    sourceLabel: "Earlier OCBC export",
    sourceType: "csv",
    parserKey: "ocbc_360_activity_csv",
    rows: preview.preview.previewRows,
    accountMemory: [{ key: "ocbc_360_activity_csv|last4:0000", accountId }]
  });
  return accountId;
}

async function chooseFiles(page, testInfo, { withStatement = true } = {}) {
  const folder = testInfo.outputPath("files");
  await mkdir(folder, { recursive: true });
  const paths = [];
  for (const [fileName, source] of OCBC_FILES) {
    await copyFile(source, `${folder}/${fileName}`);
    paths.push(`${folder}/${fileName}`);
  }
  if (withStatement) {
    const pdfPath = `${folder}/eStatement_UOB_Cards_12May2026.pdf`;
    await writeStatementPdf(page, pdfPath);
    paths.push(pdfPath);
  }
  await page.locator("input[type=file]").first().setInputFiles(paths);
}

async function recentImportLabels(page) {
  const response = await page.request.get("/api/imports-page");
  return (await response.json()).importsPage.recentImports
    .filter((item) => item.status === "completed")
    .map((item) => item.sourceLabel);
}

async function shot(target, name) {
  if (SHOT_DIR) {
    await target.screenshot({ path: `${SHOT_DIR}/${name}.png` });
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
});

test("files that look right wait under one Save all, the rest stay for review, and Save all saves each like its commit", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUpWrongCardLedger(page);
  await rememberOcbcAccount(page, { name: "Joyce OCBC 360", ownerName: "Joyce" });
  const commits = [];
  const fillIns = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/imports/commit")) commits.push(request.postDataJSON());
    if (request.method() === "POST" && request.url().endsWith("/api/ask/done/fill-import")) fillIns.push(request.postDataJSON());
  });

  await page.goto("/imports");
  await chooseFiles(page, testInfo);

  // The two exports look right; the statement, whose card is off until two
  // entries move, waits for its review below.
  await expect(ready(page).locator("h3")).toHaveText("These 2 files look right", { timeout: 90_000 });
  await expect(ready(page).locator(".section-head .panel-context")).toHaveText("Each file names its account or goes where that kind of file went before, statement balances add up, and nothing in them needs your choice.");
  await expect(readyRows(page).locator("strong")).toHaveText(OCBC_FILES.map(([fileName]) => fileName));
  // Each still says where it goes, as the queue row does, with Change.
  await expect(readyRows(page).locator(".import-intake-accounts-text")).toHaveText([
    "OCBC account activity export → Joyce OCBC 360 - Joyce",
    "OCBC account activity export → Joyce OCBC 360 - Joyce"
  ]);
  await expect(readyRows(page).locator(".import-intake-remembered")).toHaveCount(2);
  await expect(ready(page).locator(".import-ready-how")).toHaveText("Each is saved just as if you'd opened it and tapped Commit. You can undo any of them in Recent imports.");
  await expect(saveAll(page)).toHaveText("Save all 2");
  await expect(queue(page).locator(".section-head h3")).toHaveText("1 file to look at one by one");
  await expect(queue(page).locator(".import-intake-row")).toHaveCount(1);
  await expect(queue(page).locator(".import-intake-row strong")).toHaveText("eStatement_UOB_Cards_12May2026.pdf");
  // Nothing is saved before the tap.
  expect(commits).toHaveLength(0);
  await shot(page.locator(".import-panel"), "after-ready-desktop");

  // The first save is held a moment: while Save all runs, its files can be
  // neither opened nor removed, and the import bar offers none of them.
  let releaseFirst;
  const firstHeld = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let held = false;
  await page.route("**/api/imports/commit", async (route) => {
    if (!held) {
      held = true;
      await firstHeld;
    }
    await route.continue();
  });
  // A double tap starts one run (each file is committed once, below).
  await saveAll(page).dblclick();
  await expect(saveAll(page)).toHaveText("Saving 1 of 2…");
  await expect(saveAll(page)).toBeDisabled();
  await expect(readyRows(page).getByRole("button", { name: "Review" })).toHaveCount(2);
  for (const button of await readyRows(page).getByRole("button", { name: "Review" }).all()) {
    await expect(button).toBeDisabled();
  }
  for (const button of await readyRows(page).getByRole("button", { name: "Remove" }).all()) {
    await expect(button).toBeDisabled();
  }
  await expect(page.getByRole("navigation", { name: "Import progress" }).locator(".import-file-chip.is-waiting")).toHaveText(["UOB cards May · waiting"]);
  releaseFirst();
  await expect(ready(page)).toHaveCount(0, { timeout: 90_000 });
  // Each file went through the review's own commit, with its waiting
  // account remembered, then its own fill-in request.
  expect(commits).toHaveLength(2);
  for (const body of commits) {
    expect(body.sourceType).toBe("csv");
    expect(body.parserKey).toBe("ocbc_360_activity_csv");
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.accountMemory).toEqual([expect.objectContaining({ key: "ocbc_360_activity_csv|last4:0000" })]);
  }
  await expect.poll(() => fillIns.length, { timeout: 30_000 }).toBe(2);
  // The last one's Done card, with its rollback; the statement still waits.
  await expect(page.locator(".import-done-card")).toContainText("TransactionHistory_20261015085450-ocbc-360-partner-sanitized saved", { timeout: 60_000 });
  await expect(page.locator(".import-done-card").getByRole("button", { name: "Roll back this import" })).toBeVisible();
  await expect(queue(page).locator(".import-intake-row")).toHaveCount(1);
  const chips = page.getByRole("navigation", { name: "Import progress" }).locator(".import-file-chip.is-done");
  await expect(chips).toHaveCount(2);
  await expect.poll(() => recentImportLabels(page), { timeout: 30_000 }).toEqual(expect.arrayContaining([
    expect.stringContaining("OCBC"),
    expect.stringContaining("OCBC")
  ]));
  await shot(page.locator(".import-panel"), "after-saved-desktop");
});

test("negative: a commit that fails mid-batch keeps the earlier file saved, says which was not, and leaves it waiting", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUpWrongCardLedger(page);
  await rememberOcbcAccount(page, { name: "Joyce OCBC 360", ownerName: "Joyce" });
  let commitCount = 0;
  await page.route("**/api/imports/commit", async (route) => {
    commitCount += 1;
    if (commitCount === 2) {
      await route.fulfill({ status: 500, json: { error: "The commit broke in this test." } });
      return;
    }
    await route.continue();
  });

  await page.goto("/imports");
  await chooseFiles(page, testInfo, { withStatement: false });
  await expect(saveAll(page)).toHaveText("Save all 2", { timeout: 90_000 });
  const before = (await recentImportLabels(page)).length;
  await saveAll(page).click();

  await expect(ready(page).locator(".import-ready-stopped")).toHaveText(
    "Saved 1 of 2. TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv was not saved: The commit broke in this test. It is still waiting.",
    { timeout: 90_000 }
  );
  await expect.poll(async () => (await recentImportLabels(page)).length, { timeout: 30_000 }).toBe(before + 1);
  // The file not saved is checked again and waits; the one saved is gone.
  await expect(readyRows(page).locator("strong")).toHaveText(["TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv"], { timeout: 60_000 });
  await shot(page.locator(".import-panel"), "after-stopped-desktop");
});

test("negative: a save with no answer says it may or may not have been saved, never that it was not", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUpWrongCardLedger(page);
  await rememberOcbcAccount(page, { name: "Joyce OCBC 360", ownerName: "Joyce" });
  let commitCount = 0;
  await page.route("**/api/imports/commit", async (route) => {
    commitCount += 1;
    if (commitCount === 1) {
      await route.abort("failed");
      return;
    }
    await route.continue();
  });
  await page.goto("/imports");
  await chooseFiles(page, testInfo, { withStatement: false });
  await expect(saveAll(page)).toHaveText("Save all 2", { timeout: 90_000 });
  await saveAll(page).click();
  await expect(ready(page).locator(".import-ready-stopped")).toHaveText(
    "Saved 0 of 2. No answer came back for TransactionHistory_20260628140517-ocbc-360-sanitized.csv, so it may or may not have been saved. Check Recent imports before you save it again. 1 other file still waiting.",
    { timeout: 90_000 }
  );
  expect(commitCount).toBe(1);
});

test("Save all sends exactly the commit the Commit button sends for the same file", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUpWrongCardLedger(page);
  await rememberOcbcAccount(page, { name: "Joyce OCBC 360", ownerName: "Joyce" });
  const bodies = [];
  await page.route("**/api/imports/commit", async (route) => {
    bodies.push(route.request().postDataJSON());
    // The Commit button's request is held back, so nothing is saved by it.
    if (bodies.length === 1) {
      await route.fulfill({ status: 500, json: { error: "Held back in this test." } });
      return;
    }
    await route.continue();
  });
  await page.goto("/imports");
  await chooseFiles(page, testInfo, { withStatement: false });
  await expect(saveAll(page)).toHaveText("Save all 2", { timeout: 90_000 });

  // The first file through its review and the Commit button.
  await readyRows(page).first().getByRole("button", { name: "Review" }).click();
  const commitButton = page.locator(".import-commit-bar .import-commit-button");
  await expect(commitButton).toBeEnabled({ timeout: 60_000 });
  await commitButton.click();
  await expect(page.getByText("Held back in this test.").first()).toBeVisible({ timeout: 30_000 });
  await page.locator(".import-commit-bar").getByRole("button", { name: "Start over" }).click();

  // The same file through Save all.
  await expect(saveAll(page)).toHaveText("Save all 2", { timeout: 90_000 });
  await saveAll(page).click();
  await expect(ready(page)).toHaveCount(0, { timeout: 90_000 });
  expect(bodies).toHaveLength(3);
  expect(bodies[1]).toEqual(bodies[0]);
});

test("on a phone the files that look right fit the screen with the heavy household", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  await page.setViewportSize(PHONES[0]);
  await seedStressHousehold(page);
  await rememberOcbcAccount(page, { name: "Joyce's OCBC 360 Everyday Account With Bonus Interest", ownerName: STRESS.joyce });
  await page.goto("/imports");
  await chooseFiles(page, testInfo, { withStatement: false });
  await expect(saveAll(page)).toHaveText("Save all 2", { timeout: 90_000 });
  for (const size of PHONES) {
    await page.setViewportSize(size);
    await ready(page).scrollIntoViewIfNeeded();
    await expectFits(page, { root: ".import-ready-section" });
  }
  await page.setViewportSize(PHONES[1]);
  await shot(ready(page), "after-ready-phone");

  // Remove works on a file that looks right, as on any queued file.
  await readyRows(page).first().getByRole("button", { name: "Remove" }).click();
  await expect(readyRows(page)).toHaveCount(1);
  await expect(ready(page).locator("h3")).toHaveText("This file looks right");
});
