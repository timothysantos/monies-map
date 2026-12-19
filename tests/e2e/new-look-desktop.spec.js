import { expect, test } from "@playwright/test";

import { postJson, reseedDemo } from "./helpers";

// The new look on a computer (design.md "New Look", "Desktop"; the owner's
// V8desk mocks): from 1100 px three columns, the word rail at the left (the
// seven in their fixed order, then ask, check my books and help), the page
// in the middle and a right column where whatever is open shows beside the
// page (an entry, a split, Settle up, the category list, Ask's thread,
// Home's cards), with a quiet note when nothing is. The page stays visible,
// scrollable and usable; Escape closes what is open and focus comes back.
// From 761 px to 1099 px two columns (rail and page; sheets as before).
// With the switch off nothing of it shows.

const MONTH = "2026-05";
const NEW_LOOK_KEY = "monies.newLook.v1";
const DESKS = [{ width: 1280, height: 900 }, { width: 1920, height: 1080 }];
const RAIL_ORDER = ["home", "entries", "splits", "month", "imports", "trips", "settings", "ask", "check", "faq"];
const ENTRIES = `/entries?view=household&month=${MONTH}`;
const SPLITS = "/splits?view=person-tim&month=2025-10";

async function start(page, { size = DESKS[0], mode = "light", newLook = true, moneyShown = true, seed = reseedDemo } = {}) {
  await page.addInitScript(({ key, on, shown, colourMode }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    window.localStorage.setItem("monies-map:colour-mode", colourMode);
    if (on) window.localStorage.setItem(key, "on");
    else window.localStorage.removeItem(key);
  }, { key: NEW_LOOK_KEY, on: newLook, shown: moneyShown, colourMode: mode });
  await page.setViewportSize(size);
  await seed(page);
}

async function open(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 60_000 }).toBe(true);
}

async function addLeftInOther(page, count) {
  for (let index = 0; index < count; index += 1) {
    await postJson(page, "/api/entries/create", {
      date: `${MONTH}-1${index}`, description: "October groceries", accountName: "UOB One", categoryName: "Other",
      amountMinor: 1_200 + index, entryType: "expense", ownershipType: "direct", ownerName: "Joyce"
    });
  }
}

const box = async (locator) => {
  const found = await locator.boundingBox();
  expect(found, "drawn").not.toBeNull();
  return /** @type {{ x: number, y: number, width: number, height: number }} */ (found);
};

// The three columns: the rail at the left edge, full height; the right
// column at the right edge, full height; the page between them, none of the
// three overlapping, and nothing scrolling sideways.
async function expectThreeColumns(page, size) {
  const rail = await box(page.locator(".nl-foot"));
  const side = await box(page.locator(".nl-side"));
  const top = await box(page.locator(".nl-top"));
  const field = await box(page.locator(".nl-ask-field"));
  expect(rail.x).toBe(0);
  expect(Math.round(rail.height)).toBe(size.height);
  expect(rail.width).toBeGreaterThanOrEqual(200);
  expect(Math.round(side.x + side.width)).toBe(size.width);
  expect(Math.round(side.height)).toBe(size.height);
  expect(side.width).toBeGreaterThanOrEqual(340);
  expect(side.width).toBeLessThanOrEqual(560);
  // The page's top and its ask field sit between them, left-aligned.
  for (const part of [top, field]) {
    expect(part.x).toBeGreaterThanOrEqual(rail.x + rail.width);
    expect(part.x + part.width).toBeLessThanOrEqual(side.x);
  }
  // At most 880 px of content, centred in the page column: the room left
  // and right of the ask field is even.
  expect(field.width).toBeLessThanOrEqual(882);
  const leftRoom = field.x - (rail.x + rail.width);
  const rightRoom = side.x - (field.x + field.width);
  expect(Math.abs(leftRoom - rightRoom)).toBeLessThanOrEqual(3);
  // The page keeps its room: about 620 px of content where the screen has it.
  expect(field.width).toBeGreaterThanOrEqual(Math.min(620, size.width - rail.width - side.width - 80));
  // The ask field is at the page's foot, not in the rail.
  expect(field.y + field.height).toBeGreaterThan(size.height - 40);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
}

// What is open lands in the right column: inside its rectangle.
async function expectInColumn(page, locator) {
  const side = await box(page.locator(".nl-side"));
  const opened = await box(locator);
  expect(opened.x).toBeGreaterThanOrEqual(side.x - 1);
  expect(opened.x + opened.width).toBeLessThanOrEqual(side.x + side.width + 1);
}

// The page beside it is still there and scrolls.
async function expectPageUsable(page, rowLocator) {
  const side = await box(page.locator(".nl-side"));
  const row = await box(rowLocator);
  expect(row.x + row.width).toBeLessThanOrEqual(side.x);
  expect(await page.locator("main.shell").evaluate((main) => main.inert)).toBe(false);
  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.move(row.x + 20, Math.min(row.y + 10, 500));
  await page.mouse.wheel(0, 400);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
  await page.mouse.wheel(0, -2000);
}

for (const size of DESKS) {
  test.describe(`at ${size.width} x ${size.height}`, () => {
    test("the rail is the word bar turned vertical, in its fixed order, and it moves between pages", async ({ page }) => {
      await start(page, { size });
      await open(page, `/summary?view=household&month=${MONTH}`);
      const words = page.locator(".nl-foot .nl-word");
      await expect(words).toHaveCount(RAIL_ORDER.length);
      expect(await words.evaluateAll((items) => items.map((item) => item.getAttribute("data-word")))).toEqual(RAIL_ORDER);
      await expect(page.locator(".nl-rail-brand")).toHaveText("monies map");
      // One word under the other, the current one heavy in the accent.
      const first = await box(words.nth(0));
      const second = await box(words.nth(1));
      expect(second.y).toBeGreaterThan(first.y + first.height - 1);
      expect(Math.abs(second.x - first.x)).toBeLessThan(2);
      const current = page.locator(".nl-word.is-current");
      await expect(current).toHaveAttribute("data-word", "home");
      // Metro type, no box: heavy, no fill, a short accent bar at its left.
      const look = await current.evaluate((item) => ({
        weight: getComputedStyle(item).fontWeight,
        fill: getComputedStyle(item).backgroundColor,
        bar: getComputedStyle(item, "::before").width,
        barColour: getComputedStyle(item, "::before").backgroundColor,
        colour: getComputedStyle(item).color
      }));
      expect(Number(look.weight)).toBe(800);
      expect(look.fill).toBe("rgba(0, 0, 0, 0)");
      expect(look.bar).toBe("3px");
      expect(look.barColour).toBe(look.colour);
      expect(Number(await words.nth(1).evaluate((item) => getComputedStyle(item).fontWeight))).toBe(300);
      // No word bar at the foot: every word sits in the rail's top half.
      for (const word of await words.all()) expect((await box(word)).y).toBeLessThan(size.height / 1.5);
      await page.locator(".nl-word[data-word='entries']").click();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/entries");
      await expect(page.locator(".nl-word.is-current")).toHaveAttribute("data-word", "entries");
      await page.locator(".nl-word[data-word='settings']").click();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/settings");
    });

    for (const mode of ["light", "dark"]) {
      test(`each main page is three columns with a quiet note on the right (${mode})`, async ({ page }) => {
        await start(page, { size, mode });
        for (const url of [`/summary?view=household&month=${MONTH}`, ENTRIES, SPLITS, `/month?view=household&month=${MONTH}`, "/imports", "/settings"]) {
          await open(page, url);
          await expect(page.locator(".nl-side")).toBeVisible();
          await expectThreeColumns(page, size);
          if (!url.startsWith("/summary")) {
            await expect(page.locator(".nl-side-note")).toContainText("open something on the left to see it here");
          }
        }
        // The column is the page's colours: the note in the soft ink.
        const note = page.locator(".nl-side-empty");
        const soft = await page.evaluate(() => {
          const probe = document.createElement("span");
          probe.style.color = "var(--nl-soft)";
          document.body.append(probe);
          const colour = getComputedStyle(probe).color;
          probe.remove();
          return colour;
        });
        expect(await note.evaluate((element) => getComputedStyle(element).color)).toBe(soft);
      });
    }

    test("an entry opens in the right column while the list stays visible and scrollable; Escape closes it and focus comes back", async ({ page }) => {
      await start(page, { size });
      await open(page, ENTRIES);
      const row = page.locator(".entry-row").first();
      await expect(row).toBeVisible();
      const opener = row.locator(".entry-row-amount");
      await opener.click();
      const sheet = page.getByRole("dialog", { name: "Edit entry" });
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveAttribute("data-desk-column", "");
      await expectInColumn(page, sheet);
      // Focus moved into the column.
      expect(await sheet.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      // No backdrop and no inline editor: the list is the list.
      await expect(page.locator(".entry-composer-overlay")).toHaveCount(0);
      await expect(page.locator(".entry-row.is-inline-editing")).toHaveCount(0);
      await expectPageUsable(page, page.locator(".entry-row").first());
      // The category list lands in the column too, over the sheet.
      await sheet.locator("[data-row='category']").click();
      const list = page.locator(".category-popover");
      await expect(list).toBeVisible();
      await expectInColumn(page, list);
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();
      await expect(sheet).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      // Focus is back in the page, on the row it came from.
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".entry-row")))).toBe(true);
    });

    test("a split and Settle up open in the right column beside the list", async ({ page }) => {
      await start(page, { size });
      await open(page, SPLITS);
      const row = page.locator(".split-activity-card").first();
      await expect(row).toBeVisible();
      await row.click();
      const split = page.getByRole("dialog").filter({ has: page.locator(".split-expense-card-head") });
      await expect(split).toBeVisible();
      await expect(split).toHaveAttribute("data-desk-column", "");
      await expectInColumn(page, split);
      expect(await split.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      await expect(page.locator(".note-dialog-overlay")).toHaveCount(0);
      await expectPageUsable(page, page.locator(".split-activity-card").first());
      await page.keyboard.press("Escape");
      await expect(split).toBeHidden();

      const settle = page.locator(".splits-lead-settle");
      await settle.click();
      const sheet = page.getByRole("dialog").filter({ hasText: "Settle up this group only" });
      await expect(sheet).toBeVisible();
      await expectInColumn(page, sheet);
      // The amount is focused, in the column.
      await expect(sheet.getByRole("textbox", { name: "Amount" })).toBeFocused();
      await expect(page.locator(".split-activity-card").first()).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await expect(settle).toBeFocused();
    });

    test("Ask opens as a thread in the right column beside the page; Escape gives focus back to the ask field", async ({ page }) => {
      await start(page, { size });
      await open(page, ENTRIES);
      await page.locator(".nl-ask-open").click();
      const layer = page.locator(".nl-ask-layer");
      await expect(layer).toBeVisible();
      await expect(layer).toHaveAttribute("data-desk-column", "");
      await expectInColumn(page, layer);
      expect(await layer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      // Not modal here: the page beside it is not inert and still scrolls.
      await expect(layer).not.toHaveAttribute("aria-modal", "true");
      await expectPageUsable(page, page.locator(".entry-row").first());
      await page.keyboard.press("Escape");
      await expect(layer).toHaveCount(0);
      await expect(page.locator(".nl-ask-open")).toBeFocused();
    });

    test("Home's cards are the right column: for either of you, yes and undo", async ({ page }) => {
      await start(page, { size, seed: async (current) => { await reseedDemo(current); await addLeftInOther(current, 3); } });
      await open(page, `/summary?view=household&month=${MONTH}`);
      const side = page.locator(".nl-side");
      const card = side.locator(".nl-card");
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(side.locator(".nl-desk-cards-label")).toHaveText("for either of you · 3");
      // Not at the thumb in the page as well.
      await expect(page.locator("main .nl-card")).toHaveCount(0);
      await expect(side.locator(".nl-side-note")).toBeHidden();
      await expectInColumn(page, card);
      await card.locator(".nl-card-yes-button").click();
      const done = side.locator(".nl-done");
      await expect(done).toContainText("3");
      await done.getByRole("button").click();
      await expect(side.locator(".nl-done")).toContainText(/undone|back/i);
      await expect(card).toBeVisible();
    });

    test("Home starts with the month: no empty room above it, and the big number grows with the column", async ({ page }) => {
      await start(page, { size });
      await open(page, `/summary?view=household&month=${MONTH}`);
      const top = await box(page.locator(".nl-top"));
      const label = await box(page.locator(".nl-fill-top"));
      expect(label.y - (top.y + top.height)).toBeLessThan(60);
      const numberSize = Number.parseFloat(await page.locator(".nl-fillnum").evaluate((element) => getComputedStyle(element).fontSize));
      expect(numberSize).toBeGreaterThanOrEqual(118 * 0.99);
      if (size.width >= 1900) expect(numberSize).toBeGreaterThanOrEqual(150);
      expect(numberSize).toBeLessThanOrEqual(160);
    });

    test("the Ask page names itself once: the shell's title, its own kept for screen readers", async ({ page }) => {
      await start(page, { size });
      await open(page, "/ask?view=household");
      const own = page.locator(".ask-page .ask-head > h2");
      await expect(own).toHaveCount(1);
      expect((await own.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
      await expect(page.locator(".nl-title")).toHaveText("ask");
    });

    test("a Settings section in the right column takes focus, and Escape closes it back to its row", async ({ page }) => {
      await start(page, { size });
      await open(page, "/settings");
      const accounts = page.locator(".settings-section-toggle").filter({ hasText: /accounts/i }).first();
      await accounts.click();
      const body = page.locator(".settings-section.is-open > .settings-section-body");
      await expect(body).toBeVisible();
      await expectInColumn(page, body);
      await expect(body).toBeFocused();
      await expect(page.locator(".nl-side-note")).toBeHidden();
      await page.keyboard.press("Escape");
      await expect(page.locator(".settings-section.is-open")).toHaveCount(0);
      await expect(accounts).toBeFocused();
      await expect(page.locator(".nl-side-note")).toBeVisible();
    });

    test("View and scope opens from Entries' Filters row in the right column, the list beside it", async ({ page }) => {
      await start(page, { size });
      await open(page, ENTRIES);
      const filters = page.locator("[data-row='filters']");
      await filters.click();
      const dialog = page.getByRole("dialog", { name: "View and scope" });
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute("data-desk-column", "");
      await expectInColumn(page, dialog);
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      // Its filters are there; the page has none of its own on the desk.
      await expect(dialog.locator(".entries-filter-bar, .entries-filter-stack").first()).toBeVisible();
      await expectPageUsable(page, page.locator(".entry-row").first());
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(filters).toBeFocused();
    });

    test("with money hidden nothing in the right column shows an amount", async ({ page }) => {
      await start(page, { size, moneyShown: false, seed: async (current) => { await reseedDemo(current); await addLeftInOther(current, 2); } });
      await open(page, `/summary?view=household&month=${MONTH}`);
      const side = page.locator(".nl-side");
      await expect(side.locator(".nl-card")).toBeVisible({ timeout: 30_000 });
      await side.locator("[data-card-action='other']").click();
      await expect(side.locator(".nl-desk-next-row")).toHaveCount(1);
      expect(await side.innerText()).not.toMatch(/\$\s?\d/);
      await expect(side.locator(".nl-desk-next-amount")).toHaveText("••••");
    });
  });
}

test("View and scope in the right column is the phone's form: label over line, full-width rows, the days side by side, close beside Done", async ({ page }) => {
  await start(page, { size: DESKS[1] });
  await open(page, ENTRIES);
  await page.locator("[data-row='filters']").click();
  const dialog = page.getByRole("dialog", { name: "View and scope" });
  await expect(dialog).toBeVisible();
  const column = await box(dialog.locator(".mobile-context-filters"));
  const filters = dialog.locator(".mobile-context-filters .entries-filter");
  const count = await filters.count();
  expect(count).toBeGreaterThanOrEqual(5);
  const days = dialog.locator(".entries-filter-days");
  for (let index = 0; index < count; index += 1) {
    const filter = filters.nth(index);
    const label = await box(filter.locator(".entries-filter-label"));
    const field = await box(filter.locator(".table-edit-input").first());
    // The label over its field, never beside it.
    expect(label.y + label.height).toBeLessThanOrEqual(field.y + 1);
    expect(Math.abs(label.x - field.x)).toBeLessThanOrEqual(1);
    if (await filter.evaluate((element) => Boolean(element.closest(".entries-filter-days")))) continue;
    // Every other row runs the column's full width.
    expect(Math.abs(field.width - column.width)).toBeLessThanOrEqual(2);
  }
  // From and To side by side on one row, which is the column's width.
  const [from, to] = [await box(days.locator(".entries-filter").nth(0)), await box(days.locator(".entries-filter").nth(1))];
  expect(Math.abs(from.y - to.y)).toBeLessThanOrEqual(1);
  expect(to.x).toBeGreaterThan(from.x + from.width);
  expect(Math.abs((to.x + to.width) - (column.x + column.width))).toBeLessThanOrEqual(2);
  // The rows run down in the form's order: no two share a line but the days.
  const tops = [];
  for (let index = 0; index < count; index += 1) tops.push(Math.round((await box(filters.nth(index))).y));
  expect(new Set(tops).size).toBe(count - 1);
  // The bar: close, then Done.
  const close = dialog.locator(".nl-sheet-bar-close");
  await expect(close).toHaveText("close");
  expect((await box(close)).x + (await box(close)).width).toBeLessThanOrEqual((await box(dialog.getByRole("button", { name: "Done", exact: true }))).x);
  await close.click();
  await expect(dialog).toBeHidden();
});

test("an Entries row on the desk is the phone's row: the owner named once, no line under the wallet", async ({ page }) => {
  await start(page, { size: DESKS[1] });
  await open(page, ENTRIES);
  const row = page.locator(".entry-row-main").filter({ hasText: "iCloud" }).first();
  await expect(row).toBeVisible();
  await expect(row.locator(".entry-row-transfer > p")).toBeHidden();
  await expect(row).toContainText("Citi Rewards");
  const text = await row.innerText();
  expect(text.match(/Joyce/g) ?? []).toHaveLength(1);
  // The wallet sits on the second line beside the category word, one line.
  const wallet = await box(row.locator(".entry-row-transfer"));
  const category = await box(row.locator(".entry-row-category-label"));
  expect(Math.abs(wallet.y - category.y)).toBeLessThanOrEqual(2);
  expect(wallet.height).toBeLessThanOrEqual(category.height + 2);
});

test("between 761 and 1099 px: the rail and the page, sheets as before", async ({ page }) => {
  const size = { width: 900, height: 900 };
  await start(page, { size });
  await open(page, ENTRIES);
  await expect(page.locator(".nl-side")).toHaveCount(0);
  const rail = await box(page.locator(".nl-foot"));
  expect(rail.x).toBe(0);
  expect(Math.round(rail.height)).toBe(size.height);
  const top = await box(page.locator(".nl-top"));
  expect(top.x).toBeGreaterThanOrEqual(rail.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
  // The entry's editor opens in place in the list, as on a wide screen before.
  await page.locator(".entry-row .entry-row-amount").first().click();
  await expect(page.locator(".entry-row.is-inline-editing")).toHaveCount(1);
  await expect(page.locator("[data-desk-column]")).toHaveCount(0);
});

test("with the switch off a desk is exactly as before: no rail, no right column", async ({ page }) => {
  await start(page, { size: DESKS[1], newLook: false });
  await open(page, ENTRIES);
  await expect(page.locator(".control-bar")).toBeVisible();
  await expect(page.locator(".nl-foot, .nl-side, .nl-rail-brand")).toHaveCount(0);
  await page.locator(".entry-row .entry-row-amount").first().click();
  await expect(page.locator(".entry-row.is-inline-editing")).toHaveCount(1);
  await expect(page.locator("[data-desk-column]")).toHaveCount(0);
});

// A press on the page beside the column: the top left of the page column,
// clear of the rail and of any row.
async function pressOnPage(page) {
  const rail = await box(page.locator(".nl-foot"));
  await page.mouse.click(rail.x + rail.width + 6, 6);
}

test("an edited entry in the right column stays when the page is pressed, and Escape asks before dropping the change", async ({ page }) => {
  await start(page);
  await open(page, ENTRIES);
  await page.locator(".entry-row .entry-row-amount").first().click();
  const sheet = page.getByRole("dialog", { name: "Edit entry" });
  await expect(sheet).toBeVisible();
  // Nothing changed: a press on the page closes it, as before.
  await pressOnPage(page);
  await expect(sheet).toBeHidden();

  await page.locator(".entry-row .entry-row-amount").first().click();
  await expect(sheet).toBeVisible();
  const field = sheet.getByRole("textbox").first();
  await field.click();
  await field.press("End");
  await field.pressSequentially(" edited");
  await pressOnPage(page);
  await expect(sheet).toBeVisible();
  await expect(field).toHaveValue(/ edited$/);

  await page.keyboard.press("Escape");
  const ask = sheet.getByRole("alertdialog", { name: "Discard changes?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Keep editing" }).click();
  await expect(ask).toBeHidden();
  await expect(field).toHaveValue(/ edited$/);
  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "Discard" }).click();
  await expect(sheet).toBeHidden();
});

test("a Settle up with an amount typed stays when the page is pressed, and Escape asks first", async ({ page }) => {
  await start(page);
  await open(page, SPLITS);
  await page.locator(".splits-lead-settle").click();
  const sheet = page.getByRole("dialog").filter({ hasText: "Settle up this group only" });
  await expect(sheet).toBeVisible();
  const amount = sheet.getByRole("textbox", { name: "Amount" });
  await amount.fill("12.50");
  await pressOnPage(page);
  await expect(sheet).toBeVisible();
  await expect(amount).toHaveValue(/12\.5/);
  await page.keyboard.press("Escape");
  const ask = sheet.getByRole("alertdialog", { name: "Discard changes?" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Discard" }).click();
  await expect(sheet).toBeHidden();
});

test("Tab walks out of the right column to the page: no loop, no trap", async ({ page }) => {
  await start(page);
  await open(page, ENTRIES);
  await page.locator(".entry-row .entry-row-amount").first().click();
  const sheet = page.getByRole("dialog", { name: "Edit entry" });
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  let left = false;
  for (let step = 0; step < 80 && !left; step += 1) {
    await page.keyboard.press("Tab");
    left = await sheet.evaluate((element) => !element.contains(document.activeElement));
  }
  expect(left, "focus reached the page").toBe(true);
  // Focus on the page never closes the column.
  await expect(sheet).toBeVisible();
});

test("with the switch off an open Settings section on a desk holds no desk-column flag", async ({ page }) => {
  await start(page, { size: DESKS[1], newLook: false });
  await open(page, "/settings?view=household");
  await page.locator(".settings-section-toggle").first().click();
  await expect(page.locator(".settings-section.is-open .settings-section-body")).toBeVisible();
  expect(await page.evaluate(() => document.body.hasAttribute("data-desk-column"))).toBe(false);
  // The body is a plain block, as before: no region, no focus stop.
  const body = page.locator(".settings-section.is-open .settings-section-body");
  expect(await body.getAttribute("tabindex")).toBeNull();
  expect(await body.getAttribute("role")).toBeNull();
});
