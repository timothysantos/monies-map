import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { expectFits } from "./fit-check.js";
import { seedStressHousehold } from "./fit-stress-fixture.js";

// Purchases from another app (DOMAIN.md "Assistant Intake", "Assistant Key",
// "Source Link"): Settings makes a key (shown once), lists it, stops it; a
// purchase sent with it shows in Entries marked "From a receipt · not
// checked" with its link back, and the marker goes once the person saves it.
// The phone fit check runs with the heavy household (fit-stress-fixture.js).
// Set ASSISTANT_INTAKE_SHOT_DIR to save the owner's screenshots.

const SHOT_DIR = process.env.ASSISTANT_INTAKE_SHOT_DIR ?? "";
const PHONES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }];
const LONG_LABEL = "Family receipt box and travel notebook";

async function shot(page, name) {
  if (SHOT_DIR) await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: false });
}

async function makeKey(page, name = "Laptop assistant") {
  const response = await page.request.post("/api/settings/assistant-keys/create", { data: { personId: "person-tim", name } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).key;
}

async function send(page, key, purchases) {
  const response = await page.request.post("/api/intake/purchases", {
    headers: { authorization: `Bearer ${key}`, "x-monies-nonce": randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
    data: { purchases }
  });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).results;
}

function todayInSingapore() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

async function openAssistantSection(page) {
  await page.goto("/settings?view=person-tim");
  await page.getByRole("button", { name: /Purchases from another app/ }).first().click({ timeout: 60_000 });
  await expect(page.locator("#settings-assistant-keys").getByText(/Another app, or an assistant on your computer/)).toBeVisible();
}

test("Settings makes a key shown once, lists it with its name, and stops it in two taps; it fits a phone", async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  await seedStressHousehold(page);
  for (const size of [{ width: 1440, height: 900 }, ...PHONES]) {
    await page.setViewportSize(size);
    await openAssistantSection(page);
    const section = page.locator("#settings-assistant-keys");
    await section.getByLabel("Name").fill(`Assistant ${size.width}`);
    await section.getByRole("button", { name: "Make a key" }).click();
    const made = section.locator("[data-assistant-made-key] input");
    await expect(made).toHaveValue(/^mm_ai_/);
    await expect(section.getByText("Copy this key now: it is not shown again.", { exact: false })).toBeVisible();
    await expect(section.locator(`[data-assistant-key="Assistant ${size.width}"]`)).toContainText("not used yet");
    if (size.width === 390 || size.width === 1440) await shot(page, `settings-key-${size.width}x${size.height}`);
    if (size.width < 760) await expectFits(page);
  }
  // Reopened, the key itself is never shown again; Stop asks once in place.
  await openAssistantSection(page);
  const section = page.locator("#settings-assistant-keys");
  await expect(section.locator("[data-assistant-made-key]")).toHaveCount(0);
  const row = section.locator('[data-assistant-key="Assistant 1440"]');
  await row.getByRole("button", { name: "Stop this key" }).click();
  await row.getByRole("button", { name: "Yes, stop it" }).click();
  await expect(section.getByRole("status")).toHaveText("Assistant 1440 is stopped. What it sent stays.");
  await expect(row).toHaveCount(0);
});

test("a purchase an assistant sent is marked in Entries, links back to its receipt, and loses the mark once saved", async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
  await seedStressHousehold(page);
  const origins = await page.request.post("/api/settings/assistant-keys/origins", { data: { origins: ["https://receipts.example"] } });
  expect(origins.ok()).toBeTruthy();
  const key = await makeKey(page);
  const day = todayInSingapore();
  const [result] = await send(page, key, [{
    clientId: "e2e-bakery-1",
    day,
    shop: "Blue Door Bakery and Neighbourhood Coffee Roasters",
    total: "23.40",
    currency: "SGD",
    paidWith: "UOB One",
    category: "food",
    items: [{ name: "Sourdough loaf", amount: "12.00" }, { name: "Flat white", amount: "6.40" }, { name: "Almond croissant", amount: "5.00" }],
    source: { label: LONG_LABEL, url: "https://receipts.example/p/bakery-0001#items" }
  }]);
  expect(result.outcome).toBe("saved");

  for (const size of [{ width: 1440, height: 900 }, ...PHONES]) {
    await page.setViewportSize(size);
    await page.goto(`/entries?view=household&month=${day.slice(0, 7)}&editing_entry=${result.entryId}`);
    const editor = page.locator(".entry-edit-card").first();
    await expect(editor.getByText(`From ${LONG_LABEL} · not checked`)).toBeVisible({ timeout: 60_000 });
    const link = editor.getByRole("link", { name: `Open receipt in ${LONG_LABEL}` });
    await expect(link).toHaveAttribute("href", "https://receipts.example/p/bakery-0001#items");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    if (size.width === 390 || size.width === 1440) await shot(page, `entry-marked-${size.width}x${size.height}`);
    if (size.width < 760) await expectFits(page);
  }

  // Checked by the person: Save is open with nothing changed (saving it as
  // it is is the check), and the mark goes (the link stays).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/entries?view=household&month=${day.slice(0, 7)}&editing_entry=${result.entryId}`);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeEnabled({ timeout: 60_000 });
  const saved = page.waitForResponse((response) => response.url().includes("/api/entries/update") && response.request().method() === "POST");
  await save.click();
  expect((await saved).ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/entries?view=household&month=${day.slice(0, 7)}&editing_entry=${result.entryId}`);
  const editor = page.locator(".entry-edit-card").first();
  await expect(editor.getByRole("link", { name: `Open receipt in ${LONG_LABEL}` })).toBeVisible({ timeout: 60_000 });
  await expect(editor.getByText(`From ${LONG_LABEL} · not checked`)).toHaveCount(0);
});

test("Settings lists the trips another app linked, and unlinks one in two taps, keeping the trip", async ({ page }) => {
  test.setTimeout(180_000);
  await seedStressHousehold(page);
  const key = await makeKey(page);
  const started = await page.request.post("/api/intake/trips", {
    headers: { authorization: `Bearer ${key}`, "x-monies-nonce": randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
    data: { operation: "start", senderTripId: "app-trip-2031-spring", name: "Spring in the hills and the old harbour town", startDay: "2031-03-04", endDay: "2031-03-12" }
  });
  expect(started.ok(), await started.text()).toBeTruthy();
  for (const size of [...PHONES, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    await openAssistantSection(page);
    const row = page.locator('[data-linked-trip="app-trip-2031-spring"]');
    await expect(row).toContainText("Spring in the hills and the old harbour town");
    await expect(row).toContainText("Its name and days follow the other app");
    await expect(row).not.toContainText("app-trip-2031-spring");
    if (size.width < 760) await expectFits(page);
    if (size.width === 390 || size.width === 1440) await shot(page, `settings-linked-trip-${size.width}x${size.height}`);
  }
  const row = page.locator('[data-linked-trip="app-trip-2031-spring"]');
  await row.getByRole("button", { name: "Stop following" }).click();
  await row.getByRole("button", { name: "Yes, stop" }).click();
  await expect(page.locator("#settings-assistant-keys").getByRole("status")).toHaveText("Spring in the hills and the old harbour town no longer follows the other app. It stays in Monies Map with everything on it.");
  const tripsNow = await (await page.request.get("/api/trip-events")).json();
  expect(tripsNow.tripEvents.some((trip) => trip.name === "Spring in the hills and the old harbour town")).toBe(true);
});
