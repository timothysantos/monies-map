import { expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { loadEntriesPage, loadSplitsPage, postJson, reseedDemo } from "./helpers";

// The new look's undo bar, notices and the add screen (design.md "New look",
// "Undo bar" and "Cash pad"; owner-approved mock, 2026-12-19):
// - one line on a hairline just above the foot and the add button ("took FairPrice off
//   splits · undo"), screen-reader announced, never over the +, the foot or
//   a sheet's buttons; the refresh notice is the same line;
// - Remove from Splits and delete a split row happen at once with Undo, and
//   Undo restores the same record (link, shares, group, history); delete
//   entry keeps its ask, because a delete cannot be undone;
// - Just paid from the + in its own chunk (no Ask code), with the amount
//   huge, recent shops one tap away and Save naming the amount.
// With the switch off every one of these is as it was.

const PHONE = { width: 390, height: 844 };
const NEW_LOOK_KEY = "monies.newLook.v1";
const MONTH = "2026-05";

test.use({ hasTouch: true });

async function start(page, { size = PHONE, moneyShown = true, newLook = true, mode = "dark", seed = reseedDemo } = {}) {
  await page.addInitScript(({ key, shown, on, colourMode }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    window.localStorage.setItem("monies-map:colour-mode", colourMode);
    if (on) window.localStorage.setItem(key, "on");
  }, { key: NEW_LOOK_KEY, shown: moneyShown, on: newLook, colourMode: mode });
  await page.setViewportSize(size);
  await seed(page);
}

async function createEntry(page, description, { linked = false, amountMinor = 6_000 } = {}) {
  const { entryId } = await postJson(page, "/api/entries/create", {
    date: `${MONTH}-22`,
    description,
    accountName: "UOB One",
    categoryName: "Groceries",
    amountMinor,
    entryType: "expense",
    ownershipType: "direct",
    ownerName: "Tim"
  });
  if (!linked) return { entryId, splitExpenseId: null };
  const { splitExpenseId } = await postJson(page, "/api/splits/expenses/from-entry", { entryId, splitGroupId: null });
  return { entryId, splitExpenseId };
}

async function openEditor(page, entryId) {
  await page.goto(`/entries?view=person-tim&month=${MONTH}&entries_scope=direct_plus_shared&editing_entry=${entryId}`);
  const editor = page.locator('.entry-mobile-sheet[aria-label="Edit entry"]');
  await expect(editor).toBeVisible({ timeout: 60_000 });
  return editor;
}

const entryOf = async (page, entryId) => (await loadEntriesPage(page, { view: "person-tim", month: MONTH })).monthPage.entries.find((item) => item.id === entryId);
const splitsPageOf = async (page) => (await loadSplitsPage(page, { view: "person-tim", month: MONTH })).splitsPage;
const splitRowOf = async (page, id) => (await splitsPageOf(page)).activity.find((item) => item.id === id) ?? null;
// What a restore must bring back as it was; `isArchived` and the batch label
// are the only fields an archive changes on the way.
const restorable = (row) => row && Object.fromEntries(Object.entries(row).filter(([key]) => !["isArchived"].includes(key)));

const bar = (page) => page.locator(".nl-undo-bar");
const boxesOverlap = (a, b) => a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function openSplitCard(page, description) {
  const card = page.locator(".split-activity-card").filter({ hasText: description }).first();
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.click();
  const actions = page.locator(".split-expense-card-actions");
  await expect(actions).toBeVisible();
  return actions;
}

async function openSplits(page) {
  await page.goto(`/splits?view=person-tim&month=${MONTH}`);
  await expect(page.locator(".nl-words")).toBeVisible({ timeout: 60_000 });
}

test("with the switch off Remove from Splits still asks, and no undo bar shows", async ({ page }) => {
  await start(page, { newLook: false });
  const { entryId } = await createEntry(page, `Off switch ${Date.now()}`, { linked: true });
  const editor = await openEditor(page, entryId);
  await editor.locator("[data-row='splits']").click();
  await page.getByRole("menu", { name: "Splits" }).getByRole("menuitem", { name: "Remove from Splits" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove from Splits?" });
  await expect(dialog).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  // The old lead keeps its icon card.
  await expect(dialog.locator(".nl-delete-lead")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(bar(page)).toHaveCount(0);
});

test("Remove from Splits happens at once with Undo, and Undo brings back the same split", async ({ page }) => {
  await start(page);
  const description = `FairPrice undo ${Date.now()}`;
  const { entryId, splitExpenseId } = await createEntry(page, description, { linked: true });
  const before = restorable(await splitRowOf(page, splitExpenseId));
  expect(before, "the split is on Splits").toBeTruthy();
  const editor = await openEditor(page, entryId);

  await editor.locator("[data-row='splits']").click();
  const removed = page.waitForResponse((response) => response.url().includes("/api/splits/expenses/delete") && response.ok());
  await page.getByRole("menu", { name: "Splits" }).getByRole("menuitem", { name: "Remove from Splits" }).click();
  await removed;
  // No question first.
  await expect(page.getByRole("dialog", { name: "Remove from Splits?" })).toHaveCount(0);
  const line = bar(page);
  await expect(line).toBeVisible();
  await expect(line.getByRole("status")).toHaveText(`took ${description} off splits`);
  await expect(editor.locator("[data-row='splits']")).toContainText("Add to splits", { timeout: 30_000 });
  expect((await entryOf(page, entryId)).linkedSplitExpenseId ?? null).toBeNull();
  expect(await splitRowOf(page, splitExpenseId)).toBeNull();

  // The line sits in the open sheet (the page under it is inert), clear of
  // the sheet's own buttons (the accent reads Done: nothing in the sheet
  // was changed, the split went at once).
  await expect(editor.locator(".nl-undo-bar")).toHaveCount(1);
  const lineBox = await line.boundingBox();
  for (const name of ["Done", "Delete entry"]) {
    expect(boxesOverlap(lineBox, await editor.getByRole("button", { name, exact: true }).boundingBox()), `the line is clear of ${name}`).toBeFalsy();
  }

  const restored = page.waitForResponse((response) => response.url().includes("/api/splits/activity-history/restore") && response.ok());
  await line.getByRole("button", { name: "undo" }).click();
  await restored;
  await expect(line.getByRole("status")).toHaveText(`${description} is back on splits`);
  await expect(editor.locator("[data-row='splits']")).toContainText("View split", { timeout: 30_000 });

  // The same record: its id, link, group, shares and amounts as before.
  expect((await entryOf(page, entryId)).linkedSplitExpenseId).toBe(splitExpenseId);
  expect(restorable(await splitRowOf(page, splitExpenseId))).toEqual(before);
  // Splits history keeps both steps.
  const history = (await splitsPageOf(page)).activityHistory ?? [];
  const steps = history.filter((item) => item.recordId === splitExpenseId).map((item) => item.action);
  expect(steps).toEqual(expect.arrayContaining(["deleted", "restored"]));
  // The line leaves on its own after saying so.
  await expect(line).toHaveCount(0, { timeout: 5_000 });
});

test("two quick split deletes each undo their own row, and the line leaves after its time", async ({ page }) => {
  await start(page);
  const stamp = Date.now();
  const first = await createEntry(page, `Robertas ${stamp}`, { linked: true, amountMinor: 1_744 });
  const second = await createEntry(page, `Grab ride ${stamp}`, { linked: true, amountMinor: 1_480 });
  const third = await createEntry(page, `Cold Storage ${stamp}`, { linked: true, amountMinor: 2_255 });
  const rowsBefore = {
    first: restorable(await splitRowOf(page, first.splitExpenseId)),
    second: restorable(await splitRowOf(page, second.splitExpenseId))
  };
  await openSplits(page);

  for (const description of [`Robertas ${stamp}`, `Grab ride ${stamp}`]) {
    const actions = await openSplitCard(page, description);
    const deleted = page.waitForResponse((response) => response.url().includes("/api/splits/expenses/delete") && response.ok());
    await actions.getByRole("button", { name: "Delete", exact: true }).click();
    await deleted;
    await expect(page.getByRole("dialog", { name: "Delete split row" })).toHaveCount(0);
    await expect(bar(page).getByRole("status")).toHaveText(`deleted ${description}`);
  }

  // The newest shows; undo it, then the first comes back to be undone too.
  await bar(page).getByRole("button", { name: "undo" }).click();
  await expect(bar(page).getByRole("status")).toHaveText(`Grab ride ${stamp} is back`);
  await expect(bar(page).getByRole("status")).toHaveText(`deleted Robertas ${stamp}`, { timeout: 6_000 });
  await bar(page).getByRole("button", { name: "undo" }).click();
  await expect(bar(page).getByRole("status")).toHaveText(`Robertas ${stamp} is back`);
  await expect.poll(async () => restorable(await splitRowOf(page, first.splitExpenseId))).toEqual(rowsBefore.first);
  expect(restorable(await splitRowOf(page, second.splitExpenseId))).toEqual(rowsBefore.second);
  expect((await entryOf(page, first.entryId)).linkedSplitExpenseId).toBe(first.splitExpenseId);
  expect((await entryOf(page, second.entryId)).linkedSplitExpenseId).toBe(second.splitExpenseId);
  await expect(bar(page)).toHaveCount(0, { timeout: 5_000 });

  // A delete left alone: the line goes after nine seconds and the row stays
  // deleted (nothing is undone by a timeout).
  const actions = await openSplitCard(page, `Cold Storage ${stamp}`);
  await actions.getByRole("button", { name: "Delete", exact: true }).click();
  // The pointer leaves the line (a finger lifts), so its time runs.
  await page.mouse.move(5, 5);
  await expect(bar(page).getByRole("status")).toHaveText(`deleted Cold Storage ${stamp}`);
  // The line rests above the round add expense: clear of it and the foot.
  const lineBox = await bar(page).boundingBox();
  for (const selector of [".splits-fab", ".nl-foot"]) {
    const other = page.locator(selector).first();
    if (await other.count()) expect(boxesOverlap(lineBox, await other.boundingBox()), `the line is clear of ${selector}`).toBeFalsy();
  }
  await page.waitForTimeout(8_000);
  await expect(bar(page)).toBeVisible();
  await expect(bar(page)).toHaveCount(0, { timeout: 3_000 });
  expect(await splitRowOf(page, third.splitExpenseId)).toBeNull();
});

test("a refused undo says why in the line and offers nothing to repeat", async ({ page }) => {
  await start(page);
  const description = `Refused undo ${Date.now()}`;
  const { splitExpenseId } = await createEntry(page, description, { linked: true });
  await openSplits(page);
  const actions = await openSplitCard(page, description);
  await actions.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(bar(page).getByRole("status")).toHaveText(`deleted ${description}`);
  await page.route("**/api/splits/activity-history/restore", (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Its entry is now linked to another split. Delete that split first to restore this one." }) }));
  await bar(page).getByRole("button", { name: "undo" }).click();
  await expect(bar(page).getByRole("status")).toContainText("Its entry is now linked to another split");
  await expect(bar(page).getByRole("button", { name: "undo" })).toHaveCount(0);
  expect(await splitRowOf(page, splitExpenseId)).toBeNull();
});

for (const mode of ["dark", "light"]) {
  test(`the refresh notice is the one line, above the + and the foot, in ${mode}`, async ({ page }) => {
    await start(page, { mode });
    await page.goto(`/entries?view=household&month=${MONTH}`);
    await expect(page.locator(".entry-row-main").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".nl-words")).toBeVisible({ timeout: 60_000 });
    await page.route("**/api/entries-page**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{\"ok\":false}" }));
    await page.locator(".entry-row-category-button").nth(1).click();
    await page.locator(".is-category-sheet .category-pick-row").nth(2).click();
    await page.keyboard.press("Escape");
    const line = page.locator(".nl-undo-bar.refresh-failure-notice");
    await expect(line).toBeVisible({ timeout: 20_000 });
    await expect(line.getByRole("status")).toHaveText("saved · couldn't refresh");
    // The old banner is gone in the new look.
    await expect(page.locator(".state-banner.refresh-failure-notice")).toHaveCount(0);
    // Above the + and the foot, never over them.
    const lineBox = await line.boundingBox();
    const plus = await page.locator(".entries-fab:not(.splits-fab)").boundingBox();
    const foot = await page.locator(".nl-foot").boundingBox();
    expect(boxesOverlap(lineBox, plus)).toBeFalsy();
    expect(boxesOverlap(lineBox, foot)).toBeFalsy();
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(plus.y + 1);
    // The action word is the teal ink and the line a hairline on the page.
    const tealInk = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--nl-teal)";
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    expect(await line.getByRole("button", { name: "try again" }).evaluate((element) => getComputedStyle(element).color)).toBe(tealInk);
    expect(await line.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe("1px");
    expect(await line.evaluate((element) => getComputedStyle(element).borderRadius)).toBe("0px");
    await page.screenshot({ path: `test-results/new-look-undo-refresh-${mode}.png` });
    // It stays until dealt with (no timer), and try again reruns the refresh.
    await page.waitForTimeout(10_000);
    await expect(line).toBeVisible();
    await page.unroute("**/api/entries-page**");
    const reread = page.waitForResponse((response) => response.url().includes("/api/entries-page") && response.ok());
    await line.getByRole("button", { name: "try again" }).click();
    await reread;
    await expect(line).toHaveCount(0);
  });
}

test("money hidden: the undo line names the shop and no amount", async ({ page }) => {
  await start(page, { moneyShown: false });
  const description = `Hidden money ${Date.now()}`;
  await createEntry(page, description, { linked: true, amountMinor: 8_420 });
  await openSplits(page);
  const actions = await openSplitCard(page, description);
  await actions.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(bar(page).getByRole("status")).toHaveText(`deleted ${description}`);
  await expect(bar(page)).not.toContainText("$");
  // The amount ($84.20) in no form; the shop's own name carries digits.
  await expect(bar(page)).not.toContainText(/84[.,]2/);
});

test("delete entry still asks, type first, and deletes on its button", async ({ page }) => {
  await start(page);
  const description = `Cold Storage ask ${Date.now()}`;
  const { entryId } = await createEntry(page, description, { amountMinor: 2_255 });
  const editor = await openEditor(page, entryId);
  await editor.getByRole("button", { name: "Delete entry", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete entry?" });
  await expect(dialog).toBeVisible();
  const lead = dialog.locator(".nl-delete-lead");
  await expect(lead.locator(".nl-delete-lead-name")).toHaveText(description);
  await expect(lead.locator(".nl-delete-lead-amount")).toHaveText("$22.55");
  await expect(lead).toContainText("This removes the ledger entry.");
  // No icon disc, the name light and large, the amount heavy.
  await expect(dialog.locator(".lsd-icon, .sheet-dialog-lead")).toHaveCount(0);
  expect(Number(await lead.locator(".nl-delete-lead-name").evaluate((element) => getComputedStyle(element).fontWeight))).toBeLessThanOrEqual(300);
  expect(Number(await lead.locator(".nl-delete-lead-amount").evaluate((element) => getComputedStyle(element).fontWeight))).toBeGreaterThanOrEqual(700);
  await expectFits(page);
  const deleted = page.waitForResponse((response) => response.url().includes("/api/entries/delete") && response.ok());
  await dialog.getByRole("button", { name: "Delete entry", exact: true }).click();
  await deleted;
  await expect(dialog).toBeHidden();
  expect(await entryOf(page, entryId)).toBeUndefined();
});

test("the + opens Just paid on its own: no Ask code, the mock's add screen, recent shops, save naming the amount", async ({ page }) => {
  await start(page);
  // Recent shops come from recent cash payments: Tim gets a cash wallet.
  await postJson(page, "/api/accounts/create", { name: "Tim's cash", institution: "Cash", kind: "cash", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false });
  await page.goto(`/entries?view=person-tim&month=${MONTH}`);
  await expect(page.locator(".nl-words")).toBeVisible({ timeout: 60_000 });
  const asked = [];
  page.on("request", (request) => { if (/\/assets\/ask-panel-/.test(request.url())) asked.push(request.url()); });
  await page.locator(".entries-fab:not(.splits-fab)").click();
  const pad = page.getByRole("dialog", { name: "Just paid" });
  await expect(pad.locator(".cash-pad-key").first()).toBeVisible({ timeout: 30_000 });
  expect(page.url(), "the pad opens over Entries").toContain("/entries");
  await expect(pad).toHaveClass(/is-type-first/);
  for (const key of ["1", "2", "Decimal point", "5"]) await pad.getByRole("button", { name: key, exact: true }).click();
  await expect(pad.locator(".cash-pad-save")).toHaveText("save $12.50");
  await expect(pad.locator(".cash-pad-where-label")).toHaveText("where");
  // Pick the cash wallet first, as Save would ask.
  await pad.locator(".cash-pad-line").click();
  await pad.locator("[data-choice='wallet'] .cash-pad-chip", { hasText: "Tim's cash" }).click();
  await pad.getByRole("button", { name: "Done", exact: true }).click();
  await pad.getByRole("textbox", { name: "Shop" }).fill("Koufu corner");
  // Enter in where saves.
  const saved = page.waitForResponse((response) => response.url().includes("/api/cash-entries/create") && response.ok());
  await pad.getByRole("textbox", { name: "Shop" }).press("Enter");
  await saved;
  await expect(pad.locator(".cash-pad-saved")).toBeVisible();
  // Ask's code never loaded for it.
  expect(asked).toEqual([]);
  await pad.getByRole("button", { name: "Add another" }).click();

  // The shop is now one tap away; it sets the shop and its category, not
  // the amount.
  const word = pad.getByRole("group", { name: "Recent shops" }).getByRole("button", { name: "Koufu corner" });
  await expect(word).toBeVisible({ timeout: 15_000 });
  await word.click();
  await expect(pad.getByRole("textbox", { name: "Shop" })).toHaveValue("Koufu corner");
  await expect(word).toHaveAttribute("aria-pressed", "true");
  await expect(pad.locator(".cash-pad-save")).toHaveText("save");
  await expect(pad.locator(".cash-pad-category .cash-pad-row-label")).toHaveText("category");
  await expect(pad.locator(".cash-pad-who .cash-pad-row-label")).toHaveText("who");
  // Nothing chosen yet is not a warning: no rose on open.
  const ask = pad.locator(".cash-pad-line-ask");
  if (await ask.count()) {
    const colours = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--nl-red)";
      document.body.append(probe);
      const red = getComputedStyle(probe).color;
      probe.remove();
      return red;
    });
    expect(await ask.evaluate((element) => getComputedStyle(element).color)).not.toBe(colours);
  }
  await page.screenshot({ path: "test-results/new-look-undo-pad.png" });

  // Type it instead lands on Ask's new entry, not on the pad again.
  await page.keyboard.press("Escape");
  await expect(pad).toBeHidden();
  await page.locator(".entries-fab:not(.splits-fab)").click();
  await expect(pad).toBeVisible();
  await pad.getByRole("button", { name: "Type it instead" }).click();
  await expect(pad).toBeHidden();
  await expect(page).toHaveURL(/\/ask/);
  await page.waitForTimeout(1_000);
  await expect(page.getByRole("dialog", { name: "Just paid" })).toHaveCount(0);
});

test("money hidden: Save says save, with no amount", async ({ page }) => {
  await start(page, { moneyShown: false });
  await page.goto(`/entries?view=person-tim&month=${MONTH}`);
  await expect(page.locator(".nl-words")).toBeVisible({ timeout: 60_000 });
  await page.locator(".entries-fab:not(.splits-fab)").click();
  const pad = page.getByRole("dialog", { name: "Just paid" });
  for (const key of ["8", "4"]) await pad.getByRole("button", { name: key, exact: true }).click();
  await expect(pad.locator(".cash-pad-save")).toHaveText("save");
});

for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, PHONE]) {
  test(`the add screen and the undo line fit at ${size.width}x${size.height} with the heavy household`, async ({ page }) => {
    await fakeKeyboard(page);
    await start(page, { size, seed: seedStressHousehold });
    await page.goto(`/entries?view=person-tim&month=${STRESS.month}`);
    await expect(page.locator(".nl-words")).toBeVisible({ timeout: 60_000 });
    await page.locator(".entries-fab:not(.splits-fab)").click();
    const pad = page.getByRole("dialog", { name: "Just paid" });
    await expect(pad.locator(".cash-pad-key").first()).toBeVisible({ timeout: 30_000 });
    for (const key of ["1", "2", "3", "4", "5", "6", "7"]) await pad.getByRole("button", { name: key, exact: true }).click();
    await expectFits(page, { mustSee: [".cash-pad-save"] });
    // With the keyboard up for where.
    await pad.getByRole("textbox", { name: "Shop" }).focus();
    await setKeyboard(page, 300);
    await expectFits(page, { mustSee: ["input[aria-label='Shop']"] });
    await setKeyboard(page, 0);
    await page.keyboard.press("Escape");
    await expect(pad).toBeHidden();

    // The undo line on Splits, over the heavy household's long names.
    const { splitExpenseId } = await postJson(page, "/api/splits/expenses/from-entry", {
      entryId: (await postJson(page, "/api/entries/create", { date: STRESS.today, description: STRESS.longShop.slice(0, 60), accountName: "UOB One", categoryName: "Food & Drinks", amountMinor: 999, entryType: "expense", ownershipType: "direct", ownerName: STRESS.tim })).entryId,
      splitGroupId: null
    });
    expect(splitExpenseId).toBeTruthy();
    await page.goto(`/splits?view=person-tim&month=${STRESS.month}`);
    await expect(page.locator(".nl-words")).toBeVisible({ timeout: 60_000 });
    const actions = await openSplitCard(page, STRESS.longShop.slice(0, 20));
    await actions.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(bar(page)).toBeVisible();
    await expectFits(page);
    const lineBox = await bar(page).boundingBox();
    expect(lineBox.x).toBeGreaterThanOrEqual(0);
    expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(size.width);
  });
}

test("timing: the + opens Just paid within the budget at CPU 4x", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium feature");
  await start(page);
  // The optional files the page asks for once it is quiet (the category
  // list, View and scope's inside; use-route-warmup.js) are in before the
  // clock starts, so the measure is the pad's open alone.
  const optional = new Set();
  page.on("requestfinished", (request) => {
    const url = request.url();
    if (/category-pick-list/.test(url)) optional.add("list");
    if (/mobile-context-sheet/.test(url)) optional.add("view");
  });
  await page.goto(`/entries?view=household&month=${MONTH}`);
  await expect(page.locator(".nl-words")).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => optional.size, { timeout: 20_000 }).toBe(2);
  await page.waitForLoadState("networkidle");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const opened = async () => {
    const t0 = await page.evaluate(() => performance.now());
    await page.locator(".entries-fab:not(.splits-fab)").dispatchEvent("click");
    await page.getByRole("dialog", { name: "Just paid" }).locator(".cash-pad-key").first().waitFor({ state: "visible" });
    return page.evaluate((start) => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now() - start))), t0);
  };
  const cold = await opened();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Just paid" })).toHaveCount(0);
  const warm = await opened();
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  // Generous limits for a shared machine; the measured medians are in
  // design.md "Cash pad".
  expect(cold, "first open").toBeLessThan(600);
  expect(warm, "second open").toBeLessThan(300);
});

// The pad starts on the wallet this person last paid from (owner decision,
// 2026-12-19), kept on this device per person: never another person's,
// and "Choose a wallet" with no history.
const WALLET_KEY = "monies.cashWallet.v1";
const walletLine = (pad) => pad.locator(".cash-pad-line");

async function openPadFor(page, view = "person-tim") {
  await page.goto(`/entries?view=${view}&month=${MONTH}`);
  await expect(page.locator(".nl-words")).toBeVisible({ timeout: 60_000 });
  await page.locator(".entries-fab:not(.splits-fab)").click();
  const pad = page.getByRole("dialog", { name: "Just paid" });
  await expect(pad.locator(".cash-pad-key").first()).toBeVisible({ timeout: 30_000 });
  return pad;
}

test("the pad starts on the wallet this person last paid from, one tap from changing", async ({ page }) => {
  await start(page);
  await postJson(page, "/api/accounts/create", { name: "Tim's cash", institution: "Cash", kind: "cash", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false });
  let pad = await openPadFor(page);
  await expect(walletLine(pad)).toHaveAttribute("aria-label", /Choose a wallet/);
  await walletLine(pad).click();
  await pad.locator("[data-choice='wallet'] .cash-pad-chip", { hasText: "Tim's cash" }).click();
  await pad.getByRole("button", { name: "Done", exact: true }).click();
  for (const key of ["4", "2"]) await pad.getByRole("button", { name: key, exact: true }).click();
  const saved = page.waitForResponse((response) => response.url().includes("/api/cash-entries/create") && response.ok());
  await pad.locator(".cash-pad-save").click();
  await saved;
  await pad.getByRole("button", { name: "Done", exact: true }).click();
  await expect(pad).toBeHidden();

  // Next time, after a reload: that wallet, on the line.
  pad = await openPadFor(page);
  await expect(walletLine(pad)).toHaveAttribute("aria-label", /: Tim's cash, SGD/);
  await expect(pad.locator(".cash-pad-line-ask")).toHaveCount(0);
  // One tap on the line opens the wallets with it chosen.
  await walletLine(pad).click();
  await expect(pad.locator("[data-choice='wallet'] .cash-pad-chip", { hasText: "Tim's cash" })).toHaveAttribute("aria-pressed", "true");
});

test("another person's wallet is never chosen, and no history keeps Choose a wallet", async ({ page }) => {
  await start(page);
  const { accountId } = await postJson(page, "/api/accounts/create", { name: "Joyce's purse", institution: "Cash", kind: "cash", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-joyce", isJoint: false });
  // A device note that points Tim at Joyce's wallet (tampered or stale).
  await page.addInitScript(({ key, id }) => window.localStorage.setItem(key, JSON.stringify({ "person-tim": id })), { key: WALLET_KEY, id: accountId });
  const pad = await openPadFor(page);
  await expect(walletLine(pad)).toHaveAttribute("aria-label", /Choose a wallet/);
  await expect(walletLine(pad)).not.toContainText("Joyce's purse");
  await walletLine(pad).click();
  await expect(pad.locator("[data-choice='wallet'] .cash-pad-chip", { hasText: "Joyce's purse" })).toHaveCount(0);
});

for (const size of [{ width: 320, height: 568 }, PHONE]) {
  test(`close is at the thumb, left of save, at ${size.width}x${size.height}`, async ({ page }) => {
    await start(page, { size });
    const pad = await openPadFor(page);
    // One close, in the bottom bar; the head's is gone on a phone.
    const close = pad.getByRole("button", { name: "Close", exact: true });
    await expect(close).toHaveCount(1);
    await expect(close).toHaveText("close");
    await expect(pad.locator(".cash-pad-head .cash-pad-close")).toBeHidden();
    await expect(pad.getByRole("button", { name: "Type it instead" })).toBeVisible();
    const closeBox = await close.boundingBox();
    const saveBox = await pad.locator(".cash-pad-save").boundingBox();
    expect(closeBox.y, "close is in the bottom quarter").toBeGreaterThanOrEqual(size.height * 0.75);
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(saveBox.x);
    expect(Math.abs((closeBox.y + closeBox.height / 2) - (saveBox.y + saveBox.height / 2))).toBeLessThanOrEqual(2);
    expect(closeBox.height).toBeGreaterThanOrEqual(44);
    await expectFits(page, { mustSee: [".cash-pad-save"] });
    await close.click();
    await expect(pad).toBeHidden();
  });
}

test("Remove from Splits whose refresh fails is still done: the undo line and the refresh notice, never the question", async ({ page }) => {
  await start(page);
  const description = `Refresh fails ${Date.now()}`;
  const { entryId, splitExpenseId } = await createEntry(page, description, { linked: true });
  const editor = await openEditor(page, entryId);
  await page.route("**/api/entries-page**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{\"ok\":false}" }));
  await editor.locator("[data-row='splits']").click();
  const removed = page.waitForResponse((response) => response.url().includes("/api/splits/expenses/delete") && response.ok());
  await page.getByRole("menu", { name: "Splits" }).getByRole("menuitem", { name: "Remove from Splits" }).click();
  await removed;
  await expect(page.getByText(`took ${description} off splits`)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".refresh-failure-notice")).not.toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Remove from Splits?" })).toHaveCount(0);
  await page.unroute("**/api/entries-page**");
  expect(await splitRowOf(page, splitExpenseId)).toBeNull();
});

const LAST_WALLET_KEY = "monies.cashWallet.lastUsed.v1";
const storedJson = (page, key) => page.evaluate((name) => JSON.parse(window.localStorage.getItem(name) ?? "null"), key);

async function payOnPad(page, pad, { wallet = null } = {}) {
  if (wallet) {
    await walletLine(pad).click();
    await pad.locator("[data-choice='wallet'] .cash-pad-chip", { hasText: wallet }).click();
    await pad.getByRole("button", { name: "Done", exact: true }).click();
  }
  for (const key of ["4", "2"]) await pad.getByRole("button", { name: key, exact: true }).click();
  const saved = page.waitForResponse((response) => response.url().includes("/api/cash-entries/create") && response.ok());
  await pad.locator(".cash-pad-save").click();
  await saved;
  await pad.getByRole("button", { name: "Done", exact: true }).click();
  await expect(pad).toBeHidden();
}

test("the pad remembers only a wallet the person chose, under its own key, and never the server's default", async ({ page }) => {
  await start(page);
  const { accountId: cash } = await postJson(page, "/api/accounts/create", { name: "Tim's cash", institution: "Cash", kind: "cash", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false });
  const { accountId: pocket } = await postJson(page, "/api/accounts/create", { name: "Tim's pocket", institution: "Cash", kind: "cash", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false });
  await postJson(page, "/api/settings/payment-ways/save", { personId: "person-tim", cashAccountId: cash, only: "cash" });

  // The wallet line untouched: the server's default pays, and nothing is
  // written on this device, under either key.
  let pad = await openPadFor(page);
  await payOnPad(page, pad);
  expect(await storedJson(page, LAST_WALLET_KEY)).toBeNull();
  expect(await storedJson(page, WALLET_KEY)).toBeNull();

  // Another wallet chosen: kept under the new look's own key.
  pad = await openPadFor(page);
  await payOnPad(page, pad, { wallet: "Tim's pocket" });
  expect((await storedJson(page, LAST_WALLET_KEY))?.["person-tim"]).toBe(pocket);

  // Back to the default: the device's note is cleared.
  pad = await openPadFor(page);
  await expect(walletLine(pad)).toHaveAttribute("aria-label", /: Tim's pocket, SGD/);
  await payOnPad(page, pad, { wallet: "Tim's cash" });
  expect((await storedJson(page, LAST_WALLET_KEY))?.["person-tim"] ?? null).toBeNull();
});

test("Enter that ends an input method's composing in where saves nothing; a plain Enter saves", async ({ page }) => {
  await start(page);
  await postJson(page, "/api/accounts/create", { name: "Tim's cash", institution: "Cash", kind: "cash", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false });
  const pad = await openPadFor(page);
  await walletLine(pad).click();
  await pad.locator("[data-choice='wallet'] .cash-pad-chip", { hasText: "Tim's cash" }).click();
  await pad.getByRole("button", { name: "Done", exact: true }).click();
  for (const key of ["4", "2"]) await pad.getByRole("button", { name: key, exact: true }).click();
  const shop = pad.getByRole("textbox", { name: "Shop" });
  await shop.fill("咖啡");
  const saves = [];
  page.on("request", (request) => { if (request.url().includes("/api/cash-entries/create")) saves.push(request.url()); });
  await shop.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, keyCode: 229 });
  await page.waitForTimeout(500);
  expect(saves).toEqual([]);
  await expect(pad.locator(".cash-pad-saved")).toHaveCount(0);
  const saved = page.waitForResponse((response) => response.url().includes("/api/cash-entries/create") && response.ok());
  await shop.press("Enter");
  await saved;
});
