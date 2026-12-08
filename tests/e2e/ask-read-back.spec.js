import { devices, expect, test } from "@playwright/test";

import { reseedDemo } from "./helpers";

// Ask on a phone while the person reads back (design.md "Ask conversation
// scroll"): a reply that lands while they have scrolled the conversation up
// leaves them where they are; with no scroll-up the conversation still moves
// to the news. The reply is held back on the network so there is time to
// scroll while Ask is waiting.

const iPhone = devices["iPhone 12 Pro"].viewport;
const MONTH = "2026-04";

async function send(page, text) {
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill(text);
  await message.press("Enter");
}

// Several questions and their answers, so the conversation scrolls.
async function fillConversation(page) {
  const thread = page.locator(".ask-thread");
  for (const question of ["how much did I spend on food", "how much did I spend on groceries", "how much did I spend on transport"]) {
    const before = await thread.locator(":scope > *").count();
    await send(page, question);
    await expect.poll(() => thread.locator(":scope > *").count(), { timeout: 30_000 }).toBeGreaterThan(before + 1);
  }
  await expect.poll(() => thread.evaluate((box) => box.scrollHeight - box.clientHeight)).toBeGreaterThan(400);
}

// Holds the next Ask request until `release` is called.
async function holdNextReply(page) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/ask/**", async (route) => {
    await held;
    await route.continue();
  });
  return () => release();
}

const threadTop = (page) => page.locator(".ask-thread").evaluate((box) => box.scrollTop);

test.describe("Ask while reading back", () => {
  test.use({ viewport: iPhone });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    await page.goto("/");
    await reseedDemo(page);
    await page.goto(`/ask?month=${MONTH}&view=person-tim`);
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible({ timeout: 60_000 });
    await fillConversation(page);
  });

  test("scrolled up while waiting: the reply lands and the conversation stays where the person is reading", async ({ page }) => {
    const thread = page.locator(".ask-thread");
    const release = await holdNextReply(page);
    const before = await thread.locator(":scope > *").count();
    await send(page, "how much did I spend on shopping");
    // Their own message is shown and scrolled to first.
    await expect.poll(() => thread.locator(":scope > *").count()).toBeGreaterThan(before);
    await page.waitForTimeout(600);
    const box = await thread.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -500);
    await expect.poll(() => thread.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeGreaterThan(200);
    const reading = await threadTop(page);

    release();
    await expect.poll(() => thread.locator(":scope > *").count(), { timeout: 30_000 }).toBeGreaterThan(before + 1);
    await page.waitForTimeout(800);
    expect(Math.abs((await threadTop(page)) - reading)).toBeLessThanOrEqual(2);
  });

  test("negative: not scrolled up, the reply still moves the conversation to the news", async ({ page }) => {
    const thread = page.locator(".ask-thread");
    const release = await holdNextReply(page);
    const before = await thread.locator(":scope > *").count();
    await send(page, "how much did I spend on shopping");
    await expect.poll(() => thread.locator(":scope > *").count()).toBeGreaterThan(before);
    await page.waitForTimeout(600);
    const waiting = await threadTop(page);

    release();
    await expect.poll(() => thread.locator(":scope > *").count(), { timeout: 30_000 }).toBeGreaterThan(before + 1);
    await expect.poll(() => threadTop(page)).not.toBe(waiting);
  });
});
