import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";

import { postJson } from "./helpers.js";
import { ONE_CARD, setUpWrongCardLedger, writeStatementPdf } from "./uob-wrong-card-statement.js";

// Card payments at import (docs/flows/imports-flow.md, "Card payments at
// import"), at a desktop width and at 390 px. A card file's payments that
// are the other side of a bank payment already in the books show as one
// strip line; it opens the ticked list; the commit bar says how many pairs
// will link; the ticked ones are linked by the commit and the Done card says
// so; an unticked one stays as it is; rolling the import back unlinks them.
// Two files: a card activity export (the row list) and the sanitized UOB
// two-card statement printed to a real PDF (the statement review).

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.BUILT_P2_SHOTS ?? "";

function isoDay(offsetDays) {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

// Five card payments, each paid from UOB Savings a day earlier or the same
// day; one purchase on the card of the same amount as a payment (it does
// not keep that pair out).
const PAYMENTS = [
  { amount: "1240.50", minor: 124_050, card: -20, bank: -20 },
  { amount: "980.00", minor: 98_000, card: -30, bank: -30 },
  { amount: "300.00", minor: 30_000, card: -34, bank: -35 },
  { amount: "45.00", minor: 4_500, card: -40, bank: -41 },
  { amount: "612.80", minor: 61_280, card: -45, bank: -46 }
];

async function seedBankPayments(page) {
  const ids = [];
  for (const payment of PAYMENTS) {
    const { entryId } = await postJson(page, "/api/entries/create", {
      accountName: "UOB Savings",
      date: isoDay(payment.bank),
      description: "BILL PAYMENT UOB CARDS",
      amountMinor: payment.minor,
      categoryName: "Transfer",
      entryType: "transfer",
      transferDirection: "out",
      ownershipType: "direct",
      ownerName: "Tim"
    });
    ids.push(entryId);
  }
  return ids;
}

async function writeCardCsv(path) {
  await writeFile(path, [
    "date,description,amount,account,category",
    ...PAYMENTS.map((payment) => `${isoDay(payment.card)},PAYMENT RECEIVED - THANK YOU,${payment.amount},${ONE_CARD},Transfer`),
    `${isoDay(-31)},GRAB *TRANSPORT,-14.60,${ONE_CARD},Transport`,
    `${isoDay(-29)},SHOPEE SINGAPORE,-980.00,${ONE_CARD},Shopping`
  ].join("\n"));
}

async function bankEntries(page, ids) {
  const month = (offset) => isoDay(offset).slice(0, 7);
  const months = [...new Set(PAYMENTS.map((payment) => month(payment.bank)))];
  const found = [];
  for (const value of months) {
    const response = await page.request.get(`/api/entries-page?view=household&month=${value}`);
    expect(response.ok()).toBe(true);
    const body = await response.json();
    found.push(...(body.monthPage?.entries ?? []).filter((entry) => ids.includes(entry.id)));
  }
  return found;
}

async function shot(page, locator, name) {
  if (!SHOTS) return;
  await locator.screenshot({ path: `${SHOTS}/${name}.png` });
}

const strip = (page) => page.locator(".import-clear-pairs-toggle");
const box = (page) => page.locator("#import-clear-pairs");
const commitBar = (page) => page.locator(".import-commit-bar");

for (const [label, viewport] of [["desktop", DESKTOP], ["390 px phone", PHONE]]) {
  const tag = label === "desktop" ? "desktop" : "phone";
  test.describe(`Card payments at import on ${label}`, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
      await page.goto("/");
    });

    test("an activity file: the strip opens the ticked pairs, an untick is kept, the commit links the rest and rollback unlinks them", async ({ page }, testInfo) => {
      test.setTimeout(150_000);
      await setUpWrongCardLedger(page);
      const bankIds = await seedBankPayments(page);
      const csvPath = testInfo.outputPath("one-card-activity.csv");
      await writeCardCsv(csvPath);

      await page.goto("/imports");
      await page.locator("input[type=file]").setInputFiles(csvPath);
      await page.getByRole("button", { name: "Preview import" }).click();
      await expect(commitBar(page)).toBeVisible({ timeout: 30_000 });

      // One strip line, closed until tapped.
      await expect(strip(page)).toHaveText("5 card payments match payments from your bank account ▾");
      await expect(strip(page)).toHaveAttribute("aria-expanded", "false");
      await expect(box(page)).toHaveCount(0);
      await expect(commitBar(page)).toContainText("7 rows will import · 5 pairs will link");
      await strip(page).click();
      await expect(strip(page)).toHaveAttribute("aria-expanded", "true");
      await expect(box(page).locator("strong")).toHaveText("Card payments from your bank account");
      await expect(box(page).locator("p").first()).toHaveText("Each one left UOB Savings and arrived on UOB One Card: the same amount, a day apart at most, with no other entry it could be. Ticked pairs are linked when you commit, so each counts once, as a move between your accounts.");
      await expect(box(page).locator("p").last()).toHaveText("Only pairs with exactly one possible match on each side. Untick one to leave it as it is.");
      const ticks = box(page).getByRole("checkbox");
      await expect(ticks).toHaveCount(5);
      for (let index = 0; index < 5; index += 1) await expect(ticks.nth(index)).toBeChecked();
      const firstPair = box(page).locator("li").first();
      await expect(firstPair.locator(".import-clear-pairs-amount")).toHaveText("$1,240.50");
      await expect(firstPair.locator(".import-clear-pairs-when")).toHaveText(`${shortDay(isoDay(-20))} → ${shortDay(isoDay(-20))} · UOB Savings → UOB One Card`);
      // The phone's row list says where a ticked row links, in place of its
      // type (the desktop preview table is the editable one, unchanged).
      const paymentRows = page.locator(".import-row-item").filter({ hasText: "PAYMENT RECEIVED - THANK YOU" });
      if (tag === "phone") {
        await expect(paymentRows.first().locator("small")).toHaveText(/ · Transfer · links to UOB Savings$/);
      }

      // Untick the $45.00 pair: the count, the row and the list follow.
      const fortyFive = box(page).locator("li").filter({ hasText: "$45.00" });
      await fortyFive.getByRole("checkbox").uncheck();
      await expect(fortyFive).toHaveClass(/is-off/);
      await expect(commitBar(page)).toContainText("4 pairs will link");
      if (tag === "phone") {
        await expect(paymentRows.filter({ hasText: "$45.00" }).locator("small")).toHaveText(/ · Transfer · Transfer$/);
        await expect(paymentRows.filter({ hasText: "$980.00" }).locator("small")).toHaveText(/ · Transfer · links to UOB Savings$/);
      }
      await shot(page, page.locator(".import-panel"), `import-review-${tag}`);
      if (SHOTS && tag === "phone") {
        await page.emulateMedia({ colorScheme: "dark" });
        await shot(page, page.locator(".import-panel"), "import-review-phone-dark");
        await page.emulateMedia({ colorScheme: "light" });
      }

      await commitBar(page).locator(".import-commit-button").click();
      const done = page.locator(".import-done-card");
      await expect(done).toContainText("4 linked to payments from UOB Savings", { timeout: 30_000 });
      await shot(page, done, `import-done-${tag}`);

      const linked = await bankEntries(page, bankIds);
      expect(linked).toHaveLength(5);
      const byAmount = new Map(linked.map((entry) => [entry.amountMinor, entry]));
      for (const payment of PAYMENTS) {
        expect(Boolean(byAmount.get(payment.minor)?.linkedTransfer), String(payment.minor)).toBe(payment.minor !== 4_500);
      }

      // Rolling the import back unlinks every pair it made.
      await done.getByRole("button", { name: "Roll back this import" }).click();
      await page.getByRole("button", { name: "Confirm rollback" }).click();
      await expect.poll(async () => (await bankEntries(page, bankIds)).filter((entry) => entry.linkedTransfer).length, { timeout: 30_000 }).toBe(0);
    });

    test("a card statement: the pair shows beside the cards, and with money hidden no amount is shown", async ({ page }, testInfo) => {
      test.setTimeout(150_000);
      await setUpWrongCardLedger(page);
      // UOB Savings paid the One Card's $150.00 the day before the card got it.
      await postJson(page, "/api/entries/create", {
        accountName: "UOB Savings", date: "2026-04-13", description: "BILL PAYMENT UOB CARDS", amountMinor: 15_000,
        categoryName: "Transfer", entryType: "transfer", transferDirection: "out", ownershipType: "direct", ownerName: "Tim"
      });
      const pdfPath = testInfo.outputPath("eStatement_UOB_Cards_12May2026.pdf");
      await writeStatementPdf(page, pdfPath);
      await page.goto("/imports");
      await page.locator("input[type=file]").setInputFiles(pdfPath);
      await expect(page.locator(".statement-review")).toBeVisible({ timeout: 30_000 });

      await expect(strip(page)).toHaveText("1 card payment matches a payment from your bank account ▾");
      await expect(commitBar(page)).toContainText("1 pair will link");
      await strip(page).click();
      await expect(box(page).locator("li")).toHaveCount(1);
      await expect(box(page).locator(".import-clear-pairs-when")).toHaveText("13 Apr → 14 Apr · UOB Savings → UOB One Card");
      await expect(box(page).locator(".import-clear-pairs-amount")).toHaveText("$150.00");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await shot(page, page.locator(".statement-review"), `statement-review-${tag}`);

      // Money hidden (the header's switch, at desktop width): the amount is
      // masked, the count stays.
      await page.setViewportSize(DESKTOP);
      await page.getByRole("button", { name: "Hide money totals" }).first().click();
      await page.setViewportSize(viewport);
      await expect(box(page).locator(".import-clear-pairs-amount")).toHaveText("••••");
      await expect(strip(page)).toHaveText("1 card payment matches a payment from your bank account ▾");
    });
  });
}
