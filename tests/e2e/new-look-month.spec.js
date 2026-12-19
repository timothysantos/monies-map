import { expect, test } from "@playwright/test";

import { expectFits, fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { pickCategory, postJson, reseedDemo } from "./helpers";

// The new look's Month page and plan setup (design.md "New look", "Month";
// DOMAIN.md "Month Spend Plan"), with Settings' "Try the new look" on: the
// month in progress (left to spend, about a day, the rails, the name bars,
// the cash line slot, the pace), the three setup steps with Back, saving
// what the month can spend from the salaries or a typed amount, and the
// month end. The month in progress is this calendar month, so the seed
// writes salaries into the months before it and a plan into it.

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1100, height: 900 };
const NEW_LOOK_KEY = "monies.newLook.v1";
const addMonths = (month, count) => {
  const [year, number] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, number - 1 + count, 1));
  return date.toISOString().slice(0, 7);
};
const THIS_MONTH = STRESS.month;
const LAST_MONTH = addMonths(THIS_MONTH, -1);
const TODAY = STRESS.today;
// A day already gone this month (the 1st when today is the 1st).
const EARLY_DAY = `${THIS_MONTH}-01`;

test.use({ hasTouch: true });

async function start(page, { size = PHONE, seed = reseedDemo, moneyShown = true } = {}) {
  await page.addInitScript(({ key, shown }) => {
    window.localStorage.setItem("monies-map:money-totals-visible", shown ? "true" : "false");
    window.localStorage.setItem(key, "on");
  }, { key: NEW_LOOK_KEY, shown: moneyShown });
  await page.setViewportSize(size);
  await seed(page);
}

// Tim is paid $6,000 on the 25th and Joyce $4,000 on the 3rd, each of the 4
// months before this one: the salaries that fund this month add up to $10,000.
async function seedSalaries(page, { tim = "Tim", joyce = "Joyce" } = {}) {
  for (const offset of [-4, -3, -2, -1]) {
    const month = addMonths(THIS_MONTH, offset);
    await postJson(page, "/api/entries/create", { date: `${month}-25`, description: "SALARY HARBOURLINE LOGISTICS PTE LTD", accountName: "UOB One", categoryName: "Salary", amountMinor: 600_000, entryType: "income", ownershipType: "direct", ownerName: tim });
    await postJson(page, "/api/entries/create", { date: `${month}-03`, description: "GIRO SALA LUMEN STUDIO", accountName: "UOB Lady's", categoryName: "Salary", amountMinor: 400_000, entryType: "income", ownershipType: "direct", ownerName: joyce });
  }
}

const planRow = (page, fields) => postJson(page, "/api/month-plan/save", {
  month: THIS_MONTH, note: "", ownershipType: "direct", ownerName: "Tim", planDate: null, accountName: null, ...fields
});

// This month's plan: rent set aside, saving, and two everyday categories,
// with groceries already over its line.
async function seedPlan(page, { owner = "Tim" } = {}) {
  await planRow(page, { rowId: "nl-rent", sectionKey: "planned_items", categoryName: "Home", label: "Rent", planDate: `${THIS_MONTH}-01`, accountName: "UOB One", plannedMinor: 200_000, ownerName: owner });
  await planRow(page, { rowId: "nl-save", sectionKey: "budget_buckets", categoryName: "Savings", label: "Savings", plannedMinor: 100_000, ownerName: owner });
  await planRow(page, { rowId: "nl-groceries", sectionKey: "budget_buckets", categoryName: "Groceries", label: "Groceries", plannedMinor: 60_000, ownerName: owner });
  await planRow(page, { rowId: "nl-food", sectionKey: "budget_buckets", categoryName: "Food & Drinks", label: "Food & Drinks", plannedMinor: 40_000, ownerName: owner });
  const spend = (fields) => postJson(page, "/api/entries/create", { date: EARLY_DAY, accountName: "UOB One", entryType: "expense", ownershipType: "direct", ownerName: owner, ...fields });
  await spend({ description: "RENT DECEMBER", categoryName: "Home", amountMinor: 200_000 });
  await spend({ description: "FAIRPRICE XTRA", categoryName: "Groceries", amountMinor: 70_200 });
  await spend({ description: "KOPITIAM", categoryName: "Food & Drinks", amountMinor: 20_000 });
}

async function seedFunding(page, amountMinor = 1_000_000) {
  await postJson(page, "/api/month-plan/funding", { month: THIS_MONTH, viewId: "household", basis: "typed", amountMinor, scope: "direct_plus_shared" });
}

async function openMonth(page, { month = THIS_MONTH, view = "household" } = {}) {
  await page.goto(`/month?view=${view}&month=${month}&scope=direct_plus_shared`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".nlm-page[data-month-screen]")).toBeVisible({ timeout: 60_000 });
}

const screen = (page) => page.locator(".nlm-page").getAttribute("data-month-screen");
const step = (page) => page.locator("[data-setup-step]").getAttribute("data-setup-step");
const action = (page, name) => page.locator(`[data-setup-action='${name}']`);

async function spendPlan(page) {
  return (await page.request.get(`/api/month-plan/spend?view=household&month=${THIS_MONTH}&scope=direct_plus_shared`)).json();
}

test("with the switch off the Month page is as it was and no new-look Month code loads", async ({ page }) => {
  const requested = [];
  page.on("request", (request) => { if (/new-look-month|new-look-plan/.test(request.url())) requested.push(request.url()); });
  await page.setViewportSize(PHONE);
  await reseedDemo(page);
  await page.goto(`/month?view=household&month=${THIS_MONTH}&scope=direct_plus_shared`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".month-panel-header, .panel").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".nlm-page")).toHaveCount(0);
  expect(requested).toEqual([]);
});

test("the month in progress: left to spend, about a day for the days left, the rails' sentence, name bars and no cash line", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedPlan(current); await seedFunding(current); } });
  const plan = await spendPlan(page);
  await openMonth(page);
  expect(await screen(page)).toBe("month");
  // $10,000 less rent $2,000 and saving $1,000: $7,000 to spend; groceries
  // $702 and food $200 spent (rent paid its bill, so it is not everyday).
  expect(plan.rails.planMinor).toBe(700_000);
  expect(plan.rails.spentMinor).toBe(90_200);
  const left = Math.floor(plan.rails.leftMinor / 100);
  await expect(page.locator(".nlm-fillnum")).toHaveText(`$${left.toLocaleString("en-SG")}`);
  await expect(page.locator(".nlm-fillnum")).toHaveAttribute("data-tone", "left");
  await expect(page.locator(".nlm-fill .nl-fill-sub")).toContainText("of $7,000 · about $");
  await expect(page.locator(".nlm-fill .nl-fill-sub")).toContainText(`a day for ${plan.clock.daysLeft === 1 ? "1 day" : `${plan.clock.daysLeft} days`}`);
  await expect(page.locator(".nlm-rails .nl-rail.is-money .nl-rail-head")).toContainText("$902 spent");
  await expect(page.locator(".nlm-rails-sentence")).toHaveAttribute("data-rails-verdict", /ahead|behind|in_step/);
  // No shortfall this month: no cash line at all.
  await expect(page.locator(".nlm-cash")).toHaveCount(0);
  // Groceries is over its $600 line, rose; food has $200 left of $400.
  const groceries = page.locator(".nlm-typebar[data-category='Groceries']");
  await expect(groceries).toHaveAttribute("data-over", "true");
  await expect(groceries.locator(".nlm-typebar-figure")).toHaveText("+$102");
  await expect(groceries.locator(".nlm-typebar-figure")).toHaveClass(/money-short/);
  await expect(groceries.locator(".nlm-typebar-sub")).toHaveText("over $600");
  const food = page.locator(".nlm-typebar[data-category='Food & Drinks']");
  await expect(food).not.toHaveAttribute("data-over", "true");
  await expect(food.locator(".nlm-typebar-figure")).toHaveText("$200");
  await expect(food.locator(".nlm-typebar-sub")).toHaveText("left of $400");
  await expectFits(page);
  // The big number and the category figures open the plan figure menu.
  await page.locator(".nlm-fill").click();
  await expect(page.locator("[data-figure-menu='plan']")).toBeVisible();
  await page.keyboard.press("Escape");
  await groceries.locator(".nlm-typebar-figure").click();
  await expect(page.locator("[data-figure-menu='plan']")).toContainText("Groceries");
});

// Three complete months of everyday spending before this one, so the pace
// (DOMAIN.md "Pace") has its history.
async function seedEverydayHistory(page) {
  for (const offset of [-3, -2, -1]) {
    const month = addMonths(THIS_MONTH, offset);
    for (const day of ["04", "11", "18", "25"]) {
      await postJson(page, "/api/entries/create", { date: `${month}-${day}`, description: `KOPI CORNER ${month}-${day}`, accountName: "UOB One", categoryName: "Food & Drinks", amountMinor: 9_000, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
    }
  }
  // Recorded up to today, so the account is not behind its statements.
  await postJson(page, "/api/entries/create", { date: TODAY, description: "KOPI CORNER TODAY", accountName: "UOB One", categoryName: "Food & Drinks", amountMinor: 900, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
}

// The new look's Month reports itself ready the way the classic panel does,
// so the work that waits for a usable page runs: the pace read, and with it
// Month's "If this keeps up" lines in the insights behind the ask field.
test("the month reports itself ready, and its insights carry the pace when it is not quiet", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedEverydayHistory(current); await seedPlan(current); await seedFunding(current); } });
  await openMonth(page);
  await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 30_000 }).toBe(true);
  const answer = await (await page.request.get("/api/repeating-charges?view=household")).json();
  test.skip(!answer.pace?.range, `the pace is quiet today (${answer.pace?.quiet ?? "no range"})`);
  await page.getByRole("button", { name: /^Money insights for this page/ }).click();
  const messages = page.getByRole("dialog", { name: "Ask" }).locator(".nl-insights-messages");
  await expect(messages.locator(".nl-insight-msg").first()).toBeVisible();
  const more = messages.getByRole("button", { name: "See all insights" });
  if (await more.count()) await more.click();
  await expect(messages).toContainText("If this keeps up");
});

test("with money hidden the month shows the days, no amounts, no tone and no sentence", async ({ page }) => {
  await start(page, { moneyShown: false, seed: async (current) => { await reseedDemo(current); await seedPlan(current); await seedFunding(current); } });
  await openMonth(page);
  await expect(page.locator(".nlm-fillnum")).toHaveText("••••");
  await expect(page.locator(".nlm-fillnum")).toHaveAttribute("data-tone", "hidden");
  await expect(page.locator(".nlm-fill .nl-fill-sub")).toHaveText(/days? left$/);
  await expect(page.locator(".nlm-rails .nl-rail.is-money")).toHaveCount(0);
  await expect(page.locator(".nlm-rails-sentence")).toHaveCount(0);
  const groceries = page.locator(".nlm-typebar[data-category='Groceries']");
  await expect(groceries).not.toHaveAttribute("data-over", "true");
  await expect(groceries.locator(".nlm-typebar-figure")).toHaveText("••••");
});

test("a month with no funding opens on step 1; choosing the salaries saves them and moves on, Back goes back step by step", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedPlan(current); } });
  await openMonth(page);
  expect(await screen(page)).toBe("setup");
  expect(await step(page)).toBe("1");
  await expect(page.locator(".nlm-step-of")).toHaveText("set up your month · 1 of 3");
  // Salaries are chosen: each person's, the day it came and whether it matched.
  await expect(page.locator("[data-funding-basis='salaries']")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-funding-basis='salaries']")).toHaveText("your salaries · $10,000");
  await expect(page.locator("[data-funding-amount]")).toHaveText("$10,000");
  const tim = page.locator(".nlm-salary[data-salary-person='Tim']");
  await expect(tim).toContainText(`found on 25 `);
  await expect(tim).toContainText("same as last 3 months");
  await expect(tim.locator(".nlm-line-amount")).toHaveText("$6,000");
  await expect(page.locator(".nlm-salary[data-salary-person='Joyce'] .nlm-line-amount")).toHaveText("$4,000");
  await expectFits(page);

  const saves = [];
  page.on("request", (request) => { if (request.url().endsWith("/api/month-plan/funding")) saves.push(request.postDataJSON()); });
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  expect(saves).toEqual([{ month: THIS_MONTH, viewId: "household", basis: "salaries", amountMinor: 1_000_000, scope: "direct_plus_shared" }]);
  // Step 2: rent and saving set aside, $7,000 left to spend.
  await expect(page.locator(".nlm-step-of")).toHaveText("set up your month · 2 of 3");
  await expect(page.locator(".nlm-wordsplit-big").first()).toHaveText("$7,000");
  await expect(page.locator(".nlm-line[data-line='Rent'] .nlm-amount")).toHaveValue("2000");
  await expect.poll(async () => (await spendPlan(page)).funding).toEqual({ source: "salaries", amountMinor: 1_000_000 });

  // Back to step 1 keeps the saved choice; Next again saves nothing new.
  await action(page, "back").click();
  expect(await step(page)).toBe("1");
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  expect(saves).toHaveLength(1);

  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='3']")).toBeVisible();
  await expect(page.locator(".nlm-step-title")).toHaveText("split the $7,000");
  await action(page, "back").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='3']")).toBeVisible();
  // Step 3 in the household view: the category lines are read only (owner
  // call: each person sets their own), so Done saves nothing.
  await expect(page.locator(".nlm-wordsplit-big").first()).toHaveText("$6,000");
  const groceries = page.locator(".nlm-line[data-line='Groceries']");
  await expect(groceries.locator(".nlm-amount")).toHaveCount(0);
  await expect(groceries.locator("[data-line-reason='household']")).toHaveText("each of you sets this in your own view");
  await action(page, "next").click();
  await expect(page.locator(".nlm-page[data-month-screen='month']")).toBeVisible();
});

test("in a person's own view step 3 gives a category money, saved only on Done", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedPlan(current); } });
  const timsPlan = async () => (await page.request.get(`/api/month-plan/spend?view=person-tim&month=${THIS_MONTH}&scope=direct_plus_shared`)).json();
  await openMonth(page, { view: "person-tim" });
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='3']")).toBeVisible();
  const leftToSpend = (await timsPlan()).leftToSpendMinor;
  await page.locator(".nlm-line[data-line='Groceries'] .nlm-amount").fill("650");
  await expect(page.locator(".nlm-wordsplit-big").first()).toHaveText(`$${((leftToSpend - 65_000 - 40_000) / 100).toLocaleString("en-SG")}`);
  expect((await timsPlan()).categories.find((line) => line.name === "Groceries").plannedMinor).toBe(60_000);
  await action(page, "next").click();
  await expect(page.locator(".nlm-page[data-month-screen='month']")).toBeVisible();
  await expect.poll(async () => (await timsPlan()).categories.find((line) => line.name === "Groceries").plannedMinor).toBe(65_000);
});

test("typing an amount saves it as typed; a refused amount saves nothing", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedPlan(current); } });
  await openMonth(page);
  await page.locator("[data-funding-basis='typed']").click();
  const field = page.locator("[data-funding-typed]");
  await field.fill("abc");
  await expect(action(page, "next")).toBeDisabled();
  await field.fill("7,500");
  // Against the salaries: $2,500 less, and that difference stays out of the plan.
  await expect(page.locator(".nlm-note.is-plan")).toHaveText("$2,500 less than your salaries ($10,000). The difference stays out of the plan.");
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  await expect.poll(async () => (await spendPlan(page)).funding).toEqual({ source: "typed", amountMinor: 750_000 });
  await expect(page.locator(".nlm-wordsplit-big").first()).toHaveText("$4,500");
});

test("salaries that changed since the page read them: 409 reads again and shows the new amount, nothing saved", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedPlan(current); } });
  await openMonth(page);
  await expect(page.locator("[data-funding-basis='salaries']")).toHaveText("your salaries · $10,000");
  // Joyce's November salary is $500 more by the time the person taps Next.
  const november = (await (await page.request.get(`/api/entries-page?view=household&month=${LAST_MONTH}`)).json()).monthPage.entries
    .find((entry) => entry.description === "GIRO SALA LUMEN STUDIO");
  await postJson(page, "/api/entries/update", {
    entryId: november.id, date: november.date, description: november.description, accountName: november.accountName,
    categoryName: november.categoryName, entryType: november.entryType, ownershipType: november.ownershipType, ownerName: november.ownerName, amountMinor: 410_000
  });
  await action(page, "next").click();
  await expect(page.locator(".nlm-message")).toContainText("changed since you looked");
  expect(await step(page)).toBe("1");
  await expect(page.locator("[data-funding-basis='salaries']")).toHaveText("your salaries · $10,100");
  expect((await spendPlan(page)).funding).toBeNull();
});

test("step 1's Back returns to the month when there is one; change the plan opens the setup again", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedPlan(current); await seedFunding(current); } });
  await openMonth(page);
  await page.locator("[data-month-action='change-plan']").click();
  expect(await step(page)).toBe("1");
  // The typed amount saved before is chosen again.
  await expect(page.locator("[data-funding-basis='typed']")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-funding-typed]")).toHaveValue("10000");
  await action(page, "back").click();
  await expect(page.locator(".nlm-page[data-month-screen='month']")).toBeVisible();
});

test("a month that ended shows what was kept and each category under or over", async ({ page }) => {
  const ended = addMonths(THIS_MONTH, -1);
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      await postJson(current, "/api/month-plan/save", { rowId: "nl-end-groceries", month: ended, sectionKey: "budget_buckets", categoryName: "Groceries", label: "Groceries", plannedMinor: 60_000, note: "", ownershipType: "direct", ownerName: "Tim" });
      await postJson(current, "/api/month-plan/save", { rowId: "nl-end-food", month: ended, sectionKey: "budget_buckets", categoryName: "Food & Drinks", label: "Food & Drinks", plannedMinor: 40_000, note: "", ownershipType: "direct", ownerName: "Tim" });
      await postJson(current, "/api/entries/create", { date: `${ended}-10`, description: "FAIRPRICE", accountName: "UOB One", categoryName: "Groceries", amountMinor: 56_000, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
      await postJson(current, "/api/entries/create", { date: `${ended}-11`, description: "KOPITIAM", accountName: "UOB One", categoryName: "Food & Drinks", amountMinor: 43_000, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
      await postJson(current, "/api/month-plan/funding", { month: ended, viewId: "household", basis: "typed", amountMinor: 200_000, scope: "direct_plus_shared" });
    }
  });
  const plan = (await (await page.request.get(`/api/month-plan/spend?view=household&month=${ended}&scope=direct_plus_shared`)).json());
  await openMonth(page, { month: ended });
  expect(await screen(page)).toBe("end");
  const kept = plan.monthEnd.keptMinor;
  await expect(page.locator(".nl-fill-top")).toHaveText(kept > 0 ? "you kept" : "you went over");
  await expect(page.locator(".nlm-fillnum")).toHaveText(`$${Math.floor((kept || plan.monthEnd.overMinor) / 100).toLocaleString("en-SG")}`);
  await expect(page.locator(".nlm-typebar[data-category='Groceries'] .nlm-typebar-figure")).toHaveText("$40");
  await expect(page.locator(".nlm-typebar[data-category='Groceries'] .nlm-typebar-sub")).toHaveText("under $600");
  await expect(page.locator(".nlm-typebar[data-category='Food & Drinks'] .nlm-typebar-figure")).toHaveText("+$30");
  await expect(page.locator(".nlm-typebar[data-category='Food & Drinks']")).toHaveAttribute("data-over", "true");
  await expectFits(page);
});

test("on a desktop the month is two columns: how it's going on the right", async ({ page }) => {
  await start(page, { size: DESKTOP, seed: async (current) => { await reseedDemo(current); await seedPlan(current); await seedFunding(current); } });
  await openMonth(page);
  const big = await page.locator(".nlm-area-big").boundingBox();
  const rails = await page.locator(".nlm-area-rails").boundingBox();
  expect(rails.x).toBeGreaterThan(big.x + big.width - 1);
  await expect(page.locator(".nlm-area-rails .nlm-side-title")).toBeVisible();
  await page.locator("[data-month-action='change-plan']").click();
  await expect(page.locator(".nlm-area-side .nlm-side-title")).toBeVisible();
});

for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }]) {
  test(`the new look's Month and its setup fit a ${size.width}x${size.height} phone with the heavy household`, async ({ page }) => {
    await fakeKeyboard(page);
    await start(page, {
      size,
      seed: async (current) => {
        await seedStressHousehold(current);
        await seedSalaries(current, { tim: STRESS.tim, joyce: STRESS.joyce });
        await seedPlan(current, { owner: STRESS.tim });
        await planRow(current, { rowId: "nl-long", sectionKey: "budget_buckets", categoryName: "Kids' enrichment classes and weekend tuition", label: "Kids' enrichment classes and weekend tuition", plannedMinor: 12_345_600, ownerName: STRESS.tim });
      }
    });
    await openMonth(page);
    for (const current of ["1", "2", "3"]) {
      await expect(page.locator(`[data-setup-step='${current}']`)).toBeVisible();
      await expectFits(page);
      if (current !== "3") await action(page, "next").click();
    }
    // Typing the amount with the keyboard up.
    await action(page, "back").click();
    await action(page, "back").click();
    await page.locator("[data-funding-basis='typed']").click();
    const field = page.locator("[data-funding-typed]");
    await field.focus();
    await setKeyboard(page, 300);
    await expectFits(page, { mustSee: ["[data-funding-typed]"] });
    await setKeyboard(page, 0);
    await field.fill("123,456.78");
    await action(page, "next").click();
    await expect(page.locator("[data-setup-step='2']")).toBeVisible();
    // An amount in step 2 with the keyboard up (the household's category
    // lines in step 3 are read only).
    const amount = page.locator(".nlm-line .nlm-amount").first();
    await amount.focus();
    await setKeyboard(page, 300);
    await expectFits(page, { mustSee: [".nlm-line .nlm-amount:focus"] });
    await setKeyboard(page, 0);
    await action(page, "next").click();
    await expect(page.locator("[data-setup-step='3']")).toBeVisible();
    await action(page, "next").click();
    await expect(page.locator(".nlm-page[data-month-screen='month']")).toBeVisible();
    await expectFits(page);
    expect(TODAY.slice(0, 7)).toBe(THIS_MONTH);
  });
}

// --- Review fixes (2026-12-18) ---------------------------------------------

test("a plan from the month's income rows opens on the month; step 1 is reached from change the plan", async ({ page }) => {
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      await seedPlan(current);
      await planRow(current, { rowId: "nl-income", sectionKey: "income", categoryName: "Salary", label: "Salary", plannedMinor: 900_000 });
    }
  });
  expect((await spendPlan(page)).funding.source).toBe("plan_income");
  await openMonth(page);
  expect(await screen(page)).toBe("month");
  await page.locator("[data-month-action='change-plan']").click();
  expect(await step(page)).toBe("1");
  // What it is now comes first and chosen; Next keeps it, saving nothing.
  await expect(page.locator("[data-funding-basis='current']")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-funding-basis='current']")).toHaveText("what it is now · $9,000");
  const fundingPosts = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/month-plan/funding")) fundingPosts.push(request.url());
  });
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  expect(fundingPosts).toEqual([]);
  expect((await spendPlan(page)).funding).toEqual({ source: "plan_income", amountMinor: 900_000 });
});

test("with money hidden step 1 keeps the plan as it is and offers no choice it would save unseen", async ({ page }) => {
  await start(page, {
    moneyShown: false,
    seed: async (current) => {
      await reseedDemo(current);
      await seedSalaries(current);
      await seedPlan(current);
      await planRow(current, { rowId: "nl-income", sectionKey: "income", categoryName: "Salary", label: "Salary", plannedMinor: 900_000 });
    }
  });
  await openMonth(page);
  await page.locator("[data-month-action='change-plan']").click();
  expect(await step(page)).toBe("1");
  await expect(page.locator("[data-funding-hidden]")).toBeVisible();
  await expect(page.locator("[data-funding-basis='current']")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-funding-basis='salaries']")).toBeDisabled();
  for (const basis of ["usual", "typed"]) {
    const chip = page.locator(`[data-funding-basis='${basis}']`);
    if (await chip.count()) await expect(chip).toBeDisabled();
  }
  // Moving on without a change still works, and saves nothing.
  await expect(action(page, "next")).toBeEnabled();
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  await action(page, "back").click();
  expect(await step(page)).toBe("1");
  expect((await spendPlan(page)).funding.source).toBe("plan_income");
});

test("with money hidden a month with nothing chosen cannot save step 1", async ({ page }) => {
  await start(page, { moneyShown: false, seed: async (current) => { await reseedDemo(current); await seedPlan(current); } });
  await openMonth(page);
  expect(await screen(page)).toBe("setup");
  await expect(action(page, "next")).toBeDisabled();
  await expect(page.locator("[data-funding-hidden]")).toBeVisible();
  expect((await spendPlan(page)).funding).toBeNull();
});

test("a category's figure keeps its cents", async ({ page }) => {
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      await seedPlan(current);
      await postJson(current, "/api/entries/create", { date: EARLY_DAY, description: "SHENG SIONG", accountName: "UOB One", categoryName: "Groceries", amountMinor: 60, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
      await postJson(current, "/api/entries/create", { date: EARLY_DAY, description: "TOAST BOX", accountName: "UOB One", categoryName: "Food & Drinks", amountMinor: 1_260, entryType: "expense", ownershipType: "direct", ownerName: "Tim" });
      await seedFunding(current);
    }
  });
  await openMonth(page);
  await expect(page.locator(".nlm-typebar[data-category='Groceries'] .nlm-typebar-figure")).toHaveText("+$102.60");
  await expect(page.locator(".nlm-typebar[data-category='Food & Drinks'] .nlm-typebar-figure")).toHaveText("$187.40");
});

test("with money hidden the name bars are not filled", async ({ page }) => {
  await start(page, { moneyShown: false, seed: async (current) => { await reseedDemo(current); await seedPlan(current); await seedFunding(current); } });
  await openMonth(page);
  const fills = page.locator(".nlm-typebar-fill");
  await expect(fills.first()).toBeAttached();
  for (const style of await fills.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("style")))) {
    expect(style).toContain("width: 0%");
  }
});

test("Open plan from a category's figure goes to the categories against their plan", async ({ page }) => {
  await start(page, { size: { width: 320, height: 568 }, seed: async (current) => { await reseedDemo(current); await seedPlan(current); await seedFunding(current); } });
  await openMonth(page);
  await page.locator(".nlm-typebar[data-category='Food & Drinks'] .nlm-typebar-figure").click();
  await page.locator("[data-figure-menu='plan']").getByRole("button", { name: "Open plan" }).click();
  await expect.poll(() => new URL(page.url()).hash).toBe("#month-plan");
  await expect(page.locator("#month-plan")).toBeInViewport();
  await expect(page.locator("#month-plan")).toBeFocused();
});

test("in a person's view a shared line is read only, with a plain note that it changes in the full plan", async ({ page }) => {
  await start(page, {
    seed: async (current) => {
      await reseedDemo(current);
      await seedPlan(current);
      await planRow(current, { rowId: "nl-phone", sectionKey: "planned_items", categoryName: "Bills", label: "Phone", planDate: `${THIS_MONTH}-12`, accountName: "UOB One", plannedMinor: 8_000, ownershipType: "shared", ownerName: undefined, splitBasisPoints: 5_000 });
    }
  });
  await openMonth(page, { view: "person-tim" });
  await page.locator("[data-funding-basis='typed']").click();
  await page.locator("[data-funding-typed]").fill("5000");
  await action(page, "next").click();
  const phone = page.locator(".nlm-line[data-line='Phone']");
  await expect(phone).toBeVisible();
  await expect(phone.locator(".nlm-amount")).toHaveCount(0);
  await expect(phone.locator("[data-line-reason='shared']")).toHaveText("shared with the household: change it in the full plan");
  // Tim's own rent still changes here.
  await expect(page.locator(".nlm-line[data-line='Rent'] .nlm-amount")).toBeVisible();
});

test("a failed refresh after a save keeps the step on screen and offers the retry notice", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedPlan(current); } });
  await openMonth(page);
  await page.route("**/api/month-plan/spend**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{\"ok\":false}" }));
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  await expect(page.locator(".refresh-failure-notice")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  await expect(page.getByText("The month could not be read.")).toHaveCount(0);
  // The retry reads it again once the read answers.
  await page.unroute("**/api/month-plan/spend**");
  await page.locator(".refresh-failure-notice").getByRole("button").first().click();
  await expect(page.locator(".refresh-failure-notice")).toHaveCount(0);
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
});

test("Back then Next after a save sends nothing again, even before the plan is read again", async ({ page }) => {
  await start(page, { seed: async (current) => { await reseedDemo(current); await seedSalaries(current); await seedPlan(current); } });
  await openMonth(page);
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  await expect.poll(async () => (await spendPlan(page)).funding?.source).toBe("salaries");
  // From here the page's plan reads are slow to answer.
  await page.route("**/api/month-plan/spend**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 30_000));
    await route.continue().catch(() => {});
  });
  const saves = [];
  page.on("request", (request) => { if (/\/api\/month-plan\/(apply-changes|funding)$/.test(request.url())) saves.push(request.url()); });
  await page.locator(".nlm-line[data-line='Rent'] .nlm-amount").fill("2100");
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='3']")).toBeVisible();
  await action(page, "back").click();
  await expect(page.locator(".nlm-line[data-line='Rent'] .nlm-amount")).toHaveValue("2100");
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='3']")).toBeVisible();
  await action(page, "back").click();
  await action(page, "back").click();
  await action(page, "next").click();
  await expect(page.locator("[data-setup-step='2']")).toBeVisible();
  await expect(page.locator(".nlm-message")).toHaveCount(0);
  expect(saves.filter((url) => url.endsWith("apply-changes"))).toHaveLength(1);
  expect(saves.filter((url) => url.endsWith("funding"))).toHaveLength(0);
});

test("an entry changed in Entries shows on Month when the person comes back", async ({ page }) => {
  // Below the desk, where Entries edits a row in place (from 1100 px it is
  // the right column's sheet: new-look-desktop.spec.js).
  await start(page, { size: { width: 1000, height: 900 }, seed: async (current) => { await reseedDemo(current); await seedPlan(current); await seedFunding(current); } });
  await openMonth(page);
  const before = await spendPlan(page);
  await expect(page.locator(".nlm-fillnum")).toHaveText(`$${Math.floor(before.rails.leftMinor / 100).toLocaleString("en-SG")}`);
  await page.locator(".nl-words [data-word='entries']").click();
  const row = page.locator(".entry-row").filter({ hasText: "FAIRPRICE XTRA" }).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.click();
  const editor = page.locator(".entry-edit-card").first();
  await expect(editor).toBeVisible();
  await pickCategory(page, editor.locator("[data-row='category']"), "Savings");
  const saved = page.waitForResponse((response) => response.url().includes("/api/entries/update") && response.ok());
  await page.getByRole("button", { name: "Save category" }).click();
  await saved;
  await page.locator(".nl-words [data-word='month']").click();
  const after = await spendPlan(page);
  expect(after.rails.leftMinor).toBeGreaterThan(before.rails.leftMinor);
  await expect(page.locator(".nlm-fillnum")).toHaveText(`$${Math.floor(after.rails.leftMinor / 100).toLocaleString("en-SG")}`);
});
