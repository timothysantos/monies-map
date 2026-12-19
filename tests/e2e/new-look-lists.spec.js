import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { postJson, reseedDemo } from "./helpers";

// The new look's lists, menus, states and rows (design.md "New look",
// components; the owner's v10 mock and the Metro row 'M1'): the figure menu
// (a sheet on a phone, a flat popover on a wide screen), the one category
// list (drawn at once, the best guess dropped into its held place), the
// other choosers' lists, the empty and loading states, and the Entries and
// Splits rows (no icon column, the category word in its colour, the faint
// mark behind). Light and dark, phone and desk, money hidden, phone fit with
// the heavy household. With the switch off each stays as it was.

const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const MONTH = "2026-05";
const SHOTS = process.env.NLC_SHOTS_DIR || "test-results/new-look-lists";

test.use({ hasTouch: true });

async function start(page, { on = true, size = PHONE, seed = reseedDemo, mode = "light", hidden = false } = {}) {
  await page.addInitScript(({ isOn, colourMode, isHidden }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", isHidden ? "false" : "true");
    window.localStorage.setItem("monies-map:colour-mode", colourMode);
    if (isOn) window.localStorage.setItem("monies.newLook.v1", "on");
    else window.localStorage.removeItem("monies.newLook.v1");
  }, { isOn: on, colourMode: mode, isHidden: hidden });
  await page.setViewportSize(size);
  await seed(page);
}

async function open(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 60_000 }).toBe(true);
}

const style = (locator, names) => locator.evaluate((element, keys) => {
  const computed = getComputedStyle(element);
  return Object.fromEntries(keys.map((key) => [key, computed.getPropertyValue(key)]));
}, names);

// ---- The figure menu --------------------------------------------------------

for (const mode of ["light", "dark"]) {
  test(`phone, ${mode}: a figure opens a sheet with the figure large and its places as rows; the scrim closes it`, async ({ page }) => {
    await start(page, { mode });
    await open(page, `/summary?view=household&month=${MONTH}`);
    const figure = page.locator(".nl-figure[data-figure='spent']:visible").first();
    const text = (await figure.textContent()).trim();
    await figure.click();
    const menu = page.locator(".figure-menu.is-sheet");
    await expect(menu).toBeVisible();
    const look = await style(menu, ["font-family", "box-shadow", "position", "bottom", "border-top-left-radius"]);
    expect(look["font-family"]).toContain("Inter Tight");
    expect(look["box-shadow"]).toBe("none");
    expect(look.position).toBe("fixed");
    expect(look["border-top-left-radius"]).toBe("0px");
    // The figure, heavy, is the amount the page shows.
    const amount = menu.locator(".figure-menu-amount");
    await expect(amount).toBeVisible();
    expect(text).toContain((await amount.textContent()).trim());
    expect(Number((await style(amount, ["font-weight"]))["font-weight"])).toBeGreaterThanOrEqual(800);
    // One line, inside the sheet.
    const [amountBox, menuBox] = [await amount.boundingBox(), await menu.boundingBox()];
    expect(amountBox.height).toBeLessThan(80);
    expect(amountBox.x + amountBox.width).toBeLessThanOrEqual(menuBox.x + menuBox.width + 0.5);
    // View entries, Open plan, Ask about this: hairline rows of 50 px or more.
    const rows = menu.locator(".money-action");
    await expect(rows).toHaveCount(3);
    for (const box of await rows.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height))) {
      expect(box).toBeGreaterThanOrEqual(50);
    }
    await expect(rows.first()).toBeFocused();
    await expectFits(page);
    await page.screenshot({ path: `${SHOTS}/figure-menu-phone-${mode}.png` });
    // The scrim closes it; nothing under it acted.
    await page.mouse.click(195, 60);
    await expect(page.locator(".figure-menu")).toHaveCount(0);
    await expect(page).toHaveURL(/\/summary/);
  });
}

test("phone: View entries in the sheet still opens the figure's rows; Close closes and gives the figure its focus back", async ({ page }) => {
  await start(page);
  await open(page, `/summary?view=household&month=${MONTH}`);
  const figure = page.locator(".nl-figure[data-figure='spent']:visible").first();
  await figure.click();
  await page.locator(".figure-menu-close").click();
  await expect(page.locator(".figure-menu")).toHaveCount(0);
  await expect(figure).toBeFocused();
  await figure.click();
  await page.locator(".figure-menu .money-action[data-action='entries']").click();
  await expect(page).toHaveURL(/\/entries\?.*entry_figure=spending/);
});

test("money hidden: the sheet's figure is the hidden mark, with no sign", async ({ page }) => {
  await start(page, { hidden: true });
  await open(page, `/summary?view=household&month=${MONTH}`);
  await page.locator(".nl-figure[data-figure='kept']:visible").first().click();
  await expect(page.locator(".figure-menu-amount")).toHaveText("••••");
});

for (const mode of ["light", "dark"]) {
  test(`desk, ${mode}: the same menu is a flat popover with a hairline and no shadow`, async ({ page }) => {
    await start(page, { size: DESK, mode });
    await open(page, `/summary?view=household&month=${MONTH}`);
    await page.locator(".nl-figure[data-figure='spent']:visible").first().click();
    const menu = page.locator(".figure-menu.is-popover");
    await expect(menu).toBeVisible();
    const look = await style(menu, ["box-shadow", "border-top-width", "border-top-left-radius", "position"]);
    expect(look["box-shadow"]).toBe("none");
    expect(look["border-top-width"]).toBe("1px");
    expect(look["border-top-left-radius"]).toBe("0px");
    expect(look.position).toBe("absolute");
    await expect(page.locator(".figure-menu-shield")).toHaveCount(0);
    await expect(menu.locator(".figure-menu-amount")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/figure-menu-desk-${mode}.png` });
  });
}

test("switch off: the figure menu is the old card under the figure, no sheet and no large figure", async ({ page }) => {
  await start(page, { on: false });
  await open(page, `/summary?view=household&month=${MONTH}`);
  await page.locator("[data-fig]").first().click();
  const menu = page.locator(".figure-menu");
  await expect(menu).toBeVisible();
  await expect(menu).not.toHaveClass(/is-sheet|is-popover/);
  await expect(menu.locator(".figure-menu-amount")).toHaveCount(0);
  expect((await style(menu, ["box-shadow"]))["box-shadow"]).not.toBe("none");
});

// ---- The category list ----------------------------------------------------

test("the category list draws at once while the best guess is on its way, and the guess drops into its held place without moving a row", async ({ page }) => {
  await start(page);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/entries/category-guess", async (route) => {
    await held;
    await route.fulfill({ json: { ok: true, guess: { categoryName: "Groceries" } } });
  });
  await open(page, `/entries?view=household&month=${MONTH}`);
  await page.locator(".entry-row-category-button").nth(1).click();
  const list = page.locator(".category-pick");
  // Drawn before any guess: the held place, the labels and every category.
  await expect(list.locator(".category-pick-row").first()).toBeVisible();
  await expect(list.locator(".category-pick-slot")).toHaveCount(1);
  await expect(list.locator(".category-pick-label")).toHaveText(["Best guess", "A to Z"]);
  const firstAtoZ = list.locator(".category-pick-row").first();
  const name = await firstAtoZ.getAttribute("data-category-option");
  const before = await firstAtoZ.boundingBox();
  release();
  const guess = list.locator(".category-pick-row.is-guess");
  await expect(guess).toHaveAttribute("data-category-option", "Groceries");
  await expect(list.locator(".category-pick-slot")).toHaveCount(0);
  const after = await list.locator(`.category-pick-row:not(.is-guess)[data-category-option="${name}"]`).boundingBox();
  expect(Math.abs(after.y - before.y)).toBeLessThan(1);
  // Heavy, no icon discs; the current one heavy with its ✓.
  expect(Number((await style(guess, ["font-weight"]))["font-weight"])).toBeGreaterThanOrEqual(800);
  await expect(list.locator(".category-pick-row-icon:visible")).toHaveCount(0);
  const current = list.locator(".category-pick-row.is-selected").last();
  expect(Number((await style(current, ["font-weight"]))["font-weight"])).toBeGreaterThanOrEqual(800);
  await expect(current.locator(":scope > svg")).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/category-list-phone-light.png` });
});

test("no guess at once: the held place closes; a late no-guess, or a touched list, keeps it as an empty row so nothing moves under the finger", async ({ page }) => {
  await start(page);
  await page.route("**/api/entries/category-guess", (route) => route.fulfill({ json: { ok: true, guess: null } }));
  await open(page, `/entries?view=household&month=${MONTH}`);
  await page.locator(".entry-row-category-button").nth(1).click();
  const list = page.locator(".category-pick");
  await expect(list.locator(".category-pick-row").first()).toBeVisible();
  await expect(list.locator(".category-pick-slot")).toHaveCount(0);
  await expect(list.locator(".category-pick-label")).toHaveCount(0);
  await page.keyboard.press("Escape");

  let releaseAgain;
  const heldAgain = new Promise((resolve) => { releaseAgain = resolve; });
  await page.unroute("**/api/entries/category-guess");
  await page.route("**/api/entries/category-guess", async (route) => {
    await heldAgain;
    await route.fulfill({ json: { ok: true, guess: null } });
  });
  await page.locator(".entry-row-category-button").nth(2).click();
  await expect(list.locator(".category-pick-slot")).toHaveCount(1);
  const row = list.locator(".category-pick-row").nth(2);
  const box = await row.boundingBox();
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  releaseAgain();
  await expect(list.locator(".category-pick-slot.is-empty")).toHaveCount(1);
  expect(Math.abs((await row.boundingBox()).y - box.y)).toBeLessThan(1);
  await page.mouse.up();
});

test("desk: the category list is a flat popover with a hairline and no shadow", async ({ page }) => {
  await start(page, { size: DESK, mode: "dark" });
  await open(page, `/entries?view=household&month=${MONTH}`);
  await page.locator(".entry-row-category-button").first().click();
  const popover = page.locator(".category-popover");
  await expect(popover.locator(".category-pick-row").first()).toBeVisible();
  const look = await style(popover, ["box-shadow", "border-top-left-radius"]);
  expect(look["box-shadow"]).toBe("none");
  expect(look["border-top-left-radius"]).toBe("0px");
  await page.screenshot({ path: `${SHOTS}/category-list-desk-dark.png` });
});

test("desk: a guess that arrives while a search is typed puts no row above the results, and Enter picks the highlighted row", async ({ page }) => {
  await start(page, { size: DESK });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/entries/category-guess", async (route) => {
    await held;
    await route.fulfill({ json: { ok: true, guess: { categoryName: "Groceries" } } });
  });
  await open(page, `/entries?view=household&month=${MONTH}`);
  await page.locator(".entry-row-category-button").nth(1).click();
  const popover = page.locator(".category-popover");
  const search = popover.getByRole("combobox");
  await search.click();
  await search.fill("e");
  await search.press("ArrowDown");
  await search.press("ArrowDown");
  const highlighted = async () => {
    const id = await search.getAttribute("aria-activedescendant");
    return id ? page.locator(`[id="${id}"]`).getAttribute("data-category-option") : null;
  };
  const picked = await highlighted();
  expect(picked).toBeTruthy();
  const first = popover.locator(".category-pick-row").first();
  const firstName = await first.getAttribute("data-category-option");
  const firstBox = await first.boundingBox();

  const answered = page.waitForResponse((response) => response.url().includes("/api/entries/category-guess"));
  release();
  await answered;
  await page.waitForTimeout(300);
  // Nothing was put above the results: the same first row, where it was,
  // and the highlight still on the row the keys reached.
  await expect(first).toHaveAttribute("data-category-option", firstName);
  expect(Math.abs((await first.boundingBox()).y - firstBox.y)).toBeLessThan(1);
  expect(await highlighted()).toBe(picked);

  const saved = page.waitForRequest((request) => /\/api\/entries\/update/.test(request.url()));
  await search.press("Enter");
  expect((await saved).postData()).toContain(`"categoryName":"${picked}"`);
});

// ---- The Entries row ---------------------------------------------------------

for (const mode of ["light", "dark"]) {
  test(`phone, ${mode}: an Entries row has no icon column; the category word in its colour opens the list; the mark sits behind, left of the amount`, async ({ page }) => {
    await start(page, { mode });
    await open(page, `/entries?view=household&month=${MONTH}`);
    const row = page.locator(".entry-row-main").nth(1);
    await expect(row).toBeVisible();
    // No icon column: the shop starts at the row's left (after the colour edge).
    await expect(row.locator(".entry-row-category .category-icon")).toBeHidden();
    const [rowBox, nameBox] = [await row.boundingBox(), await row.locator(".entry-row-description > strong").boundingBox()];
    expect(nameBox.x - rowBox.x).toBeLessThan(16);
    // The shop and the amount on line one, top-aligned; the meta line under both, full width.
    const amountBox = await row.locator(".entry-row-amount").boundingBox();
    expect(Math.abs(amountBox.y - nameBox.y)).toBeLessThan(12);
    const wordBox = await row.locator(".entry-row-category-button strong").boundingBox();
    expect(wordBox.y).toBeGreaterThan(nameBox.y + nameBox.height - 4);
    // The mark: drawn only, behind the words, and clear of every digit.
    const mark = row.locator(".entry-row-mark");
    const markLook = await style(mark, ["pointer-events", "z-index", "opacity"]);
    expect(markLook["pointer-events"]).toBe("none");
    expect(markLook["z-index"]).toBe("-1");
    expect(Number(markLook.opacity)).toBeLessThanOrEqual(mode === "dark" ? 0.16 : 0.06);
    const digits = await row.locator(".entry-row-amount > strong").boundingBox();
    const markBox = await mark.boundingBox();
    expect(markBox.x + markBox.width).toBeLessThanOrEqual(digits.x - 4);
    // The word, coloured, opens the category list.
    await row.locator(".entry-row-category-button").click();
    await expect(page.locator(".category-pick-row").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: `${SHOTS}/entries-rows-phone-${mode}.png` });
  });
}

// Two new entries on Splits: one half and half, one 60/40.
async function addOnSplits(page) {
  for (const [description, basisPoints] of [["Evenly Shared Shop", 5000], ["Lopsided Shop", 6000]]) {
    const created = await postJson(page, "/api/entries/create", {
      date: `${MONTH}-28`, description, accountName: "UOB One", categoryName: "Groceries",
      amountMinor: 2_210, entryType: "expense", ownershipType: "direct", ownerName: "Tim"
    });
    await postJson(page, "/api/splits/expenses/from-entry", { entryId: created.entryId, splitGroupId: null, splitBasisPoints: basisPoints });
  }
}

test("a row on Splits shows the view's part beside the amount; a day's total is plain ink, not a money tone", async ({ page }) => {
  await start(page);
  await addOnSplits(page);
  await open(page, `/entries?view=household&month=${MONTH}`);
  const row = (name) => page.locator(".entry-row-main").filter({ hasText: name });
  await expect(row("Evenly Shared Shop").locator(".entry-row-share")).toHaveText("half $11.05");
  await expect(row("Lopsided Shop").locator(".entry-row-share")).toHaveText(/^yours \$(13\.26|8\.84)$/);
  const share = row("Evenly Shared Shop").locator(".entry-row-share");
  // On screen, so the row is laid out (rows off screen skip layout).
  await share.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/entries-share-phone-light.png` });
  // Beside the amount, on its line, smaller and light.
  const amount = share.locator("xpath=following-sibling::strong");
  const [shareBox, amountBox] = [await share.boundingBox(), await amount.boundingBox()];
  expect(shareBox.x + shareBox.width).toBeLessThanOrEqual(amountBox.x);
  // On the amount's line (baseline-aligned, so within its box).
  expect(shareBox.y).toBeGreaterThanOrEqual(amountBox.y - 1);
  expect(Math.abs(shareBox.y + shareBox.height - (amountBox.y + amountBox.height))).toBeLessThan(6);
  expect(Number((await style(share, ["font-weight"]))["font-weight"])).toBeLessThanOrEqual(300);
  const total = page.locator(".entries-date-total").first();
  await expect(total).not.toHaveClass(/money-/);
  const [totalInk, pageInk] = await total.evaluate((element) => [getComputedStyle(element).color, getComputedStyle(document.querySelector(".entries-date-head > strong")).color]);
  expect(totalInk).toBe(pageInk);
  await expect(total.locator("b")).toHaveCount(1);
});

test("money hidden: no part beside the amount and the day total is the hidden mark", async ({ page }) => {
  await start(page, { hidden: true });
  await addOnSplits(page);
  await open(page, `/entries?view=household&month=${MONTH}`);
  await expect(page.locator(".entry-row-main").first()).toBeVisible();
  await expect(page.locator(".entry-row-share")).toHaveCount(0);
  await expect(page.locator(".entries-date-total").first()).toHaveText("••••");
});

for (const mode of ["light", "dark"]) {
  test(`${mode}: a Splits row says what you lent (+) or borrowed (-), the whole bill beside it, and who paid`, async ({ page }) => {
    await start(page, { mode });
    await open(page, "/splits?view=person-tim&month=2026-06&split_group=split-group-none");
    const card = page.locator(".split-activity-card").filter({ has: page.locator(".split-activity-of") }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.locator(".split-activity-of")).toHaveText(/^of \S*\$[\d,]+(\.\d\d)?$/);
    await expect(card.locator(".split-activity-dollars")).toHaveText(/^[+-]/);
    await expect(card.locator(".split-activity-copy p").first()).toHaveText(/ · (you paid|.+ paid)$/);
    await expect(card.locator(".split-activity-mark")).toHaveCount(1);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/splits-rows-phone-${mode}.png` });
  });
}

test("money hidden: a Splits row shows no sign and no bill beside it", async ({ page }) => {
  await start(page, { hidden: true });
  await open(page, "/splits?view=person-tim&month=2026-06&split_group=split-group-none");
  await expect(page.locator(".split-activity-card").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".split-activity-of")).toHaveCount(0);
  await expect(page.locator(".split-activity-dollars").first()).toHaveText("••••");
});

test("money hidden: a row's amount is the hidden mark, whole, with no cents and no tone", async ({ page }) => {
  await start(page, { hidden: true });
  await open(page, `/entries?view=household&month=${MONTH}`);
  const amount = page.locator(".entry-row-amount > strong").first();
  await expect(amount).toHaveText("••••");
  await expect(amount.locator(".entry-row-cents")).toHaveCount(0);
});

test("switch off: the row keeps its icon column, its amount in one piece and no mark", async ({ page }) => {
  await start(page, { on: false });
  await open(page, `/entries?view=household&month=${MONTH}`);
  const row = page.locator(".entry-row-main").first();
  await expect(row.locator(".entry-row-category .category-icon")).toBeVisible();
  await expect(page.locator(".entry-row-mark, .entry-row-dollars, .entry-row-cents")).toHaveCount(0);
});

for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`Entries and Splits rows, the category list and the figure menu fit a ${size.width}x${size.height} phone with the heavy household`, async ({ page }) => {
    await start(page, { size, seed: seedStressHousehold, mode: "dark" });
    await open(page, `/entries?view=household&month=${STRESS.month}`);
    await expect(page.locator(".entry-row-main").first()).toBeVisible();
    await expectFits(page);
    await page.locator(".entry-row-main").nth(3).scrollIntoViewIfNeeded();
    await expectFits(page);
    if (size.width === 390) await page.screenshot({ path: `${SHOTS}/entries-rows-heavy-dark.png` });
    await page.locator(".entry-row-category-button").nth(1).click();
    await expect(page.locator(".category-pick-row").first()).toBeVisible();
    await expectFits(page);
    await page.keyboard.press("Escape");
    // As new-look-splits.spec.js opens it: one person, the long group.
    const groups = (await (await page.request.get("/api/trip-events?with=split-groups")).json()).splitGroups;
    const longGroup = groups.find((item) => item.name === STRESS.group);
    await postJson(page, "/api/splits/expenses/create", {
      groupId: longGroup.id, date: STRESS.today, description: STRESS.longShop, categoryName: "Food & Drinks",
      payerPersonName: STRESS.tim, amountMinor: 12_345_678, note: "", splitBasisPoints: 5000, splitAmountMinor: 6_172_839
    });
    await open(page, `/splits?view=person-tim&month=${STRESS.month}&split_group=${longGroup.id}`);
    await expect(page.locator("article.panel-splits .splits-lead")).toBeVisible({ timeout: 60_000 });
    const card = page.locator(".split-activity-card").first();
    await expect(card).toBeAttached({ timeout: 30_000 });
    await expect(card.locator(".split-activity-mark")).toHaveCount(1);
    await expect(card.locator(".split-activity-leading")).toHaveCount(0);
    // Splits scrolls to the group's activity once it has loaded; check
    // from the top once that has settled.
    await page.waitForTimeout(1_000);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await expectFits(page);
    {
      await card.evaluate((element) => window.scrollTo(0, element.getBoundingClientRect().top + window.scrollY - 160));
      if (size.width === 390) await page.screenshot({ path: `${SHOTS}/splits-rows-heavy-dark.png` });
    }
    await open(page, "/summary");
    await page.locator(".nl-figure[data-figure='spent']:visible").first().click();
    await expect(page.locator(".figure-menu.is-sheet")).toBeVisible();
    await expectFits(page, { root: ".figure-menu" });
  });
}

// ---- Empty and loading ----------------------------------------------------------

for (const mode of ["light", "dark"]) {
  test(`${mode}: an empty list is one light sentence and one action word: no card, no disc, no fill`, async ({ page }) => {
    await start(page, { mode });
    await open(page, `/entries?view=household&month=${MONTH}&entry_search=zzqqxxnothing`);
    const empty = page.locator(".entries-empty-state");
    await expect(empty).toBeVisible();
    const look = await style(empty, ["border-top-left-radius", "background-color", "box-shadow", "border-top-width"]);
    expect(look["border-top-left-radius"]).toBe("0px");
    expect(look["background-color"]).toBe("rgba(0, 0, 0, 0)");
    expect(look["box-shadow"]).toBe("none");
    await expect(empty.locator(".state-bubble")).toBeHidden();
    const title = empty.locator(".state-title");
    expect(Number((await style(title, ["font-weight"]))["font-weight"])).toBeLessThanOrEqual(300);
    const action = empty.getByRole("button");
    await expect(action).toHaveCount(1);
    expect((await style(action, ["background-color"]))["background-color"]).toBe("rgba(0, 0, 0, 0)");
    await action.click();
    await expect(page).not.toHaveURL(/entry_search/);
    await page.goto(`/entries?view=household&month=${MONTH}&entry_search=zzqqxxnothing`);
    await expect(empty).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/empty-phone-${mode}.png` });
  });
}

test("loading is flat hairline bars where the page will be: no rounded slabs, no shimmer, no spinner", async ({ page }) => {
  await start(page, { mode: "dark" });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(/\/api\/entries-page/, async (route) => { await held; await route.continue(); });
  await page.goto(`/entries?view=household&month=${MONTH}`, { waitUntil: "domcontentloaded" });
  const skeleton = page.locator(".state-skeleton");
  await expect(skeleton).toBeVisible({ timeout: 30_000 });
  const bars = skeleton.locator(".sk");
  for (const index of [0, 2, 4]) {
    const look = await bars.nth(index).evaluate((element) => {
      const computed = getComputedStyle(element);
      return { radius: computed.borderTopLeftRadius, shadow: computed.boxShadow, after: getComputedStyle(element, "::after").display };
    });
    expect(look.radius).toBe("0px");
    expect(look.shadow).toBe("none");
    expect(look.after).toBe("none");
  }
  expect((await style(skeleton.locator(".sk-panel"), ["border-top-width", "background-color"]))["border-top-width"]).toBe("0px");
  await page.screenshot({ path: `${SHOTS}/loading-phone-dark.png` });
  release();
  await expect(page.locator(".entry-row-main").first()).toBeVisible({ timeout: 30_000 });
});
