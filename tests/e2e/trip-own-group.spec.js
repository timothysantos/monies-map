import { devices, expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check.js";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture.js";
import { gotoPageAfterApi, postJson, reseedDemo } from "./helpers";

// The New trip sheet's "Its own Splits group" and the Trips & events rows
// that name the group a trip follows. Demo household (two people), then the
// heavy fit household at phone sizes.

const MONTH = "2026-05";
const SHOTS = process.env.TRIP_GROUP_SHOTS ?? "";
const { defaultBrowserType: _browser, viewport: _viewport, ...iPhone13 } = devices["iPhone 13"];

const sheet = (page) => page.getByRole("dialog", { name: "Trips & events" });
const newSheet = (page) => page.locator("[data-trip-edit-sheet]");
const groupSelect = (page) => newSheet(page).locator('[data-trip-field="split-group"]');
const tripsGroupNames = async (page) => (await (await page.request.get("/api/trip-events?with=split-groups")).json()).splitGroups.map((group) => group.name);

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("New trip starts with its own Splits group; saving makes both, and its row names the group", async ({ page }) => {
    await reseedDemo(page);
    await gotoPageAfterApi(page, `/entries?view=household&month=${MONTH}`, "/api/entries-page", () => page.locator(".entry-row").first());
    await page.locator("[data-trip-filter]").click();
    await page.locator("[data-trip-new]").click();
    await expect(groupSelect(page)).toHaveValue("own");
    await expect(groupSelect(page).locator("option:checked")).toHaveText("Its own Splits group");
    const hint = newSheet(page).locator("[data-trip-own-group-hint]");
    await expect(hint).toHaveText("Shared costs on this trip are kept apart and settled on their own.");
    await newSheet(page).locator('[data-trip-field="name"]').fill("Japan trip");
    await shot(page, "after-new-sheet-desktop");
    await newSheet(page).getByRole("button", { name: "Save" }).click();
    await expect(newSheet(page)).toHaveCount(0);
    expect(await tripsGroupNames(page)).toContain("Japan trip");

    await page.locator("[data-trip-filter]").click();
    const row = page.locator('[data-trip-sheet-row="Japan trip"]');
    await expect(row.locator("[data-trip-sheet-group]")).toHaveText("Splits: Japan trip");
    await shot(page, "after-list-row-desktop");
  });

  test("choosing No link hides the line and makes no group; a trip with no group shows no Splits line", async ({ page }) => {
    await reseedDemo(page);
    const before = await (async () => (await tripsGroupNames(page)).length)();
    await gotoPageAfterApi(page, `/entries?view=household&month=${MONTH}`, "/api/entries-page", () => page.locator(".entry-row").first());
    await page.locator("[data-trip-filter]").click();
    await page.locator("[data-trip-new]").click();
    await groupSelect(page).selectOption("");
    await expect(newSheet(page).locator("[data-trip-own-group-hint]")).toHaveCount(0);
    await newSheet(page).locator('[data-trip-field="name"]').fill("Day out");
    await newSheet(page).getByRole("button", { name: "Save" }).click();
    await expect(newSheet(page)).toHaveCount(0);
    expect((await tripsGroupNames(page)).length).toBe(before);
    await page.locator("[data-trip-filter]").click();
    await expect(page.locator('[data-trip-sheet-row="Day out"]')).toBeVisible();
    await expect(page.locator('[data-trip-sheet-row="Day out"] [data-trip-sheet-group]')).toHaveCount(0);
  });

  test("a group that already has the trip's name: the chooser switches to it and says so, and saving uses it", async ({ page }) => {
    await reseedDemo(page);
    const made = await postJson(page, "/api/splits/groups/create", { name: "Bali trip", currency: "SGD", expenseSource: "mixed" });
    const groupsBefore = (await tripsGroupNames(page)).length;
    await gotoPageAfterApi(page, `/entries?view=household&month=${MONTH}`, "/api/entries-page", () => page.locator(".entry-row").first());
    await page.locator("[data-trip-filter]").click();
    await page.locator("[data-trip-new]").click();
    await newSheet(page).locator('[data-trip-field="name"]').fill("bali Trip");
    await expect(groupSelect(page).locator("option:checked")).toHaveText('Link "Bali trip" splits');
    await expect(newSheet(page).locator("[data-trip-group-exists]")).toHaveText("There is already a Splits group called Bali trip, so this trip will use it. Make a separate one");
    await expect(newSheet(page).getByRole("alert")).toHaveCount(0);
    await shot(page, "after-group-exists-desktop");
    await newSheet(page).getByRole("button", { name: "Save" }).click();
    await expect(newSheet(page)).toHaveCount(0);
    const trips = (await (await page.request.get("/api/trip-events")).json()).tripEvents;
    expect(trips.find((trip) => trip.name === "bali Trip")?.splitGroupId).toBe(made.groupId);
    expect((await tripsGroupNames(page)).length).toBe(groupsBefore);
  });

  test("a group of the name is there, and the person makes a separate one: it gets the trip's month and year", async ({ page }) => {
    await reseedDemo(page);
    await postJson(page, "/api/splits/groups/create", { name: "Bali trip", currency: "SGD", expenseSource: "mixed" });
    await gotoPageAfterApi(page, `/entries?view=household&month=${MONTH}`, "/api/entries-page", () => page.locator(".entry-row").first());
    await page.locator("[data-trip-filter]").click();
    await page.locator("[data-trip-new]").click();
    await newSheet(page).locator('[data-trip-field="name"]').fill("Bali trip");
    await newSheet(page).locator("[data-trip-separate-group]").click();
    await expect(groupSelect(page)).toHaveValue("own");
    const hint = newSheet(page).locator("[data-trip-own-group-hint]");
    await expect(hint).toContainText(/A separate Splits group called Bali trip \(\w{3} \d{4}\) will be made for this trip\./);
    await shot(page, "after-separate-group-desktop");
    // And back again.
    await newSheet(page).locator("[data-trip-use-existing-group]").click();
    await expect(newSheet(page).locator("[data-trip-group-exists]")).toBeVisible();
    await newSheet(page).locator("[data-trip-separate-group]").click();
    await newSheet(page).getByRole("button", { name: "Save" }).click();
    await expect(newSheet(page)).toHaveCount(0);
    const names = await tripsGroupNames(page);
    expect(names.filter((name) => name === "Bali trip")).toHaveLength(1);
    expect(names.some((name) => /^Bali trip \(\w{3} \d{4}\)$/.test(name))).toBe(true);
  });

  test("changing a trip that follows a group shows that group, not the own-group choice", async ({ page }) => {
    await reseedDemo(page);
    await postJson(page, "/api/trip-events/save", { name: "Japan trip", ownSplitsGroup: true });
    await gotoPageAfterApi(page, `/entries?view=household&month=${MONTH}`, "/api/entries-page", () => page.locator(".entry-row").first());
    await page.locator("[data-trip-filter]").click();
    await page.locator('[data-trip-sheet-row="Japan trip"]').click();
    await page.locator("[data-trip-change]").click();
    await expect(newSheet(page)).toHaveAttribute("data-trip-edit-sheet", "change");
    await expect(groupSelect(page).locator("option:checked")).toHaveText('Link "Japan trip" splits');
    await expect(groupSelect(page).locator('option[value="own"]')).toHaveCount(0);
    await expect(newSheet(page).locator("[data-trip-own-group-hint]")).toHaveCount(0);
  });
});

test.describe("phone fit", () => {
  test.use({ ...iPhone13, viewport: { width: 375, height: 557 } });

  test.beforeEach(async ({ page }) => {
    test.setTimeout(240_000);
    await fakeKeyboard(page);
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    await seedStressHousehold(page);
  });

  test("the New trip sheet and a Trips & events row naming a long group fit, keyboard down and up", async ({ page }) => {
    const groups = (await (await page.request.get("/api/trip-events?with=split-groups")).json()).splitGroups;
    const longGroup = groups.find((group) => group.name === STRESS.group);
    await postJson(page, "/api/trip-events/save", { name: "Lombok", splitGroupId: longGroup.id });
    const phones = [
      { width: 320, height: 568, keyboard: 260 },
      { width: 375, height: 557, keyboard: 291 },
      { width: 390, height: 844, keyboard: 336 }
    ];
    await page.goto(`/entries?view=household&month=${STRESS.month}`);
    await expect(page.locator(".entry-row").first()).toBeVisible({ timeout: 60_000 });
    await page.locator(".entries-totals .lsd-rows").getByRole("button", { name: /^Filters/ }).click();
    await page.getByRole("dialog", { name: "View and scope" }).locator("[data-trip-filter]").click();
    await expect(sheet(page).locator('[data-trip-sheet-row="Lombok"] [data-trip-sheet-group]')).toHaveText(`Splits: ${STRESS.group}`);
    for (const phone of phones) {
      await page.setViewportSize({ width: phone.width, height: phone.height });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(phone.width);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expectFits(page, { ignore: [".entry-row-category-button"] });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, "after-list-row-phone");
    await page.locator("[data-trip-new]").click();
    await expect(groupSelect(page)).toHaveValue("own");
    await newSheet(page).locator('[data-trip-field="name"]').fill(STRESS.trip.slice(0, 30));
    await newSheet(page).locator('[data-trip-field="name"]').blur();
    await shot(page, "after-new-sheet-phone");
    for (const phone of phones) {
      await page.setViewportSize({ width: phone.width, height: phone.height });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(phone.width);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expectFits(page, { ignore: [".entry-row-category-button"] });
      await newSheet(page).locator('[data-trip-field="name"]').focus();
      await setKeyboard(page, phone.keyboard);
      // The form is a column of fields, not a list to choose from: with the
      // keyboard up only the focused field has to stay in sight.
      await expectFits(page, { ignore: [".entry-row-category-button"], notChoosers: [".trip-form"], mustSee: [":focus"] });
      await setKeyboard(page, 0);
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    }
  });
});

test.describe("phone fit: a group of the name already there", () => {
  test.use({ ...iPhone13, viewport: { width: 375, height: 557 } });

  test("the line saying the trip will use it, and the separate-group line, fit at phone sizes with the keyboard up", async ({ page }) => {
    test.setTimeout(240_000);
    await fakeKeyboard(page);
    await seedStressHousehold(page);
    const longName = "Bali and Lombok family holiday with grandparents, cousins";
    await postJson(page, "/api/splits/groups/create", { name: longName, currency: "SGD", expenseSource: "mixed" });
    await page.goto(`/entries?view=household&month=${STRESS.month}`);
    await expect(page.locator(".entry-row").first()).toBeVisible({ timeout: 60_000 });
    await page.locator(".entries-totals .lsd-rows").getByRole("button", { name: /^Filters/ }).click();
    await page.getByRole("dialog", { name: "View and scope" }).locator("[data-trip-filter]").click();
    await page.locator("[data-trip-new]").click();
    await newSheet(page).locator('[data-trip-field="name"]').fill(longName);
    await expect(newSheet(page).locator("[data-trip-group-exists]")).toBeVisible();
    const phones = [
      { width: 320, height: 568, keyboard: 260 },
      { width: 375, height: 557, keyboard: 291 },
      { width: 390, height: 844, keyboard: 336 }
    ];
    for (const line of ["[data-trip-group-exists]", "[data-trip-own-group-hint]"]) {
      if (line === "[data-trip-own-group-hint]") await newSheet(page).locator("[data-trip-separate-group]").click();
      await expect(newSheet(page).locator(line)).toBeVisible();
      for (const phone of phones) {
        await page.setViewportSize({ width: phone.width, height: phone.height });
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(phone.width);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await newSheet(page).locator(line).scrollIntoViewIfNeeded();
        await expectFits(page, { ignore: [".entry-row-category-button"] });
        await newSheet(page).locator('[data-trip-field="name"]').focus();
        await setKeyboard(page, phone.keyboard);
        await expectFits(page, { ignore: [".entry-row-category-button"], notChoosers: [".trip-form"], mustSee: [":focus"] });
        await setKeyboard(page, 0);
        await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
      }
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${line.includes("exists") ? "after-group-exists-phone" : "after-separate-group-phone"}.png` });
    }
  });
});
