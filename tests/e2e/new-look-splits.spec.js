import { expect, test } from "@playwright/test";

import { expectFits, expectShortcutClear, fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { loadSplitsPage, postJson, reseedDemo } from "./helpers";

// The new look's Splits and trip pages (design.md "New look", "Splits and
// trips"), with Settings' "Try the new look" on: the same Splits route and
// trip page restyled in the calm style (new-look-splits.css), so the
// existing controls still do what they did. Splits sits on the page, not the
// Splits orange; its balance is one heavy figure in its money tone as text;
// the old head's "Splits" and "Viewing splits for …" step aside because the
// shell names the page and the person; Settle up and the sheet's save are
// the one Splits-orange fill. With money hidden nothing carries a tone.

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const PHONES = [
  { width: 320, height: 568, keyboard: 260 },
  { width: 375, height: 557, keyboard: 291 },
  { width: 390, height: 844, keyboard: 336 }
];
const NEW_LOOK_KEY = "monies.newLook.v1";
const SPLITS_URL = "/splits?view=person-tim&month=2025-10&split_group=split-group-none";

test.use({ hasTouch: true });

async function start(page, { size = PHONE, newLook = true, moneyShown = true, seed = reseedDemo } = {}) {
  await page.addInitScript(({ key, on, shown }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    if (on) window.localStorage.setItem(key, "on");
    else window.localStorage.removeItem(key);
  }, { key: NEW_LOOK_KEY, on: newLook, shown: moneyShown });
  await page.setViewportSize(size);
  await page.goto("/");
  return seed(page);
}

async function openSplits(page, url = SPLITS_URL) {
  await page.goto(url);
  await expect(page.locator("article.panel-splits .splits-lead")).toBeVisible({ timeout: 60_000 });
}

const style = (locator, property) => locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
const tokenColour = (page, token) => page.evaluate((name) => {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}, token);

async function seedTrip(page) {
  const make = (description, date, amountMinor, extra = {}) => postJson(page, "/api/entries/create", {
    date, description, accountName: "UOB One", categoryName: "Travel", amountMinor, entryType: "expense", ownershipType: "direct", ownerName: "Tim", ...extra
  }).then((body) => body.entryId);
  const ids = [
    await make("LOTTE HOTEL SEOUL", "2026-05-13", 119_820),
    await make("GWANGJANG MARKET", "2026-05-14", 3_680, { categoryName: "Food & Drinks", ownerName: "Joyce" })
  ];
  await postJson(page, "/api/splits/expenses/from-entry", { entryId: ids[0], splitGroupId: null, splitBasisPoints: 5000 });
  const { tripEvent } = await postJson(page, "/api/trip-events/save", { name: "Seoul trip", startDate: "2026-05-13", endDate: "2026-05-19", currency: "KRW" });
  await postJson(page, "/api/trip-events/entries/set", { entryIds: ids, tripEventId: tripEvent.id });
  return tripEvent;
}

for (const size of [PHONE, { width: 320, height: 568 }]) {
  test(`the scroll shortcut covers neither the group bar nor the foot at ${size.width}x${size.height}`, async ({ page }) => {
    // A dozen more splits, so the page is long enough for the shortcut.
    await start(page, {
      size,
      seed: async (current) => {
        await reseedDemo(current);
        for (let index = 0; index < 12; index += 1) {
          await postJson(current, "/api/splits/expenses/create", {
            groupId: null, date: `2025-10-${String(index + 2).padStart(2, "0")}`, description: `Shortcut dinner ${index + 1}`,
            categoryName: "Food & Drinks", payerPersonName: "Tim", amountMinor: 4_000 + index, splitBasisPoints: 5000,
            splitAmountMinor: 2_000, currency: "SGD", paymentMethod: "cash", paymentStatus: "recorded"
          });
        }
      }
    });
    await openSplits(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expectShortcutClear(page);
  });
}

test.describe("Splits", () => {
  test("Splits sits on the page with one heavy balance, the shell's words not repeated, and settling up still saves", async ({ page }) => {
    await start(page);
    await openSplits(page);
    await expect(page.locator("html")).toHaveAttribute("data-new-look", "");
    const panel = page.locator("article.panel-splits");

    // Not the Splits orange: the panel is see-through on the page colour.
    expect(await style(panel, "background-color")).toBe("rgba(0, 0, 0, 0)");
    expect(await style(page.locator("body"), "background-color")).toBe(await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.background = "var(--page)";
      document.body.append(probe);
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    }));
    // The shell names the page and the person; the old head's words step aside.
    await expect(panel.getByRole("heading", { name: "Splits", level: 2 })).toBeHidden();
    await expect(panel.locator(".panel-head .panel-context")).toBeHidden();

    // The balance: Tim owes Joyce, one heavy figure in rose as text only.
    const amount = page.locator(".splits-lead .lsd-amount");
    expect(Number(await style(amount, "font-weight"))).toBeGreaterThanOrEqual(800);
    expect(parseFloat(await style(amount, "font-size"))).toBeGreaterThanOrEqual(44);
    await expect(amount).toHaveClass(/money-short/);
    expect(await style(amount, "color")).toBe(await tokenColour(page, "--pastel-rose-ink"));
    expect(await style(amount, "background-color")).toBe("rgba(0, 0, 0, 0)");

    // Groups are words: no tile box, the open one heavier.
    const active = page.locator(".splits-strip-tile.is-active");
    expect(await style(active, "background-color")).toBe("rgba(0, 0, 0, 0)");
    expect(await style(active, "border-top-width")).toBe("0px");
    expect(Number(await style(active.locator(".splits-strip-tile-name"), "font-weight"))).toBeGreaterThan(
      Number(await style(page.locator(".splits-strip-tile:not(.is-active) .splits-strip-tile-name").first(), "font-weight"))
    );
    // A name the person typed keeps its case; the app's own buttons are lowercased.
    expect(await style(active.locator(".splits-strip-tile-name"), "text-transform")).toBe("none");
    expect(await style(page.locator(".splits-lead .lsd-title"), "text-transform")).toBe("none");
    expect(await style(page.locator(".splits-lead .lsd-amount-caption"), "text-transform")).toBe("none");
    expect(await style(page.locator(".split-activity-card strong").first(), "text-transform")).toBe("none");
    expect(await style(page.locator(".splits-lead-settle"), "text-transform")).toBe("lowercase");
    // Activity rows are hairline rows, not white cards.
    const row = page.locator(".split-activity-card").first();
    expect(await style(row, "background-color")).toBe("rgba(0, 0, 0, 0)");
    expect(await style(row, "box-shadow")).toBe("none");

    // Settle up is the one Splits-orange fill, and it still records the settlement.
    const settle = page.locator(".splits-lead").getByRole("button", { name: "Settle up" });
    const splitsFill = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.background = "var(--splits-surface)";
      document.body.append(probe);
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    });
    expect(await style(settle, "background-color")).toBe(splitsFill);
    await settle.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText("Settle up this group only");
    expect(await style(sheet, "border-radius")).toBe("0px");
    expect(Number(await style(sheet.getByRole("heading", { name: "Settle up" }), "font-weight"))).toBeLessThanOrEqual(300);
    await expectFits(page);
    await sheet.getByRole("button", { name: "Settle up" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect.poll(async () => {
      const data = await loadSplitsPage(page, { view: "person-tim", month: "2025-10" });
      return data.splitsPage.groups.find((item) => item.id === "split-group-none")?.summaryText;
    }).toBe("Settled up");
    await expect(page.locator(".split-archive-trigger")).toContainText("1 settled batch");
  });

  test("with money hidden the balance and the rows show no tone and no sign words", async ({ page }) => {
    await start(page, { moneyShown: false });
    await openSplits(page);
    const ink = await tokenColour(page, "--text");
    const amount = page.locator(".splits-lead .lsd-amount");
    await expect(amount.locator(".private-money")).toBeVisible();
    expect(await style(amount, "color")).toBe(ink);
    // The caption names the balance without saying who owes.
    await expect(page.locator(".splits-lead .lsd-amount-caption")).toHaveText("Balance with Joyce");
    // Every amount on the page keeps plain ink, and no row says who owes.
    const amounts = page.locator(".panel-splits :is(.lsd-amount, .split-activity-amount-line > :first-child, .splits-strip-tile-balance)");
    const count = await amounts.count();
    expect(count).toBeGreaterThan(2);
    for (let index = 0; index < count; index += 1) {
      await expect(amounts.nth(index)).not.toHaveClass(/money-(in|short|out)/);
      expect(await style(amounts.nth(index), "color")).not.toBe(await tokenColour(page, "--pastel-rose-ink"));
    }
    expect(await style(amount, "color")).toBe(ink);
    await expect(page.locator(".panel-splits .split-list-section")).not.toContainText(/you (borrowed|lent|received|paid back|owe)/i);
  });

  test("with money shown a row's tone is its money colour, so the hidden check above means something", async ({ page }) => {
    await start(page);
    await openSplits(page);
    const ink = await tokenColour(page, "--text");
    const short = page.locator(".split-activity-card .money-short").first();
    await expect(short).toBeVisible();
    expect(await style(short, "color")).not.toBe(ink);
    expect(await style(short, "background-color")).toBe("rgba(0, 0, 0, 0)");
    // Borrowed is the minus on the amount (owner decision, 2026-12-19: the
    // sign replaced "you borrowed"), with the whole bill beside it.
    await expect(page.locator(".split-activity-card .money-short .split-activity-dollars").first()).toHaveText(/^-/);
    await expect(page.locator(".split-activity-card .split-activity-of").first()).toHaveText(/^of /);
  });

  test("on a wide screen + Add expense opens the calm dialog and still saves the expense", async ({ page }) => {
    const description = `New look dinner ${Date.now()}`;
    await start(page, { size: DESKTOP });
    await openSplits(page);
    await expect(page.locator(".panel-splits .panel-head h2")).toBeHidden();
    const add = page.locator(".splits-lead").getByRole("button", { name: "+ Add expense" });
    expect(await style(add, "background-color")).toBe("rgba(0, 0, 0, 0)");
    await add.click();
    const dialog = page.getByRole("dialog", { name: "New split expense" });
    await expect(dialog).toBeVisible();
    expect(await style(dialog.locator(".split-expense-lead"), "box-shadow")).toBe("none");
    await dialog.getByLabel("Expense total").fill("120.00");
    await dialog.getByLabel("Description").fill(description);
    const created = page.waitForRequest((request) => request.url().includes("/api/splits/expenses/create"));
    await dialog.getByRole("button", { name: "Save expense" }).click();
    expect((await created).postDataJSON()).toMatchObject({ description, amountMinor: 12_000 });
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".split-activity-card").filter({ hasText: description })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(DESKTOP.width);
  });

  test("with the switch off Splits keeps its orange page and its head", async ({ page }) => {
    // A wide screen: a phone hides the old head in the old look too.
    await start(page, { newLook: false, size: DESKTOP });
    await openSplits(page);
    await expect(page.locator("html")).not.toHaveAttribute("data-new-look", /.*/);
    const panel = page.locator("article.panel-splits");
    expect(await style(panel, "background-color")).not.toBe("rgba(0, 0, 0, 0)");
    await expect(panel.getByRole("heading", { name: "Splits", level: 2 })).toBeVisible();
  });
});

test.describe("Trip page", () => {
  test("the trip's name is light, Spent is the one heavy figure, the cards are sections, and Open Splits still goes to Splits", async ({ page }) => {
    const tripEvent = await start(page, { seed: async (current) => { await reseedDemo(current); return seedTrip(current); } });
    await page.goto(`/trips/${tripEvent.id}?view=household&month=2026-05`);
    const tripPage = page.locator("[data-trip-page]");
    await expect(tripPage.getByRole("heading", { level: 2, name: "Seoul trip" })).toBeVisible({ timeout: 60_000 });
    expect(Number(await style(tripPage.getByRole("heading", { level: 2 }), "font-weight"))).toBeLessThanOrEqual(300);
    expect(await style(tripPage.getByRole("heading", { level: 2 }), "text-transform")).toBe("none");
    const spent = tripPage.locator("[data-trip-spent]");
    await expect(spent).toHaveText("$1,235.00");
    expect(Number(await style(spent, "font-weight"))).toBeGreaterThanOrEqual(800);
    const card = tripPage.locator(".chart-card").nth(1);
    expect(await style(card, "background-color")).toBe("rgba(0, 0, 0, 0)");
    expect(await style(card, "box-shadow")).toBe("none");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);

    await tripPage.locator(".trip-page-owed").getByRole("button", { name: "Open Splits" }).click();
    await expect(page).toHaveURL(/\/splits\?/);
    await expect(page.locator("article.panel-splits")).toBeVisible();
  });

  test("on a wide screen the trip page fits its column", async ({ page }) => {
    const tripEvent = await start(page, { size: DESKTOP, seed: async (current) => { await reseedDemo(current); return seedTrip(current); } });
    await page.goto(`/trips/${tripEvent.id}?view=household&month=2026-05`);
    await expect(page.locator("[data-trip-spent]")).toHaveText("$1,235.00", { timeout: 60_000 });
    const box = await page.locator("[data-trip-page]").boundingBox();
    expect(box.width).toBeLessThanOrEqual(760);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(DESKTOP.width);
  });
});

test.describe("phone fit with the heavy household", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(300_000);
    await fakeKeyboard(page);
  });

  test("Splits, Settle up, a split's sheet with the keyboard up, the trip page and the trip editor fit", async ({ page }) => {
    const { tripEvent } = await start(page, { seed: seedStressHousehold });
    const groups = (await (await page.request.get("/api/trip-events?with=split-groups")).json()).splitGroups;
    const longGroup = groups.find((group) => group.name === STRESS.group);
    await postJson(page, "/api/splits/expenses/create", {
      groupId: longGroup.id, date: STRESS.today, description: STRESS.longShop, categoryName: "Food & Drinks",
      payerPersonName: STRESS.tim, amountMinor: 12_345_678, note: "", splitBasisPoints: 5000, splitAmountMinor: 6_172_839
    });
    await openSplits(page, `/splits?view=person-tim&month=${STRESS.month}&split_group=${longGroup.id}`);
    await expect(page.locator(".split-activity-card").filter({ hasText: STRESS.longShop.slice(0, 20) })).toHaveCount(1);
    const fitEach = async (options) => {
      for (const phone of PHONES) {
        await page.setViewportSize({ width: phone.width, height: phone.height });
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(phone.width);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expectFits(page, options);
      }
    };
    await fitEach();

    // Settle up.
    await page.setViewportSize(PHONE);
    await page.locator(".splits-lead").getByRole("button", { name: "Settle up" }).click();
    await expect(page.getByRole("dialog")).toContainText("Settle up this group only");
    await fitEach();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // A split's sheet, with the keyboard up on its amount. The sheet is a
    // form, not a list to choose from: only the focused field has to stay
    // in sight (a long description's own box is taller than a 320 px
    // phone's room above the keyboard in the old look too).
    await page.setViewportSize(PHONE);
    await page.locator(".split-activity-card").filter({ hasText: STRESS.longShop.slice(0, 20) }).click();
    const sheet = page.getByRole("dialog", { name: "Edit split" });
    await expect(sheet).toBeVisible();
    await fitEach();
    for (const phone of PHONES) {
      await page.setViewportSize({ width: phone.width, height: phone.height });
      await sheet.getByLabel("Expense total").focus();
      await setKeyboard(page, phone.keyboard);
      await expectFits(page, { notChoosers: [".split-dialog-scroll"], mustSee: [":focus"] });
      await setKeyboard(page, 0);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // The trip page with the long trip name and rupiah amount.
    await page.setViewportSize(PHONE);
    await page.goto(`/trips/${tripEvent.id}?view=household&month=${STRESS.month}`);
    await expect(page.locator("[data-trip-spent]")).toBeVisible({ timeout: 60_000 });
    await fitEach();

    // The trip editor, keyboard down and up on its name.
    await page.setViewportSize(PHONE);
    await page.goto(`/entries?view=household&month=${STRESS.month}`);
    await page.locator("[data-row='filters']").click();
    await page.locator("[data-trip-filter]").click();
    await page.locator("[data-trip-new]").click();
    const editor = page.locator("[data-trip-edit-sheet]");
    await expect(editor).toBeVisible();
    await editor.locator('[data-trip-field="name"]').fill(STRESS.trip.slice(0, 30));
    await fitEach();
    for (const phone of PHONES) {
      await page.setViewportSize({ width: phone.width, height: phone.height });
      await editor.locator('[data-trip-field="name"]').focus();
      await setKeyboard(page, phone.keyboard);
      await expectFits(page, { notChoosers: [".trip-form"], mustSee: [":focus"] });
      await setKeyboard(page, 0);
    }
  });
});
