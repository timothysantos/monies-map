import { expect, test } from "@playwright/test";

import { postJson, reseedDemo } from "./helpers";
import { expectFits } from "./fit-check.js";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture.js";

// To do in Ask (docs/flows/reminders-flow.md; docs/audits/reminders.md; the
// section was "Reminders" until 2026-12-18).
// The reminders route is stubbed per test with the facts the fixed rules would
// raise, so these never depend on today's date or the demo household; the
// rules themselves are proved on a real Worker and D1 in
// tests/reminders-rules.test.mjs and tests/reminders-api.test.mjs. They prove
// what a person sees and does: cards on top of the Ask chat (2 on a phone, 3
// in the docked panel, "N more"), their words and money, Later (a sheet on a
// phone, a menu on a wide screen) and what it remembers on this device, the
// card's action opening the right page, hidden money, "Nothing needs you"
// when there is nothing (nothing at all on a failed read), none in add mode,
// and the Ask tab's dot. The To do kinds (owner decision, 2026-12-18) are
// proved at the end, the transfers card on the real route.
//
// Phone tests are tagged @webkit as the Ask specs are.

const PHONE = { width: 390, height: 664 };
const ASK = "/ask?view=person-tim&month=2026-04";
const STORAGE_KEY = "monies.reminders.v1";

const cardBill = { key: "card_bill:acct-uob:2026-09", kind: "card_bill", accountId: "acct-uob", accountName: "UOB PRVI Miles", statementMonth: "2026-09", dueDate: "2026-10-18", daysUntilDue: 6, leftMinor: 52773, paidMinor: 0, currency: "SGD" };
const statement = { key: "statement:acct-ocbc:2026-09", kind: "statement_missing", accountId: "acct-ocbc", accountName: "OCBC 365 Card", statementMonth: "2026-09", expectedOn: "2026-09-30", daysSinceExpected: 12 };
const settleUp = { key: "splits:settle_up:cp-1", kind: "splits_waiting", variant: "settle_up", fromName: "Serene", toName: "Ethan", direction: "you_owe", amountMinor: 104724, currency: "SGD", sinceDate: "2026-09-06", weeks: 5 };
const price = { key: "price:monthly|SPOTIFY:2026-10-07", kind: "price_change", payeeName: "Spotify", period: "monthly", fromMinor: 1598, toMinor: 1798, firstNewChargeDate: "2026-10-07", priorChargeCount: 11, currency: "SGD" };
const monthClose = {
  key: "month_close:2026-09", kind: "month_close", month: "2026-09", allDone: false,
  // Only what is left of September (src/domain/month-done.ts).
  checks: [
    { id: "other", done: false, count: 2 },
    { id: "estimates", done: false, count: 1 },
    { id: "splits", done: false, count: 1, amountMinor: 104724, currency: "SGD", withName: "Ethan" }
  ]
};

function singaporeToday(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(date);
}

// Stubs the route; `current.reminders` can change mid-test, `current.status` too.
async function stubReminders(page, reminders, { status = 200, delayMs = 0, waitingOnBankCount = 0, todoIncomplete = false } = {}) {
  const current = { reminders, status, reads: 0, waitingOnBankCount, todoIncomplete };
  await page.route("**/api/reminders**", async (route) => {
    current.reads += 1;
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (current.status !== 200) {
      return route.fulfill({ status: current.status, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Reminders failed" }) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        viewId: "person-tim", today: singaporeToday(), reminders: current.reminders, waitingOnBankCount: current.waitingOnBankCount,
        ...(current.todoIncomplete ? { todoIncomplete: true } : {})
      })
    });
  });
  return current;
}

async function setMoneyVisible(page, visible) {
  await page.addInitScript((value) => window.localStorage.setItem("monies-map:money-totals-visible", value), visible ? "true" : "false");
}

async function openAsk(page, path = ASK) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Ask", exact: true })).toBeVisible({ timeout: 30_000 });
}

const region = (page) => page.getByRole("region", { name: "To do", exact: true });
const card = (page, title) => region(page).locator("article", { hasText: title });
// To Summary, once Ask has gone from the screen (a page keeps showing until the next one is ready).
async function leaveAsk(page) {
  await page.locator("nav.tab-strip a", { hasText: "Summary" }).first().click();
  await expect(page.locator(".ask-thread")).toHaveCount(0);
}
const storedState = (page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "null"), STORAGE_KEY);

test.describe("To do in Ask on a phone @webkit", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
    await reseedDemo(page);
    await setMoneyVisible(page, true);
  });

  test("two cards and '1 more' sit under the To do label above Since you last looked, and the third opens in place", async ({ page }) => {
    await stubReminders(page, [cardBill, statement, settleUp]);
    await openAsk(page);
    await expect(region(page)).toBeVisible();
    await expect(region(page).locator(".reminders-k")).toHaveText(/^To do\s*3$/);
    await expect(region(page).locator("article")).toHaveCount(2);
    await expect(card(page, "UOB PRVI Miles bill due in 6 days")).toContainText("Due Sun 18 Oct. Nothing paid to it since the statement.");
    await expect(card(page, "UOB PRVI Miles bill due in 6 days")).toContainText("$527.73");
    await expect(card(page, "OCBC 365 Card's September statement should be out")).toBeVisible();
    await expect(region(page).getByText("3", { exact: true })).toBeVisible();

    // Reminders come before the brief in the thread.
    const order = await page.evaluate(() => {
      const thread = document.querySelector(".ask-thread");
      const reminders = thread.querySelector(".reminders");
      const brief = [...thread.querySelectorAll(".ask-k")].find((node) => /since you last looked/i.test(node.textContent));
      return { before: Boolean(brief) && Boolean(reminders.compareDocumentPosition(brief) & Node.DOCUMENT_POSITION_FOLLOWING), hasBrief: Boolean(brief) };
    });
    expect(order.before || !order.hasBrief).toBe(true);

    const more = page.getByRole("button", { name: "1 more", exact: true });
    await expect(more).toBeVisible();
    const box = await more.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    await more.click();
    await expect(region(page).locator("article")).toHaveCount(3);
    await expect(card(page, "Settle-up with Ethan waiting 5 weeks")).toContainText("On 6 Sep you agreed to pay Ethan this to even out your shared costs.");
    await expect(more).toHaveCount(0);
  });

  test("Later opens a sheet with the three days and the skip choices, folds the card, and is remembered on this device", async ({ page }) => {
    await stubReminders(page, [cardBill, statement]);
    await openAsk(page);
    const bill = card(page, "UOB PRVI Miles bill due in 6 days");
    await bill.getByRole("button", { name: "Later" }).click();
    const sheet = page.getByRole("dialog", { name: "Remind me later" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("UOB PRVI Miles bill");
    for (const label of ["Tomorrow", "In 3 days", "Next week", "Not for this bill", "Paid from another account"]) {
      await expect(sheet.getByRole("button", { name: new RegExp(`^${label}`) })).toBeVisible();
    }
    await expect(sheet.getByRole("button", { name: /^Tomorrow/ })).toContainText(/(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]{2}/);
    await expect(sheet).toContainText("This only hides it on this device.");
    await sheet.getByRole("button", { name: /^Tomorrow/ }).click();

    // The card folds into one line with Undo, for this visit.
    await expect(region(page).getByText(/^Back on /)).toBeVisible();
    await expect(card(page, "UOB PRVI Miles bill due in 6 days")).toHaveCount(0);
    const state = await storedState(page);
    expect(state.v).toBe(1);
    expect(state.items[cardBill.key]).toMatchObject({ until: singaporeToday(1), seen: false });

    // Undo brings it back and forgets the choice.
    await region(page).getByRole("button", { name: "Undo" }).click();
    await expect(card(page, "UOB PRVI Miles bill due in 6 days")).toBeVisible();
    expect((await storedState(page)).items[cardBill.key].until).toBeUndefined();

    // Later again, then reopen Ask: it stays away until its day.
    await card(page, "UOB PRVI Miles bill due in 6 days").getByRole("button", { name: "Later" }).click();
    await page.getByRole("dialog", { name: "Remind me later" }).getByRole("button", { name: /^In 3 days/ }).click();
    await openAsk(page);
    await expect(region(page).locator("article")).toHaveCount(1);
    await expect(card(page, "UOB PRVI Miles bill due in 6 days")).toHaveCount(0);
    expect((await storedState(page)).items[cardBill.key].until).toBe(singaporeToday(3));
  });

  test("'Paid from another account' and 'Not for this statement' hide that one for good", async ({ page }) => {
    await stubReminders(page, [cardBill, statement]);
    await openAsk(page);
    await card(page, "UOB PRVI Miles bill due in 6 days").getByRole("button", { name: "Later" }).click();
    await page.getByRole("dialog", { name: "Remind me later" }).getByRole("button", { name: /^Paid from another account/ }).click();
    await card(page, "OCBC 365 Card").getByRole("button", { name: "Later" }).click();
    const sheet = page.getByRole("dialog", { name: "Remind me later" });
    await expect(sheet.getByRole("button", { name: /^Not for this statement/ })).toContainText("back for October's");
    await sheet.getByRole("button", { name: /^Not for this statement/ }).click();
    const state = await storedState(page);
    expect(state.items[cardBill.key].skip).toBe(true);
    expect(state.items[statement.key].skip).toBe(true);
    await openAsk(page);
    await expect(region(page).getByText("Nothing needs you")).toBeVisible();
    await expect(region(page).locator("article")).toHaveCount(0);
  });

  test("each card's main action opens the page that settles it", async ({ page }) => {
    await stubReminders(page, [statement, cardBill]);
    await openAsk(page);
    await card(page, "OCBC 365 Card").getByRole("button", { name: "Import statement" }).click();
    await expect(page).toHaveURL(/\/imports/);

    await openAsk(page);
    await card(page, "UOB PRVI Miles bill").getByRole("button", { name: "Open card" }).click();
    await expect(page).toHaveURL(/\/entries\?.*entry_wallet=acct-uob/);
  });

  test("a price change has Got it instead of Later, and a month's card lists only what is left and opens each page", async ({ page }) => {
    await stubReminders(page, [monthClose, price]);
    await openAsk(page);
    const close = card(page, "September is nearly done");
    await expect(close).toContainText("3 things are left. Everything else checks out.");
    // No progress dots and nothing that passed: only the leftovers, each with its action.
    await expect(close.locator(".reminder-progress")).toHaveCount(0);
    for (const label of ["Left in Other (no category)", "Foreign currency estimates", "Splits to settle"]) {
      await expect(close).toContainText(label);
    }
    for (const passed of ["Statements imported", "Month note"]) {
      await expect(close).not.toContainText(passed);
    }
    await expect(close).toContainText("1 not confirmed by the bank yet");
    await expect(close).toContainText("$1,047.24");
    await expect(close).toContainText("with Ethan");
    expect(await close.locator("button.reminder-row").count()).toBe(3);

    const spotify = card(page, "Spotify now costs $17.98 a month");
    await expect(spotify).toContainText("Up from $15.98, its price for the 11 months before. First new charge on 7 Oct.");
    await expect(spotify).toContainText("+$2.00");
    await expect(spotify.getByRole("button", { name: "Later" })).toHaveCount(0);
    await spotify.getByRole("button", { name: "Got it" }).click();
    await expect(region(page).getByText("Got it", { exact: true })).toBeVisible();
    expect((await storedState(page)).items[price.key].skip).toBe(true);

    await close.getByRole("button", { name: /Splits to settle/ }).click();
    await expect(page).toHaveURL(/\/splits/);
    await openAsk(page);
    await card(page, "September is nearly done").getByRole("button", { name: "Open September" }).click();
    // It lands on the Month page's wrap-up card (design.md "Month wrap-up").
    await expect(page).toHaveURL(/\/month\?.*month=2026-09.*#month-wrap-up$/);
  });

  test("a finished checklist shows one 'all in' line, once, only after it was shown open", async ({ page }) => {
    const done = { ...monthClose, allDone: true, checks: [] };
    const current = await stubReminders(page, [monthClose]);
    await openAsk(page);
    await expect(card(page, "September is nearly done")).toBeVisible();
    expect((await storedState(page)).items[monthClose.key].open).toBe(true);

    current.reminders = [done];
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(region(page).getByText("September is all in")).toBeVisible();
    await expect(region(page).locator("article")).toHaveCount(0);
    await expect.poll(async () => (await storedState(page)).items[monthClose.key].doneShown).toBe(true);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Ask", exact: true })).toBeVisible();
    await expect(region(page).getByText("Nothing needs you")).toBeVisible();
    await expect(region(page).getByText("September is all in")).toHaveCount(0);
  });

  test("with money hidden the amounts are masked and no sentence says who owes whom", async ({ page }) => {
    await stubReminders(page, [cardBill, settleUp, price]);
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "false"));
    await openAsk(page);
    await page.getByRole("button", { name: "1 more", exact: true }).click();
    const text = await region(page).innerText();
    expect(text).toContain("••••");
    expect(text).not.toMatch(/\$\d/);
    expect(text).not.toMatch(/527|1,047|17\.98|15\.98/);
    expect(text).toContain("Agreed on 6 Sep to even out your shared costs.");
    expect(text).not.toMatch(/you agreed|pay Ethan|owe/i);
    expect(text).toContain("Spotify's price changed");
  });

  // Owner decision, 2026-12-18: an empty list says so in one mint line
  // (until then nothing showed). It lands with the answer, so the thread
  // below it moves down once by the line's height.
  test("with nothing to do the phone page says Nothing needs you, the dot stays off, and the waiting line alone does not count", async ({ page }) => {
    const current = await stubReminders(page, [], { waitingOnBankCount: 1 });
    await openAsk(page);
    await expect(region(page).getByText("Nothing needs you")).toBeVisible();
    await expect(region(page).locator("article")).toHaveCount(0);
    await expect(region(page).locator(".reminders-k")).toHaveCount(0);
    await expect(region(page).getByText("Waiting on the bank: 1 card payment will fill in when its statement comes in.")).toBeVisible();
    await expect.poll(() => current.reads).toBeGreaterThan(0);
    await leaveAsk(page);
    await expect(page.locator("nav.tab-strip a.tab-phone-only .tab-dot")).toHaveCount(0);
  });

  test("a failed read shows nothing and Ask still works", async ({ page }) => {
    await stubReminders(page, [cardBill], { status: 500 });
    await openAsk(page);
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(region(page)).toHaveCount(0);
  });

  test("add mode shows no reminders and never asks for them; neither does the first screen", async ({ page }) => {
    const current = await stubReminders(page, [cardBill]);
    await page.goto("/summary?view=person-tim", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__MONIES_MAP_ROUTE_WORK__?.usable === true, null, { timeout: 60_000 });
    await page.waitForTimeout(3_000);
    expect(current.reads).toBe(0);
    await page.goto("/ask?view=person-tim&month=2026-04&mode=add&from=entries", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".ask-thread")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await expect(region(page)).toHaveCount(0);
    expect(current.reads).toBe(0);
  });

  test("the Ask tab shows a dot only for a reminder this device has not seen, and its label says why", async ({ page }) => {
    await stubReminders(page, [cardBill, statement]);
    await page.goto("/summary?view=person-tim", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__MONIES_MAP_ROUTE_WORK__?.usable === true, null, { timeout: 60_000 });
    const askTab = page.locator("nav.tab-strip a.tab-phone-only").first();
    // The app made no reminders request of its own, so there is no dot yet.
    await expect(askTab.locator(".tab-dot")).toHaveCount(0);

    // Opening Ask with the cards on show marks them seen.
    await askTab.click();
    await expect(region(page).locator("article")).toHaveCount(2);
    await expect.poll(async () => (await storedState(page))?.items?.[cardBill.key]?.seen).toBe(true);
    await leaveAsk(page);
    await expect(page.locator("nav.tab-strip a.tab-phone-only .tab-dot")).toHaveCount(0);

    // Later to tomorrow in Ask; then a day goes by on this device.
    await askTab.click();
    await card(page, "OCBC 365 Card").getByRole("button", { name: "Later" }).click();
    await page.getByRole("dialog", { name: "Remind me later" }).getByRole("button", { name: /^Tomorrow/ }).click();
    await leaveAsk(page);
    await expect(page.locator("nav.tab-strip a.tab-phone-only .tab-dot")).toHaveCount(0);
    await page.evaluate(({ key, yesterday }) => {
      const state = JSON.parse(window.localStorage.getItem(key));
      for (const item of Object.values(state.items)) if (item.until) item.until = yesterday;
      window.localStorage.setItem(key, JSON.stringify(state));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }, { key: STORAGE_KEY, yesterday: singaporeToday(-1) });
    const dot = page.locator("nav.tab-strip a.tab-phone-only .tab-dot");
    await expect(dot).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Ask, 1 thing to do" })).toBeVisible();

    // Opening Ask shows it again and the dot clears.
    await page.getByRole("link", { name: "Ask, 1 thing to do" }).click();
    await expect(card(page, "OCBC 365 Card")).toBeVisible();
    await leaveAsk(page);
    await expect(page.locator("nav.tab-strip a.tab-phone-only .tab-dot")).toHaveCount(0);
  });

  test("with storage blocked every reminder shows and choosing Later does not break the page", async ({ page }) => {
    await page.addInitScript(() => {
      const blocked = () => { throw new DOMException("blocked", "SecurityError"); };
      const original = Storage.prototype.getItem;
      Storage.prototype.getItem = function getItem(key) {
        return key === "monies.reminders.v1" ? blocked() : original.call(this, key);
      };
      const originalSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function setItem(key, value) {
        return key === "monies.reminders.v1" ? blocked() : originalSet.call(this, key, value);
      };
    });
    await stubReminders(page, [cardBill, statement]);
    await openAsk(page);
    await expect(region(page).locator("article")).toHaveCount(2);
    await card(page, "OCBC 365 Card").getByRole("button", { name: "Later" }).click();
    await page.getByRole("dialog", { name: "Remind me later" }).getByRole("button", { name: /^Tomorrow/ }).click();
    await expect(region(page).getByText(/^Back on /)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  });
});

test.describe("To do in the docked Ask panel (1440 wide)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await reseedDemo(page);
    await setMoneyVisible(page, true);
  });

  async function openDock(page) {
    await page.goto("/summary?view=person-tim", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__MONIES_MAP_ROUTE_WORK__?.usable === true, null, { timeout: 60_000 });
    await page.getByRole("textbox", { name: "Ask", exact: true }).click();
    await expect(page.locator(".ask-dock .ask-thread")).toBeVisible({ timeout: 30_000 });
  }

  test("three cards and '1 more' in the panel; Later is a small menu under the button", async ({ page }) => {
    await stubReminders(page, [cardBill, statement, settleUp, price]);
    await openDock(page);
    const inDock = page.locator(".ask-dock").getByRole("region", { name: "To do", exact: true });
    await expect(inDock.locator("article")).toHaveCount(3);
    await expect(inDock.getByRole("button", { name: "1 more", exact: true })).toBeVisible();

    await inDock.locator("article", { hasText: "OCBC 365 Card" }).getByRole("button", { name: "Later" }).click();
    const menu = page.locator(".reminder-later-popover");
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("Remind me later");
    for (const label of ["Tomorrow", "In 3 days", "Next week", "Not for this statement"]) {
      await expect(menu.getByRole("button", { name: new RegExp(`^${label}`) })).toBeVisible();
    }
    await expect(page.locator(".note-dialog-overlay")).toHaveCount(0);
    await menu.getByRole("button", { name: /^Next week/ }).click();
    await expect(inDock.getByText(/^Back on Mon /)).toBeVisible();
    const state = await storedState(page);
    expect(new Date(`${state.items[statement.key].until}T00:00:00Z`).getUTCDay()).toBe(1);
  });

  test("a card's action opens the page beside the panel, and the Ask field's dot appears for a returning reminder and clears when it is seen", async ({ page }) => {
    await stubReminders(page, [cardBill, statement]);
    await openDock(page);
    const inDock = page.locator(".ask-dock").getByRole("region", { name: "To do", exact: true });
    await inDock.locator("article", { hasText: "OCBC 365 Card" }).getByRole("button", { name: "Later" }).click();
    await page.locator(".reminder-later-popover").getByRole("button", { name: /^Tomorrow/ }).click();
    await inDock.locator("article", { hasText: "UOB PRVI Miles" }).getByRole("button", { name: "Open card" }).click();
    await expect(page).toHaveURL(/\/entries\?.*entry_wallet=acct-uob/);
    await expect(page.locator(".ask-dock")).toBeVisible();

    // Close the panel; no dot while everything is seen or waiting.
    await page.getByRole("button", { name: "Close Ask" }).click();
    const field = page.locator(".ask-dock-field");
    await expect(field).toBeVisible();
    await expect(field.locator(".tab-dot")).toHaveCount(0);

    // A day goes by on this device: the dot is on the sparkle and the field's label says why.
    await page.evaluate(({ key, yesterday }) => {
      const state = JSON.parse(window.localStorage.getItem(key));
      for (const item of Object.values(state.items)) if (item.until) item.until = yesterday;
      window.localStorage.setItem(key, JSON.stringify(state));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    }, { key: STORAGE_KEY, yesterday: singaporeToday(-1) });
    await expect(field.locator(".ask-dock-field-dot")).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: "Ask, 1 thing to do" })).toBeVisible();

    // Opening Ask with it on show clears the dot.
    await page.getByRole("textbox", { name: "Ask, 1 thing to do" }).click();
    await expect(page.locator(".ask-dock").getByRole("region", { name: "To do", exact: true }).locator("article", { hasText: "OCBC 365 Card" })).toBeVisible();
    await page.getByRole("button", { name: "Close Ask" }).click();
    await expect(page.locator(".ask-dock-field")).toBeVisible();
    await expect(page.locator(".ask-dock-field .tab-dot")).toHaveCount(0);
  });

  test("with nothing to do the docked panel says Nothing needs you; the popup below 1,280 px says nothing", async ({ page }) => {
    await stubReminders(page, []);
    await openDock(page);
    const inDock = page.locator(".ask-dock").getByRole("region", { name: "To do", exact: true });
    await expect(inDock.getByText("Nothing needs you")).toBeVisible();

    await page.getByRole("button", { name: "Close Ask" }).click();
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.getByRole("textbox", { name: "Ask", exact: true }).click();
    await expect(page.locator(".ask-dock.is-popup .ask-thread")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await expect(page.locator(".ask-dock").getByRole("region", { name: "To do", exact: true })).toHaveCount(0);
  });

  test("the cards stay inside the panel and nothing reaches under it", async ({ page }) => {
    await stubReminders(page, [cardBill, statement, settleUp]);
    await openDock(page);
    const box = await page.locator(".ask-dock").boundingBox();
    const cards = page.locator(".ask-dock article.reminder-card");
    for (let index = 0; index < (await cards.count()); index += 1) {
      const rect = await cards.nth(index).boundingBox();
      expect(rect.x).toBeGreaterThanOrEqual(box.x);
      expect(rect.x + rect.width).toBeLessThanOrEqual(box.x + box.width + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  });
});

test("the real route answers the demo household with a list the screen can read", async ({ page }) => {
  await reseedDemo(page);
  const response = await page.request.get("/api/reminders?view=household");
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(Array.isArray(body.reminders)).toBe(true);
  expect(body.reminders.length).toBeLessThanOrEqual(20);
  expect(body.viewId).toBe("household");
  expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect((await page.request.post("/api/reminders", { data: {} })).status()).toBe(405);
});

// ---------------------------------------------------------------------------
// The To do kinds (owner decision, 2026-12-18).

const fixingStub = { key: "needs_fixing:transfers:abc", kind: "needs_fixing", group: "transfers", count: 2, clearPairCount: 0, findings: [{ id: "unmatched_transfer:a+b", evidenceKey: "k1" }, { id: "unmatched_transfer:c+d", evidenceKey: "k2" }] };
const filesStub = { key: "waiting_files:wf-3", kind: "waiting_files", count: 3, newestDate: singaporeToday(-1) };
const linksStub = { key: "split_links:abc", kind: "split_links", count: 2 };
const suggestionsStub = { key: "category_suggestions:abc", kind: "category_suggestions", count: 1 };
const scheduledStub = {
  key: "scheduled_check:acct-dbs:2026-10-20", kind: "scheduled_check", accountId: "acct-dbs", accountName: "DBS Multiplier", currency: "SGD",
  statementEndDate: "2026-09-30", shortMinor: 3000, firstShortDate: "2026-10-20", payees: ["Ifast Financial"]
};

// Opens every card in place when the list is longer than the phone shows.
async function showAll(page) {
  await expect(region(page).locator("article").first()).toBeVisible({ timeout: 30_000 });
  const more = region(page).getByRole("button", { name: /^\d+ more$/ });
  if (await more.count()) await more.click();
}

test.describe("the To do kinds @webkit", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
    await reseedDemo(page);
    await setMoneyVisible(page, true);
  });

  test("each new card's Open, Review and Open them go to the page that settles it", async ({ page }) => {
    await stubReminders(page, [scheduledStub, fixingStub, filesStub, linksStub, suggestionsStub]);
    const steps = [
      ["DBS Multiplier won't cover October's Ifast Financial payments", "Open", /\/summary/],
      ["2 transfers are missing their other side", "Open", /\/check/],
      ["3 bank files you sent are waiting", "Open them", /\/imports/],
      ["2 bank rows may already be on Splits", "Review", /\/splits\?.*split_mode=matches/],
      ["1 category suggestion to look at", "Review", /\/settings\?.*settings_section=categoryRules/]
    ];
    for (const [title, label, url] of steps) {
      await openAsk(page);
      await showAll(page);
      const target = card(page, title);
      await expect(target).toBeVisible();
      await target.getByRole("button", { name: label, exact: true }).click();
      await expect(page).toHaveURL(url);
    }
  });

  test("the cards read as the mock-up, with the waiting line last, uncounted, and the eyebrow counting the cards only", async ({ page }) => {
    await stubReminders(page, [fixingStub, filesStub, linksStub], { waitingOnBankCount: 1 });
    await openAsk(page);
    await expect(region(page).locator(".reminders-k")).toHaveText(/^To do\s*3$/);
    await showAll(page);
    await expect(card(page, "2 transfers are missing their other side")).toContainText("Money left one account and arrived in another. Linking keeps them out of spending.");
    await expect(card(page, "2 transfers are missing their other side").getByRole("button", { name: "This is fine" })).toBeVisible();
    await expect(card(page, "3 bank files you sent are waiting")).toContainText("Sent from your phone yesterday");
    await expect(card(page, "2 bank rows may already be on Splits")).toContainText("Check them before they're added twice");
    const waiting = region(page).locator(".reminders-waiting");
    await expect(waiting).toHaveText("Waiting on the bank: 1 card payment will fill in when its statement comes in.");
    await expect(waiting.locator("button, a")).toHaveCount(0);
    const isLast = await region(page).evaluate((node) => node.lastElementChild?.classList.contains("reminders-waiting"));
    expect(isLast).toBe(true);
  });

  test("when a To do read failed on the server, an empty list says nothing rather than Nothing needs you", async ({ page }) => {
    const current = await stubReminders(page, [], { todoIncomplete: true, waitingOnBankCount: 1 });
    await openAsk(page);
    await expect.poll(() => current.reads).toBeGreaterThan(0);
    await expect(region(page).getByText("Waiting on the bank: 1 card payment will fill in when its statement comes in.")).toBeVisible();
    await expect(page.getByText("Nothing needs you")).toHaveCount(0);
  });

  test("This is fine records the check page's choice for every problem on the card and the card goes", async ({ page }) => {
    const posted = [];
    await page.route("**/api/ledger-checkup/dismiss", async (route) => {
      posted.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    const current = await stubReminders(page, [fixingStub]);
    await openAsk(page);
    const fixing = card(page, "2 transfers are missing their other side");
    await expect(fixing).toBeVisible();
    // The server takes it away on the read after the save.
    current.reminders = [];
    await fixing.getByRole("button", { name: "This is fine" }).click();
    await expect(fixing).toHaveCount(0);
    await expect.poll(() => posted.length).toBe(2);
    expect(posted).toEqual(fixingStub.findings);
    await expect(region(page).getByText("Nothing needs you")).toBeVisible();
  });

  test("a This is fine hide lasts only until the next read: a card the server still has comes back without leaving Ask", async ({ page }) => {
    await page.route("**/api/ledger-checkup/dismiss", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) }));
    const current = await stubReminders(page, [fixingStub]);
    await openAsk(page);
    const fixing = card(page, "2 transfers are missing their other side");
    await expect(fixing).toBeVisible();
    const readsBefore = current.reads;
    await fixing.getByRole("button", { name: "This is fine" }).click();
    // The read after the save still has it (shown again on Check my books meanwhile).
    await expect.poll(() => current.reads).toBeGreaterThan(readsBefore);
    await expect(card(page, "2 transfers are missing their other side")).toBeVisible();
  });

  test("the scheduled check masks its amount with money hidden", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "false"));
    await stubReminders(page, [scheduledStub]);
    await openAsk(page);
    const text = await card(page, "DBS Multiplier won't cover").innerText();
    expect(text).toContain("••••");
    expect(text).not.toMatch(/\$\d/);
  });

  test("the Settings tab carries no badge: category suggestions are a To do now", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings?view=person-tim", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__MONIES_MAP_ROUTE_WORK__?.usable === true, null, { timeout: 60_000 });
    await page.goto("/summary?view=person-tim", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__MONIES_MAP_ROUTE_WORK__?.usable === true, null, { timeout: 60_000 });
    await expect(page.locator(".tab-badge")).toHaveCount(0);
    const settingsLinks = page.locator("a[href^='/settings']");
    for (let index = 0; index < (await settingsLinks.count()); index += 1) {
      expect(await settingsLinks.nth(index).getAttribute("href")).not.toContain("settings_section");
    }
  });
});

// On the real route: two transfers of Tim's, 10 days ago, are the same money
// moving between his own accounts and nothing else could be either side.
async function seedUnlinkedTransfer(page) {
  const amountMinor = 43_219;
  const accounts = [];
  for (const name of ["To do Everyday Account", "To do Savings Account"]) {
    const created = await postJson(page, "/api/accounts/create", { name, institution: "Synthetic Test Bank", kind: "bank", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false });
    accounts.push(created.accountId);
  }
  const entry = (fields) => postJson(page, "/api/entries/create", {
    categoryName: "Transfer", amountMinor, entryType: "transfer", ownershipType: "direct", ownerName: "Tim", ...fields
  });
  await entry({ date: singaporeToday(-10), description: "TO DO TRANSFER OUT", accountName: "To do Everyday Account", transferDirection: "out" });
  await entry({ date: singaporeToday(-9), description: "TO DO TRANSFER IN", accountName: "To do Savings Account", transferDirection: "in" });
}

async function transfersCard(page) {
  await openAsk(page);
  await showAll(page);
  return region(page).locator("article[data-reminder-kind='needs_fixing']");
}

test.describe("the transfers card on the real route @webkit", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
    await reseedDemo(page);
    await setMoneyVisible(page, true);
    await seedUnlinkedTransfer(page);
  });

  test("Link it opens Check my books' clear pairs dialog, saves through its command, and the card goes", async ({ page }) => {
    const fixing = await transfersCard(page);
    await expect(fixing).toContainText(/transfers? (is|are) missing (its|their) other side/);
    const before = (await (await page.request.get("/api/reminders?view=person-tim")).json()).reminders.find((item) => item.kind === "needs_fixing");
    expect(before.clearPairCount).toBeGreaterThanOrEqual(1);
    await fixing.getByRole("button", { name: /^Link (it|both|all \d+)$/ }).click();
    const dialog = page.getByRole("dialog", { name: /^Link \d+ clear pairs?$/ });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("To do Everyday Account");
    let reads = 0;
    page.on("request", (request) => {
      if (request.url().includes("/api/reminders")) reads += 1;
    });
    await dialog.getByRole("button", { name: /^Link \d+ pairs?$/ }).click();
    await expect(dialog.getByText(/^Linked \d+ pairs?\. 0 skipped\.$/)).toBeVisible();
    // The list is read once after the link, not again when the pages' refresh lands.
    await page.waitForTimeout(1_500);
    expect(reads).toBe(1);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(region(page).locator("article[data-reminder-kind='needs_fixing']")).toHaveCount(0);
    const after = (await (await page.request.get("/api/reminders?view=person-tim")).json()).reminders;
    expect(after.some((item) => item.kind === "needs_fixing")).toBe(false);
  });

  test("This is fine records the check page's own choice and the card stays away", async ({ page }) => {
    const fixing = await transfersCard(page);
    await fixing.getByRole("button", { name: "This is fine" }).click();
    await expect(region(page).locator("article[data-reminder-kind='needs_fixing']")).toHaveCount(0);
    await expect.poll(async () => (await (await page.request.get("/api/reminders?view=person-tim")).json()).reminders.some((item) => item.kind === "needs_fixing")).toBe(false);
    await openAsk(page);
    await showAll(page);
    await expect(region(page).locator("article[data-reminder-kind='needs_fixing']")).toHaveCount(0);
  });
});

// Phone fit check (docs/code-spec.md "Phone fit check") with every To do kind
// on the heavy household's long names.
test.describe("To do fits a phone @webkit", () => {
  for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
    test(`every kind fits at ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      await seedStressHousehold(page);
      await setMoneyVisible(page, true);
      const long = STRESS.wallets[0];
      await stubReminders(page, [
        { ...cardBill, accountName: STRESS.wallets[1] },
        { ...scheduledStub, accountName: long, payees: [STRESS.longShop] },
        { ...fixingStub, clearPairCount: 2 },
        filesStub,
        linksStub,
        { ...suggestionsStub, count: 12 },
        { ...statement, accountName: STRESS.wallets[3] },
        { ...monthClose, checks: monthClose.checks.map((check) => (check.id === "splits" ? { ...check, withName: STRESS.joyce } : check)) }
      ], { waitingOnBankCount: 3 });
      await openAsk(page);
      await showAll(page);
      await expect(region(page).locator("article")).toHaveCount(8);
      await expect(region(page).locator(".reminders-waiting")).toBeVisible();
      await expectFits(page);
    });
  }
});
