import { expect, test } from "@playwright/test";

import { collectFitProblems, expectFits, fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { loadEntriesPage, postJson, reseedDemo } from "./helpers";

// Settings, Help, Ask and Pick a month in the new look (design.md "New
// look", "Settings, Help and Ask"), with Settings' "Try the new look" on:
// the same pages, controls and saves in the calm style (hairline rows, no
// boxes or pills, the accent only on the button that names the action),
// the colour presets still working, an open Settings section beside the
// rows on a desk, money hidden with no tone, and every page fitting a phone
// with the heavy household. With the switch off nothing of it loads.

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const NEW_LOOK_KEY = "monies.newLook.v1";
const MONTH = "2026-04";
const PHONES = [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }];

test.use({ hasTouch: true });

async function start(page, { size = PHONE, seed = reseedDemo, moneyShown = true, newLook = true } = {}) {
  await page.addInitScript(({ key, shown, on }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    if (on) window.localStorage.setItem(key, "on");
  }, { key: NEW_LOOK_KEY, shown: moneyShown, on: newLook });
  await page.setViewportSize(size);
  await seed(page);
}

async function openSettings(page, view = "household", { styled = true } = {}) {
  await page.goto(`/settings?view=${view}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".settings-section-toggle").first()).toBeVisible({ timeout: 60_000 });
  if (styled) await stylesReady(page);
}

// A section's row in the page's own groups (not the new look's rows to
// other pages above them).
const toggle = (page, name) => page.locator(".settings-group .settings-section-toggle", { has: page.locator(".settings-section-title", { hasText: new RegExp(`^${name}$`) }) });

/** The look of one element, read where it is drawn. */
const look = (locator) => locator.evaluate((element) => {
  const style = window.getComputedStyle(element);
  return {
    font: style.fontFamily,
    background: style.backgroundColor,
    radius: style.borderTopLeftRadius,
    shadow: style.boxShadow,
    borderTop: style.borderTopWidth,
    borderLeft: style.borderLeftWidth,
    color: style.color,
    weight: style.fontWeight
  };
});

// The page's colours for a token, as the browser draws them.
const tokenColour = (page, token) => page.evaluate((name) => {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  const colour = window.getComputedStyle(probe).color;
  probe.remove();
  return colour;
}, token);

const TRANSPARENT = "rgba(0, 0, 0, 0)";

// The styles arrive just after the page draws (they load only with the
// switch on), and the shell marks the page as the new look as it mounts:
// wait for both before reading a look.
async function stylesReady(page) {
  await expect(page.locator("html")).toHaveAttribute("data-new-look", "", { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => [...document.styleSheets].some((sheet) => {
    try {
      return [...sheet.cssRules].some((rule) => rule.cssText.includes(".settings-colour-preset-name"));
    } catch {
      return false;
    }
  })), { timeout: 30_000 }).toBe(true);
}

test("with the switch off Settings, Help and Ask look as they did and none of the new look's styles load", async ({ page }) => {
  const requested = [];
  page.on("request", (request) => { if (/new-look-settings\.css/.test(request.url())) requested.push(request.url()); });
  await start(page, { newLook: false });
  await openSettings(page, "household", { styled: false });
  await expect(page.locator(".settings-page > .panel-head h2")).toBeVisible();
  // The new look's rows to other pages are not there.
  await expect(page.locator("[data-settings-place]")).toHaveCount(0);
  const row = await look(toggle(page, "People"));
  expect(row.radius).not.toBe("0px");
  await page.goto("/faq?view=household", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".faq-panel > .panel-head h2")).toBeVisible({ timeout: 60_000 });
  await page.goto("/ask?view=household", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".ask-composer")).toBeVisible({ timeout: 60_000 });
  expect((await look(page.locator(".ask-chip").first())).radius).not.toBe("0px");
  expect(requested).toEqual([]);
});

test("Settings in the new look: hairline rows in light type, the shell's title instead of the page's, and every section still opens", async ({ page }) => {
  await start(page);
  await openSettings(page);
  // The page's own heading stays for screen readers but is not drawn.
  const head = page.locator(".settings-page > .panel-head");
  await expect(head.getByRole("heading", { name: "Settings" })).toHaveCount(1);
  expect(await head.locator("h2").evaluate((element) => element.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  await expect(page.locator(".nl-title-text")).toHaveText("settings");

  const people = toggle(page, "People");
  const row = await look(people);
  expect(row.font).toContain("Inter Tight");
  expect(row.background).toBe(TRANSPARENT);
  expect(row.radius).toBe("0px");
  expect(row.borderTop).toBe("1px");
  expect(row.shadow).toBe("none");
  expect(Number((await look(people.locator(".settings-section-title"))).weight)).toBeLessThanOrEqual(300);
  // A status that asks for a look is a word, not a pill.
  const chip = page.locator(".settings-section-value .lsd-chip").first();
  if (await chip.count()) {
    const chipLook = await look(chip);
    expect(chipLook.background).toBe(TRANSPARENT);
    expect(chipLook.radius).toBe("0px");
  }

  // Every section still opens and closes, in the same order.
  const titles = await page.locator(".settings-group .settings-section-title").allTextContents();
  expect(titles.length).toBeGreaterThan(10);
  for (const title of titles) {
    const button = toggle(page, title);
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    const body = page.locator(".settings-section.is-open > .settings-section-body");
    await expect(body).toBeVisible();
    const bodyLook = await look(body);
    expect(bodyLook.background).toBe(TRANSPARENT);
    expect(bodyLook.radius).toBe("0px");
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "false");
  }

  // Accounts: cards are hairline blocks; Reconcile is a word.
  await toggle(page, "Accounts").click();
  const card = page.locator(".settings-account-card").first();
  await expect(card).toBeVisible();
  const cardLook = await look(card);
  expect(cardLook.background).toBe(TRANSPARENT);
  expect(cardLook.radius).toBe("0px");
  expect(cardLook.shadow).toBe("none");
  expect((await look(card.getByRole("button", { name: "Reconcile" }))).background).toBe(TRANSPARENT);
});

// The new look's rows at the top of Settings (owner decision, 2026-12-18):
// the pages the word bar does not name, each opening the existing page.
test("the rows at the top of Settings open Subscriptions and bills, Check my books and Help", async ({ page }) => {
  // A charge that repeated in each of the last 4 months, so Subscriptions
  // and bills has something to show.
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Singapore" }));
      for (let back = 4; back >= 1; back -= 1) {
        const at = new Date(now.getFullYear(), now.getMonth() - back, 1);
        await postJson(current, "/api/entries/create", {
          date: `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-14`, description: "NETFLIX.COM 866-579-7172", accountName: "Citi Rewards",
          categoryName: "Entertainment", entryType: "expense", ownershipType: "direct", ownerName: "Joyce", amountMinor: 1998
        });
      }
    }
  });
  await openSettings(page);
  const places = page.locator(".settings-places [data-settings-place]");
  await expect(places).toHaveText([/^subscriptions and bills$/i, /^check my books$/i, /^help$/i]);
  // Before the page's own groups, drawn as its rows, with room for a thumb.
  const first = await places.first().boundingBox();
  const group = await page.locator(".settings-group").first().boundingBox();
  expect(first.y).toBeLessThan(group.y);
  for (const box of await places.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()))) {
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(await places.first().locator(".settings-section-title").evaluate((node) => getComputedStyle(node).textTransform)).toBe("lowercase");
  await expect(places.first().locator("svg")).toHaveCount(1);

  await page.locator("[data-settings-place='subscriptions']").click();
  await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).hash).toBe("/summary#summary-subs");
  const sheet = page.locator(".summary-tile-sheet");
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await expect(sheet.locator(".subs-card")).toBeVisible({ timeout: 30_000 });
  // Its new-look styles are in (new-look-imports.css).
  expect(await page.evaluate(() => [...document.styleSheets].some((sheet) => {
    try {
      return [...sheet.cssRules].some((rule) => rule.cssText.includes("data-new-look") && rule.cssText.includes("subs-"));
    } catch {
      return false;
    }
  }))).toBe(true);
  // Closing goes back to Settings.
  await sheet.getByRole("button", { name: "Close" }).first().click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/settings");

  await page.locator("[data-settings-place='check']").click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/check");
  await expect(page.locator(".nl-words [data-word='check']")).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page.locator("[data-settings-place='help']")).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-settings-place='help']").click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/faq");
  await expect(page.locator(".faq-panel")).toBeVisible({ timeout: 30_000 });
});

test("editing a person still saves, in a sheet whose one filled button names the save", async ({ page }) => {
  await start(page);
  await openSettings(page);
  await toggle(page, "People").click();
  await page.locator(".settings-section.is-open .lsd-row").filter({ hasText: "Tim" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const save = dialog.locator(".dialog-primary");
  const saveLook = await look(save);
  expect(saveLook.background).toBe(await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--accent-strong)";
    document.body.appendChild(probe);
    const colour = window.getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  }));
  expect(saveLook.radius).toBe("0px");
  const name = dialog.getByRole("textbox", { name: "Display name" });
  await name.fill("Timmy");
  const saved = page.waitForResponse((response) => response.url().includes("/api/people/update") && response.request().method() === "POST");
  await save.click();
  expect((await saved).ok()).toBe(true);
  await expect(dialog).toHaveCount(0);
  await expect(toggle(page, "People").locator(".settings-section-status")).toContainText("Timmy");
});

test("every colour preset still works from the new look's Colours, in light and dark", async ({ page }) => {
  await start(page);
  await openSettings(page);
  await toggle(page, "Colours").click();
  const presets = page.locator(".settings-colour-preset");
  const count = await presets.count();
  expect(count).toBeGreaterThanOrEqual(9);
  const modes = page.locator(".settings-colour-mode");
  for (const mode of ["light", "dark"]) {
    await modes.nth(mode === "light" ? 0 : 1).click();
    await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
    for (let index = 0; index < count; index += 1) {
      const preset = presets.nth(index);
      await preset.click();
      await expect(preset).toHaveAttribute("aria-pressed", "true");
      await expect(preset).toHaveClass(/is-selected/);
      // The rows follow the preset: the page and ink are that preset's
      // (its stylesheet loads when it is chosen).
      const swatches = await preset.locator(".settings-colour-preset-dots > span").evaluateAll((dots) => dots.map((dot) => window.getComputedStyle(dot).getPropertyValue("--swatch").trim().toLowerCase()));
      const pageHex = await page.evaluate((hex) => {
        const probe = document.createElement("span");
        probe.style.color = hex;
        document.body.appendChild(probe);
        const colour = window.getComputedStyle(probe).color;
        probe.remove();
        return colour;
      }, swatches[0]);
      await expect.poll(() => page.locator("body").evaluate((element) => window.getComputedStyle(element).backgroundColor)).toBe(pageHex);
      expect((await look(preset)).color).toBe(await tokenColour(page, "--text"));
    }
  }
  // The chosen mode is one filled part of a segmented row, no pill.
  const chosen = await look(modes.nth(1));
  expect(chosen.background).toBe(await tokenColour(page, "--text"));
  expect(chosen.radius).toBe("0px");
  const stored = await page.evaluate(() => [window.localStorage.getItem("monies-map:palette"), window.localStorage.getItem("monies-map:colour-mode")]);
  expect(stored[1]).toBe("dark");
  // Back to the default for the rest of the run.
  await presets.first().click();
  await modes.nth(0).click();
});

test("on a desk an open section is the right column beside the rows, one at a time, and stays in sight as the rows scroll", async ({ page }) => {
  await start(page, { size: DESKTOP });
  await openSettings(page);
  const accounts = toggle(page, "Accounts");
  await accounts.click();
  const body = page.locator(".settings-section.is-open > .settings-section-body");
  await expect(body).toBeVisible();
  const row = await accounts.boundingBox();
  const panel = await body.boundingBox();
  const side = await page.locator(".nl-side").boundingBox();
  expect(panel.x).toBeGreaterThan(row.x + row.width);
  // The desk's right column (design.md "New Look", "Desktop"), top to bottom.
  expect(Math.round(panel.x)).toBe(Math.round(side.x));
  expect(Math.round(panel.y)).toBe(0);
  // Opening another closes the first.
  const colours = toggle(page, "Colours");
  await colours.click();
  await expect(accounts).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".settings-section.is-open")).toHaveCount(1);
  await expect(page.locator(".settings-colour-presets")).toBeInViewport();
  await page.mouse.wheel(0, 600);
  await expect(page.locator(".settings-colour-modes")).toBeInViewport();
  // Closing it leaves none open and opens nothing else.
  await colours.click();
  await expect(page.locator(".settings-section.is-open")).toHaveCount(0);
});

test("Help in the new look: two tabs as one segmented row that still switch, and the guide in plain type", async ({ page }) => {
  await start(page);
  await page.goto("/faq?view=household", { waitUntil: "domcontentloaded" });
  const tabs = page.locator(".faq-tab");
  await expect(tabs).toHaveCount(2, { timeout: 60_000 });
  await stylesReady(page);
  expect((await look(page.locator(".faq-tabs"))).radius).toBe("0px");
  const active = await look(page.locator(".faq-tab.is-active"));
  expect(active.background).toBe(await tokenColour(page, "--text"));
  expect((await look(page.locator(".faq-tab:not(.is-active)"))).background).toBe(TRANSPARENT);
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveClass(/is-active/);
  await expect(page).toHaveURL(/guide=developer|tab=developer|developer/);
  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveClass(/is-active/);
  const item = page.locator(".faq-item h4").first();
  await expect(item).toBeVisible();
  const heading = await look(item);
  expect(heading.font).toContain("Inter Tight");
  expect(Number(heading.weight)).toBeLessThanOrEqual(300);
});

test("Ask in the new look: what you wrote in ink, the answer card on a hairline, words for chips, and Save then Undo still work", async ({ page }) => {
  await start(page);
  await page.goto("/ask?view=household", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".ask-composer")).toBeVisible({ timeout: 60_000 });
  await stylesReady(page);
  const chip = await look(page.locator(".ask-chip").first());
  expect(chip.background).toBe(TRANSPARENT);
  expect(chip.radius).toBe("0px");
  expect(chip.borderTop).toBe("0px");
  const send = await look(page.locator(".ask-send"));
  expect(send.radius).toBe("0px");

  await page.locator(".ask-input").fill("Who owes who?");
  await page.locator(".ask-send").click();
  const mine = page.locator(".ask-me").last();
  await expect(mine).toHaveText("Who owes who?");
  const mineLook = await look(mine);
  expect(mineLook.background).toBe(await tokenColour(page, "--text"));
  expect(mineLook.radius).toBe("0px");
  const card = page.locator(".ask-thread .lsd-card").last();
  await expect(card).toBeVisible();
  const cardLook = await look(card);
  expect(cardLook.background).toBe(TRANSPARENT);
  expect(cardLook.shadow).toBe("none");
  expect(cardLook.borderTop).toBe("1px");

  // A new entry: the card saves through the create route and Undo removes it.
  const description = `New look ask ${Date.now()}`;
  await page.goto(`/ask?view=person-tim&month=${MONTH}&mode=add`, { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-ask-card="draft"]')).toBeVisible({ timeout: 60_000 });
  await page.getByRole("textbox", { name: "What it was" }).fill(description);
  await page.getByRole("textbox", { name: "Amount" }).fill("12.5");
  await page.getByLabel("Date", { exact: true }).fill(`${MONTH}-20`);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeEnabled();
  expect((await look(save)).radius).toBe("0px");
  const created = page.waitForResponse((response) => response.url().includes("/api/entries/create") && response.request().method() === "POST");
  await save.click();
  expect((await created).ok()).toBe(true);
  await expect(page.locator('[data-ask-card="saved"]')).toBeVisible();
  // The amount keeps its money tone, as text.
  await expect(page.locator(".ask-card-amount")).toHaveClass(/money-out/);
  const entries = async () => (await loadEntriesPage(page, { view: "person-tim", month: MONTH })).monthPage.entries.filter((entry) => entry.description === description);
  expect(await entries()).toHaveLength(1);
  await page.getByRole("group", { name: "Suggestions" }).getByRole("button", { name: "Undo" }).click();
  await expect(page.locator('[data-ask-card="draft"]')).toBeVisible();
  expect(await entries()).toHaveLength(0);
});

// The Ask page on a phone keeps the word bar (with "ask" after the seven, the
// current page), so every page is one tap away; its message box sits above
// the bar, and with the keyboard up the box rests on the keyboard.
for (const size of PHONES) {
  test(`the Ask page keeps the word bar under its message box at ${size.width}x${size.height}`, async ({ page }) => {
    await fakeKeyboard(page);
    await start(page, { size });
    await page.goto("/ask?view=household", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".ask-composer")).toBeVisible({ timeout: 60_000 });
    const words = page.locator(".nl-words .nl-word");
    await expect(words).toHaveText(["home", "entries", "splits", "month", "imports", "trips", "settings", "ask"]);
    await expect(page.locator(".nl-words [data-word='ask']")).toHaveAttribute("aria-current", "page");
    // The page is Ask: no second ask field in its foot.
    await expect(page.locator(".nl-foot .nl-ask-field")).toHaveCount(0);
    const box = await page.locator(".ask-bottom").boundingBox();
    const bar = await page.locator(".nl-words").boundingBox();
    expect(box.y + box.height, "the message box ends above the word bar").toBeLessThanOrEqual(bar.y + 1);
    await expectFits(page);
    await page.locator(".ask-input").focus();
    await setKeyboard(page, Math.round(size.height * 0.42));
    await expectFits(page, { mustSee: [":focus"] });
    // With the keyboard up the word bar steps aside (the page flag), and
    // comes back when it goes.
    await expect(page.locator(".nl-foot[data-ask-page]")).toBeHidden();
    await expect(page.locator("body")).toHaveAttribute("data-ask-keyboard", "");
    await setKeyboard(page, 0);
    await expect(page.locator(".nl-foot[data-ask-page]")).toBeVisible();
    await expect(page.locator("body")).not.toHaveAttribute("data-ask-keyboard", "");
    await page.locator(".ask-input").blur();
    // The word bar still leads away from Ask.
    await page.locator(".nl-words [data-word='entries']").click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/entries");
  });
}

test("To do in Ask: reminders are hairline cards whose actions are words, and Later still opens its choices", async ({ page }) => {
  await start(page);
  await page.goto("/ask?view=household", { waitUntil: "domcontentloaded" });
  const reminder = page.locator(".reminder-card").first();
  await expect(reminder).toBeVisible({ timeout: 60_000 });
  await stylesReady(page);
  const reminderLook = await look(reminder);
  expect(reminderLook.background).toBe(TRANSPARENT);
  expect(reminderLook.radius).toBe("0px");
  expect(reminderLook.shadow).toBe("none");
  const later = reminder.locator(".reminder-button.is-quiet");
  await later.click();
  await expect(page.locator(".reminder-later-popover, [role='menu'], [role='dialog']").first()).toBeVisible();
  await page.keyboard.press("Escape");
});

test("with money hidden Ask's answer and Pick a month show no money tone", async ({ page }) => {
  await start(page, { moneyShown: false });
  const red = await (async () => { await page.goto("/ask?view=household", { waitUntil: "domcontentloaded" }); await expect(page.locator(".ask-composer")).toBeVisible({ timeout: 60_000 }); return [await tokenColour(page, "--pastel-rose-ink"), await tokenColour(page, "--pastel-mint-ink")]; })();
  await page.locator(".ask-input").fill("Who owes who?");
  await page.locator(".ask-send").click();
  await expect(page.locator(".ask-thread .lsd-card").last()).toBeVisible();
  await stylesReady(page);
  const hiddenColours = async (scope) => page.locator(scope).evaluateAll((elements) => elements
    .filter((element) => !element.children.length && /•{3,}/.test(element.textContent ?? ""))
    .map((element) => window.getComputedStyle(element).color));
  const askColours = await hiddenColours(".ask-thread *");
  expect(askColours.length).toBeGreaterThan(0);
  for (const colour of askColours) expect(red).not.toContain(colour);

  await page.goto("/summary?view=household", { waitUntil: "domcontentloaded" });
  const title = page.locator(".nl-title-button");
  await expect(title).toBeVisible({ timeout: 60_000 });
  await title.click();
  await expect(page.locator(".summary-month-sheet")).toBeVisible();
  const sheetColours = await hiddenColours(".summary-month-sheet *");
  expect(sheetColours.length).toBeGreaterThan(0);
  for (const colour of sheetColours) expect(red).not.toContain(colour);
  await expect(page.locator(".summary-month-sheet")).not.toContainText("over");
});

test("Pick a month in the new look lists months as rows and still picks one", async ({ page }) => {
  await start(page);
  await page.goto("/summary?view=household", { waitUntil: "domcontentloaded" });
  await page.locator(".nl-title-button").click({ timeout: 60_000 });
  const sheet = page.locator(".summary-month-sheet");
  await expect(sheet).toBeVisible();
  await stylesReady(page);
  const tile = sheet.locator(".summary-month-tile:not(.is-selected)").first();
  const tileLook = await look(tile);
  expect(tileLook.background).toBe(TRANSPARENT);
  expect(tileLook.radius).toBe("0px");
  expect(tileLook.borderTop).toBe("1px");
  await expect(sheet.locator(".summary-month-bar").first()).toBeHidden();
  const before = page.url();
  await tile.click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => page.url()).not.toBe(before);
});

test("the thread lists in the Ask layer are hairline rows that still open their thread", async ({ page }) => {
  await start(page);
  await page.goto("/summary?view=household", { waitUntil: "domcontentloaded" });
  await page.locator(".nl-ask-open").click({ timeout: 60_000 });
  const layer = page.locator(".nl-ask-layer");
  await layer.locator(".ask-input").fill("Who owes who?");
  await layer.locator(".ask-send").click();
  await expect(layer.locator(".ask-me").last()).toHaveText("Who owes who?");
  await page.locator(".nl-flip").click();
  await page.locator(".nl-ask-threads").click();
  const row = page.locator(".ask-thread-row").first();
  await expect(row).toBeVisible();
  await stylesReady(page);
  expect((await look(row)).borderTop).toBe("1px");
  expect(Number((await look(row.locator(".ask-thread-title"))).weight)).toBeLessThanOrEqual(300);
  await row.locator(".ask-thread-open").click();
  await expect(page.locator(".nl-ask-layer .ask-me").last()).toHaveText("Who owes who?");
});

for (const size of PHONES) {
  test(`Settings, Help, Ask and Pick a month fit a ${size.width}x${size.height} phone with the heavy household in the new look`, async ({ page }) => {
    await fakeKeyboard(page);
    await start(page, { size, seed: seedStressHousehold });
    await openSettings(page);
    await expectFits(page);
    for (const name of ["Accounts", "Payment ways", "Colours", "Categories"]) {
      await toggle(page, name).click();
      await expect(page.locator(".settings-section.is-open")).toHaveCount(1);
      await expectFits(page);
      await toggle(page, name).click();
    }
    // A sheet from Settings, with the keyboard up on its text field.
    await toggle(page, "People").click();
    await page.locator(".settings-section.is-open .lsd-row").filter({ hasText: STRESS.tim }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // The sheet rises into place: read it once it has settled.
    await expect.poll(() => collectFitProblems(page), { timeout: 5_000 }).toEqual([]);
    await dialog.getByRole("textbox", { name: "Display name" }).focus();
    await setKeyboard(page, 300);
    // The person sheet is a form, not a list to choose from: with the
    // keyboard up its body shows 156 px, as it does with the switch off
    // (measured on the shared sheet frame, not this restyle).
    await expectFits(page, { mustSee: ["[role='dialog'] input:focus"], notChoosers: [".entry-mobile-sheet-scroll"] });
    await setKeyboard(page, 0);
    await page.keyboard.press("Escape");

    await page.goto("/faq?view=household", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".faq-tab").first()).toBeVisible({ timeout: 60_000 });
    await stylesReady(page);
    await expectFits(page);

    await page.goto("/ask?view=household", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".ask-composer")).toBeVisible({ timeout: 60_000 });
    await stylesReady(page);
    await expectFits(page);
    await page.locator(".ask-input").fill("Who owes who?");
    await page.locator(".ask-send").click();
    await expect(page.locator(".ask-thread .lsd-card").last()).toBeVisible();
    await expectFits(page);
    await page.locator(".ask-input").focus();
    await setKeyboard(page, 300);
    await expectFits(page, { mustSee: [".ask-input", ".ask-send"] });
    await setKeyboard(page, 0);

    await page.goto("/summary?view=household", { waitUntil: "domcontentloaded" });
    await page.locator(".nl-title-button").click({ timeout: 60_000 });
    await expect(page.locator(".summary-month-sheet")).toBeVisible();
    await stylesReady(page);
    await expectFits(page);
  });
}

test("Settings, Help and Ask fit a desk in the new look", async ({ page }) => {
  await start(page, { size: DESKTOP, seed: seedStressHousehold });
  await openSettings(page);
  await expectFits(page);
  await toggle(page, "Accounts").click();
  await expectFits(page);
  await page.goto("/faq?view=household", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".faq-tab").first()).toBeVisible({ timeout: 60_000 });
  await stylesReady(page);
  await expectFits(page);
  await page.goto("/ask?view=household", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".ask-composer")).toBeVisible({ timeout: 60_000 });
  await stylesReady(page);
  await expectFits(page);
});
