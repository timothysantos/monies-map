import { expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { postJson, reseedDemo } from "./helpers";

// The new look's one sheet frame and button set (design.md "New look",
// "Sheets, dialogs and buttons"; new-look-sheet.css, sheet-frame.jsx): every
// sheet and dialog, whichever page opens it, on a phone and as a dialog on a
// wide screen: the page colour, square, flat, the title light; on a phone
// one way out, the bar's close word at the thumb (none at the top), on a
// wide screen's dialog a "close" word at the top left; one accent button naming the action, every other
// action a word (delete in the rose ink), the accent outline for keyboard
// focus. The accent button is always the accent: Done (closes, no request)
// while nothing changed, the act once something has. A sheet that edits
// (the entry sheet) focuses nothing on open; one that creates focuses its
// first field. Enter saves. With the switch off the frames are as they were.

const PHONE = { width: 390, height: 844 };
// A wide screen below the desk, where a dialog is centred (from 1100 px it
// is the right column: new-look-desktop.spec.js).
const DESK = { width: 1000, height: 900 };
const PHONES = [
  { width: 320, height: 568, keyboard: 260 },
  { width: 375, height: 557, keyboard: 291 },
  { width: 390, height: 844, keyboard: 336 }
];
const NEW_LOOK_KEY = "monies.newLook.v1";
const MONTH = "2026-05";
const ENTRIES = `/entries?view=household&month=${MONTH}`;
const SPLITS = "/splits?view=person-tim&month=2025-10";
const TRANSPARENT = "rgba(0, 0, 0, 0)";

test.use({ hasTouch: true });

async function start(page, { size = PHONE, mode = "dark", newLook = true, moneyShown = true, seed = reseedDemo } = {}) {
  await page.addInitScript(({ key, on, shown, colourMode }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    window.localStorage.setItem("monies-map:colour-mode", colourMode);
    if (on) window.localStorage.setItem(key, "on");
    else window.localStorage.removeItem(key);
  }, { key: NEW_LOOK_KEY, on: newLook, shown: moneyShown, colourMode: mode });
  await page.setViewportSize(size);
  return seed(page);
}

async function seedEntry(page, description, amountMinor = 8_420) {
  await reseedDemo(page);
  await postJson(page, "/api/entries/create", { date: `${MONTH}-28`, description, accountName: "UOB One", categoryName: "Groceries", amountMinor, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
}

async function openEntries(page, path = ENTRIES) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".entry-row-main").first()).toBeVisible({ timeout: 60_000 });
}

async function openEntrySheet(page, description) {
  await page.locator(".entry-row").filter({ hasText: description }).first().locator(".entry-row-amount").click();
  const sheet = page.getByRole("dialog", { name: "Edit entry" });
  await expect(sheet).toBeVisible();
  return sheet;
}

const style = (locator, property) => locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
const token = (page, name) => page.evaluate((value) => {
  const probe = document.createElement("span");
  probe.style.color = `var(${value})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}, name);
const tokenFill = (page, name) => page.evaluate((value) => {
  const probe = document.createElement("div");
  probe.style.background = `var(${value})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return colour;
}, name);

// The drawn elements in `dialog` filled with a solid colour other than the
// frame's own: the accent buttons.
// (The grab handle is a mark, not a button; a native picker laid over a
// word is see-through.)
const filledInside = (dialog) => dialog.evaluate((root) => {
  const frame = getComputedStyle(root).backgroundColor;
  return [...root.querySelectorAll("*")].filter((node) => {
    const box = node.getBoundingClientRect();
    if (box.width < 2 || box.height < 2 || node.closest("[aria-hidden='true']")) return false;
    const style = getComputedStyle(node);
    if (style.opacity === "0") return false;
    const fill = style.backgroundColor;
    if (fill === frame || fill === "transparent") return false;
    // A tint (a hidden-money mask, a hairline) is not a fill.
    const alpha = fill.match(/(?:rgba\([^)]*,|\/)\s*([\d.]+)\)$/)?.[1];
    return alpha === undefined || Number(alpha) > 0.9;
  }).map((node) => `${node.tagName.toLowerCase()}.${String(node.className).split(" ")[0]} "${(node.textContent ?? "").trim().slice(0, 20)}"`);
});

async function expectFlatFrame(page, frame) {
  expect(await style(frame, "font-family")).toContain("Inter Tight");
  expect(await style(frame, "border-top-left-radius")).toBe("0px");
  expect(await style(frame, "box-shadow")).toBe("none");
  expect(await style(frame, "background-color")).toBe(await tokenFill(page, "--page"));
}

test("with the switch off the sheets keep their round ×, rounded top and the sheet focused on open", async ({ page }) => {
  const description = `NL SHEETS OFF ${Date.now()}`;
  await start(page, { newLook: false, seed: (current) => seedEntry(current, description) });
  await openEntries(page);
  const sheet = await openEntrySheet(page, description);
  await expect(sheet.locator(".nl-sheet-close")).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Close edit entry" }).locator("svg")).toHaveCount(1);
  expect(await style(sheet, "border-top-left-radius")).not.toBe("0px");
  expect(await style(sheet, "box-shadow")).not.toBe("none");
  // The old look focuses the sheet, not a field, so no keyboard pops up.
  expect(await page.evaluate(() => document.activeElement?.classList.contains("entry-mobile-sheet"))).toBe(true);
});

for (const mode of ["dark", "light"]) {
  test(`the entry sheet in ${mode}: one flat frame, one close at the thumb, nothing focused, Done then Save, Enter saves`, async ({ page }) => {
    const description = `NL SHEETS ${mode.toUpperCase()} ${Date.now()}`;
    await start(page, { mode, seed: (current) => seedEntry(current, description) });
    await openEntries(page);
    const sheet = await openEntrySheet(page, description);
    await expectFlatFrame(page, sheet);
    expect(await style(sheet, "border-top-width")).toBe("1px");
    // The grab handle and the title light; no round × and no close at the
    // top: the one way out is the bar's word, at the thumb, left of the
    // accent (owner rule: one close per sheet on a phone).
    const handle = sheet.locator(".sheet-drag-handle-bar");
    expect(await style(handle, "width")).toBe("40px");
    await expect(sheet.locator(".nl-sheet-close")).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Close edit entry" })).toHaveCount(0);
    await expect(sheet.locator(".entry-composer-head svg.lucide-x")).toHaveCount(0);
    const close = sheet.getByRole("button", { name: /^close/i });
    await expect(close).toHaveCount(1);
    await expect(close).toHaveText("Close");
    const closeBox = await close.boundingBox();
    expect(closeBox.y).toBeGreaterThan(PHONE.height * 0.75);
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual((await sheet.getByRole("button", { name: "Done", exact: true }).boundingBox()).x);
    expect(Number(await style(sheet.locator(".entry-composer-copy > strong"), "font-weight"))).toBeLessThanOrEqual(300);
    // An entry that is there already: nothing takes focus, so no keyboard
    // rises; the name has no accent line while it is not focused.
    expect(await page.evaluate(() => document.activeElement?.classList.contains("entry-mobile-sheet"))).toBe(true);
    const name = sheet.getByRole("textbox", { name: "Description" });
    await expect(name).not.toBeFocused();
    expect(await style(name, "border-bottom-color")).toBe(TRANSPARENT);
    // Nothing changed: the one accent button reads Done.
    const done = sheet.getByRole("button", { name: "Done", exact: true });
    await expect(done).toBeEnabled();
    expect(await style(done, "background-color")).toBe(await tokenFill(page, "--nl-gold-fill"));
    expect((await done.boundingBox()).height).toBeGreaterThanOrEqual(56);
    expect(await filledInside(sheet)).toEqual([expect.stringContaining('"Done"')]);
    await expect(sheet.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    // Delete and the bar's other word are words, not boxes.
    for (const word of ["Delete entry", "Close"]) {
      const button = sheet.getByRole("button", { name: word, exact: true });
      expect(await style(button, "background-color"), word).toBe(TRANSPARENT);
      expect(await style(button, "border-top-width"), word).toBe("0px");
    }
    expect(await style(sheet.getByRole("button", { name: "Delete entry" }), "color")).toBe(await token(page, "--nl-red"));
    // One set: the other word is in the link colour here as on every page.
    expect(await style(sheet.getByRole("button", { name: "Close", exact: true }), "color")).toBe(await token(page, "--nl-teal"));
    // A changed amount: the same accent button now says Save.
    const amount = sheet.getByRole("textbox", { name: "Amount" });
    await amount.fill("91.20");
    const save = sheet.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeEnabled();
    expect(await style(save, "background-color")).toBe(await tokenFill(page, "--nl-gold-fill"));
    expect(await filledInside(sheet)).toHaveLength(1);
    // Enter in the amount saves.
    const saved = page.waitForRequest((request) => request.url().includes("/api/entries/update"));
    await amount.press("Enter");
    expect((await saved).postDataJSON()).toMatchObject({ amountMinor: 9_120 });
    await expect(sheet).toBeHidden();
  });
}

test("Done with nothing changed closes the sheet and sends nothing", async ({ page }) => {
  const description = `NL SHEETS DONE ${Date.now()}`;
  await start(page, { seed: (current) => seedEntry(current, description) });
  await openEntries(page);
  const requests = [];
  page.on("request", (request) => { if (/\/api\/entries\/(update|delete|create)/.test(request.url())) requests.push(request.url()); });
  const sheet = await openEntrySheet(page, description);
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await expect(sheet).toBeHidden();
  // Enter on an unchanged sheet is Done too.
  const again = await openEntrySheet(page, description);
  await again.getByRole("textbox", { name: "Amount" }).press("Enter");
  await expect(again).toBeHidden();
  await page.waitForTimeout(500);
  expect(requests).toEqual([]);
  await expect(page.locator(".entry-row").filter({ hasText: description })).toHaveCount(1);
});

test("a sheet that creates something focuses its first field: Create account", async ({ page }) => {
  await start(page);
  await page.goto("/settings?view=person-tim");
  await page.getByRole("button", { name: /Accounts/ }).first().click({ timeout: 60_000 });
  await page.getByRole("button", { name: "+ Add account" }).first().click();
  const surface = page.getByRole("dialog", { name: "Create account" });
  await expect(surface).toBeVisible();
  await expect(surface.getByLabel("Display name")).toBeFocused();
  // Nothing typed yet: Done. Typed: the act, Create account.
  await expect(surface.getByRole("button", { name: "Done", exact: true })).toBeEnabled();
  await surface.getByLabel("Display name").fill(`Sheet account ${Date.now()}`);
  await surface.getByLabel("Institution").fill("Sheet Bank");
  const create = surface.locator(".lsd-bottom").getByRole("button", { name: "Create account" });
  await expect(create).toBeEnabled();
  expect(await style(create, "background-color")).toBe(await tokenFill(page, "--nl-gold-fill"));
  // One close, in the bar: the sheet's quiet Cancel.
  await expect(surface.getByRole("button", { name: "Close account dialog" })).toHaveCount(0);
  await surface.locator(".lsd-bottom").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(surface).toBeHidden();
});

test("while a save runs the accent reads Saving..., is not pressable, and shows no blocked reason or Done", async ({ page }) => {
  await start(page);
  await page.goto("/settings?view=person-tim");
  await page.getByRole("button", { name: /Accounts/ }).first().click({ timeout: 60_000 });
  await page.getByRole("button", { name: "+ Add account" }).first().click();
  const surface = page.getByRole("dialog", { name: "Create account" });
  await surface.getByLabel("Display name").fill(`Busy account ${Date.now()}`);
  await surface.getByLabel("Institution").fill("Sheet Bank");
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/accounts/create", async (route) => { await held; await route.continue(); });
  await surface.locator(".lsd-bottom").getByRole("button", { name: "Create account" }).click();
  const accent = surface.locator(".lsd-bottom .lsd-primary");
  await expect(accent).toHaveText("Saving...");
  await expect(accent).toBeDisabled();
  await expect(accent).toHaveClass(/is-busy/);
  await expect(surface.locator(".nl-sheet-blocked-reason")).toHaveCount(0);
  await expect(surface.getByRole("button", { name: "Done", exact: true })).toHaveCount(0);
  release();
  await expect(surface).toBeHidden({ timeout: 30_000 });
});

test("Say what this is: a choice half made keeps the accent as Save with its reason, never a Done that drops it", async ({ page }) => {
  await start(page);
  // A name no category matching knows, so no category is suggested.
  const words = "FAST PAYMENT via PayNow-UEN to ZQXV HOLDINGS PTE LTD";
  for (const days of [12, 19, 26]) {
    await postJson(page, "/api/entries/create", {
      date: new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10), description: words, amountMinor: 1840,
      ownershipType: "direct", ownerName: "Tim", categoryName: "Transfer", entryType: "transfer", transferDirection: "out", accountName: "UOB Savings"
    });
  }
  await page.goto("/check?view=household");
  const group = page.locator("[data-group='note:transfers']");
  await expect(group).toBeVisible({ timeout: 60_000 });
  if ((await group.getAttribute("data-open")) !== "true") {
    await group.getByRole("button", { name: /^Transfers waiting for their other side/ }).click();
  }
  await page.locator(".check-item[data-kind='unmatched_transfer']").filter({ hasText: "ZQXV HOLDINGS" }).first()
    .getByRole("button", { name: /^Say what this is/ }).click();
  const sheet = page.getByRole("dialog", { name: "What are these payments?" });
  await expect(sheet.locator("[data-row='category']")).toContainText("Choose a category");
  // Nothing chosen yet: Done closes.
  await expect(sheet.getByRole("button", { name: "Done", exact: true })).toBeVisible();
  // Investing, then back to Spending with no category: half made.
  await sheet.getByRole("radio", { name: /^Investing/ }).click();
  await sheet.getByRole("radio", { name: /^Spending/ }).click();
  await expect(sheet.getByRole("button", { name: "Done", exact: true })).toHaveCount(0);
  const accent = sheet.locator(".lsd-bottom .lsd-primary");
  await expect(accent).toHaveText("Save");
  await expect(accent).toBeDisabled();
  await expect(sheet.locator(".nl-sheet-blocked-reason")).toBeVisible();
});

test("Enter in the note starts a new line and saves nothing", async ({ page }) => {
  const description = `NL SHEETS NOTE ${Date.now()}`;
  await start(page, { seed: (current) => seedEntry(current, description) });
  await openEntries(page);
  const sheet = await openEntrySheet(page, description);
  const updates = [];
  page.on("request", (request) => { if (request.url().includes("/api/entries/update")) updates.push(request.url()); });
  const note = sheet.locator("[data-row='note'] textarea");
  await note.fill("milk");
  await note.press("Enter");
  await note.pressSequentially("eggs");
  await expect(note).toHaveValue("milk\neggs");
  await page.waitForTimeout(500);
  expect(updates).toEqual([]);
  await expect(sheet).toBeVisible();
});

test("a keyboard focus ring is the accent outline, square, never a blue ring", async ({ page }) => {
  const description = `NL SHEETS FOCUS ${Date.now()}`;
  await start(page, { seed: (current) => seedEntry(current, description) });
  await openEntries(page);
  const sheet = await openEntrySheet(page, description);
  const close = sheet.getByRole("button", { name: "Close", exact: true });
  // Tab from the sheet (nothing is focused in it) reaches the bar's word.
  for (let step = 0; step < 40 && !(await close.evaluate((element) => element === document.activeElement)); step += 1) {
    await page.keyboard.press("Tab");
  }
  await expect(close).toBeFocused();
  expect(await style(close, "outline-style")).toBe("solid");
  expect(await style(close, "outline-color")).toBe(await token(page, "--nl-gold-fill"));
  expect(await style(close, "box-shadow")).toBe("none");
  // The frame itself shows no ring when it holds focus.
  expect(await style(sheet, "outline-style")).toBe("none");
});

test("delete asks in the same frame on a phone: the rose word, a plain Cancel, no fill", async ({ page }) => {
  const description = `NL SHEETS DELETE ${Date.now()}`;
  await start(page, { seed: (current) => seedEntry(current, description) });
  await openEntries(page);
  await openEntrySheet(page, description);
  await page.getByRole("button", { name: "Delete entry" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete entry?" });
  await expect(dialog).toBeVisible();
  await expectFlatFrame(page, dialog);
  // One close on a phone: the plain Cancel in the bar, none at the top.
  await expect(dialog.locator(".nl-sheet-close")).toHaveCount(0);
  const confirm = dialog.getByRole("button", { name: "Delete entry" });
  expect(await style(confirm, "background-color")).toBe(TRANSPARENT);
  expect(await style(confirm, "color")).toBe(await token(page, "--nl-red"));
  expect(await style(dialog.getByRole("button", { name: "Cancel" }), "background-color")).toBe(TRANSPARENT);
  expect(await filledInside(dialog)).toEqual([]);
  // The type-first lead (undo-bar package): the name light and large, the
  // amount heavy, no icon disc.
  expect(Number(await style(dialog.locator(".nl-delete-lead-name"), "font-weight"))).toBeLessThanOrEqual(300);
  expect(Number(await style(dialog.locator(".nl-delete-lead-amount"), "font-weight"))).toBeGreaterThanOrEqual(700);
  await expect(dialog.locator(".lsd-bubble, .lsd-icon")).toHaveCount(0);
  const deleted = page.waitForResponse((response) => response.url().includes("/api/entries/delete") && response.ok());
  await confirm.click();
  await deleted;
  await expect(page.locator(".entry-row").filter({ hasText: description })).toHaveCount(0);
});

test("with money hidden the delete question shows no amount and no money tone", async ({ page }) => {
  const description = `NL SHEETS HIDDEN ${Date.now()}`;
  await start(page, { moneyShown: false, seed: (current) => seedEntry(current, description) });
  await openEntries(page);
  await openEntrySheet(page, description);
  await page.getByRole("button", { name: "Delete entry" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete entry?" });
  const amount = dialog.locator(".nl-delete-lead-amount");
  await expect(amount).toBeVisible();
  await expect(amount).not.toContainText(/\d/);
  expect(await style(amount, "color")).not.toBe(await token(page, "--nl-red"));
  expect(await style(amount, "color")).not.toBe(await token(page, "--nl-green"));
});

test("on a wide screen a dialog is the same frame: square, flat, ruled, close at the top left", async ({ page }) => {
  const description = `NL SHEETS DESK ${Date.now()}`;
  await start(page, { size: DESK, seed: (current) => seedEntry(current, description) });
  await openEntries(page);
  await page.locator(".entry-row").filter({ hasText: description }).first().locator(".entry-row-amount").click();
  await page.getByRole("button", { name: "Delete entry" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Delete entry?" });
  await expect(dialog).toBeVisible();
  await expectFlatFrame(page, dialog);
  for (const edge of ["top", "right", "bottom", "left"]) {
    expect(await style(dialog, `border-${edge}-width`), edge).toBe("1px");
  }
  const close = dialog.getByRole("button", { name: "Close dialog" });
  await expect(close).toHaveText("close");
  expect((await close.boundingBox()).x).toBeLessThan((await dialog.locator("h2").boundingBox()).x);
  const confirm = dialog.getByRole("button", { name: "Delete entry" });
  expect(await style(confirm, "background-color")).toBe(TRANSPARENT);
  expect(await style(confirm, "color")).toBe(await token(page, "--nl-red"));
  // The scrim is flat: no blur repainting the page behind.
  expect(await style(page.locator(".note-dialog-overlay").last(), "backdrop-filter")).toBe("none");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("Settle up and a plain chooser: the frame, the amount focused, options as words with no disc", async ({ page }) => {
  await start(page);
  await page.goto(SPLITS);
  await expect(page.locator("article.panel-splits .splits-lead")).toBeVisible({ timeout: 60_000 });
  await page.locator(".splits-lead-settle").click();
  const sheet = page.getByRole("dialog").filter({ hasText: "Settle up this group only" });
  await expect(sheet).toBeVisible();
  await expectFlatFrame(page, sheet);
  await expect(sheet.getByRole("textbox", { name: "Amount" })).toBeFocused();
  expect(await style(sheet.getByRole("button", { name: "Cancel" }), "background-color")).toBe(TRANSPARENT);
  // Settle up is the one fill (the Splits page's own accent).
  expect(await filledInside(sheet)).toHaveLength(1);
  // Paid by opens the picker sheet.
  await sheet.locator(".lsd-row[data-row='from']").click();
  const picker = page.locator(".is-picker-sheet");
  await expect(picker).toBeVisible();
  await expectFlatFrame(page, picker);
  // One close, in the bar at the thumb; none at the top.
  await expect(picker.locator(".mobile-select-head button")).toHaveCount(0);
  const close = picker.locator(".lsd-bottom .nl-sheet-bar-close");
  await expect(close).toHaveText("close");
  await expect(close.locator("svg")).toHaveCount(0);
  expect((await close.boundingBox()).y).toBeGreaterThan(PHONE.height * 0.75);
  await expect(picker.locator(".mobile-select-option-icon")).toHaveCount(0);
  const options = picker.locator(".mobile-select-option");
  expect(await options.count()).toBeGreaterThanOrEqual(2);
  for (const index of [0, 1]) {
    expect(await style(options.nth(index), "background-color")).toBe(TRANSPARENT);
    expect(await style(options.nth(index), "border-top-width")).toBe("1px");
    expect(await style(options.nth(index), "border-top-left-radius")).toBe("0px");
  }
  const chosen = picker.locator(".mobile-select-option.is-selected");
  expect(Number(await style(chosen, "font-weight"))).toBeGreaterThanOrEqual(800);
  expect(Number(await style(picker.locator(".mobile-select-option:not(.is-selected)").first(), "font-weight"))).toBeLessThanOrEqual(300);
  await close.click();
  await expect(picker).toBeHidden();
  await expect(sheet).toBeVisible();
});

test("View and scope opens without waiting for its chunk: the frame, Done the one accent", async ({ page }) => {
  const asked = [];
  page.on("request", (request) => { if (request.url().includes("mobile-context-sheet")) asked.push(request.url()); });
  await start(page);
  await openEntries(page);
  // Its inside loads ahead once the page is usable and quiet (the warmup
  // scheduler's optional work).
  await expect.poll(() => asked.some((url) => url.includes(".css")) && asked.some((url) => !url.includes(".css")), { timeout: 30_000 }).toBe(true);
  const late = [];
  page.on("request", (request) => { if (request.url().includes("mobile-context-sheet")) late.push(request.url()); });
  await page.locator(".entries-totals-rows .lsd-row[data-row='filters']").click();
  const sheet = page.locator(".mobile-context-dialog");
  await expect(sheet).toBeVisible();
  expect(late).toEqual([]);
  await expectFlatFrame(page, sheet);
  expect(await style(sheet.getByRole("button", { name: "Done" }), "background-color")).toBe(await tokenFill(page, "--nl-gold-fill"));
  expect(await style(sheet.getByRole("button", { name: "Reset filters" }), "background-color")).toBe(TRANSPARENT);
  expect(await filledInside(sheet)).toHaveLength(1);
});

// Owner rule: on a phone every sheet has one close, in its bottom bar at the
// thumb, left of the accent; none at the top.
async function expectOneCloseAtTheThumb(sheet, accentName) {
  await expect(sheet.locator(".nl-sheet-close")).toHaveCount(0);
  const close = sheet.locator(".nl-sheet-bar-close");
  await expect(close).toHaveCount(1);
  await expect(close).toHaveText("close");
  expect(await style(close, "background-color")).toBe(TRANSPARENT);
  const closeBox = await close.boundingBox();
  const accentBox = await sheet.getByRole("button", { name: accentName, exact: true }).boundingBox();
  expect(closeBox.y).toBeGreaterThan(PHONE.height * 0.75);
  expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(accentBox.x);
  expect(Math.abs((closeBox.y + closeBox.height / 2) - (accentBox.y + accentBox.height / 2))).toBeLessThanOrEqual(4);
  return close;
}

test("View and scope: one close, in the bar left of Done, none at the top; it closes the sheet", async ({ page }) => {
  await start(page);
  await openEntries(page);
  await page.locator(".entries-totals-rows .lsd-row[data-row='filters']").click();
  const sheet = page.getByRole("dialog", { name: "View and scope" });
  await expect(sheet).toBeVisible();
  const close = await expectOneCloseAtTheThumb(sheet, "Done");
  await expect(close).toHaveAccessibleName("Close view and scope");
  await expect(sheet.locator(".mobile-context-dialog-head button")).toHaveCount(0);
  await close.click();
  await expect(sheet).toBeHidden();
});

test("Pick a month: one close, in the bar left of Done, none at the top; it closes the sheet", async ({ page }) => {
  await start(page);
  await page.goto("/summary?view=household", { waitUntil: "domcontentloaded" });
  await page.locator(".nl-title-button").click({ timeout: 60_000 });
  const sheet = page.getByRole("dialog", { name: "Pick a month" });
  await expect(sheet).toBeVisible();
  const close = await expectOneCloseAtTheThumb(sheet, "Done");
  await expect(close).toHaveAccessibleName("Close pick a month");
  await expect(sheet.locator(".mobile-context-dialog-head .mobile-context-dialog-close")).toHaveCount(0);
  await close.click();
  await expect(sheet).toBeHidden();
  // Done is the same way out.
  await page.locator(".nl-title-button").click();
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await expect(sheet).toBeHidden();
});

test("with the switch off View and scope's bar has no close word", async ({ page }) => {
  await start(page, { newLook: false });
  await openEntries(page);
  await page.locator(".mobile-context-trigger").click();
  const sheet = page.getByRole("dialog", { name: "View and scope" });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".nl-sheet-bar-close")).toHaveCount(0);
});

test.describe("phone fit with the heavy household", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(300_000);
    await fakeKeyboard(page);
  });

  test("the entry sheet, then its name focused with the keyboard up, the delete question and a chooser fit", async ({ page }) => {
    await start(page, { seed: seedStressHousehold });
    await openEntries(page, `/entries?view=person-tim&month=${STRESS.month}`);
    const row = page.locator(".entry-row").filter({ hasText: STRESS.longShop.slice(0, 20) }).first();
    await row.evaluate((element) => element.scrollIntoView({ block: "center" }));
    for (const phone of PHONES) {
      await page.setViewportSize({ width: phone.width, height: phone.height });
      await row.locator(".entry-row-amount").click();
      const sheet = page.getByRole("dialog", { name: "Edit entry" });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("textbox", { name: "Description" })).not.toBeFocused();
      await expectFits(page);
      await sheet.getByRole("textbox", { name: "Description" }).focus();
      await setKeyboard(page, phone.keyboard);
      await expectFits(page, { mustSee: [":focus"] });
      await setKeyboard(page, 0);
      // The delete question, with the long shop and its large amount.
      await sheet.getByRole("button", { name: "Delete entry" }).click();
      const dialog = page.getByRole("dialog", { name: "Delete entry?" });
      await expect(dialog).toBeVisible();
      await expectFits(page);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await expect(sheet).toBeHidden();
    }
  });
});
