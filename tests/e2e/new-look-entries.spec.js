import { expect, test } from "@playwright/test";

import { expectFits, expectShortcutClear, fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { categoryOption, openJustPaid, postJson, reseedDemo } from "./helpers";

// The new look's Entries (design.md "New look", "Entries"), with Settings'
// "Try the new look" on: the same list, sheets and controls in the calm
// style (new-look-entries.css): no cards or tiles, hairline rows, the
// shell's people row and month instead of the page's own title, the + clear
// of the strip and the last row, and one accent button per sheet. With the
// switch off Entries is as it was.

const PHONE = { width: 390, height: 844 };
// A wide screen below the desk (from 1100 px an entry opens in the right
// column instead: new-look-desktop.spec.js).
const DESKTOP = { width: 1000, height: 900 };
const NEW_LOOK_KEY = "monies.newLook.v1";
const MONTH = "2026-05";
const ENTRIES = `/entries?view=household&month=${MONTH}`;

test.use({ hasTouch: true });

async function start(page, { size = PHONE, moneyShown = true, newLook = true, seed = reseedDemo } = {}) {
  await page.addInitScript(({ key, shown, on }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    if (on) window.localStorage.setItem(key, "on");
  }, { key: NEW_LOOK_KEY, shown: moneyShown, on: newLook });
  await page.setViewportSize(size);
  await seed(page);
}

async function openEntries(page, path = ENTRIES) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".entry-row-main").first()).toBeVisible({ timeout: 60_000 });
}

async function openNewLookEntries(page, path = ENTRIES) {
  await openEntries(page, path);
  await expect(page.locator(".nl-top")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".entries-panel-new-look-strip .nl-strip")).toBeVisible({ timeout: 30_000 });
}

const style = (locator, property) => locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
const token = (page, name) => page.evaluate((value) => {
  // A token resolved the way the page paints it (a colour in rgb()).
  const probe = document.createElement("span");
  probe.style.color = `var(${value})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}, name);
const TRANSPARENT = "rgba(0, 0, 0, 0)";

test("with the switch off Entries is as it was and no new-look code loads", async ({ page }) => {
  const requested = [];
  page.on("request", (request) => { if (/new-look(?!-switch)/.test(request.url())) requested.push(request.url()); });
  await start(page, { newLook: false });
  await openEntries(page);
  await expect(page.getByRole("heading", { name: "Entries" })).toBeVisible();
  await expect(page.locator(".nl-top")).toHaveCount(0);
  // The old look's cards: the Spent lead and the four tiles still stand off
  // the page with their own surface.
  expect(await style(page.locator(".entries-totals-lead"), "box-shadow")).not.toBe("none");
  expect(await style(page.locator(".entries-totals-pill[data-pill='income']"), "background-color")).not.toBe(TRANSPARENT);
  expect(requested).toEqual([]);
});

test("the list in the new look: the shell says who and when, figures and rows on hairlines, no cards", async ({ page }) => {
  await start(page);
  await openNewLookEntries(page);
  // The page's own title and "Viewing entries for …" step aside for the
  // shell's people row and month; a screen reader still has the heading.
  const heading = page.getByRole("heading", { name: "Entries" });
  await expect(heading).toHaveCount(1);
  expect((await heading.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
  await expect(page.locator(".nl-person.is-current")).toHaveText(/household/i);
  // Spent and the four figures keep their menus (data-fig) but lose their
  // boxes: no surface, no shadow, no rounded corners.
  for (const selector of [".entries-totals-lead", ".entries-totals-pill[data-pill='income']", ".entries-totals-pill[data-pill='difference']", ".entries-totals-rows .lsd-row[data-row='filters']"]) {
    const item = page.locator(`.entries-panel-root ${selector}`).first();
    await expect(item).toBeVisible();
    expect(await style(item, "background-color"), selector).toBe(TRANSPARENT);
    expect(await style(item, "box-shadow"), selector).toBe("none");
    expect(await style(item, "border-top-left-radius"), selector).toBe("0px");
  }
  await expect(page.locator(".entries-totals-pill[data-pill='difference']")).toHaveAttribute("data-fig", "difference");
  // Money tones are text only: the difference is in the rose ink.
  expect(await style(page.locator(".entries-totals-pill[data-pill='difference'] strong"), "color")).toBe(await token(page, "--nl-red"));
  // Rows: no rounded white group; the name light, the amount heavy, the
  // person's colour edge kept.
  const group = page.locator(".entries-date-group .entries-rows").first();
  expect(await style(group, "background-color")).toBe(TRANSPARENT);
  expect(await style(group, "border-top-left-radius")).toBe("0px");
  const row = page.locator(".entry-row-main").first();
  expect(Number(await style(row.locator(".entry-row-description > strong"), "font-weight"))).toBeLessThanOrEqual(300);
  // The amount's dollars heavy, its cents light (the Metro row, 2026-12-19).
  expect(Number(await style(row.locator(".entry-row-amount .entry-row-dollars"), "font-weight"))).toBeGreaterThanOrEqual(700);
  expect(await style(row, "border-left-style")).toBe("solid");
  expect(await style(row, "border-left-color")).not.toBe(TRANSPARENT);
  // A phone row is two lines: the category label sits under the shop.
  const name = await row.locator(".entry-row-description > strong").boundingBox();
  const label = await row.locator(".entry-row-category-label").boundingBox();
  expect(label.y).toBeGreaterThan(name.y + name.height - 2);
  // The day in light type.
  expect(Number(await style(page.locator(".entries-date-head > strong").first(), "font-weight"))).toBeLessThanOrEqual(300);
  await expectFits(page);
});

test("with money hidden the figures and rows show no tone", async ({ page }) => {
  await start(page, { moneyShown: false });
  await openNewLookEntries(page);
  const ink = await style(page.locator(".entries-totals-pill[data-pill='income'] strong"), "color");
  expect(await style(page.locator(".entries-totals-pill[data-pill='difference'] strong"), "color")).toBe(ink);
  await expect(page.locator(".entries-totals-pill[data-pill='difference'] strong")).not.toContainText("-");
  const amounts = page.locator(".entry-row-amount > strong");
  await expect(amounts.first()).toBeVisible();
  for (const index of [0, 1, 2]) {
    const amount = amounts.nth(index);
    await expect(amount).not.toContainText(/\d/);
    expect(await style(amount, "color")).not.toBe(await token(page, "--nl-red"));
    expect(await style(amount, "color")).not.toBe(await token(page, "--nl-green"));
  }
});

test("the + sits over the foot: clear of the strip at rest and of the last row at the end", async ({ page }) => {
  // Money shown: Money insights have left the page (they are behind the ask
  // field's icon), so nothing pushes the strip down under the +.
  await start(page);
  await openNewLookEntries(page);
  await expect(page.locator(".financial-insight")).toHaveCount(0);
  const fab = page.locator(".entries-fab:not(.splits-fab)");
  await expect(fab).toBeVisible();
  const plus = await fab.boundingBox();
  const foot = await page.locator(".nl-foot").boundingBox();
  expect(plus.y + plus.height).toBeLessThanOrEqual(foot.y);
  const strip = await page.locator(".entries-panel-new-look-strip").boundingBox();
  expect(strip.y + strip.height, "the strip ends above the +").toBeLessThanOrEqual(plus.y);
  expect(strip.y, "the strip is in sight at rest").toBeGreaterThanOrEqual(0);
  // At the end of the list the last row scrolls clear of the +.
  // Rows drawn as they scroll in (content-visibility) change the height, so
  // scroll to the end until it holds still.
  const last = page.locator(".entry-row").last();
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(150);
    const lastBox = await last.boundingBox();
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(plus.y);
  }).toPass({ timeout: 10_000 });
  // The + still opens Just paid.
  const pad = await openJustPaid(page);
  await expect(pad.locator(".cash-pad-save")).toBeVisible();
  expect(await style(pad.locator(".cash-pad-save"), "background-color")).toBe(await token(page, "--nl-gold-fill"));
});

test("on a phone the first entry is in sight much sooner, with the type and the 44 px targets kept (owner report, 2026-12-19)", async ({ page }) => {
  // Before the tightening the first row began at 631 px of a 390x844
  // screen (the demo's May), under the + and just above the foot.
  await start(page);
  await openNewLookEntries(page);
  const row = await page.locator(".entry-row").first().boundingBox();
  const plus = await page.locator(".entries-fab:not(.splits-fab)").boundingBox();
  expect(row.y, "the first row starts at least 90 px higher than it did").toBeLessThanOrEqual(631 - 90);
  expect(row.y + row.height, "the whole first row is above the +").toBeLessThanOrEqual(plus.y);
  // Spent keeps its size, and every word and figure row keeps its 44 px reach.
  expect(await style(page.locator(".entries-totals-lead .lsd-amount").first(), "font-size")).toBe("44px");
  const reaches = await page.locator(".entries-panel-new-look-strip .nl-strip-word, .entries-totals-rows .lsd-row, .entries-search-top .search-filter-control").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
  expect(reaches.length).toBeGreaterThan(3);
  for (const height of reaches) expect(height).toBeGreaterThanOrEqual(44);
});

test("the + floats alone: no band behind it, the rows show beside it and pass under it", async ({ page }) => {
  // Owner report, 2026-12-19: the opaque shelf behind the + hid the rows.
  await start(page);
  await openNewLookEntries(page);
  const fab = page.locator(".entries-fab:not(.splits-fab)");
  await expect(fab).toBeVisible();
  await expect(page.locator(".nl-shelf")).toHaveCount(0);
  const plus = await fab.boundingBox();
  expect(plus.width).toBe(52);
  expect(plus.height).toBe(52);
  // Mid-list: left of the + at its height is the list, and under the + too.
  await page.evaluate(() => window.scrollTo(0, 900));
  await page.waitForTimeout(250);
  const at = (x, y) => page.evaluate(([px, py]) => document.elementsFromPoint(px, py).map((node) => (node.closest(".entries-fab") ? "fab" : node.closest(".entries-date-groups") ? "list" : node.closest(".nl-band, .nl-foot") ? "band" : "other")), [x, y]);
  const beside = await at(plus.x - 30, plus.y + plus.height / 2);
  expect(beside[0], "the list is drawn beside the +, not a band").toBe("list");
  const under = await at(plus.x + plus.width / 2, plus.y + plus.height / 2);
  expect(under[0]).toBe("fab");
  expect(under.includes("list"), "the list passes under the +").toBe(true);
  expect(under.includes("band")).toBe(false);
});

for (const size of [PHONE, { width: 320, height: 568 }]) {
  test(`the scroll shortcut covers neither the +, the strip nor the foot at ${size.width}x${size.height}`, async ({ page }) => {
    await start(page, { size });
    await openNewLookEntries(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expectShortcutClear(page);
    // On Entries (its page flag) the shortcut is a plain mark at the bottom left.
    await expect(page.locator("body")).toHaveAttribute("data-entries-page", "");
    const fab = page.locator(".scroll-direction-fab");
    expect(await fab.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe("0px");
    expect(await fab.evaluate((element) => element.getBoundingClientRect().top > window.innerHeight / 2), "the shortcut sits low").toBe(true);
  });
}

test("a row opens the entry sheet in the calm style; Save is the one accent and a note saves", async ({ page }) => {
  const description = `NL ENTRIES NOTE ${Date.now()}`;
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      await postJson(current, "/api/entries/create", { date: `${MONTH}-28`, description, accountName: "UOB One", categoryName: "Groceries", amountMinor: 8_420, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
    }
  });
  await openNewLookEntries(page);
  await page.locator(".entry-row").filter({ hasText: description }).locator(".entry-row-amount").click();
  const sheet = page.getByRole("dialog", { name: "Edit entry" });
  await expect(sheet).toBeVisible();
  expect(Number(await style(sheet.locator(".entry-composer-copy strong"), "font-weight"))).toBeLessThanOrEqual(300);
  expect(await style(sheet.locator(".lsd-card").first(), "box-shadow")).toBe("none");
  // Close and Delete are words; Save is filled with the accent.
  expect(await style(sheet.getByRole("button", { name: "Close", exact: true }), "background-color")).toBe(TRANSPARENT);
  expect(await style(sheet.getByRole("button", { name: "Delete entry" }), "background-color")).toBe(TRANSPARENT);
  await sheet.locator("[data-row='note'] textarea").fill("weekly shop");
  const save = sheet.getByRole("button", { name: "Save", exact: true });
  expect(await style(save, "background-color")).toBe(await token(page, "--nl-gold-fill"));
  const saved = page.waitForResponse((response) => response.url().includes("/api/entries/update") && response.ok());
  await save.click();
  await saved;
  await expect(page.locator(".entry-row").filter({ hasText: description })).toContainText("weekly shop");
});

test("the category label opens the one category list in the calm style and changes the row", async ({ page }) => {
  const description = `NL ENTRIES CATEGORY ${Date.now()}`;
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      await postJson(current, "/api/entries/create", { date: `${MONTH}-28`, description, accountName: "UOB One", categoryName: "Groceries", amountMinor: 4_210, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
    }
  });
  await openNewLookEntries(page);
  const row = page.locator(".entry-row").filter({ hasText: description });
  const changed = page.waitForResponse((response) => response.url().includes("/api/entries/update") && response.ok());
  const guessed = page.waitForResponse((response) => response.url().includes("/api/entries/category-guess"));
  await row.locator(".entry-row-category-button").click();
  const sheet = page.locator(".is-category-sheet");
  await expect(sheet).toBeVisible();
  // The new look draws the list at once and settles the best guess's place
  // when the answer comes (design.md "Category list"); pick after that, as a
  // person would.
  await guessed;
  await page.waitForTimeout(100);
  expect(await style(sheet.locator(".category-pick-search"), "border-top-width")).toBe("0px");
  expect(await style(sheet.locator(".category-pick-row").nth(1), "background-color")).toBe(TRANSPARENT);
  await categoryOption(page, "Bills").click();
  await changed;
  await expect(row.locator(".entry-row-category-label")).toHaveText("Bills");
});

test("delete asks first; Delete is a rose word and removes the row", async ({ page }) => {
  const description = `NL ENTRIES DELETE ${Date.now()}`;
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      await postJson(current, "/api/entries/create", { date: `${MONTH}-28`, description, accountName: "UOB One", categoryName: "Groceries", amountMinor: 6_490, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
    }
  });
  await openNewLookEntries(page);
  await page.locator(".entry-row").filter({ hasText: description }).locator(".entry-row-amount").click();
  await page.getByRole("button", { name: "Delete entry" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete entry?" });
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole("button", { name: "Delete entry" });
  expect(await style(confirm, "background-color")).toBe(TRANSPARENT);
  expect(await style(confirm, "color")).toBe(await token(page, "--nl-red"));
  await expectFits(page);
  const deleted = page.waitForResponse((response) => response.url().includes("/api/entries/delete") && response.ok());
  await confirm.click();
  await deleted;
  await expect(page.locator(".entry-row").filter({ hasText: description })).toHaveCount(0);
});

test("Filters opens View and scope: whose money as words, Done the one accent", async ({ page }) => {
  await start(page);
  await openNewLookEntries(page);
  await page.locator(".entries-totals-rows .lsd-row[data-row='filters']").click();
  const sheet = page.locator(".mobile-context-dialog");
  await expect(sheet).toBeVisible();
  const segment = sheet.locator(".mobile-context-segment").first();
  expect(await style(segment, "background-color")).toBe(TRANSPARENT);
  expect(await style(sheet.getByRole("button", { name: "Done" }), "background-color")).toBe(await token(page, "--nl-gold-fill"));
  expect(await style(sheet.getByRole("button", { name: "Reset filters" }), "background-color")).toBe(TRANSPARENT);
  await expectFits(page);
  // Choosing Tim changes whose entries the page shows.
  await sheet.locator(".mobile-context-segment").filter({ hasText: /^Tim$/ }).click();
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(page).toHaveURL(/view=person-tim/);
  await expect(page.locator(".nl-person.is-current")).toHaveText(/tim/i);
});

test("pick several: picked rows are marked, the bar sits above the ask field and Cancel ends it", async ({ page }) => {
  await start(page);
  await openNewLookEntries(page);
  const rows = page.locator(".entry-row-main");
  await rows.nth(0).click({ modifiers: ["Meta"] });
  await rows.nth(1).click({ modifiers: ["Meta"] });
  const bar = page.locator(".entries-pick-bar");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("2 picked");
  await expect(page.locator(".entry-row-main.is-picked")).toHaveCount(2);
  expect(await style(page.locator(".entry-row-main.is-picked").first(), "background-color")).toBe(TRANSPARENT);
  const barBox = await bar.boundingBox();
  const foot = await page.locator(".nl-foot").boundingBox();
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(foot.y + 1);
  await bar.getByRole("button", { name: "Cancel" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.locator(".entry-row-main.is-picked")).toHaveCount(0);
});

test("on a desktop the filter bar is hairline fields and a row opens its editor in place", async ({ page }) => {
  await start(page, { size: DESKTOP });
  await openNewLookEntries(page);
  const bar = page.locator(".entries-panel-root .entries-filter-bar");
  await expect(bar).toBeVisible();
  expect(await style(bar.locator(".table-edit-input").first(), "border-top-width")).toBe("0px");
  expect(await style(page.locator(".entries-totals-pill[data-pill='income']"), "background-color")).toBe(TRANSPARENT);
  await page.locator(".entry-row-main").first().locator(".entry-row-amount").click();
  const editor = page.locator(".entry-edit-card.is-inline");
  await expect(editor).toBeVisible();
  expect(await style(editor.locator(".lsd-card").first(), "box-shadow")).toBe("none");
  await expect(page.locator(".inline-save-action")).toHaveText("Save");
  // Cancel is a plain word; the editor closes.
  const cancel = page.getByRole("button", { name: "Cancel editing entry" });
  expect(await style(cancel, "background-color")).toBe(TRANSPARENT);
  await cancel.click();
  await expect(editor).toHaveCount(0);
});

for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`the new look's Entries and its sheets fit a ${size.width}x${size.height} phone with the heavy household`, async ({ page }) => {
    await fakeKeyboard(page);
    await start(page, { size, seed: seedStressHousehold });
    await openNewLookEntries(page, `/entries?view=person-tim&month=${STRESS.month}`);
    await expectFits(page);
    // The longest shop's row and its sheet.
    const row = page.locator(".entry-row").filter({ hasText: STRESS.longShop.slice(0, 20) }).first();
    // In the middle of the screen, clear of the pinned day.
    await row.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await expectFits(page);
    await row.locator(".entry-row-amount").click();
    const sheet = page.getByRole("dialog", { name: "Edit entry" });
    await expect(sheet).toBeVisible();
    await expectFits(page);
    const note = sheet.locator("[data-row='note'] textarea");
    await note.focus();
    await setKeyboard(page, 300);
    await expectFits(page, { mustSee: ["[data-row='note'] textarea"] });
    await setKeyboard(page, 0);
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sheet).toBeHidden();
    // The category list with its search and the keyboard up.
    await pickCategoryOpen(page, row);
    await expectFits(page);
    await page.getByRole("combobox", { name: "Search categories" }).focus();
    await setKeyboard(page, 300);
    await expectFits(page, { mustSee: ["input[role='combobox']"] });
    await setKeyboard(page, 0);
    await page.keyboard.press("Escape");
    // View and scope.
    await page.locator(".entries-totals-rows .lsd-row[data-row='filters']").click();
    await expect(page.locator(".mobile-context-dialog")).toBeVisible();
    await expectFits(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(".mobile-context-dialog")).toHaveCount(0);
    // Just paid from the +.
    await openJustPaid(page);
    await expectFits(page);
  });
}

async function pickCategoryOpen(page, row) {
  await row.locator(".entry-row-category-button").click();
  await expect(page.locator(".is-category-sheet")).toBeVisible();
}

// The strip is the category filter (owner decision, 2026-12-19): "+N more"
// shows only those N smaller categories and the filters row says so, a word
// inside narrows to one, "all ›" clears, and clearing in the filters sheet
// zooms the strip out.
const urlCategories = (page) => new URL(page.url()).searchParams.getAll("entry_category");
async function rowCategories(page) {
  await expect(page.locator(".entry-row-main").first()).toBeVisible();
  // textContent: rows below the fold are not drawn yet (content-visibility).
  return page.locator(".entry-row-main .entry-row-category-label").evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));
}

test("the strip filters the list: +N more, a word inside, all ›, and cleared from the filters sheet", async ({ page }) => {
  await start(page);
  await openNewLookEntries(page);
  const strip = page.locator(".entries-panel-new-look-strip .nl-strip");
  const filtersRow = page.locator(".entries-totals-rows .lsd-row[data-row='filters']");
  await expect(filtersRow).toContainText("All entries");
  const more = strip.locator("[data-strip-word='more']");
  await expect(more).toBeVisible();
  const count = Number((await more.getAttribute("aria-label")).match(/\d+/)[0]);
  await more.click();
  await expect(strip.locator(".nl-strip-trail")).toBeVisible();
  await expect.poll(() => urlCategories(page).length).toBe(count);
  await expect(filtersRow).toContainText(`${count} smaller categories`);
  const smaller = urlCategories(page);
  const zoomWords = await strip.locator(".nl-strip-word").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-strip-word")));
  expect([...zoomWords].sort()).toEqual([...smaller].sort());
  for (const name of await rowCategories(page)) expect(smaller).toContain(name.trim());
  // A word inside the zoom: only that category, still zoomed, named in the row.
  const word = strip.locator(".nl-strip-word").first();
  const name = await word.getAttribute("data-strip-word");
  await word.click();
  await expect.poll(() => urlCategories(page)).toEqual([name]);
  await expect(strip.locator(".nl-strip-trail")).toBeVisible();
  await expect(word).toHaveAttribute("aria-pressed", "true");
  await expect(filtersRow).toContainText(name);
  for (const shown of await rowCategories(page)) expect(shown.trim()).toBe(name);
  // The same word again: back to the smaller categories.
  await word.click();
  await expect.poll(() => urlCategories(page).length).toBe(count);
  await expect(filtersRow).toContainText(`${count} smaller categories`);
  // "all ›": the category filter cleared, the strip zoomed out.
  await strip.locator("[data-strip-back]").click();
  await expect.poll(() => urlCategories(page)).toEqual([]);
  await expect(strip.locator(".nl-strip-trail")).toHaveCount(0);
  await expect(filtersRow).toContainText("All entries");
  // Cleared from the filters sheet: the strip follows.
  await more.click();
  await expect(strip.locator(".nl-strip-trail")).toBeVisible();
  await filtersRow.click();
  const sheet = page.locator(".mobile-context-dialog");
  await sheet.getByRole("button", { name: "Reset filters" }).click();
  if (await sheet.isVisible()) await sheet.getByRole("button", { name: "Done" }).click();
  await expect.poll(() => urlCategories(page)).toEqual([]);
  await expect(strip.locator(".nl-strip-trail")).toHaveCount(0);
  await expect(strip.locator("[data-strip-word='more']")).toBeVisible();
});

// A way back (owner decision, 2026-12-19): the filters row says what is
// picked and an × beside it clears the category filter in one tap.
test("the × beside the filters row clears the category filter, and is not there without one", async ({ page }) => {
  await start(page);
  await openNewLookEntries(page);
  const strip = page.locator(".entries-panel-new-look-strip .nl-strip");
  const filtersRow = page.locator(".entries-totals-rows .lsd-row[data-row='filters']");
  const clear = page.getByRole("button", { name: "Clear the category filter" });
  await expect(clear).toHaveCount(0);
  const word = strip.locator(".nl-strip-word:not(.is-rest)").first();
  const name = await word.getAttribute("data-strip-word");
  await word.click();
  await expect(filtersRow).toContainText(name);
  await expect(clear).toBeVisible();
  const box = await clear.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await clear.click();
  await expect.poll(() => urlCategories(page)).toEqual([]);
  await expect(clear).toHaveCount(0);
  await expect(filtersRow).toContainText("All entries");
  // The same word again clears it too.
  await word.click();
  await expect(clear).toBeVisible();
  await word.click();
  await expect.poll(() => urlCategories(page)).toEqual([]);
  await expect(clear).toHaveCount(0);
  // The smaller categories: the × clears them and the strip zooms out.
  await strip.locator("[data-strip-word='more']").click();
  await expect(filtersRow).toContainText("smaller categories");
  await clear.click();
  await expect.poll(() => urlCategories(page)).toEqual([]);
  await expect(strip.locator(".nl-strip-trail")).toHaveCount(0);
});

// The strip opens into a donut (owner decision, 2026-12-19).
test("a tap on the bar opens the donut: every category, a slice or a name filters, close folds it", async ({ page }) => {
  await start(page);
  await openNewLookEntries(page);
  const strip = page.locator(".entries-panel-new-look-strip .nl-strip");
  await strip.locator(".nl-strip-bar").click();
  const donut = strip.locator(".nl-donut");
  await expect(donut).toBeVisible();
  await expect(strip.locator(".nl-strip-bar")).toHaveCount(0);
  await expect(donut.locator(".nl-donut-total")).toContainText("$");
  const rows = donut.locator("[data-donut-row]");
  const names = await rows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-donut-row")));
  expect(names.length).toBeGreaterThan(7);
  // One slice for every category, each in its own row's colour, the small
  // ones too: no grouped, hatched "everything else" (owner decision,
  // 2026-12-19).
  const slices = await donut.locator(".nl-donut-slice").evaluateAll((nodes) => nodes.map((node) => ({ name: node.getAttribute("data-slice"), stroke: node.style.stroke, length: parseFloat(node.getAttribute("stroke-dasharray")) })));
  expect(slices.map((slice) => slice.name)).toEqual(names);
  await expect(donut.locator("pattern, .nl-donut-slice.is-rest, [data-slice='more']")).toHaveCount(0);
  const swatches = await rows.evaluateAll((nodes) => nodes.map((node) => node.querySelector(".nl-donut-swatch").style.background));
  expect(slices.map((slice) => slice.stroke)).toEqual(swatches);
  expect(new Set(swatches).size, "each slice has its own colour").toBe(swatches.length);
  // The smallest still has an arc a finger can find (7.5 degrees, less the hairline gap).
  const round = 2 * Math.PI * 80;
  expect(Math.min(...slices.map((slice) => slice.length))).toBeGreaterThanOrEqual(round * (1 / 48 - 0.004) - 0.01);
  // A tap on the smallest slice filters to it.
  const smallest = names.at(-1);
  await donut.locator(`.nl-donut-slice[data-slice='${smallest}']`).dispatchEvent("click");
  await expect.poll(() => urlCategories(page)).toEqual([smallest]);
  await page.getByRole("button", { name: "Clear the category filter" }).click();
  await expect.poll(() => urlCategories(page)).toEqual([]);
  await expect(rows.first().locator(".nl-donut-amount")).toContainText("$");
  // A name filters as a word does; the donut stays open.
  await rows.nth(1).click();
  await expect.poll(() => urlCategories(page)).toEqual([names[1]]);
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
  // A slice too (a ring's middle is not on its stroke, so dispatch the tap).
  await page.getByRole("button", { name: "Clear the category filter" }).click();
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "false");
  await donut.locator(`.nl-donut-slice[data-slice='${names[0]}']`).dispatchEvent("click");
  await expect.poll(() => urlCategories(page)).toEqual([names[0]]);
  // "close" folds it back into the strip.
  await donut.getByRole("button", { name: "close" }).click();
  await expect(donut).toHaveCount(0);
  await expect(strip.locator(".nl-strip-bar")).toBeVisible();
});

test("with money hidden the donut shows shares only", async ({ page }) => {
  await start(page, { moneyShown: false });
  await openNewLookEntries(page);
  const strip = page.locator(".entries-panel-new-look-strip .nl-strip");
  await strip.locator(".nl-strip-bar").click();
  const donut = strip.locator(".nl-donut");
  await expect(donut).toBeVisible();
  await expect(donut.locator(".nl-donut-total")).toHaveCount(0);
  await expect(donut.locator(".nl-donut-amount")).toHaveCount(0);
  await expect(donut).not.toContainText("$");
  await expect(donut.locator(".nl-donut-share").first()).toContainText(/%/);
});

for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`the open donut fits a ${size.width}x${size.height} phone with the heavy household`, async ({ page }) => {
    await start(page, { size, seed: seedStressHousehold });
    await openNewLookEntries(page, `/entries?view=household&month=${STRESS.month}`);
    await page.locator(".entries-panel-new-look-strip .nl-strip-bar").click();
    await expect(page.locator(".nl-donut")).toBeVisible();
    await expect(page.locator(".nl-donut [data-donut-row]").first()).toBeVisible();
    await expectFits(page, { root: ".nl-donut" });
    await expectFits(page);
  });
}

test("the strip's bar has a coloured part for every category, the ones behind +N more too, and a hold reads a small one", async ({ page }) => {
  await start(page);
  await openNewLookEntries(page);
  const strip = page.locator(".entries-panel-new-look-strip .nl-strip");
  const more = strip.locator("[data-strip-word='more']");
  await expect(more).toBeVisible();
  const hidden = Number((await more.getAttribute("aria-label")).match(/\d+/)[0]);
  const words = await strip.locator(".nl-strip-word:not(.is-rest)").count();
  const parts = strip.locator(".nl-strip-part");
  await expect(parts).toHaveCount(words + hidden);
  const colours = await parts.evaluateAll((nodes) => nodes.map((node) => ({ inline: node.style.background, image: getComputedStyle(node).backgroundImage, width: node.getBoundingClientRect().width })));
  for (const part of colours) {
    expect(part.inline, "a part in its category's colour").toMatch(/var\(--cat-/);
    expect(part.image, "no hatch").toBe("none");
    expect(part.width).toBeGreaterThanOrEqual(3);
  }
  // A hold at the bar's right end reads the smallest category by name.
  const last = await parts.last().getAttribute("data-strip-part");
  const bar = await strip.locator(".nl-strip-bar").boundingBox();
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(750);
  await page.mouse.move(bar.x + bar.width - 1, bar.y + bar.height / 2);
  await expect(strip.locator(".nl-strip-readout strong")).toHaveText(last);
  await page.mouse.up();
  await expect.poll(() => urlCategories(page)).toEqual([last]);
});

// With a category filter the donut shows the selection (owner decision,
// 2026-12-19): one "spent" on the screen, the picked total over the whole.
test("a filtered donut shows the page's spent figure over the whole, and fades the rest", async ({ page }) => {
  await start(page);
  await openNewLookEntries(page);
  const strip = page.locator(".entries-panel-new-look-strip .nl-strip");
  await strip.locator("[data-strip-word='more']").click();
  await expect(page.locator(".entries-totals-rows .lsd-row[data-row='filters']")).toContainText("smaller categories");
  const spent = (await page.locator(".entries-totals-lead [data-fig]").first().innerText()).trim();
  await strip.locator(".nl-strip-bar").click();
  const donut = strip.locator(".nl-donut");
  const middle = donut.locator(".nl-donut-total[data-donut-total='picked']");
  await expect(middle.locator("strong")).toHaveText(spent);
  await expect(middle.locator("span")).toContainText(/^of \$/);
  // Only the smaller categories are in colour, each its own slice; the top
  // slices fade, as do their rows.
  const smaller = urlCategories(page);
  expect(smaller.length).toBeGreaterThan(1);
  const inColour = await donut.locator(".nl-donut-slice:not(.is-faded)").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-slice")));
  expect([...inColour].sort()).toEqual([...smaller].sort());
  await expect(donut.locator(".nl-donut-slice.is-faded")).toHaveCount((await donut.locator(".nl-donut-slice").count()) - smaller.length);
  await expect(donut.locator(".nl-donut-row.is-faded").first()).toBeVisible();
  const picked = donut.locator(".nl-donut-row.is-selected");
  expect(await picked.count()).toBe((await page.evaluate(() => new URL(location.href).searchParams.getAll("entry_category"))).length);
  expect(Number(await picked.first().evaluate((node) => getComputedStyle(node).fontWeight))).toBeGreaterThanOrEqual(600);
  // Cleared: the whole again, nothing faded.
  await page.getByRole("button", { name: "Clear the category filter" }).click();
  await expect(donut.locator(".nl-donut-total[data-donut-total='all']")).toContainText("spent");
  await expect(donut.locator(".nl-donut-slice.is-faded")).toHaveCount(0);
});

test("with money hidden a filtered donut shows the picked share, no amounts", async ({ page }) => {
  await start(page, { moneyShown: false });
  await openNewLookEntries(page);
  const strip = page.locator(".entries-panel-new-look-strip .nl-strip");
  await strip.locator("[data-strip-word='more']").click();
  await strip.locator(".nl-strip-bar").click();
  const donut = strip.locator(".nl-donut");
  await expect(donut.locator(".nl-donut-total[data-donut-total='picked'] strong")).toHaveText(/^(<1|\d+)%$/);
  await expect(donut).not.toContainText("$");
  await expect(donut.locator(".nl-donut-slice.is-faded").first()).toBeAttached();
});
