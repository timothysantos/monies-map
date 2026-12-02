import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { expectFits } from "./fit-check.js";
import { seedStressHousehold, STRESS } from "./fit-stress-fixture.js";

// Check my books lists purchases another app sent that need a look and are on
// no trip (DOMAIN.md "Assistant Intake"; one on a trip shows on its trip
// page): the trip page's own line and action, in Worth checking, counted in
// the summary. Heavy household, phone sizes. CHECK_SENT_SHOT_DIR saves the
// owner's screenshots.

const SHOT_DIR = process.env.CHECK_SENT_SHOT_DIR ?? "";
const SIZES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }, { width: 1440, height: 900 }];
const LABEL = "Family receipt box and travel notebook";

function dayBefore(isoDay) {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

async function send(page, key, purchases) {
  const response = await page.request.post("/api/intake/purchases", {
    headers: { authorization: `Bearer ${key}`, "x-monies-nonce": randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
    data: { purchases }
  });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).results;
}

test("a purchase another app sent that needs a look and is on no trip shows in Check my books with the trip page's line and action, and fits a phone", async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  await seedStressHousehold(page);
  expect((await page.request.post("/api/settings/assistant-keys/origins", { data: { origins: ["https://receipts.example"] } })).ok()).toBe(true);
  const made = await (await page.request.post("/api/settings/assistant-keys/create", { data: { personId: "person-tim", name: "Laptop assistant" } })).json();
  // The day before the stress household's trip starts (it runs from the 1st
  // of this month to today), so the purchases are on no trip.
  const day = dayBefore(`${STRESS.month}-01`);
  const results = await send(page, made.key, [
    { clientId: "sent-unsure", day, shop: STRESS.longShop, total: "12.00", currency: "SGD", unsure: ["total"], source: { label: LABEL, url: "https://receipts.example/p/1" } },
    { clientId: "sent-cash", day, shop: "Night Market Satay Stall", total: "8.00", currency: "SGD", paidWith: "cash", paidBy: "unknown" }
  ]);
  expect(results.map((result) => result.outcome)).toEqual(["needs_a_look", "needs_a_look"]);

  const answered = page.waitForResponse((response) => response.url().includes("/api/ledger-checkup") && response.request().method() === "GET");
  await page.goto("/check?view=household");
  await answered;
  const group = page.locator('[data-group="check:sent"]');
  await expect(group).toBeVisible({ timeout: 60_000 });
  await expect(group.getByRole("heading", { name: /Purchases from another app that need a look/ })).toBeVisible();
  const unsure = group.locator(".check-item").filter({ hasText: STRESS.longShop.slice(0, 30) });
  await expect(unsure).toContainText(`A purchase was sent from ${LABEL}, but part of it was marked unsure, so it wasn't saved. Send it again once it is checked.`);
  await expect(unsure).toContainText("It is fixed where it was sent from, not here.");
  const cash = group.locator(".check-item").filter({ hasText: "Night Market Satay Stall" });
  await expect(cash).toContainText("A purchase was sent from another app, but there is no cash wallet to put it on.");
  await expect(page.locator("#check-summary-title")).toContainText("worth checking");

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await group.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (size.width < 760) await expectFits(page);
    if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, `check-sent-${size.width}x${size.height}.png`) });
  }

  // Its one action is the trip page's: a missing cash wallet opens Payment ways.
  await page.setViewportSize({ width: 390, height: 844 });
  await cash.getByRole("button", { name: /Choose a cash wallet/ }).click();
  await expect(page).toHaveURL(/\/settings\?settings_section=paymentWays/);
});
