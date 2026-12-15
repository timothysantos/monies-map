// The Imports page's account check: a card whose saved statement is off by
// exactly one hand-added entry names that entry, and removing it (after the
// confirm) brings the card back to Matched. Settings' statement history says
// the same thing in the same words.
import { expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check.js";
import { seedStressHousehold, STRESS } from "./fit-stress-fixture.js";
import { postJson, reseedDemo } from "./helpers.js";

const CARD = "Check Test Card";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
});

// A card with a $20.00 lunch the statement lists and a $7.50 entry it does
// not: the November statement says $20.00 owed, the entries come to $27.50.
async function setUpCardOffBySevenFifty(page, { seed = reseedDemo, ownerName = "Tim" } = {}) {
  await seed(page);
  const { accountId } = await postJson(page, "/api/accounts/create", {
    name: CARD,
    institution: "UOB",
    kind: "credit_card",
    currency: "SGD",
    openingBalanceMinor: 0,
    ownerPersonId: "person-tim",
    isJoint: false
  });
  const entry = (date, description, amountMinor) => postJson(page, "/api/entries/create", {
    accountId,
    date,
    description,
    amountMinor,
    categoryName: "Food & Drinks",
    entryType: "expense",
    ownershipType: "direct",
    ownerName
  });
  await entry("2026-10-20", "Lunch on the statement", 2000);
  await entry("2026-10-27", "Lixin Fishball", 750);
  await postJson(page, "/api/accounts/reconcile", {
    accountId,
    checkpointMonth: "2026-11",
    statementStartDate: "2026-10-13",
    statementEndDate: "2026-11-12",
    statementBalanceMinor: 2000
  });
  return accountId;
}

async function openAccountCheck(page) {
  await page.goto("/imports?view=household");
  const inbox = page.locator(".import-inbox-section");
  await expect(inbox).toBeVisible({ timeout: 30_000 });
  const toggle = inbox.locator(".import-inbox-fold-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  const check = inbox.locator(".import-account-check");
  await expect(check).toBeVisible();
  return check;
}

test("the account check names the entry the statement does not list, and removing it balances the card", async ({ page }) => {
  test.setTimeout(120_000);
  const accountId = await setUpCardOffBySevenFifty(page);

  const check = await openAccountCheck(page);
  // Something needs a look, so the list is open without a click.
  await expect(check).toHaveAttribute("open", "");
  const row = check.locator(".import-account-check-row").filter({ hasText: CARD });
  await expect(row.locator(".import-account-check-statement")).toHaveText("Off by $7.50");
  await expect(row.locator(".import-account-check-detail")).toContainText("Lixin Fishball on 27 Oct 2026 ($7.50) is not on the statement.");
  // The entry the statement does list is never offered for removal.
  await expect(row).not.toContainText("Lunch on the statement");
  await row.scrollIntoViewIfNeeded();
  await check.screenshot({ path: "test-results/import-clarity/account-check-off-desktop.png" });

  // Nothing is removed without the confirm.
  await row.getByRole("button", { name: "Remove this entry" }).click();
  const confirm = page.getByRole("button", { name: "Remove", exact: true });
  await expect(confirm).toBeVisible();
  const before = await (await page.request.get("/api/settings-page?view=household")).json();
  expect(before.settingsPage.accounts.find((account) => account.id === accountId).latestCheckpointDeltaMinor).toBe(-750);
  await confirm.click();

  await expect(row.locator(".import-account-check-statement")).toHaveText(`✓ Adds up to ${dayLabel("2026-11-12")}`, { timeout: 30_000 });
  await expect(row.locator(".import-account-check-detail")).toHaveCount(0);
  const after = await (await page.request.get("/api/settings-page?view=household")).json();
  expect(after.settingsPage.accounts.find((account) => account.id === accountId).latestCheckpointDeltaMinor).toBe(0);
});

// The phone fit check (docs/code-spec.md), with the heavy household: long
// names and many accounts, at the three phone sizes.
for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`on a ${size.width}x${size.height} phone the account check fits the screen`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(size);
    await fakeKeyboard(page);
    await setUpCardOffBySevenFifty(page, { seed: seedStressHousehold, ownerName: STRESS.tim });
    const check = await openAccountCheck(page);
    const row = check.locator(".import-account-check-row").filter({ hasText: CARD });
    await row.scrollIntoViewIfNeeded();
    await expect(row.locator(".import-account-check-statement")).toHaveText("Off by $7.50");
    await expect(row.getByRole("button", { name: "Remove this entry" })).toBeVisible();
    // Today's figure off, so the sentence and its link show too.
    const field = row.locator(".import-today-balance-input");
    await field.fill("20.00");
    await expect(row.locator(".import-today-balance-chip")).toHaveText("Off by $7.50");
    await expect(row.locator(".import-today-balance-why")).toBeVisible();
    await expect(row.locator(".import-today-balance-label")).toHaveText("Today, against your bank app");
    await expectFits(page, { root: ".import-account-check" });
    // With the phone keyboard up, the field being typed in stays in sight.
    await field.focus();
    await setKeyboard(page, Math.round(size.height * 0.42));
    await expectFits(page, { root: ".import-account-check", mustSee: [":focus"] });
    await setKeyboard(page, 0);
    if (size.width === 390) {
      await page.screenshot({ path: "test-results/import-clarity/account-check-off-phone.png", fullPage: false });
    }
  });
}

// Today in Singapore, and a day as the account check writes it: "12 Nov",
// with its year when that is not this year.
function todayInSingapore() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function dayLabel(date) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const label = `${Number(date.slice(8, 10))} ${months[Number(date.slice(5, 7)) - 1]}`;
  return date.slice(0, 4) === todayInSingapore().slice(0, 4) ? label : `${label} ${date.slice(0, 4)}`;
}

// Friction fix 4: today's balance, separate from the statement. The card
// owes $27.50 up to its statement's last day (one entry the statement does
// not list) and $12.00 more since; a new bank account with no statement
// has $100.00 opening and $50.00 in.
test("today's figure from the bank app is compared with the app's balance today, for a card and a bank account, and never sent", async ({ page }) => {
  test.setTimeout(120_000);
  const cardId = await setUpCardOffBySevenFifty(page);
  await postJson(page, "/api/entries/create", {
    accountId: cardId, date: "2026-11-20", description: "Lunch after the statement", amountMinor: 1200,
    categoryName: "Food & Drinks", entryType: "expense", ownershipType: "direct", ownerName: "Tim"
  });
  const { accountId: bankId } = await postJson(page, "/api/accounts/create", {
    name: "Today Test Savings", institution: "UOB", kind: "bank", currency: "SGD", openingBalanceMinor: 10000, ownerPersonId: "person-tim", isJoint: false
  });
  await postJson(page, "/api/entries/create", {
    accountId: bankId, date: "2026-11-05", description: "Money in", amountMinor: 5000,
    categoryName: "Other - Income", entryType: "income", ownershipType: "direct", ownerName: "Tim"
  });

  const sent = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/")) sent.push(`${request.url()} ${request.postData() ?? ""}`);
  });
  const check = await openAccountCheck(page);
  await expect(check.locator(".import-account-check-head")).toHaveText("AccountStatementToday, against your bank app");
  await expect(check.locator(".import-account-check-footnote")).toHaveText("“Adds up” checks the statement period only. “Matches” checks today. Typing a figure changes none of your entries.");

  const card = check.locator(".import-account-check-row").filter({ hasText: CARD });
  const cardField = card.getByRole("textbox", { name: `${CARD}: what the bank app shows now` });
  await expect(cardField).toHaveAttribute("placeholder", "Type it");
  await expect(card.locator(".import-today-balance-hint")).toHaveText("what the bank app shows now");

  // The bank app shows the $39.50 owed as a plus figure.
  await cardField.fill("39.50");
  await expect(card.locator(".import-today-balance-chip")).toHaveText("✓ Matches");
  await expect(card.locator(".import-today-balance-chip")).toHaveClass(/money-in money-soft/);
  await expect(card.locator(".import-today-balance-why")).toHaveCount(0);
  // The statement's own state is unchanged by today's figure.
  await expect(card.locator(".import-account-check-statement")).toHaveText("Off by $7.50");

  // One cent off is off, with what the entries come to and a way to them.
  await cardField.fill("39.49");
  await expect(card.locator(".import-today-balance-chip")).toHaveText("Off by $0.01");
  await expect(card.locator(".import-today-balance-chip")).toHaveClass(/money-short money-soft/);
  const since = dayLabel("2026-11-12");
  await expect(card.locator(".import-today-balance-why")).toHaveText(
    `Your entries since ${since} come to $39.50. Something since then is missing or still pending. See entries since ${since}`
  );
  const link = card.getByRole("link", { name: `See entries since ${since}` });
  const href = new URL(await link.getAttribute("href"), "https://example.test");
  const today = todayInSingapore();
  expect(href.pathname).toBe("/entries");
  expect(href.searchParams.getAll("entry_wallet")).toEqual([cardId]);
  expect(href.searchParams.get("entry_day_from")).toBe("2026-11-13");
  expect(href.searchParams.get("entry_day_to")).toBe(today);

  // A field that is not money shows nothing.
  await cardField.fill("abc");
  await expect(card.locator(".import-today-balance-chip")).toHaveCount(0);
  await expect(card.locator(".import-today-balance-hint")).toHaveCount(0);

  // No statement yet: the field still compares, from the opening balance.
  const bank = check.locator(".import-account-check-row").filter({ hasText: "Today Test Savings" });
  await expect(bank.locator(".import-account-check-statement")).toHaveText("No statement yet");
  const bankField = bank.getByRole("textbox", { name: "Today Test Savings: what the bank app shows now" });
  await bankField.fill("150.00");
  await expect(bank.locator(".import-today-balance-chip")).toHaveText("✓ Matches");
  await bankField.fill("149");
  await expect(bank.locator(".import-today-balance-chip")).toHaveText("Off by $1.00");
  await expect(bank.locator(".import-today-balance-why")).toHaveText("Your opening balance and entries come to $150.00. Something is missing or still pending.");
  await expect(bank.getByRole("link")).toHaveCount(0);
  await check.screenshot({ path: "test-results/friction-4/todays-balance-desktop.png" });

  // Compare only: the typed figures went nowhere (no request, no storage, no URL).
  for (const figure of ["39.49", "39.50", "149", "150.00"]) {
    expect(sent.filter((line) => line.includes(figure))).toEqual([]);
  }
  expect(page.url()).not.toContain("149");
  const stored = await page.evaluate(() => JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage }));
  expect(stored).not.toContain("149");

  // Hidden money: no amount and no sign shows, and the field shows dots.
  await cardField.fill("39.49");
  await page.getByRole("button", { name: "Hide money totals" }).first().click();
  await expect(card.locator(".import-today-balance-chip")).toHaveText("Off by ••••");
  await expect(card.locator(".import-today-balance-why")).not.toContainText("$");
  await expect(card.locator(".import-today-balance-why")).toContainText("come to ••••");
  await expect(bank.locator(".import-today-balance-why")).not.toContainText("$");
  expect(await cardField.evaluate((input) => getComputedStyle(input).getPropertyValue("-webkit-text-security"))).toBe("disc");
  await page.getByRole("button", { name: "Show money totals" }).first().click();

  // The link opens Entries on that account from the day after the statement.
  await link.click();
  await expect(page).toHaveURL(/\/entries\?/);
  await expect(page.getByText("Lunch after the statement").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Lixin Fishball")).toHaveCount(0);
});

test("Settings' statement history says Off by and names the entry in the same words", async ({ page }) => {
  test.setTimeout(120_000);
  await setUpCardOffBySevenFifty(page);
  await page.goto("/settings?view=household");
  const accountsToggle = page.locator(".settings-section-toggle").filter({ has: page.getByRole("heading", { name: "Accounts", exact: true }) });
  if ((await accountsToggle.getAttribute("aria-expanded")) !== "true") {
    await accountsToggle.click();
  }
  await page.locator(".settings-account-card").filter({ hasText: CARD }).getByRole("button", { name: "Reconcile" }).click();
  const history = page.locator(".settings-account-history .settings-checkpoint-row").first();
  await expect(history.locator(".settings-account-health")).toHaveText("Off by $7.50");
  await expect(history).toContainText("Lixin Fishball on 27 Oct 2026 ($7.50) is not on the statement.");
  await expect(history.getByRole("button", { name: "Compare statement" })).toBeVisible();
  // The old developer word is gone.
  await expect(history).not.toContainText("Delta");
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/import-clarity/settings-history-off.png", fullPage: false });
});

test("account check follows the person view and keeps joint accounts", async ({ page }) => {
  await reseedDemo(page);
  for (const [name, ownerPersonId, isJoint] of [
    ["Scope Tim Card", "person-tim", false],
    ["Scope Joyce Card", "person-joyce", false],
    ["Scope Joint Card", "", true]
  ]) {
    await postJson(page, "/api/accounts/create", { name, institution: "UOB", kind: "credit_card", currency: "SGD", openingBalanceMinor: 0, ownerPersonId, isJoint });
  }
  for (const [view, shown, hidden] of [
    ["household", ["Scope Tim Card", "Scope Joyce Card", "Scope Joint Card"], []],
    ["person-tim", ["Scope Tim Card", "Scope Joint Card"], ["Scope Joyce Card"]],
    ["person-joyce", ["Scope Joyce Card", "Scope Joint Card"], ["Scope Tim Card"]]
  ]) {
    await page.goto(`/imports?view=${view}`);
    const inbox = page.locator(".import-inbox-section");
    await expect(inbox).toBeVisible();
    if (await inbox.locator(".import-inbox-fold-toggle").getAttribute("aria-expanded") !== "true") await inbox.locator(".import-inbox-fold-toggle").click();
    const check = inbox.locator(".import-account-check");
    await expect(check).toBeVisible();
    if (await check.getAttribute("open") === null) await check.locator("summary").click();
    for (const name of shown) await expect(check.locator(".import-account-check-row").filter({ hasText: name })).toBeVisible();
    for (const name of hidden) await expect(check.locator(".import-account-check-row").filter({ hasText: name })).toHaveCount(0);
  }
});
