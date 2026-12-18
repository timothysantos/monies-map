import { expect, test } from "@playwright/test";

import { expectFits } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { postJson, reseedDemo } from "./helpers";

// The new look (design.md "New look"; Settings' "Try the new look"), phase
// 1: the shell (people row, month title, ask field, word bar, swipes, Ask
// layer), Home (the month block with the strip, grouped decision cards, the
// orb, the fold) and the strip on Entries. Switched on per device through
// localStorage; with it off the app is as it was and no new-look code loads.

const PHONE = { width: 390, height: 844 };
// The demo data's latest month: Summary's focus month and the deck's.
const MONTH = "2026-05";
const NEW_LOOK_KEY = "monies.newLook.v1";

test.use({ hasTouch: true });

async function start(page, { on = true, size = PHONE, seed = reseedDemo } = {}) {
  await page.addInitScript(({ key, on: isOn }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", "true");
    if (isOn && !window.sessionStorage.getItem("new-look-test-set")) {
      window.localStorage.setItem(key, "on");
      window.sessionStorage.setItem("new-look-test-set", "1");
    }
  }, { key: NEW_LOOK_KEY, on });
  await page.setViewportSize(size);
  await seed(page);
}

async function open(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 60_000 }).toBe(true);
}

async function openHome(page) {
  await open(page, "/summary");
  await expect(page.locator(".nl-home")).toBeVisible();
}

const word = (page, name) => page.locator(`.nl-words [data-word='${name}']`);
const path = (page) => new URL(page.url()).pathname;
const param = (page, key) => new URL(page.url()).searchParams.get(key);

// One finger across (or down) the screen, as touch events.
async function swipe(page, { x, y, dx = 0, dy = 0 }) {
  await page.evaluate(({ x: startX, y: startY, dx: moveX, dy: moveY }) => {
    const target = document.elementFromPoint(startX, startY) ?? document.body;
    const touch = (clientX, clientY) => new Touch({ identifier: 7, target, clientX, clientY });
    target.dispatchEvent(new TouchEvent("touchstart", { touches: [touch(startX, startY)], changedTouches: [touch(startX, startY)], bubbles: true }));
    target.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [touch(startX + moveX, startY + moveY)], bubbles: true }));
  }, { x, y, dx, dy });
}

async function hold(page, locator, ms = 750) {
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  return {
    move: (fraction) => page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2),
    release: () => page.mouse.up()
  };
}

async function addLeftInOther(page, count, { description = "October groceries", month = MONTH, ownerName = "Joyce" } = {}) {
  for (let index = 0; index < count; index += 1) {
    await postJson(page, "/api/entries/create", {
      date: `${month}-1${index}`, description, accountName: "UOB One", categoryName: "Other",
      amountMinor: 1_200 + index, entryType: "expense", ownershipType: "direct", ownerName
    });
  }
}

async function otherEntries(page) {
  const page_ = await (await page.request.get(`/api/entries-page?view=household&month=${MONTH}`)).json();
  return page_.monthPage.entries.filter((entry) => entry.description === "October groceries" && entry.amountMinor < 1_300);
}

test("with the switch off nothing changes and no new-look code loads", async ({ page }) => {
  await start(page, { on: false });
  const requested = [];
  // The dev server serves the switch (part of the entry chunk in a build) as
  // its own file; nothing else of the new look may load.
  page.on("request", (request) => { if (/new-look/.test(request.url()) && !/new-look-switch/.test(request.url())) requested.push(request.url()); });
  await open(page, "/summary");
  await expect(page.locator(".control-bar")).toBeVisible();
  await expect(page.locator(".mobile-context-sticky-bar")).toBeVisible();
  await expect(page.locator("main.shell")).not.toHaveClass(/is-new-look/);
  await expect(page.locator(".nl-top, .nl-foot, .nl-home")).toHaveCount(0);
  await open(page, `/entries?month=${MONTH}`);
  await expect(page.locator(".nl-strip")).toHaveCount(0);
  expect(requested).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.hasAttribute("data-new-look"))).toBe(false);
});

// The moment each page's panel is first put in the page (before it is
// drawn), whether html[data-new-look] is set and every page group's
// new-look stylesheet is in: no page may draw a frame in the old look.
async function recordFirstFrames(page) {
  await page.addInitScript(() => {
    const PAGES = { entries: ".entries-panel-root", splits: ".panel-splits", imports: ".import-panel", settings: ".settings-page" };
    const SHEETS = { entries: "entries-panel-root", splits: "data-splits-panel", imports: "import-panel", settings: "settings-page" };
    const rules = () => [...document.styleSheets].flatMap((sheet) => {
      try {
        return [...sheet.cssRules].map((rule) => rule.cssText);
      } catch {
        return [];
      }
    }).filter((text) => text.includes("data-new-look"));
    const seen = {};
    window.__NL_FIRST_FRAMES__ = seen;
    new MutationObserver(() => {
      for (const [name, selector] of Object.entries(PAGES)) {
        if (seen[name] || !document.querySelector(selector)) continue;
        const loaded = rules();
        seen[name] = {
          marked: document.documentElement.hasAttribute("data-new-look"),
          missing: Object.entries(SHEETS).filter(([, needle]) => !loaded.some((text) => text.includes(needle))).map(([sheet]) => sheet)
        };
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

test("with the switch on every page draws its first frame in the new look", async ({ page }) => {
  await start(page);
  await recordFirstFrames(page);
  for (const [name, url] of [["entries", `/entries?month=${MONTH}`], ["splits", "/splits"], ["imports", "/imports"], ["settings", "/settings"]]) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate((key) => window.__NL_FIRST_FRAMES__?.[key] ?? null, name), { timeout: 60_000 }).not.toBeNull();
    expect(await page.evaluate((key) => window.__NL_FIRST_FRAMES__[key], name), name).toEqual({ marked: true, missing: [] });
  }
});

test("Settings turns the new look on and off at once, on this device", async ({ page }) => {
  await start(page, { on: false });
  await open(page, "/settings");
  await page.locator("#settings-new-look").getByRole("button", { name: /Try the new look/ }).click();
  await page.locator("[data-new-look-choice='on']").click();
  await expect(page.locator(".nl-foot")).toBeVisible();
  await expect(page.locator("main.shell")).toHaveClass(/is-new-look/);
  await expect(word(page, "settings")).toHaveAttribute("aria-current", "page");
  expect(await page.evaluate((key) => window.localStorage.getItem(key), NEW_LOOK_KEY)).toBe("on");
  await page.locator("[data-new-look-choice='off']").click();
  await expect(page.locator(".nl-foot")).toHaveCount(0);
  await expect(page.locator(".control-bar")).toBeVisible();
  expect(await page.evaluate((key) => window.localStorage.getItem(key), NEW_LOOK_KEY)).toBe(null);
});

test("the word bar moves between pages by tap and by sideways swipe, not from the edge", async ({ page }) => {
  await start(page);
  await openHome(page);
  const ORDER = ["home", "entries", "splits", "month", "imports", "trips", "settings"];
  await expect(page.locator(".nl-words .nl-word")).toHaveText(ORDER);
  await expect(word(page, "home")).toHaveAttribute("aria-current", "page");
  await word(page, "entries").click();
  await expect.poll(() => path(page)).toBe("/entries");
  // The bar never rearranges: the same order, only the current word changes.
  await expect(page.locator(".nl-words .nl-word")).toHaveText(ORDER);
  await expect(word(page, "entries")).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".nl-words [aria-current='page']")).toHaveCount(1);
  const looks = await page.locator(".nl-words .nl-word").evaluateAll((nodes) => nodes.map((node) => {
    const style = getComputedStyle(node);
    return { size: style.fontSize, weight: style.fontWeight, height: node.getBoundingClientRect().height, current: node.getAttribute("aria-current") === "page" };
  }));
  expect(new Set(looks.map((look) => look.size)), "every word the same size").toEqual(new Set(["20px"]));
  expect(looks.filter((look) => look.current).map((look) => look.weight)).toEqual(["800"]);
  expect(looks.filter((look) => !look.current).every((look) => look.weight === "300")).toBe(true);
  expect(looks.every((look) => look.height >= 44), "tap targets at least 44px tall").toBe(true);
  // Entries is already in view at the start, so the bar did not move.
  expect(await page.locator(".nl-words").evaluate((bar) => bar.scrollLeft)).toBe(0);
  await expect(page.locator(".control-bar")).toBeHidden();
  // Moved right: the previous page, Home.
  await swipe(page, { x: 100, y: 420, dx: 180, dy: 6 });
  await expect.poll(() => path(page)).toBe("/summary");
  // Home is the first page: moving right again goes nowhere (no wrap to settings).
  await expect(page.locator(".nl-fillnum")).toBeVisible();
  await swipe(page, { x: 100, y: 420, dx: 180, dy: 6 });
  await page.waitForTimeout(400);
  expect(path(page), "no wrap from home").toBe("/summary");
  // Moved left on Home's month: the next page again.
  await expect(page.locator(".nl-fillnum")).toBeVisible();
  const month = await page.locator(".nl-fillnum").boundingBox();
  await swipe(page, { x: 300, y: month.y + month.height / 2, dx: -180, dy: 8 });
  await expect.poll(() => path(page)).toBe("/entries");
  // On the Entries lead (the strip under it takes its own slides).
  const lead = await page.locator(".entries-totals-lead").boundingBox();
  await swipe(page, { x: 300, y: lead.y + lead.height / 2, dx: -180, dy: 8 });
  await expect.poll(() => path(page)).toBe("/splits");
  await word(page, "entries").click();
  await expect.poll(() => path(page)).toBe("/entries");
  await page.waitForTimeout(400);
  const leadAgain = await page.locator(".entries-totals-lead").boundingBox();
  const leadY = leadAgain.y + leadAgain.height / 2;
  await swipe(page, { x: 12, y: leadY, dx: 200 });
  await page.waitForTimeout(400);
  expect(path(page), "a swipe from the left edge").toBe("/entries");
  await swipe(page, { x: 300, y: leadY, dx: -80, dy: 260 });
  await page.waitForTimeout(400);
  expect(path(page), "a steep scroll").toBe("/entries");
});

test("settings is the last page: the bar scrolls just enough to show it and a swipe on stops there", async ({ page }) => {
  await start(page);
  await open(page, "/settings");
  await expect(word(page, "settings")).toHaveAttribute("aria-current", "page");
  const fits = await page.locator(".nl-words").evaluate((bar) => {
    const current = bar.querySelector(".nl-word.is-current").getBoundingClientRect();
    const view = bar.getBoundingClientRect();
    return { inView: current.left >= view.left - 1 && current.right <= view.right + 1, first: bar.querySelector(".nl-word").textContent };
  });
  expect(fits).toEqual({ inView: true, first: "home" });
  await swipe(page, { x: 300, y: 300, dx: -180, dy: 6 });
  await page.waitForTimeout(400);
  expect(path(page), "no wrap from settings to home").toBe("/settings");
  await swipe(page, { x: 100, y: 300, dx: 180, dy: 6 });
  await expect.poll(() => path(page)).toMatch(/^\/trips\/|^\/entries$/);
});

test("the people row switches the view; holding the bold name picks what to count", async ({ page }) => {
  await start(page);
  await open(page, `/entries?month=${MONTH}`);
  const names = page.locator(".nl-people .nl-person");
  await expect(names.first()).toHaveText("household");
  await page.locator(".nl-person[data-person='person-tim']").click();
  await expect.poll(() => param(page, "view")).toBe("person-tim");
  await expect(names.first()).toHaveAttribute("data-person", "person-tim");
  // The default counts everything and says nothing after the name.
  await expect(names.first()).toHaveText("Tim");
  const held = await hold(page, names.first());
  await held.release();
  const scopes = page.locator(".nl-scopes .nl-scope");
  await expect(scopes).toHaveText(["everything", "own only", "shared only"]);
  await page.locator(".nl-scope[data-scope='direct']").click();
  await expect.poll(() => param(page, "entries_scope")).toBe("direct");
  await expect(names.first()).toHaveText("Tim own only");
  await expect(page.locator(".nl-scopes")).toHaveCount(0);
  // A plain tap on the bold name opens the same choice.
  await names.first().click();
  await page.locator(".nl-scope[data-scope='direct_plus_shared']").click();
  await expect(names.first()).toHaveText("Tim");
  // Household has no scope choice.
  await page.locator(".nl-person[data-person='household']").click();
  await expect.poll(() => param(page, "view")).toBe("household");
  await names.first().click();
  await expect(page.locator(".nl-scopes")).toHaveCount(0);
});

test("the month title opens Pick a month on Home", async ({ page }) => {
  await start(page);
  await openHome(page);
  const title = page.locator(".nl-title-button");
  await expect(title).toHaveText("May");
  await title.click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("the calm home with nothing waiting: the month and the strip, no card and no orb", async ({ page }) => {
  await start(page);
  await openHome(page);
  const home = page.locator(".nl-home");
  await expect(home).toHaveAttribute("data-home-state", "idle");
  await expect(page.locator(".nl-fill-top")).toHaveText("left to spend");
  // May has gone by: no amount a day and no days left to show.
  await expect(page.locator(".nl-fill-sub")).toHaveCount(0);
  await expect(page.locator(".nl-rail")).toHaveCount(2);
  await expect(page.locator(".nl-rails-sentence")).toBeVisible();
  await expect(page.locator(".nl-month-block .nl-strip")).toBeVisible();
  await expect(page.locator(".nl-card, .nl-thumb, .nl-orb, .nl-verb")).toHaveCount(0);
  // One line of words on Home: as many whole words as fit, at most six
  // (owner decision, 2026-12-19), then "+N more".
  const words = page.locator(".nl-month-block .nl-strip-word");
  expect(await words.count()).toBeLessThanOrEqual(7);
  // Nothing on the calm home uses the accent with nothing waiting.
  const accentUsers = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--accent-strong)";
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.style.color = "var(--accent)";
    const accentText = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll(".nl-home *")].filter((node) => {
      const style = getComputedStyle(node);
      return [style.color, style.backgroundColor].some((value) => value === accent || value === accentText);
    }).map((node) => node.className);
  });
  expect(accentUsers).toEqual([]);
});

test("like decisions are one card: yes files them all through the category command, one Undo puts them back", async ({ page }) => {
  await start(page);
  await addLeftInOther(page, 3);
  await openHome(page);
  const card = page.locator(".nl-card");
  await expect(card).toHaveAttribute("data-card-group", "3");
  await expect(card.locator(".nl-card-title")).toHaveText("3 left in Other");
  await expect(card.locator(".nl-card-tag")).toHaveText("1 of 3 · the household's · either of you");
  await expect(card.locator(".nl-card-line")).toHaveText("file all 3 by best guess");
  const yes = card.locator(".nl-card-yes-button");
  await expect(yes).toHaveText("yes, file all 3");
  await expect(card.locator("[data-card-action]")).toHaveText(["other", "later"]);
  // The strip stays in the month block above the card.
  await expect(page.locator(".nl-month-block .nl-strip")).toBeVisible();
  await yes.click();
  await expect(page.locator(".nl-done")).toContainText("filed 3 by their best guess");
  await expect.poll(async () => (await otherEntries(page)).map((entry) => entry.categoryName)).toEqual(["Groceries", "Groceries", "Groceries"]);
  await expect(page.locator(".nl-clear-big")).toHaveText("all clear.");
  await page.locator(".nl-done").getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".nl-done")).toContainText("put back as it was");
  await expect.poll(async () => (await otherEntries(page)).map((entry) => entry.categoryName)).toEqual(["Other", "Other", "Other"]);
  await expect(card).toBeVisible();
});

test("other opens a group one at a time; a single card files one entry", async ({ page }) => {
  await start(page);
  await addLeftInOther(page, 2);
  await openHome(page);
  await page.locator("[data-card-action='other']").click();
  const card = page.locator(".nl-card");
  await expect(card).not.toHaveAttribute("data-card-group", /.+/);
  await expect(card.locator(".nl-card-title")).toHaveText("October groceries");
  await expect(card.locator(".nl-card-tag")).toHaveText("1 of 2 · Joyce's UOB One · either of you");
  await expect(card.locator(".nl-card-line")).toHaveText("$12.01 · file under Groceries");
  await expect(card.locator(".nl-card-yes-button")).toHaveText("yes, file it");
  await card.locator(".nl-card-yes-button").click();
  await expect(page.locator(".nl-done")).toContainText("filed under Groceries");
  await expect(card.locator(".nl-card-tag")).toContainText("2 of 2");
  await expect.poll(async () => (await otherEntries(page)).map((entry) => entry.categoryName).sort()).toEqual(["Groceries", "Other"]);
});

test("a card decided elsewhere leaves after its refused yes, and Home reads the cards again when shown again", async ({ page }) => {
  await start(page);
  await addLeftInOther(page, 1);
  await openHome(page);
  const card = page.locator(".nl-card");
  await expect(card).toBeVisible();
  // The other person files it while the card is on screen.
  const [entry] = await otherEntries(page);
  await postJson(page, "/api/entries/update-category", { entryId: entry.id, categoryName: "Food & Drinks" });
  await card.locator(".nl-card-yes-button").click();
  await expect(page.locator(".nl-done[data-done-error]")).toHaveText("That could not be saved. Nothing changed.");
  await expect(card).toHaveCount(0);
  expect((await otherEntries(page))[0].categoryName, "never overwritten").toBe("Food & Drinks");
  // A new decision arrives while away; back on Home it shows.
  await word(page, "entries").click();
  await expect.poll(() => path(page)).toBe("/entries");
  await addLeftInOther(page, 1, { description: "October groceries" });
  await word(page, "home").click();
  await expect(card).toBeVisible({ timeout: 30_000 });
});

test("later folds the deck to one line until a new decision arrives; a swipe down folds it too", async ({ page }) => {
  await start(page);
  await addLeftInOther(page, 2);
  await openHome(page);
  await page.locator("[data-card-action='later']").click();
  const folded = page.locator(".nl-folded");
  await expect(folded).toHaveText("2 for you · open");
  await expect(page.locator(".nl-home")).toHaveAttribute("data-home-state", "folded");
  await expect(page.locator(".nl-card")).toHaveCount(0);
  // Remembered on this device.
  await page.reload();
  await expect(folded).toBeVisible({ timeout: 30_000 });
  await folded.click();
  await expect(page.locator(".nl-card")).toBeVisible();
  // A pull down on the card's words is a scroll, not a fold.
  const title = await page.locator(".nl-card-title").boundingBox();
  await swipe(page, { x: title.x + 20, y: title.y + title.height / 2, dy: 120 });
  await page.waitForTimeout(300);
  await expect(page.locator(".nl-card")).toBeVisible();
  // The handle pulled down folds the deck.
  const handle = await page.locator(".nl-card-handle").boundingBox();
  await swipe(page, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2, dy: 120 });
  await expect(folded).toBeVisible();
  // A new decision opens it again.
  await addLeftInOther(page, 1, { description: "October food spend" });
  await page.reload();
  await expect(page.locator(".nl-card")).toBeVisible({ timeout: 30_000 });
  await expect(folded).toHaveCount(0);
});

test("the strip: a word filters Entries, +N more opens Entries on those, a hold magnifies and picks", async ({ page }) => {
  await start(page);
  await openHome(page);
  const strip = page.locator(".nl-month-block .nl-strip");
  const words = strip.locator(".nl-strip-word");
  const first = await words.first().getAttribute("data-strip-word");
  // The biggest word is the largest.
  const sizes = await words.evaluateAll((nodes) => nodes.filter((node) => !node.classList.contains("is-rest")).map((node) => parseFloat(getComputedStyle(node).fontSize)));
  expect(sizes[0]).toBe(Math.max(...sizes));
  // "+N more" opens Entries filtered to the N smaller categories, zoomed
  // there (owner decision, 2026-12-19), as a word opens it on that one.
  const more = strip.locator("[data-strip-word='more']");
  await expect(more).toBeVisible();
  const count = Number((await more.getAttribute("aria-label")).match(/\d+/)[0]);
  await more.click();
  await expect.poll(() => path(page)).toBe("/entries");
  expect(new URL(page.url()).searchParams.getAll("entry_category")).toHaveLength(count);
  const zoomedStrip = page.locator(".entries-panel-new-look-strip .nl-strip");
  await expect(zoomedStrip.locator(".nl-strip-trail")).toBeVisible();
  await expect(zoomedStrip.locator(".nl-strip-word")).toHaveCount(count);
  await expect(page.locator(".entries-totals-rows .lsd-row[data-row='filters']")).toContainText(`${count} smaller categories`);
  await expect(page.getByRole("button", { name: "Clear the category filter" })).toBeVisible();
  await openHome(page);
  const held = await hold(page, strip.locator(".nl-strip-bar"));
  await held.move(0.02);
  await expect(strip.locator(".nl-strip-readout strong")).toHaveText(first);
  await held.release();
  await expect.poll(() => path(page)).toBe("/entries");
  expect(new URL(page.url()).searchParams.getAll("entry_category")).toEqual([first]);
  // Entries opens already filtered, named in the filters row with its ×.
  await expect(page.locator(".entries-totals-rows .lsd-row[data-row='filters']")).toContainText(first);
  await expect(page.getByRole("button", { name: "Clear the category filter" })).toBeVisible();
  // On Entries the strip stands for Spending by category: a tap filters,
  // the rest fade, a second tap clears.
  await open(page, `/entries?month=${MONTH}`);
  const entriesStrip = page.locator(".entries-panel-new-look-strip .nl-strip");
  await expect(entriesStrip).toBeVisible();
  await expect(page.locator("[data-row='breakdown']")).toHaveCount(0);
  const target = entriesStrip.locator(".nl-strip-word").nth(1);
  const name = await target.getAttribute("data-strip-word");
  await target.click();
  await expect(target).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => new URL(page.url()).searchParams.getAll("entry_category")).toEqual([name]);
  await expect(entriesStrip.locator(".nl-strip-word.is-faded").first()).toBeVisible();
  await target.click();
  await expect(target).toHaveAttribute("aria-pressed", "false");
  await expect(entriesStrip.locator(".nl-strip-word.is-faded")).toHaveCount(0);
});

async function askInLayer(page, text) {
  const box = page.locator(".nl-ask-layer .ask-input");
  await box.fill(text);
  await box.press("Enter");
  await expect(page.locator(".nl-ask-layer .ask-thread")).toContainText(text, { timeout: 30_000 });
}

const storedThreads = (page) => page.evaluate(() => JSON.parse(window.localStorage.getItem("monies.askThreads.v1") ?? "null")?.threads ?? []);

test("Ask rises over the page as a dialog and goes back; a sideways swipe puts the thread away as a chip on its page", async ({ page }) => {
  await start(page);
  await open(page, `/entries?month=${MONTH}`);
  await page.locator(".nl-ask-open").click();
  const layer = page.getByRole("dialog", { name: "Ask" });
  await expect(layer).toBeVisible();
  await expect(layer).toHaveAttribute("aria-modal", "true");
  await expect(layer.getByRole("button", { name: "Back to entries" })).toContainText("back to entries");
  await expect(page.locator(".nl-ask-field")).toHaveCount(0);
  // Focus is in the layer and the page behind is inert.
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".nl-ask-layer")))).toBe(true);
  expect(await page.evaluate(() => document.querySelector("main.shell")?.hasAttribute("inert"))).toBe(true);
  await layer.locator(".nl-flip").click();
  await expect(layer).toHaveCount(0);
  await expect(page.locator(".nl-ask-open")).toBeFocused();
  expect(await page.evaluate(() => document.querySelector("main.shell")?.hasAttribute("inert"))).toBe(false);

  await page.locator(".nl-ask-open").click();
  await askInLayer(page, "how much on groceries in May");
  // The thread belongs to the page underneath, not to Ask.
  await expect.poll(async () => (await storedThreads(page)).length).toBe(1);
  expect((await storedThreads(page))[0].page).toMatchObject({ route: "entries", month: MONTH });

  // Moved right: the previous page, Home (the same household view as Entries).
  await swipe(page, { x: 60, y: 300, dx: 200, dy: 4 });
  await expect(layer).toHaveCount(0);
  await expect.poll(() => path(page)).toBe("/summary");
  // Home has no thread of its own: no chip here, and the count is the one active thread.
  await expect(page.locator(".nl-ask-chip")).toHaveCount(0);
  await expect(page.locator(".nl-ask-threads")).toHaveAttribute("aria-label", "1 thread");
  // Back on Entries the put-away thread waits as a chip.
  await word(page, "entries").click();
  await expect.poll(() => path(page)).toBe("/entries");
  const chip = page.locator(".nl-ask-chip");
  await expect(chip).toHaveText("↩ how much on groceries…");
  await chip.click();
  await expect(layer).toBeVisible();
  await expect(layer.locator(".ask-thread")).toContainText("how much on groceries in May");
  await expect.poll(async () => (await storedThreads(page))[0].parked).toBe(false);
});

test("the layer's top is a way back: the back row and a pull down close it, and focus returns to the ask field", async ({ page }) => {
  await start(page);
  await open(page, `/entries?month=${MONTH}`);
  const layer = page.getByRole("dialog", { name: "Ask" });
  const field = page.locator(".nl-ask-open");
  await field.click();
  // One row names the page underneath; the whole row is the target.
  const back = layer.getByRole("button", { name: "Back to entries" });
  await expect(back).toBeVisible();
  await expect(back).toContainText("‹back to entries");
  const box = await back.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThan(200);
  // The round button stays, named for what it does.
  await expect(layer.getByRole("button", { name: "Close Ask" })).toBeVisible();
  await expect(layer.locator(".nl-ask-grab")).toBeVisible();
  await back.click();
  await expect(layer).toHaveCount(0);
  await expect(field).toBeFocused();

  // A pull down on the grabber closes it; a short one or one sideways does not.
  const pull = async (dx, dy) => {
    const grab = await layer.locator(".nl-ask-grab").boundingBox();
    await swipe(page, { x: grab.x + grab.width / 2, y: grab.y + grab.height / 2, dx, dy });
  };
  await field.click();
  await expect(layer).toBeVisible();
  await pull(0, 40);
  await expect(layer).toBeVisible();
  await pull(4, 120);
  await expect(layer).toHaveCount(0);
  await expect(field).toBeFocused();

  // On Home the row names home.
  await word(page, "home").click();
  await expect.poll(() => path(page)).toBe("/summary");
  await page.locator(".nl-ask-open").click();
  await expect(layer.getByRole("button", { name: "Back to home" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(layer).toHaveCount(0);
});

test("the clock opens the thread lists in the layer; a thread opened goes back to its page with the layer open", async ({ page }) => {
  await start(page);
  await open(page, `/entries?month=${MONTH}`);
  await page.locator(".nl-ask-open").click();
  await askInLayer(page, "how much on groceries in May");
  await page.locator(".nl-ask-layer .nl-flip").click();
  await word(page, "splits").click();
  await expect.poll(() => path(page)).toBe("/splits");
  await expect(page.locator(".nl-ask-threads")).toHaveAttribute("aria-label", "1 thread");

  await page.locator(".nl-ask-threads").click();
  const layer = page.getByRole("dialog", { name: "Ask" });
  const list = layer.getByRole("navigation", { name: "Your conversations" });
  await expect(list).toBeVisible({ timeout: 30_000 });
  const row = list.locator("[data-ask-thread]");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("how much on groceries in May");
  await expect(row).toContainText("On Entries");

  // Archived, and back.
  await layer.getByRole("button", { name: "Archived" }).click();
  await expect(layer.locator(".ask-threads-empty")).toBeVisible();
  await layer.getByRole("button", { name: /Your conversations/ }).click();
  await expect(row).toHaveCount(1);

  // Opening it goes to Entries, the page it started on, with the thread in the layer.
  await row.locator(".ask-thread-open").click();
  await expect.poll(() => path(page)).toBe("/entries");
  await expect(layer).toBeVisible();
  await expect(layer.locator(".nl-where")).toContainText("entries");
  await expect(layer.locator(".ask-thread")).toContainText("how much on groceries in May");

  // Archived by hand, it leaves the count and waits under Archived.
  await layer.locator(".nl-flip").click();
  await page.locator(".nl-ask-threads").click();
  await list.locator(".ask-thread-action").click();
  await expect(layer.locator(".ask-threads-empty")).toBeVisible();
  await layer.getByRole("button", { name: "Archived" }).click();
  await expect(layer.locator("[data-ask-thread]")).toHaveCount(1);
  await layer.locator(".nl-flip").click();
  await expect(page.locator(".nl-ask-threads")).toHaveAttribute("aria-label", "0 threads");
});

test("Escape closes what is open over Ask first, then the layer", async ({ page }) => {
  await start(page);
  await open(page, `/entries?month=${MONTH}`);
  await page.locator(".nl-ask-open").click();
  const layer = page.getByRole("dialog", { name: "Ask" });
  await expect(layer).toBeVisible();
  // A sheet opened from Ask (stood in for here by a plain dialog that closes on Escape).
  await page.evaluate(() => {
    const sheet = document.createElement("div");
    sheet.setAttribute("role", "dialog");
    sheet.id = "stand-in-sheet";
    document.body.appendChild(sheet);
    document.addEventListener("keydown", (event) => { if (event.key === "Escape") sheet.remove(); }, { once: true });
  });
  await page.keyboard.press("Escape");
  await expect(page.locator("#stand-in-sheet")).toHaveCount(0);
  await expect(layer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(layer).toHaveCount(0);
  await expect(page.locator(".nl-ask-open")).toBeFocused();
});

test("the trips word asks for the trips list once, however often it is tapped while it loads", async ({ page }) => {
  await start(page);
  await open(page, `/entries?month=${MONTH}`);
  let requests = 0;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(/\/api\/trip-events(\?|$)/, async (route) => {
    requests += 1;
    await held;
    await route.continue();
  });
  const trips = word(page, "trips");
  await trips.click();
  await expect(trips).toHaveAttribute("aria-busy", "true");
  await trips.click();
  await trips.click();
  release();
  await expect(trips).not.toHaveAttribute("aria-busy", "true");
  await expect.poll(() => path(page)).toMatch(/^\/(trips\/|entries)/);
  expect(requests).toBe(1);
});

for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`the new look fits a ${size.width}x${size.height} phone with the heavy household`, async ({ page }) => {
    await start(page, { size, seed: seedStressHousehold });
    // The heavy household's latest month is this one.
    await addLeftInOther(page, 2, { month: STRESS.month, ownerName: STRESS.joyce });
    await openHome(page);
    const card = page.locator(".nl-card");
    for (const state of ["group", "single"]) {
      if (state === "single") await page.locator("[data-card-action='other']").click();
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expectFits(page, { root: ".nl-thumb" });
      await expectFits(page);
      // The card and its button are wholly in sight above the ask field.
      const cardBox = await card.boundingBox();
      const buttonBox = await card.locator(".nl-card-yes-button").boundingBox();
      const footBox = await page.locator(".nl-foot").boundingBox();
      expect(cardBox.y, `${state}: the card's top is in sight`).toBeGreaterThanOrEqual(0);
      expect(buttonBox.y + buttonBox.height, `${state}: the button sits above the ask field`).toBeLessThanOrEqual(footBox.y);
    }
    await page.locator("[data-card-action='later']").click();
    await expect(page.locator(".nl-folded")).toBeVisible();
    await expectFits(page);
    await word(page, "entries").click();
    await expect(page.locator(".entries-panel-new-look-strip .nl-strip")).toBeVisible({ timeout: 30_000 });
    await expectFits(page);
  });
}

// Home's one line shows whole words only (owner decision, 2026-12-19): as
// many as fit, at least two, then "+N more"; none is cut short.
for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`Home's strip never cuts a word short, and its donut fits, at ${size.width}x${size.height}`, async ({ page }) => {
    await start(page, { size, seed: seedStressHousehold });
    await openHome(page);
    const words = page.locator(".nl-month-block .nl-strip-words").first();
    await expect(words.locator(".nl-strip-word").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const report = await words.evaluate((row) => {
      const box = row.getBoundingClientRect();
      return [...row.querySelectorAll(".nl-strip-word")].map((word) => {
        const name = word.querySelector(".nl-strip-name");
        const edge = word.getBoundingClientRect();
        return {
          label: name.textContent,
          rest: word.classList.contains("is-rest"),
          cut: name.scrollWidth > name.clientWidth + 1,
          outside: edge.right > box.right + 1 || edge.left < box.left - 1
        };
      });
    });
    // The heavy household's names run to 45 letters: one may stand alone.
    expect(report.filter((word) => !word.rest).length).toBeGreaterThanOrEqual(1);
    expect(report.filter((word) => word.cut || word.outside)).toEqual([]);
    // A tap on the bar opens the donut in place; it fits too.
    await page.locator(".nl-month-block .nl-strip-bar").click();
    await expect(page.locator(".nl-month-block .nl-donut [data-donut-row]").first()).toBeVisible();
    await expectFits(page, { root: ".nl-donut" });
    await expectFits(page);
  });
}
