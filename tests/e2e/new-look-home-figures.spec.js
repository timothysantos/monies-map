import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { postJson, reseedDemo } from "./helpers";

// The figures under the new look's Home (owner decision, 2026-12-19;
// design.md "New look", "Home"): "this month" (spent, in, kept, Summary's
// lead for the Home's month), "the last 12 months" (the same three a line;
// the month's name opens it) and "coming up · subscriptions and bills"
// (Summary's Coming up by week, no total; a tap opens its sheet). Every
// amount opens the figure menu, and View entries totals the figure. The
// exact cents for every month and view are in tests/new-look-home-figures.test.mjs.

const PHONE = { width: 390, height: 844 };
const NEW_LOOK_KEY = "monies.newLook.v1";
const menu = (page) => page.locator("[data-figure-menu]");
const figures = (page) => page.locator("[data-home-figures]");
const section = (page, name) => page.locator(`[data-home-section='${name}']`);
const cents = (minor) => new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" }).format(minor / 100);
const whole = (minor) => new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(minor / 100);
const toMinor = (text) => Math.round(Number(text.replace(/[^0-9.-]/g, "")) * 100);

test.use({ hasTouch: true });

// The new look on (or off) for the whole test; money shown unless asked.
async function start(page, { on = true, size = PHONE, money = true, seed = reseedDemo } = {}) {
  await page.addInitScript(({ key, isOn, shown }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", String(shown));
    window.localStorage.setItem("monies-map:lead-view", "plan");
    if (isOn) window.localStorage.setItem(key, "on");
    else window.localStorage.removeItem(key);
  }, { key: NEW_LOOK_KEY, isOn: on, shown: money });
  await page.setViewportSize(size);
  await seed(page);
}

async function open(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 60_000 }).toBe(true);
}

async function openHome(page) {
  await open(page, "/summary");
  await expect(page.locator(".nl-home")).toBeVisible();
  await expect(section(page, "month")).toBeVisible({ timeout: 30_000 });
}

function monthsAgo(count) {
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Singapore" }));
  const at = new Date(now.getFullYear(), now.getMonth() - count, 1);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
}

// Two charges that come back every month (subscriptions-card.spec.js), so
// Coming up has something due.
async function addCharges(page, { tim = "Tim", joyce = "Joyce" } = {}) {
  for (let back = 4; back >= 1; back -= 1) {
    await postJson(page, "/api/entries/create", {
      date: `${monthsAgo(back)}-14`, description: "NETFLIX.COM 866-579-7172", accountName: "Citi Rewards", categoryName: "Entertainment",
      entryType: "expense", ownershipType: "direct", ownerName: joyce, amountMinor: 1998
    });
    await postJson(page, "/api/entries/create", {
      date: `${monthsAgo(back)}-22`, description: "SINGTEL MOBILE 81234567", accountName: "UOB One", categoryName: "Bills",
      entryType: "expense", ownershipType: "direct", ownerName: tim, amountMinor: back === 1 ? 4290 : 3890
    });
  }
}

test("this month is Summary's lead, the last 12 months a line each, and the top of the page is as it was", async ({ page, context }) => {
  // The classic Summary's lead first: Spent, Income and Saved.
  await start(page, { on: false });
  await open(page, "/summary");
  await expect(page.locator(".summary-lead-spent")).toBeVisible({ timeout: 30_000 });
  const summary = {
    spent: (await page.locator(".summary-lead-spent").innerText()).trim(),
    in: (await page.locator(".summary-support-pill[data-metric='income'] strong").innerText()).trim(),
    kept: (await page.locator(".summary-support-pill[data-metric='saved'] strong").innerText()).trim()
  };
  // Switch off: Summary draws none of Home's figures.
  await expect(figures(page)).toHaveCount(0);

  const home = await context.newPage();
  await start(home);
  await openHome(home);
  const month = section(home, "month");
  await expect(month.locator(".nl-figures-title")).toHaveText("this month");
  await expect(month.locator("dt")).toHaveText(["spent", "in", "kept"]);
  await expect(month.locator("[data-figure='spent'] [data-fig]")).toHaveText(summary.spent);
  await expect(month.locator("[data-figure='in'] [data-fig]")).toHaveText(summary.in);
  await expect(month.locator("[data-figure='kept'] [data-fig]")).toHaveText(summary.kept);
  // Home's calm top is still first: the month block, then the figures.
  const order = await home.locator(".nl-home").evaluate((root) => [...root.children].map((child) => child.className));
  expect(order[0]).toContain("nl-month-block");
  expect(order.at(-1)).toContain("nl-figures");

  const history = section(home, "history");
  await expect(history.locator(".nl-figures-title")).toHaveText("the last 12 months");
  const rows = history.locator(".nl-history-row");
  const count = await rows.count();
  expect(count).toBeGreaterThan(1);
  expect(count).toBeLessThanOrEqual(12);
  const months = await rows.evaluateAll((items) => items.map((item) => item.getAttribute("data-month")));
  expect(months).toEqual([...months].sort().reverse());
  // The top line is this month, in whole dollars.
  const top = rows.first();
  for (const key of ["spent", "in", "kept"]) {
    const exact = toMinor(summary[key]);
    await expect(top.locator(`[data-figure='${key}']`)).toHaveText(`${key} ${whole(exact)}`, { useInnerText: true });
  }
});

test("a figure opens its menu and View entries totals it; a history month opens that month", async ({ page }) => {
  await start(page);
  await openHome(page);
  const spent = section(page, "month").locator("[data-figure='spent'] [data-fig]");
  const text = (await spent.innerText()).trim();
  await spent.scrollIntoViewIfNeeded();
  await spent.click();
  await expect(menu(page).getByRole("button", { name: "View entries" })).toBeVisible();
  await expect(menu(page).getByRole("button", { name: "Open plan" })).toBeVisible();
  await menu(page).getByRole("button", { name: "View entries" }).click();
  await expect(page).toHaveURL(/\/entries\?.*entry_figure=spending/);
  await expect(page.locator(".entries-totals-lead .lsd-amount")).toHaveText(text, { timeout: 30_000 });

  // A line further down: its own month's figure, in whole dollars.
  await openHome(page);
  const row = section(page, "history").locator(".nl-history-row").nth(2);
  const rowMonth = await row.getAttribute("data-month");
  const kept = row.locator("[data-figure='kept']");
  const keptText = (await kept.innerText()).replace(/^kept\s*/, "").trim();
  await kept.scrollIntoViewIfNeeded();
  await kept.click();
  await menu(page).getByRole("button", { name: "View entries" }).click();
  await expect(page).toHaveURL(new RegExp(`entry_figure=kept.*month=${rowMonth}|month=${rowMonth}.*entry_figure=kept`));
  const total = (await page.locator(".entries-totals-lead .lsd-amount").innerText({ timeout: 30_000 })).trim();
  expect(whole(toMinor(total))).toBe(keptText);

  await openHome(page);
  const line = section(page, "history").locator(".nl-history-row").nth(1);
  const lineMonth = await line.getAttribute("data-month");
  await line.locator(".nl-history-month").scrollIntoViewIfNeeded();
  await line.locator(".nl-history-month").click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/month");
  expect(new URL(page.url()).searchParams.get("month")).toBe(lineMonth);
});

test("coming up lists Summary's next charges by week with no total and opens its sheet", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await addCharges(current); } });
  await openHome(page);
  const coming = section(page, "coming");
  await expect(coming).toBeVisible({ timeout: 30_000 });
  await expect(coming.locator(".nl-figures-title")).toHaveText("coming up · subscriptions and bills");
  await expect(coming.locator(".nl-coming-week-name").first()).toHaveText(/^(this week|next week|later)$/);
  const netflix = coming.locator("[data-coming^='NETFLIX COM|monthly']").first();
  await expect(netflix.locator(".nl-coming-amount")).toHaveText(cents(1998));
  await expect(netflix.locator(".nl-coming-day")).toHaveText(/^14 [A-Z][a-z]{2}$/);
  // Not figures, and no total (a total of what has not happened is a pace).
  await expect(coming.locator("[data-fig]")).toHaveCount(0);
  await expect(coming).not.toContainText(/about|if they come/i);

  await coming.locator(".nl-coming").scrollIntoViewIfNeeded();
  await coming.locator(".nl-coming").click();
  await expect.poll(() => new URL(page.url()).hash).toBe("#summary-coming");
  const sheet = page.getByRole("dialog");
  await expect(sheet.locator(".subs-card")).toBeVisible({ timeout: 30_000 });
  await expect(sheet.getByRole("tab", { name: "Coming up" })).toHaveAttribute("aria-selected", "true");
  await expect(sheet.locator("[data-coming^='NETFLIX COM|monthly']").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  await expect(section(page, "coming")).toBeVisible();
});

test("money hidden: every amount is dots, with no tone and no sign", async ({ page }) => {
  await start(page, { money: false, seed: async (current) => { await reseedDemo(current); await addCharges(current); } });
  await openHome(page);
  await expect(section(page, "coming")).toBeVisible({ timeout: 30_000 });
  const amounts = page.locator("[data-home-figures] :is([data-fig], .nl-coming-amount)");
  const texts = await amounts.evaluateAll((items) => items.map((item) => item.lastChild?.textContent?.trim() ?? ""));
  expect(texts.length).toBeGreaterThan(5);
  expect(new Set(texts)).toEqual(new Set(["••••"]));
  await expect(page.locator("[data-home-figures] :is(.money-in, .money-short, .money-out, .money-plan)")).toHaveCount(0);
  await expect(figures(page)).not.toContainText(/[-−+]\s*\$|over|overspent/i);
});

for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`Home's figures fit a ${size.width}x${size.height} phone with the heavy household`, async ({ page }) => {
    await start(page, { size, seed: async (current) => { await seedStressHousehold(current); await addCharges(current, { tim: STRESS.tim, joyce: STRESS.joyce }); } });
    await openHome(page);
    await expect(section(page, "coming")).toBeVisible({ timeout: 30_000 });
    for (const name of ["month", "history", "coming"]) {
      await section(page, name).scrollIntoViewIfNeeded();
      await expectFits(page, { root: "[data-home-figures]" });
    }
    await expectFits(page);
  });
}

test("desktop: the three sections sit under the top in one column, and fit", async ({ page }) => {
  await start(page, { size: { width: 1280, height: 900 }, seed: async (current) => { await reseedDemo(current); await addCharges(current); } });
  await openHome(page);
  await expect(section(page, "coming")).toBeVisible({ timeout: 30_000 });
  const boxes = await Promise.all(["month", "history", "coming"].map((name) => section(page, name).boundingBox()));
  expect(boxes[0].y).toBeLessThan(boxes[1].y);
  expect(boxes[1].y).toBeLessThan(boxes[2].y);
  const homeBox = await page.locator(".nl-home").boundingBox();
  for (const box of boxes) expect(box.x + box.width).toBeLessThanOrEqual(homeBox.x + homeBox.width + 1);
  await expectFits(page);
});
