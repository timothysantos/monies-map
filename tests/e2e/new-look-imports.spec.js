// The new look for Imports and the checks (design.md "New look", "Imports
// and checks"), with Settings' "Try the new look" on: Imports (bring files,
// the files that look right, a review with its sticky bars and blockers,
// commit and next, the locked statement), Check my books and its link-pairs
// dialog, the statement check in Settings, a repeating charge's sheet and
// the month wrap-up. Only the look changes: each page's main actions still
// work, money hidden shows no tone, every sheet fits a phone, and with the
// switch off the pages draw as before (their own specs prove the rest).
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { expectFits, expectShortcutClear, fakeKeyboard, setKeyboard } from "./fit-check.js";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture.js";
import { postJson, reseedDemo } from "./helpers.js";
import { setUpWrongCardLedger, writeStatementPdf } from "./uob-wrong-card-statement.js";

const NEW_LOOK_KEY = "monies.newLook.v1";
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const PHONES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }];
// Set to a folder to keep the screenshots for the owner's review; set
// NL_SHOT_SCHEME=dark to take them in the dark colours.
const SHOT_DIR = process.env.NL_SHOT_DIR;
const SHOT_SCHEME = process.env.NL_SHOT_SCHEME;

const OCBC_360 = new URL("../fixtures/ocbc-activity/TransactionHistory_20260628140517-ocbc-360-sanitized.csv", import.meta.url);
const OCBC_360_PARTNER = new URL("../fixtures/ocbc-activity/TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv", import.meta.url);
const OCBC_FILES = [
  ["TransactionHistory_20260628140517-ocbc-360-sanitized.csv", OCBC_360],
  ["TransactionHistory_20261015085450-ocbc-360-partner-sanitized.csv", OCBC_360_PARTNER]
];
const LOCKED_PASSWORD = "TESTCARD12345678";
const LOCKED_PDF = "tests/fixtures/locked-pdf/uob-one-savings-apr-2026.locked-aes-128.pdf";

test.use({ hasTouch: true });

async function start(page, { size = PHONE, moneyShown = true, newLook = true } = {}) {
  await page.addInitScript(({ key, shown, on }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    if (on) window.localStorage.setItem(key, "on");
    else window.localStorage.removeItem(key);
  }, { key: NEW_LOOK_KEY, shown: moneyShown, on: newLook });
  if (SHOT_SCHEME) await page.emulateMedia({ colorScheme: SHOT_SCHEME });
  await page.setViewportSize(size);
}

async function shot(page, name) {
  if (!SHOT_DIR) return;
  await mkdir(SHOT_DIR, { recursive: true });
  const scheme = SHOT_SCHEME ?? "light";
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}-${width < 761 ? "phone" : "desktop"}-${scheme}.png`), fullPage: false });
}

// The new look's look is on the page: its font, no card behind the page.
async function expectNewLook(page, selector) {
  const look = await page.locator(selector).first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { font: style.fontFamily, background: style.backgroundColor, shadow: style.boxShadow, newLook: document.documentElement.hasAttribute("data-new-look") };
  });
  expect(look.newLook).toBe(true);
  expect(look.font).toContain("Inter Tight");
  expect(look.background).toBe("rgba(0, 0, 0, 0)");
  expect(look.shadow).toBe("none");
}

// Money tones as text only and, with money hidden, none at all.
async function toneClassesIn(page, selector) {
  return page.locator(selector).first().evaluate((root) => [...root.querySelectorAll("[class*='money-tone'], [class*='tone-']")]
    .filter((element) => element.checkVisibility?.() ?? true)
    .map((element) => element.className));
}

// The account the person chose for OCBC 360 exports when one was last
// saved, so the next exports of that kind look right.
async function rememberOcbcAccount(page, { name, ownerName }) {
  const accountId = (await postJson(page, "/api/accounts/create", {
    name, institution: "OCBC", kind: "bank", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-joyce", isJoint: false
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

async function openImports(page, query = "") {
  await page.goto(`/imports${query}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".import-panel")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".nl-words")).toBeVisible();
}

const ready = (page) => page.locator(".import-ready-section");
const saveAll = (page) => ready(page).locator(".import-commit-button");
const commitButton = (page) => page.locator(".import-commit-bar .import-commit-button");
const footTop = (page) => page.locator(".nl-foot").evaluate((element) => element.getBoundingClientRect().top);

test.describe("Imports in the new look", () => {
  test("bring files: the page is the calm page, its heading stays for screen readers, and it fits a phone and a desk", async ({ page }) => {
    await start(page);
    await reseedDemo(page);
    await openImports(page);
    await expectNewLook(page, ".import-panel");
    // The shell names the page; the panel's own heading is still there.
    await expect(page.getByRole("heading", { name: "Imports", level: 2 })).toBeAttached();
    await expect(page.locator(".import-dropzone").first()).toBeVisible();
    await shot(page, "imports-bring");
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await expectFits(page, { root: ".import-panel" });
    }
    await page.setViewportSize(DESKTOP);
    await expectNewLook(page, ".import-panel");
    await expectFits(page, { root: ".import-panel" });
    await shot(page, "imports-bring");
  });

  test("files that look right save under one Save all; the file to review has its bars, its blockers and a commit above the ask field", async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await start(page, { size: DESKTOP });
    await setUpWrongCardLedger(page);
    await rememberOcbcAccount(page, { name: "Joyce OCBC 360", ownerName: "Joyce" });
    await openImports(page);
    await chooseFiles(page, testInfo);

    await expect(ready(page).locator("h3")).toHaveText("These 2 files look right", { timeout: 90_000 });
    await expect(saveAll(page)).toHaveText("Save all 2");
    // The one thing to do carries the accent; the rest are words.
    const fill = await saveAll(page).evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(fill).not.toBe("rgba(0, 0, 0, 0)");
    await shot(page, "imports-ready");
    await page.setViewportSize(PHONE);
    await ready(page).scrollIntoViewIfNeeded();
    await shot(page, "imports-ready");
    await page.setViewportSize(DESKTOP);

    await saveAll(page).click();
    await expect(ready(page)).toHaveCount(0, { timeout: 90_000 });

    // The statement left: its review, with the batch bar's blockers.
    await page.locator(".import-intake-row").filter({ hasText: "eStatement_UOB_Cards_12May2026.pdf" }).getByRole("button").first().click();
    const bar = page.getByRole("navigation", { name: "Import progress" });
    await expect(bar).toBeVisible({ timeout: 60_000 });
    await expect(bar.locator(".import-blocker-chip").first()).toBeVisible({ timeout: 60_000 });
    await expect(commitButton(page)).toBeVisible();
    await shot(page, "imports-review");

    for (const size of PHONES) {
      await page.setViewportSize(size);
      // Mid-review the sticky commit bar stays clear of the shell's ask
      // field and words.
      await page.locator(".statement-card").first().evaluate((element) => element.scrollIntoView({ block: "start" }));
      const clear = async () => {
        const bar = await page.locator(".import-commit-bar").evaluate((element) => element.getBoundingClientRect().toJSON());
        return bar.top > 0 && bar.bottom <= await footTop(page) + 1;
      };
      await expect.poll(clear, { timeout: 5_000 }).toBe(true);
      await expectFits(page, { root: ".import-batch-bar" });
      // The up and down shortcut never sits on the commit bar: with the
      // batch open the page flag puts it at the top.
      await expect(page.locator("body")).toHaveAttribute("data-page-action-bar", "");
      await expectShortcutClear(page);
      expect(await page.locator(".scroll-direction-fab").evaluate((element) => element.getBoundingClientRect().top < window.innerHeight / 2), "the shortcut sits at the top").toBe(true);
    }
    await page.setViewportSize(PHONE);
    await shot(page, "imports-review");
  });

  test("a locked statement asks in the calm sheet, keeps the password in the field only, and opens with it", async ({ page }) => {
    test.setTimeout(180_000);
    await start(page);
    await fakeKeyboard(page);
    await reseedDemo(page);
    const sent = [];
    page.on("request", (request) => sent.push(`${request.url()}\n${request.postData() ?? ""}`));
    await openImports(page, "?view=person-tim&month=2026-04");
    await page.locator("input[type=file]").first().setInputFiles(LOCKED_PDF);
    const dialog = page.getByRole("dialog", { name: "This statement is locked" });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toHaveClass(/nl-imports-sheet/);
    const field = dialog.getByLabel("Password", { exact: true });
    await field.focus();
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await setKeyboard(page, Math.round(size.height * 0.4));
      await expectFits(page, { root: '[role="dialog"]' });
    }
    await setKeyboard(page, 0);
    await page.setViewportSize(PHONE);
    await shot(page, "imports-locked");

    // A desk opens it in the right-hand column, the password field in focus.
    await page.setViewportSize(DESKTOP);
    const desk = page.getByRole("dialog", { name: "This statement is locked" });
    await expect(desk.getByLabel("Password", { exact: true })).toBeVisible();
    const box = await desk.boundingBox();
    expect(box && box.x + box.width).toBeGreaterThanOrEqual(DESKTOP.width - 2);
    await desk.getByLabel("Password", { exact: true }).fill(LOCKED_PASSWORD);
    await shot(page, "imports-locked");
    await desk.getByRole("button", { name: "Open statement" }).click();
    await expect(desk).toHaveCount(0, { timeout: 30_000 });
    await expect(commitButton(page)).toBeVisible({ timeout: 60_000 });
    expect(sent.filter((entry) => entry.includes(LOCKED_PASSWORD))).toEqual([]);
  });
});

// Seven unlinked transfer pairs make "Link these 7 clear pairs".
function isoDay(offsetDays) {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

async function seedPairs(page) {
  await postJson(page, "/api/accounts/create", { name: "Joyce Bank", institution: "DBS", kind: "bank", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-joyce" });
  const entry = (body) => postJson(page, "/api/entries/create", { ownershipType: "direct", ownerName: "Tim", categoryName: "Transfer", entryType: "transfer", ...body });
  for (let index = 1; index <= 7; index += 1) {
    const amountMinor = 70_000 + index * 1_111;
    const date = isoDay(-(20 + index * 3));
    await entry({ date, description: `FAST to Joyce ${index}`, accountName: "UOB Savings", transferDirection: "out", amountMinor });
    await entry({ date, description: `FAST from Tim ${index}`, accountName: "Joyce Bank", transferDirection: "in", amountMinor, ownerName: "Joyce" });
  }
}

async function openCheck(page) {
  const answered = page.waitForResponse((response) => response.url().includes("/api/ledger-checkup") && response.request().method() === "GET");
  await page.goto("/check?view=household");
  await answered;
  await expect(page.getByRole("heading", { name: "Check my books", level: 2 })).toBeAttached();
  await expect(page.locator(".check-summary")).toBeVisible({ timeout: 30_000 });
}

test.describe("Check my books in the new look", () => {
  test("the page and its link-pairs sheet: linking still works, and it fits a phone and a desk", async ({ page }) => {
    await start(page);
    await reseedDemo(page);
    await seedPairs(page);
    await openCheck(page);
    await expectNewLook(page, ".check-panel");
    await shot(page, "check");
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await expectFits(page, { root: ".check-panel" });
    }
    await page.setViewportSize(PHONE);
    const group = page.locator('[data-group="high:transfers"]');
    await group.getByRole("button", { name: /Link these 7/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveClass(/nl-imports-sheet/);
    const link = dialog.getByRole("button", { name: /^Link 7/ });
    await expect(link).toBeVisible({ timeout: 30_000 });
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await expectFits(page, { root: '[role="dialog"]' });
    }
    await page.setViewportSize(PHONE);
    await shot(page, "check-link-pairs");
    await link.click();
    await expect(dialog).toContainText(/Linked 7/, { timeout: 30_000 });

    await page.setViewportSize(DESKTOP);
    await openCheck(page);
    await expectFits(page, { root: ".check-panel" });
    await shot(page, "check");
  });

  test("with money hidden the check page and its sheet show no amount and no tone", async ({ page }) => {
    await start(page, { moneyShown: false });
    await reseedDemo(page);
    await seedPairs(page);
    await openCheck(page);
    expect(await toneClassesIn(page, ".check-panel")).toEqual([]);
    await page.locator('[data-group="high:transfers"]').getByRole("button", { name: /Link these 7/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: /^Link 7/ })).toBeVisible({ timeout: 30_000 });
    await expect(dialog).not.toContainText("$");
    await shot(page, "check-link-pairs-hidden");
  });
});

test.describe("The checks elsewhere in the new look", () => {
  test("a statement's check in Settings opens as the calm sheet and saves as before", async ({ page }) => {
    test.setTimeout(180_000);
    await start(page);
    await reseedDemo(page);
    await page.goto("/settings?view=household");
    await page.getByRole("button", { name: /Accounts/ }).first().click({ timeout: 60_000 });
    await page.locator(".settings-account-row").filter({ hasText: "Citi Rewards" }).first().getByRole("button", { name: "Reconcile" }).click();
    const dialog = page.getByRole("dialog", { name: "Statement checkpoint" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveClass(/nl-imports-sheet/);
    const font = await dialog.evaluate((element) => getComputedStyle(element).fontFamily);
    expect(font).toContain("Inter Tight");
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await expectFits(page, { root: '[role="dialog"]' });
    }
    await page.setViewportSize(PHONE);
    await shot(page, "reconcile");
    await page.setViewportSize(DESKTOP);
    await shot(page, "reconcile");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  });
});

// October 2025 in Tim's view: an expense left in Other and Food over its
// plan, so the wrap-up has checks to do (as month-wrap-up.spec.js seeds it).
async function seedOctober(page) {
  await postJson(page, "/api/entries/create", {
    date: "2025-10-12", description: "Wrap-up mystery shop", accountName: "UOB One", categoryName: "Other",
    entryType: "expense", ownershipType: "direct", ownerName: "Tim", amountMinor: 4_500
  });
  await postJson(page, "/api/month-plan/save", {
    rowId: "wrap-up-food", month: "2025-10", sectionKey: "budget_buckets", categoryName: "Food & Drinks", label: "Food",
    plannedMinor: 30_000, planDate: null, accountName: "", note: "", ownershipType: "direct", ownerName: "Tim"
  });
}

// The new look's Month opens "the full plan" (the Month panel as it was),
// where the wrap-up sits for a month that has ended.
async function openWrapUp(page) {
  await page.goto("/month?view=person-tim&month=2025-10&summary_start=2025-06&summary_end=2025-10");
  await page.locator('[data-month-action="full-plan"]').click({ timeout: 60_000 });
  const card = page.locator('[data-month-card="wrapUp"] #month-wrap-up');
  await expect(card).toBeVisible({ timeout: 30_000 });
  return card;
}

function monthsAgo(count) {
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Singapore" }));
  const at = new Date(now.getFullYear(), now.getMonth() - count, 1);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
}

test.describe("The wrap-up and a repeating charge in the new look", () => {
  test("the month wrap-up is calm rows with one action each, and an action still opens its place", async ({ page }) => {
    test.setTimeout(180_000);
    await start(page);
    await reseedDemo(page);
    await seedOctober(page);
    const card = await openWrapUp(page);
    await expectNewLook(page, '[data-month-card="wrapUp"] #month-wrap-up');
    await expect(card.locator("[data-wrapup-check]").first()).toBeVisible();
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await expectFits(page, { root: '[data-month-card="wrapUp"]' });
    }
    await page.setViewportSize(PHONE);
    await card.scrollIntoViewIfNeeded();
    await shot(page, "wrapup");
    await page.setViewportSize(DESKTOP);
    await card.scrollIntoViewIfNeeded();
    await shot(page, "wrapup");
    // Left in Other opens Entries on those entries.
    await card.locator('[data-wrapup-check="other"] .wrapup-action').click();
    await expect(page).toHaveURL(/\/entries/, { timeout: 30_000 });
  });

  test("with money hidden the wrap-up shows no amount and no tone", async ({ page }) => {
    test.setTimeout(180_000);
    await start(page, { moneyShown: false });
    await reseedDemo(page);
    await seedOctober(page);
    const card = await openWrapUp(page);
    await expect(card).toHaveAttribute("data-wrapped-up", "false");
    expect(await card.innerText()).not.toMatch(/\$|owe/i);
    expect(await card.locator("[data-fig], .money-short, .money-in").count()).toBe(0);
  });

  test("a repeating charge's sheet from Entries is the calm sheet, and fits a phone", async ({ page }) => {
    test.setTimeout(180_000);
    await start(page);
    await reseedDemo(page);
    for (let back = 4; back >= 1; back -= 1) {
      await postJson(page, "/api/entries/create", {
        date: `${monthsAgo(back)}-14`, description: "NETFLIX.COM 866-579-7172", accountName: "Citi Rewards", categoryName: "Entertainment",
        entryType: "expense", ownershipType: "direct", ownerName: "Joyce", amountMinor: 1998
      });
    }
    await page.goto(`/entries?view=household&month=${monthsAgo(1)}`);
    const row = page.locator(".entry-row").filter({ hasText: "NETFLIX.COM" }).first();
    const mark = row.locator(".entry-chip-repeat");
    // Named "Netflix" unless an earlier visit renamed it on this database.
    await expect(mark).toHaveAttribute("aria-label", /^Netflix.* repeats: details$/, { timeout: 30_000 });
    await mark.click();
    const sheet = page.getByRole("dialog", { name: /^Netflix/ });
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveClass(/nl-imports-sheet/);
    expect(await sheet.evaluate((element) => getComputedStyle(element).fontFamily)).toContain("Inter Tight");
    await expect(sheet).toContainText("$19.98 a month");
    for (const size of PHONES) {
      await page.setViewportSize(size);
      await expectFits(page, { root: '[role="dialog"]' });
    }
    await page.setViewportSize(PHONE);
    await shot(page, "charge");
    await page.setViewportSize(DESKTOP);
    await shot(page, "charge");
  });
});

test.describe("With the switch off", () => {
  test("negative: Imports and Check my books draw as before and load none of the new look's styles", async ({ page }) => {
    await start(page, { newLook: false });
    await reseedDemo(page);
    const styles = [];
    page.on("request", (request) => {
      if (/new-look[^/]*\.css/.test(request.url())) styles.push(request.url());
    });
    await page.goto("/imports");
    await expect(page.getByRole("heading", { name: "Imports", level: 2 })).toBeVisible({ timeout: 60_000 });
    const panel = await page.locator(".import-panel").evaluate((element) => ({ font: getComputedStyle(element).fontFamily, background: getComputedStyle(element).backgroundColor }));
    expect(panel.font).not.toContain("Inter Tight");
    expect(panel.background).not.toBe("rgba(0, 0, 0, 0)");
    await openCheck(page);
    await expect(page.getByRole("heading", { name: "Check my books", level: 2 })).toBeVisible();
    expect(styles).toEqual([]);
  });
});

// The heavy household on a phone: the Imports page and Check my books fit.
test("the heavy household: Imports and Check my books fit every phone size", async ({ page }) => {
  test.setTimeout(180_000);
  await start(page, { size: PHONES[0] });
  await seedStressHousehold(page);
  await openImports(page);
  for (const size of PHONES) {
    await page.setViewportSize(size);
    await expectFits(page, { root: ".import-panel" });
  }
  await openCheck(page);
  for (const size of PHONES) {
    await page.setViewportSize(size);
    await expectFits(page, { root: ".check-panel" });
  }
  expect(STRESS.joyce).toBeTruthy();
});
