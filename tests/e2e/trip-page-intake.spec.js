import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { expectFits } from "./fit-check.js";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture.js";
import { gotoPageAfterApi, postJson } from "./helpers";

// A trip page's lines for purchases another app sent that were not saved
// (DOMAIN.md "Assistant Intake", "Trip page"), and the trip's own link back:
// one plain line per reason with its one action, "Open receipt in {label}"
// on a line that has a link, "Open in {label}" in the header, and a generic
// line for a reason the page has no words for. Phone fit-checked with the
// heavy household and a long label. Set TRIP_INTAKE_SHOT_DIR to save shots.

const SHOT_DIR = process.env.TRIP_INTAKE_SHOT_DIR ?? "";
const LONG_LABEL = "Family receipt box and travel notebook";
const TRIP_URL = "https://receipts.example/trips/bali-lombok";
const PHONES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }];

const tripPage = (page) => page.locator("[data-trip-page]");
const look = (page) => page.locator('[data-trip-card="look"]');

async function shot(page, name) {
  if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: false });
}

async function send(page, key, purchases) {
  const response = await page.request.post("/api/intake/purchases", {
    headers: { authorization: `Bearer ${key}`, "x-monies-nonce": randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
    data: { purchases }
  });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).results;
}

// The heavy household and its long-named trip, with one purchase saved (it
// keeps the trip's link) and three kept as needs a look: two entries could
// be it, a deciding field marked unsure, and Tim has no cash wallet.
async function seedIntakeTrip(page) {
  const { tripEvent } = await seedStressHousehold(page);
  const origins = await page.request.post("/api/settings/assistant-keys/origins", { data: { origins: ["https://receipts.example"] } });
  expect(origins.ok(), await origins.text()).toBeTruthy();
  const made = await page.request.post("/api/settings/assistant-keys/create", { data: { personId: "person-tim", name: "Laptop assistant" } });
  expect(made.ok(), await made.text()).toBeTruthy();
  const { key } = await made.json();
  for (const accountName of ["UOB One", "UOB Lady's"]) {
    await postJson(page, "/api/entries/create", { date: STRESS.today, description: "Tide Kiosk", accountName, categoryName: "Other", amountMinor: 900, entryType: "expense", ownershipType: "direct", ownerName: STRESS.tim });
  }
  // A fresh id per seed: the intake keeps its records across a demo reseed.
  const run = randomUUID().slice(0, 8);
  const source = (name) => ({ label: LONG_LABEL, url: `https://receipts.example/p/${name}` });
  const results = await send(page, key, [
    { clientId: `e2e-saved-${run}`, day: STRESS.today, shop: "Harbour Fish Market", total: "25.00", currency: "SGD", paidWith: "UOB One", category: "food", trip: STRESS.trip, source: source("fish"), tripSource: { label: LONG_LABEL, url: TRIP_URL } },
    { clientId: `e2e-several-${run}`, day: STRESS.today, shop: "Tide Kiosk", total: "9.00", currency: "SGD", trip: STRESS.trip, source: source("kiosk") },
    { clientId: `e2e-unsure-${run}`, day: STRESS.today, shop: STRESS.noSpaceShop, total: "31.00", currency: "SGD", unsure: ["total"], trip: STRESS.trip, source: source("unsure") },
    { clientId: `e2e-wallet-${run}`, day: STRESS.today, shop: STRESS.longShop, total: "18.50", currency: "SGD", paidWith: "cash", trip: STRESS.trip }
  ]);
  expect(results.map((result) => result.outcome), JSON.stringify(results)).toEqual(["saved", "needs_a_look", "needs_a_look", "needs_a_look"]);
  return tripEvent;
}

async function openTrip(page, tripEvent) {
  await gotoPageAfterApi(page, `/trips/${tripEvent.id}?view=household&month=${STRESS.month}`, "/api/trip-page", () => tripPage(page));
  await expect(look(page)).toBeVisible();
  const more = look(page).getByRole("button", { name: /^Show all/ });
  if (await more.count()) await more.click();
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("each purchase kept has one plain line and one way to fix it, with its link; the trip has its own link", async ({ page }) => {
    test.setTimeout(240_000);
    const tripEvent = await seedIntakeTrip(page);
    await openTrip(page, tripEvent);
    const lines = look(page).locator('[data-trip-look="receipt_unsure"]');
    await expect(lines).toHaveCount(3);

    // The header's quiet link, in a new tab and told nothing about this page.
    const header = tripPage(page).locator(".trip-page-source a");
    await expect(header).toHaveText(`Open in ${LONG_LABEL}`);
    await expect(header).toHaveAttribute("href", TRIP_URL);
    await expect(header).toHaveAttribute("target", "_blank");
    await expect(header).toHaveAttribute("rel", "noopener noreferrer");

    // Two entries could be it.
    const several = lines.filter({ hasText: "Tide Kiosk" });
    await expect(several).toContainText(`A purchase was sent from ${LONG_LABEL}, but two payments could be it.`);
    const link = several.getByRole("link", { name: `Open receipt in ${LONG_LABEL}` });
    await expect(link).toHaveAttribute("href", "https://receipts.example/p/kiosk");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");

    // Marked unsure: the line says what to do, and there is nothing in the app to press.
    const unsure = lines.filter({ hasText: STRESS.noSpaceShop });
    await expect(unsure).toContainText(`A purchase was sent from ${LONG_LABEL}, but part of it was marked unsure, so it wasn't saved. Send it again once it is checked.`);
    await expect(unsure.getByRole("button")).toHaveCount(0);
    await expect(unsure.getByRole("link", { name: `Open receipt in ${LONG_LABEL}` })).toHaveAttribute("href", "https://receipts.example/p/unsure");

    // No cash wallet, and no link on this one.
    const wallet = lines.filter({ hasText: STRESS.longShop });
    await expect(wallet).toContainText("A purchase was sent from another app, but there is no cash wallet to put it on.");
    await expect(wallet.getByRole("link")).toHaveCount(0);
    await shot(page, "trip-needs-a-look-1440x900");

    // See them: exactly the two entries, off any trip filter.
    await several.getByRole("button", { name: /^See them:/ }).click();
    await expect(page).toHaveURL(/\/entries\?.*entry_id=.*entry_id=/);
    expect(page.url()).not.toContain("entry_trip");
    await expect(page.locator(".entry-row")).toHaveCount(2, { timeout: 60_000 });
    await page.goBack();

    // Choose a cash wallet: Payment ways, open.
    await expect(look(page)).toBeVisible();
    const more = look(page).getByRole("button", { name: /^Show all/ });
    if (await more.count()) await more.click();
    await look(page).locator('[data-trip-look="receipt_unsure"]').filter({ hasText: STRESS.longShop }).getByRole("button", { name: /^Choose a cash wallet:/ }).click();
    await expect(page).toHaveURL(/\/settings\?settings_section=paymentWays/);
    await expect(page.locator("#settings-payment-ways").getByText("Tim", { exact: false }).first()).toBeVisible({ timeout: 60_000 });
  });

  test("a reason the page has no words for is a generic line, not nothing", async ({ page }) => {
    test.setTimeout(240_000);
    const tripEvent = await seedIntakeTrip(page);
    await page.route("**/api/trip-page?trip=*", async (route) => {
      if (route.request().url().includes("&day=")) return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      body.tripPage.needsLook = [{ reason: "made_up_later", id: "x-1", date: STRESS.today, name: "Pier Cafe" }, ...(body.tripPage.needsLook ?? [])];
      return route.fulfill({ response, json: body });
    });
    await openTrip(page, tripEvent);
    const generic = look(page).locator('[data-trip-look="unknown"]');
    await expect(generic).toHaveCount(1);
    await expect(generic).toContainText("Pier Cafe");
    await expect(generic).toContainText("This needs a look.");
    await generic.getByRole("button", { name: /^Open Entries:/ }).click();
    await expect(page).toHaveURL(/\/entries\?/);
    // The page may still be reading the trip as it leaves: let that go.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("an ordinary trip has no link and no receipt line", async ({ page }) => {
    await seedStressHousehold(page);
    const { tripEvent } = await (await page.request.get("/api/trip-events")).json().then((body) => ({ tripEvent: body.tripEvents[0] }));
    await gotoPageAfterApi(page, `/trips/${tripEvent.id}?view=household&month=${STRESS.month}`, "/api/trip-page", () => tripPage(page));
    await expect(tripPage(page).locator("[data-source-link]")).toHaveCount(0);
    await expect(tripPage(page).locator('[data-trip-look="receipt_unsure"]')).toHaveCount(0);
  });
});

for (const viewport of PHONES) {
  test.describe(`fit ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true });

    test("the trip's link and the receipt lines fit with a long label", async ({ page }) => {
      test.setTimeout(240_000);
      const tripEvent = await seedIntakeTrip(page);
      await openTrip(page, tripEvent);
      await expect(look(page).locator('[data-trip-look="receipt_unsure"]')).toHaveCount(3);
      await expect(tripPage(page).locator(".trip-page-source a")).toBeVisible();
      if (viewport.width === 390) await shot(page, "trip-needs-a-look-390x844");
      await expectFits(page, { root: "[data-trip-page]" });
    });
  });
}
