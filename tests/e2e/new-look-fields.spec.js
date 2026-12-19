import { expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { postJson, reseedDemo } from "./helpers";

// Fields and choices in the new look (design.md "New look", "Fields and
// choices"; new-look-fields.css), with Settings' "Try the new look" on, in
// the sheets and pages that use them: a field is a soft label over a light
// value on an underline that turns to the accent when focused; an amount
// being typed is heavy and large on the left with the decimal pad; a select
// shows its value and a soft ›; a date its value with no calendar glyph; a
// choice is words with the picked one heavy and underlined; a switch is
// "on · off" in words and still a switch. With the switch off nothing
// changes.

const PHONE = { width: 390, height: 844 };
const PHONES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }];
const NEW_LOOK_KEY = "monies.newLook.v1";
const MONTH = "2026-05";
const ENTRIES = `/entries?view=household&month=${MONTH}`;
const SPLITS = "/splits?view=person-tim&month=2025-10&split_group=split-group-none";

test.use({ hasTouch: true });

async function start(page, { size = PHONE, moneyShown = true, newLook = true, mode = "dark", seed = reseedDemo } = {}) {
  await page.addInitScript(({ key, shown, on, colourMode }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    window.localStorage.setItem("monies-map:colour-mode", colourMode);
    if (on) window.localStorage.setItem(key, "on");
    else window.localStorage.removeItem(key);
  }, { key: NEW_LOOK_KEY, shown: moneyShown, on: newLook, colourMode: mode });
  await page.setViewportSize(size);
  return seed(page);
}

// The fields' look arrives with the new look's chunk, after the page draws.
async function fieldsReady(page) {
  await expect(page.locator("html")).toHaveAttribute("data-new-look", "", { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => [...document.styleSheets].some((sheet) => {
    try {
      return [...sheet.cssRules].some((rule) => rule.cssText.includes(".lsd-amount-input") && rule.cssText.includes("::selection"));
    } catch {
      return false;
    }
  })), { timeout: 30_000 }).toBe(true);
}

async function openEntries(page, path = ENTRIES, { styled = true } = {}) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".entry-row-main").first()).toBeVisible({ timeout: 60_000 });
  if (styled) await fieldsReady(page);
}

async function addEntry(page, description, fields = {}) {
  await postJson(page, "/api/entries/create", { date: `${MONTH}-28`, description, accountName: "UOB One", categoryName: "Groceries", amountMinor: 8_420, entryType: "expense", ownershipType: "direct", ownerName: "Tim", ...fields });
}

async function openEntrySheet(page, description) {
  await page.locator(".entry-row").filter({ hasText: description }).locator(".entry-row-amount").click();
  const sheet = page.getByRole("dialog", { name: "Edit entry" });
  await expect(sheet).toBeVisible();
  return sheet;
}

const css = (locator, property, pseudo = null) => locator.evaluate((element, [name, which]) => getComputedStyle(element, which).getPropertyValue(name), [property, pseudo]);
const px = async (locator, property, pseudo = null) => Number.parseFloat(await css(locator, property, pseudo));
const token = (page, name) => page.evaluate((value) => {
  const probe = document.createElement("span");
  probe.style.color = `var(${value})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}, name);

/** A field drawn as a label over an underline: no box, the line only below. */
async function expectUnderlined(field) {
  expect(await css(field, "border-top-width")).toBe("0px");
  expect(await css(field, "border-left-width")).toBe("0px");
  // 1.5px: a one-device-pixel screen (the test browser) draws it as 1px.
  expect(await px(field, "border-bottom-width")).toBeGreaterThanOrEqual(1);
  expect(await css(field, "border-top-left-radius")).toBe("0px");
  expect(await css(field, "box-shadow")).toBe("none");
}

/** A label in the soft 13px, not small bold capitals. */
async function expectSoftLabel(label) {
  expect(await px(label, "font-size")).toBe(13);
  expect(Number(await css(label, "font-weight"))).toBeLessThanOrEqual(400);
  expect(await css(label, "text-transform")).not.toBe("uppercase");
}

test("with the switch off the fields, amounts, choices and switches look as they did", async ({ page }) => {
  const description = `NL FIELDS OFF ${Date.now()}`;
  await start(page, { newLook: false, seed: async (current) => { await reseedDemo(current); await addEntry(current, description); } });
  await openEntries(page, ENTRIES, { styled: false });
  const sheet = await openEntrySheet(page, description);
  const amount = sheet.locator(".lsd-amount-input");
  expect(await px(amount, "font-size")).toBeLessThan(40);
  expect(await css(sheet.locator(".lsd-chip").first(), "border-top-left-radius")).not.toBe("0px");
  await page.keyboard.press("Escape");
  await page.goto("/settings?view=household", { waitUntil: "domcontentloaded" });
  await page.locator(".settings-section-toggle", { hasText: "What Ask remembers" }).click();
  const toggle = page.getByRole("switch", { name: "Let Ask handle safe things" });
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  // The drawn track: 46 x 28, round, no words.
  expect(await px(toggle, "width")).toBe(46);
  expect(await css(toggle, "content", "::before")).not.toContain("on");
});

for (const mode of ["dark", "light"]) {
  test(`the entry sheet in ${mode}: the amount heavy and large on the left, the decimal pad, an accent underline when focused, chips as words`, async ({ page }) => {
    const description = `NL FIELDS AMOUNT ${mode} ${Date.now()}`;
    await start(page, { mode, seed: async (current) => { await reseedDemo(current); await addEntry(current, description); } });
    await openEntries(page);
    const sheet = await openEntrySheet(page, description);
    const amount = sheet.locator(".lsd-amount-input");
    await expect(amount).toHaveAttribute("type", "text");
    await expect(amount).toHaveAttribute("inputmode", "decimal");
    const figure = sheet.locator(".lsd-amount.is-editable");
    expect(await px(figure, "font-size")).toBeGreaterThanOrEqual(56);
    expect(Number(await css(figure, "font-weight"))).toBeGreaterThanOrEqual(800);
    expect(await px(amount, "font-size")).toBeGreaterThanOrEqual(56);
    // On the left, on its own line under the name.
    const name = await sheet.locator(".lsd-heading").boundingBox();
    const box = await figure.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
    expect(Math.abs(box.x - (await sheet.locator(".lsd-card").first().boundingBox()).x)).toBeLessThanOrEqual(2);
    // The underline: soft at rest, the accent and 2px while typing.
    const field = sheet.locator(".lsd-amount-field");
    expect(await px(field, "border-bottom-width")).toBeGreaterThanOrEqual(1);
    expect(await px(field, "border-bottom-width")).toBeLessThan(2);
    await amount.focus();
    expect(await px(field, "border-bottom-width")).toBe(2);
    expect(await css(field, "border-bottom-color")).toBe(await token(page, "--nl-gold-fill"));
    expect(await css(amount, "outline-style")).toBe("none");
    // Chips are words: no pill, no icons, a soft › on the ones that open a chooser.
    const chip = sheet.locator(".lsd-chip.is-tappable").first();
    expect(await css(chip, "background-color")).toBe("rgba(0, 0, 0, 0)");
    expect(await css(chip, "border-top-width")).toBe("0px");
    await expect(sheet.locator(".lsd-chip svg:visible:not(.lsd-chip-lock)")).toHaveCount(0);
    expect(await css(chip, "content", "::after")).toContain("›");
    await expectFits(page);
  });
}

test("Return in the entry sheet's amount saves; Return in its note adds a line and saves nothing", async ({ page }) => {
  const description = `NL FIELDS ENTER ${Date.now()}`;
  await start(page, { seed: async (current) => { await reseedDemo(current); await addEntry(current, description); } });
  await openEntries(page);
  const sheet = await openEntrySheet(page, description);
  const saves = [];
  page.on("request", (request) => { if (request.url().includes("/api/entries/update")) saves.push(request.url()); });
  // The note is several lines: Return is a line break there.
  const note = sheet.locator("[data-row='note'] textarea");
  await note.fill("first line");
  await note.press("Enter");
  await expect(note).toHaveValue("first line\n");
  await expect(sheet).toBeVisible();
  expect(saves).toEqual([]);
  // The amount: Return is the sheet's Save.
  const amount = sheet.locator(".lsd-amount-input");
  await amount.fill("91.25");
  const saved = page.waitForResponse((response) => response.url().includes("/api/entries/update") && response.ok());
  await amount.press("Enter");
  await saved;
  await expect(sheet).toBeHidden();
  await expect(page.locator(".entry-row").filter({ hasText: description })).toContainText("91.25");
});

test("with money hidden every amount field is masked, shows no sign and keeps the decimal pad", async ({ page }) => {
  const description = `NL FIELDS HIDDEN ${Date.now()}`;
  await start(page, { moneyShown: false, seed: async (current) => { await reseedDemo(current); await addEntry(current, description); } });
  await openEntries(page);
  const sheet = await openEntrySheet(page, description);
  const amount = sheet.locator(".lsd-amount-input");
  await expect(amount).toHaveAttribute("inputmode", "decimal");
  expect(await css(amount, "-webkit-text-security")).toBe("disc");
  await expect(sheet.locator(".lsd-amount-sign")).toHaveText("");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  // Settle up's amount too.
  await page.goto(SPLITS, { waitUntil: "domcontentloaded" });
  await page.locator(".splits-lead").getByRole("button", { name: "Settle up" }).click();
  const settle = page.getByRole("dialog", { name: /settle up/i });
  const settleAmount = settle.locator(".lsd-amount-input");
  await expect(settleAmount).toBeVisible();
  expect(await css(settleAmount, "-webkit-text-security")).toBe("disc");
  expect(await px(settleAmount, "font-size")).toBeGreaterThanOrEqual(56);
});

test("settle up and a split: the same amount look, the accent selection, and the rows' fields underlined only while focused", async ({ page }) => {
  await start(page);
  await page.goto(SPLITS, { waitUntil: "domcontentloaded" });
  await fieldsReady(page);
  await page.locator(".splits-lead").getByRole("button", { name: "Settle up" }).click();
  const settle = page.getByRole("dialog", { name: /settle up/i });
  const amount = settle.locator(".lsd-amount-input");
  await expect(amount).toBeFocused();
  expect(await px(amount, "font-size")).toBeGreaterThanOrEqual(56);
  expect(Number(await css(amount, "font-weight"))).toBeGreaterThanOrEqual(800);
  // What opens selected reads in the accent, not the system blue.
  const selection = await css(amount, "background-color", "::selection");
  expect(selection).toMatch(/rgba?\(/);
  expect(selection).not.toBe("rgba(0, 0, 0, 0)");
  expect(selection).not.toMatch(/rgb\(0, 1\d\d, 2\d\d|0, 95, 204|51, 153, 255/);
  const note = settle.locator("[data-row='note'] .lsd-row-input");
  expect(await css(note, "border-bottom-color")).toBe("rgba(0, 0, 0, 0)");
  await note.focus();
  expect(await css(note, "border-bottom-color")).toBe(await token(page, "--nl-gold-fill"));
  await expectFits(page);
});

for (const kind of ["split", "settle-up"]) {
  test(`a saved ${kind} on a phone: its amount on its own line under the name, inside the sheet, nothing focused`, async ({ page }) => {
    await start(page);
    await page.goto(SPLITS, { waitUntil: "domcontentloaded" });
    await fieldsReady(page);
    // The demo's first row is a settle-up (Joyce paid Tim); a split follows.
    const rows = page.locator(".split-activity-card");
    await expect(rows.first()).toBeVisible();
    const row = kind === "settle-up" ? rows.filter({ hasText: "Settle up" }).first() : rows.filter({ hasText: "Pantry restock" }).first();
    await row.click();
    const sheet = page.getByRole("dialog").filter({ has: page.locator(".lsd-amount-input") });
    await expect(sheet).toBeVisible();
    // A sheet that shows what is there focuses nothing: no keyboard rises.
    await expect(sheet.locator(".lsd-amount-input")).not.toBeFocused();
    const name = await sheet.locator(".lsd-hero .lsd-title").boundingBox();
    const amount = await sheet.locator(".lsd-hero .lsd-amount").boundingBox();
    const frame = await sheet.boundingBox();
    // Under the name, from the same left edge, never beside it.
    expect(amount.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
    expect(Math.abs(amount.x - name.x)).toBeLessThanOrEqual(1);
    expect(amount.x + amount.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
    await expectFits(page);
  });
}

test("View and scope: each filter a soft label over an underlined value; selects end in ›, days show no calendar glyph", async ({ page }) => {
  await start(page);
  await openEntries(page);
  await page.locator(".entries-totals-rows .lsd-row[data-row='filters']").click();
  const sheet = page.locator(".mobile-context-dialog");
  await expect(sheet).toBeVisible();
  const filters = sheet.locator(".mobile-context-filters .entries-filter");
  await expect(filters.first()).toBeVisible();
  expect(await filters.count()).toBeGreaterThanOrEqual(4);
  for (let index = 0; index < await filters.count(); index += 1) {
    const filter = filters.nth(index);
    const label = filter.locator(".entries-filter-label");
    const field = filter.locator(".table-edit-input").first();
    await expectSoftLabel(label);
    await expectUnderlined(field);
    // The label sits over its field, not beside it.
    const labelBox = await label.boundingBox();
    const fieldBox = await field.boundingBox();
    expect(labelBox.y + labelBox.height).toBeLessThanOrEqual(fieldBox.y + 1);
    expect(await px(field, "font-size")).toBe(22);
  }
  await expectSoftLabel(sheet.locator(".mobile-context-group-title").first());
  const wallet = sheet.locator(".responsive-select-trigger").first();
  await expect(wallet.locator("svg")).toBeHidden();
  expect(await css(wallet, "content", "::after")).toContain("›");
  // A day field: its value on the underline; the calendar glyph's reach is
  // laid over the whole field (the field holds it), so a tap opens the picker.
  const from = sheet.locator("input[type='date']").first();
  await expectUnderlined(from);
  expect(await css(from, "position")).toBe("relative");
  await from.focus();
  expect(await css(from, "border-bottom-color")).toBe(await token(page, "--nl-gold-fill"));
  await expectFits(page);
});

test("the trip editor: soft labels over underlined fields, a select's value and ›, and the name focused in the accent", async ({ page }) => {
  await fakeKeyboard(page);
  await start(page);
  await openEntries(page);
  await page.locator(".entries-totals-rows .lsd-row[data-row='filters']").click();
  await page.locator("[data-trip-filter]").click();
  await page.locator("[data-trip-new]").click();
  const sheet = page.locator(".trip-edit-sheet");
  await expect(sheet).toBeVisible();
  for (const label of await sheet.locator(".trip-form-label:visible").all()) await expectSoftLabel(label);
  const fields = sheet.locator(".trip-form-input");
  for (const field of await fields.all()) await expectUnderlined(field);
  const select = sheet.locator("select.trip-form-input").first();
  expect(await css(select, "appearance")).toBe("none");
  expect(await css(select, "background-image")).toContain("linear-gradient");
  const name = sheet.locator("input.trip-form-input[type='text']").first();
  await name.focus();
  expect(await px(name, "border-bottom-width")).toBe(2);
  expect(await css(name, "border-bottom-color")).toBe(await token(page, "--nl-gold-fill"));
  await name.fill("Seoul in spring");
  await setKeyboard(page, 300);
  await expectFits(page, { mustSee: [":focus"] });
  await setKeyboard(page, 0);
});

test("a switch is 'on · off' in words, still a switch: a tap and Space change it and the server keeps it", async ({ page }) => {
  await start(page);
  await page.goto("/settings?view=household", { waitUntil: "domcontentloaded" });
  await fieldsReady(page);
  await page.locator(".settings-group .settings-section-toggle", { hasText: "What Ask remembers" }).click();
  const toggle = page.getByRole("switch", { name: "Let Ask handle safe things" });
  await expect(toggle).toBeEnabled({ timeout: 30_000 });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  // Words, not a track: no fill, no radius; "on" heavy while on.
  expect(await css(toggle, "background-color")).toBe("rgba(0, 0, 0, 0)");
  expect(await css(toggle, "border-top-left-radius")).toBe("0px");
  expect(await css(toggle, "content", "::before")).toBe('"on" / ""');
  expect(Number(await css(toggle, "font-weight", "::before"))).toBe(800);
  expect(await css(toggle, "content", "::after")).toBe('"· off" / ""');
  expect(Number(await css(toggle, "font-weight", "::after"))).toBeLessThanOrEqual(300);
  // The words are not read: the switch's name is its label alone.
  const box = await toggle.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);

  const saved = () => page.waitForResponse((response) => response.url().includes("/api/ask/habits") && response.request().method() === "POST" && response.ok());
  let save = saved();
  await toggle.click();
  await save;
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(await css(toggle, "content", "::after")).toBe('"off" / ""');
  expect(Number(await css(toggle, "font-weight", "::after"))).toBe(800);
  expect(Number(await css(toggle, "font-weight", "::before"))).toBeLessThanOrEqual(300);
  save = saved();
  await toggle.focus();
  await page.keyboard.press("Space");
  await save;
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  // It stays after a reload: the server kept it.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".settings-group .settings-section-toggle", { hasText: "What Ask remembers" }).click();
  await expect(page.getByRole("switch", { name: "Let Ask handle safe things" })).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
});

test("an Ask card: its amount heavy on the left with the decimal pad, Return only finishes it, and its share switch in words", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); } });
  await page.goto(`/ask?view=person-tim&month=${MONTH}`, { waitUntil: "domcontentloaded" });
  await fieldsReady(page);
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill("coffee 5.50 at Starbucks");
  await box.press("Enter");
  const card = page.locator(".ask-card").last();
  const amount = card.locator("input.ask-card-amount-input");
  await expect(amount).toBeVisible({ timeout: 30_000 });
  await expect(amount).toHaveAttribute("type", "text");
  await expect(amount).toHaveAttribute("inputmode", "decimal");
  await expect(amount).toHaveAttribute("enterkeyhint", "done");
  expect(await px(amount, "font-size")).toBeGreaterThanOrEqual(56);
  const saves = [];
  page.on("request", (request) => { if (/\/api\/(entries|cash-entries)\/create/.test(request.url())) saves.push(request.url()); });
  // Typed over what the message said (the field shows "5.50" until focused).
  await amount.focus();
  await amount.press("ControlOrMeta+a");
  await amount.pressSequentially("6.20");
  await expect(amount).toHaveValue("6.20");
  await amount.press("Enter");
  // Return finished the field (the keyboard closes) and saved nothing.
  await expect(amount).not.toBeFocused();
  await expect(amount).toHaveValue("6.20");
  expect(saves).toEqual([]);
  expect(await css(amount, "outline-style")).toBe("none");
  const share = page.locator(".ask-share").last().getByRole("switch");
  await expect(share).toHaveAttribute("aria-checked", "false");
  expect(await css(share, "content", "::after")).toBe('"off" / ""');
  await share.click();
  await expect(share).toHaveAttribute("aria-checked", "true");
  expect(await css(share, "content", "::before")).toBe('"on" / ""');
});

test("with the switch off an Ask card's amount is the plain decimal field it was: no Return label, Return not taken", async ({ page }) => {
  await start(page, { newLook: false, seed: async (current) => { await reseedDemo(current); } });
  await page.goto(`/ask?view=person-tim&month=${MONTH}`, { waitUntil: "domcontentloaded" });
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await box.fill("coffee 5.50 at Starbucks");
  await box.press("Enter");
  const amount = page.locator(".ask-card").last().locator("input.ask-card-amount-input");
  await expect(amount).toBeVisible({ timeout: 30_000 });
  await expect(amount).toHaveAttribute("inputmode", "decimal");
  expect(await amount.getAttribute("enterkeyhint")).toBeNull();
  expect(await amount.getAttribute("type")).toBeNull();
  await amount.focus();
  const taken = await amount.evaluate((input) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(taken, "the old look leaves Return to the browser").toBe(false);
});

test("Plan · Simple and the other choices are words: the picked one heavy and underlined in the accent", async ({ page }) => {
  await start(page);
  // "the full plan" opens the classic Month, with Plan · Simple in its lead.
  await page.goto(`/month?view=person-tim&month=${MONTH}`, { waitUntil: "domcontentloaded" });
  await fieldsReady(page);
  await page.getByText("the full plan").first().click({ timeout: 60_000 });
  const choices = page.locator(".lead-view-switch").filter({ visible: true }).first();
  await expect(choices).toBeVisible({ timeout: 60_000 });
  const labels = choices.locator("label");
  await expect(labels).toHaveCount(2);
  const picked = choices.locator("label:has(> input:checked)");
  await expect(picked).toHaveCount(1);
  expect(Number(await css(picked, "font-weight"))).toBe(800);
  expect(await css(picked, "text-decoration-line")).toBe("underline");
  expect(await css(picked, "text-decoration-color")).toBe(await token(page, "--nl-gold-fill"));
  expect(await css(picked, "background-color")).toBe("rgba(0, 0, 0, 0)");
  const other = choices.locator("label:not(:has(> input:checked))");
  expect(Number(await css(other, "font-weight"))).toBeLessThanOrEqual(300);
  expect(await css(other, "text-decoration-line")).toBe("none");
  // Still radios: a tap picks the other one.
  const otherName = (await other.textContent()).trim();
  await other.click();
  await expect(choices.locator("label:has(> input:checked)")).toHaveText(otherName);
  expect(await css(choices, "background-color")).toBe("rgba(0, 0, 0, 0)");
});

for (const size of PHONES) {
  test(`the fields fit a ${size.width}x${size.height} phone with the heavy household, keyboard up`, async ({ page }) => {
    await fakeKeyboard(page);
    await start(page, { size, seed: seedStressHousehold });
    await openEntries(page, `/entries?view=person-tim&month=${STRESS.month}`);
    // The longest shop with the largest amount ($123,456.78).
    const row = page.locator(".entry-row").filter({ hasText: STRESS.longShop.slice(0, 20) }).first();
    await row.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await row.locator(".entry-row-amount").click();
    const sheet = page.getByRole("dialog", { name: "Edit entry" });
    await expect(sheet).toBeVisible();
    await expectFits(page);
    const amount = sheet.locator(".lsd-amount-input");
    // The figure never runs past the sheet.
    const sheetBox = await sheet.boundingBox();
    const amountBox = await amount.boundingBox();
    expect(amountBox.x + amountBox.width).toBeLessThanOrEqual(sheetBox.x + sheetBox.width);
    await amount.focus();
    await setKeyboard(page, Math.round(size.height * 0.42));
    await expectFits(page, { mustSee: [".lsd-amount-input"] });
    await setKeyboard(page, 0);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    // View and scope's form.
    await page.locator(".entries-totals-rows .lsd-row[data-row='filters']").click();
    await expect(page.locator(".mobile-context-dialog")).toBeVisible();
    await expectFits(page);
  });
}

// The plan setup's amounts (new-look-plan-setup.jsx): step 1's typed amount
// finishes on Return; step 2's lines go on to the next one. Nothing saves
// before next.
test("the plan setup: Return finishes the month's amount, and goes from one line's amount to the next", async ({ page }) => {
  const month = STRESS.month;
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      const row = (fields) => postJson(current, "/api/month-plan/save", { month, note: "", ownershipType: "direct", ownerName: "Tim", planDate: null, accountName: null, ...fields });
      await row({ rowId: "nl-fields-rent", sectionKey: "planned_items", categoryName: "Home", label: "Rent", planDate: `${month}-01`, accountName: "UOB One", plannedMinor: 200_000 });
      await row({ rowId: "nl-fields-save", sectionKey: "budget_buckets", categoryName: "Savings", label: "Savings", plannedMinor: 100_000 });
    }
  });
  await page.goto(`/month?view=person-tim&month=${month}&scope=direct_plus_shared`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("[data-setup-step='1']")).toBeVisible({ timeout: 60_000 });
  const saves = [];
  page.on("request", (request) => { if (/\/api\/month-plan\/(save|funding)/.test(request.url())) saves.push(request.url()); });
  await page.locator("[data-funding-basis='typed']").click();
  const typed = page.locator("[data-funding-typed]");
  await expect(typed).toHaveAttribute("enterkeyhint", "done");
  await expect(typed).toHaveAttribute("type", "text");
  await typed.fill("9000");
  await typed.press("Enter");
  await expect(typed).not.toBeFocused();
  expect(saves).toEqual([]);
  await page.locator("[data-setup-action='next']").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  const lines = page.locator(".nlm-line .nlm-amount");
  await expect(lines.first()).toBeVisible();
  const count = await lines.count();
  expect(count).toBeGreaterThanOrEqual(2);
  await expect(lines.first()).toHaveAttribute("enterkeyhint", "next");
  const before = saves.length;
  await lines.first().focus();
  await lines.first().press("Enter");
  await expect(lines.nth(1)).toBeFocused();
  await lines.nth(count - 1).focus();
  await lines.nth(count - 1).press("Enter");
  await expect(lines.nth(count - 1)).not.toBeFocused();
  expect(saves.length).toBe(before);
});
