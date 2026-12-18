import { expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { reseedDemo } from "./helpers";

// Page insights in the new look (owner decision, 2026-12-18; design.md "New
// look", "Page insights"; DOMAIN.md "Temporary Thread"): with the switch on,
// Money insights leave Entries and Splits; the ask field's left icon opens
// them as a temporary thread in the Ask layer, with a dot until this device
// has opened them. Closing it saves nothing; typing turns it into a normal
// Ask thread of that page. With the switch off the pages are as before.

const PHONE = { width: 390, height: 844 };
const MONTH = "2026-05";
const NEW_LOOK_KEY = "monies.newLook.v1";
const THREADS_KEY = "monies.askThreads.v1";
const OPENER = "From this page's insights";

test.use({ hasTouch: true });

async function start(page, { on = true, size = PHONE, seed = reseedDemo, moneyShown = true } = {}) {
  await page.addInitScript(({ key, on: isOn, shown }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    if (isOn) window.localStorage.setItem(key, "on");
  }, { key: NEW_LOOK_KEY, on, shown: moneyShown });
  await page.setViewportSize(size);
  await seed(page);
}

async function open(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 60_000 }).toBe(true);
}

const storedThreads = (page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "null")?.threads ?? [], THREADS_KEY);
const insightsButton = (page) => page.getByRole("button", { name: /^Money insights for this page/ });
const layer = (page) => page.getByRole("dialog", { name: "Ask" });

// Every request Ask could make for a turn or an AI answer.
function recordAskRequests(page) {
  const asked = [];
  page.on("request", (request) => {
    if (/\/api\/(ask|ai-assist)\//.test(new URL(request.url()).pathname)) asked.push(request.url());
  });
  return asked;
}

test("Entries: no insights block; the icon opens them as a temporary thread, and closing it saves nothing", async ({ page }) => {
  await start(page);
  await open(page, `/entries?view=household&month=${MONTH}&scope=direct_plus_shared`);
  await expect(page.locator(".entries-panel-new-look-strip .nl-strip")).toBeVisible({ timeout: 30_000 });
  const button = insightsButton(page);
  await expect(button).toBeVisible();
  await expect(page.locator(".financial-insight")).toHaveCount(0);
  // Never opened on this device: the dot shows, and the name says so.
  await expect(button).toHaveAttribute("data-new", "");
  await expect(button).toHaveAccessibleName("Money insights for this page. Changed since you last looked");
  // The rest of the field still opens Ask.
  await expect(page.locator(".nl-ask-open")).toHaveAccessibleName("Ask about this page");
  await expect(page.locator(".nl-ask-threads")).toHaveAttribute("aria-label", "0 threads");

  const asked = recordAskRequests(page);
  await button.click();
  await expect(layer(page)).toBeVisible();
  const messages = layer(page).locator(".nl-insights-messages");
  // The page's headline, as the page showed it: its chip, its fact, its action.
  await expect(messages.locator(".nl-insight-msg").first().locator(".checkin-chip")).toHaveText("Worth knowing");
  await expect(messages.locator(".checkin-fact")).toContainText(/five/i);
  await expect(messages.getByRole("button", { name: "Show those five" })).toBeVisible();
  // Each line is openable as on the page.
  expect(await messages.locator("[data-fig='insight']").count()).toBeGreaterThan(0);
  // See all insights adds the rest, in the page's words.
  await messages.getByRole("button", { name: "See all insights" }).click();
  await expect(messages.getByRole("button", { name: "Show less" })).toBeVisible();
  // The messages scroll; the message box stays.
  expect(await messages.evaluate((list) => getComputedStyle(list).overflowY)).toBe("auto");
  await expect(layer(page).locator(".nl-insights-input")).toBeVisible();

  // Closed without typing: no thread, no count change, no chip, no Ask request.
  await layer(page).locator(".nl-flip").click();
  await expect(layer(page)).toHaveCount(0);
  expect(await storedThreads(page)).toEqual([]);
  await expect(page.locator(".nl-ask-threads")).toHaveAttribute("aria-label", "0 threads");
  await expect(page.locator(".nl-ask-chip")).toHaveCount(0);
  expect(asked).toEqual([]);
  // Opened here now: the dot is gone, and stays gone after a reload.
  await expect(button).not.toHaveAttribute("data-new", "");
  await expect(button).toHaveAccessibleName("Money insights for this page");
  await page.reload();
  await expect(insightsButton(page)).toBeVisible({ timeout: 30_000 });
  await expect(insightsButton(page)).not.toHaveAttribute("data-new", "");
  // Escape closes it too, and still nothing is kept.
  await insightsButton(page).click();
  await expect(layer(page).locator(".nl-insights-messages")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(layer(page)).toHaveCount(0);
  expect(await storedThreads(page)).toEqual([]);
});

test("typing in the insights turns them into a saved Ask thread of that page", async ({ page }) => {
  await start(page);
  await open(page, `/entries?view=household&month=${MONTH}&scope=direct_plus_shared`);
  await insightsButton(page).click();
  const input = layer(page).locator(".nl-insights-input");
  await expect(input).toBeVisible();
  await expect(layer(page).getByRole("button", { name: "Send" })).toBeDisabled();
  await input.fill("how much on groceries in May");
  await input.press("Enter");
  // The normal Ask conversation takes over, opened by the one line.
  const thread = layer(page).locator(".ask-thread");
  await expect(thread).toContainText(OPENER, { timeout: 30_000 });
  await expect(thread).toContainText("how much on groceries in May");
  await expect(layer(page).locator(".nl-insights-messages")).toHaveCount(0);
  await expect.poll(async () => (await storedThreads(page)).length, { timeout: 30_000 }).toBe(1);
  const [saved] = await storedThreads(page);
  expect(saved.title).toBe("how much on groceries in May");
  expect(saved.page).toMatchObject({ route: "entries", month: MONTH, viewId: "household" });
  expect(saved.items[0]).toMatchObject({ kind: "note", text: OPENER });
  expect(saved.items[1]).toMatchObject({ kind: "me", text: "how much on groceries in May" });
  await layer(page).locator(".nl-flip").click();
  await expect(page.locator(".nl-ask-threads")).toHaveAttribute("aria-label", "1 thread");
});

test("Splits: no insights block; the icon opens the group's insights", async ({ page }) => {
  await start(page);
  await open(page, "/splits?view=person-tim&month=2026-06&split_group=split-group-none");
  await expect(insightsButton(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".financial-insight")).toHaveCount(0);
  await insightsButton(page).click();
  await expect(layer(page).locator(".checkin-fact")).toContainText(/you (still )?owe Joyce \$260\.25/i);
  await layer(page).locator(".nl-flip").click();
  expect(await storedThreads(page)).toEqual([]);
});

const seenPages = (page) => page.evaluate(() => Object.keys(JSON.parse(window.localStorage.getItem("monies.pageInsightsSeen.v1") ?? "null")?.seen ?? {}));

test("Home and Month: the new look's pages have Summary's and Month's insights behind the icon", async ({ page }) => {
  await start(page);
  await open(page, "/summary");
  await expect(page.locator(".nl-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".financial-insight")).toHaveCount(0);
  await expect(insightsButton(page)).toBeVisible({ timeout: 30_000 });
  await insightsButton(page).click();
  await expect(layer(page).locator(".nl-insights-messages .nl-insight-msg").first()).toBeVisible();
  await expect(layer(page).locator(".nl-insights-messages")).not.toContainText("Reveal money totals");
  await layer(page).locator(".nl-flip").click();
  // The insights opened were Summary's (its page key), and nothing was kept.
  await expect.poll(() => seenPages(page)).toEqual([expect.stringMatching(/^summary:household\|/)]);

  // The new look's Month reports no route work (it is not the Month panel),
  // so it is opened without waiting for "usable".
  await page.goto(`/month?view=household&month=${MONTH}&scope=direct_plus_shared`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".nlm-page[data-month-screen]")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".financial-insight")).toHaveCount(0);
  await expect(insightsButton(page)).toBeVisible({ timeout: 30_000 });
  await insightsButton(page).click();
  const messages = layer(page).locator(".nl-insights-messages");
  await expect(messages.locator(".checkin-fact, .financial-insight-narrative").first()).toBeVisible();
  await messages.getByRole("button", { name: "See all insights" }).click();
  await layer(page).locator(".nl-flip").click();
  await expect.poll(async () => (await seenPages(page)).some((key) => key === `month:household|${MONTH}|direct_plus_shared`)).toBe(true);
  expect(await storedThreads(page)).toEqual([]);
});

test("with money hidden the insights say only to reveal the totals, and show no dot", async ({ page }) => {
  await start(page, { moneyShown: false });
  await open(page, "/splits?view=person-tim&month=2026-06&split_group=split-group-none");
  const button = insightsButton(page);
  await expect(button).toBeVisible({ timeout: 30_000 });
  await expect(button).not.toHaveAttribute("data-new", "");
  await button.click();
  const messages = layer(page).locator(".nl-insights-messages");
  await expect(messages).toHaveText("Reveal money totals to read these insights.");
  await expect(messages.locator("[data-fig], .checkin-chip, .checkin-fact")).toHaveCount(0);
  await expect(messages).not.toContainText("$");
  await layer(page).locator(".nl-flip").click();
  // Opened while hidden is not seen: nothing was read.
  expect(await page.evaluate(() => window.localStorage.getItem("monies.pageInsightsSeen.v1"))).toBeNull();
});

test("with the switch off the insights stay in the pages and the ask field is not there", async ({ page }) => {
  await start(page, { on: false });
  await open(page, `/entries?view=household&month=${MONTH}&scope=direct_plus_shared`);
  const insight = page.locator(".financial-insight-entries");
  await expect(insight.locator(".checkin-fact")).toContainText(/five/i);
  await expect(page.locator(".nl-foot")).toHaveCount(0);
  await open(page, "/splits?view=person-tim&month=2026-06&split_group=split-group-none");
  await expect(page.locator(".financial-insight-splits .checkin-fact")).toContainText(/owe Joyce/i);
  await expect(page.locator(".nl-ask-insights")).toHaveCount(0);
});

// The think line runs on inline after the bold fact, as on the page: when it
// wraps, its box spans the fact's line, so its middle point reads as
// "covered" by the fact. Nothing sits over it.
const FIT = { ignore: [".nl-insight-msg .checkin-think"] };

for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`the insights thread fits a ${size.width}x${size.height} phone with the heavy household`, async ({ page }) => {
    await fakeKeyboard(page);
    await start(page, { size, seed: seedStressHousehold });
    await open(page, `/entries?view=household&month=${STRESS.month}&scope=direct_plus_shared`);
    await expect(insightsButton(page)).toBeVisible({ timeout: 30_000 });
    await expectFits(page);
    await insightsButton(page).click();
    const messages = layer(page).locator(".nl-insights-messages");
    await expect(messages.locator(".nl-insight-msg").first()).toBeVisible();
    await expectFits(page, FIT);
    await messages.getByRole("button", { name: "See all insights" }).click();
    await expect(messages.getByRole("button", { name: "Show less" })).toBeVisible();
    await expectFits(page, FIT);
    await page.screenshot({ path: `test-results/new-look-insights-${size.width}x${size.height}.png` });
    const input = layer(page).locator(".nl-insights-input");
    await input.focus();
    await setKeyboard(page, Math.round(size.height * 0.42));
    await expectFits(page, { ...FIT, mustSee: [":focus"] });
    await setKeyboard(page, 0);
  });
}
