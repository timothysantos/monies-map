#!/usr/bin/env node
// Captures every screenshot the in-app User guide references
// (docs/user-guide.md), so the pictures can be regenerated with one command:
//
//   npm run build                # the Worker serves dist/, so build first
//   npm run docs:screenshots     # all shots
//   npm run docs:screenshots -- summary-household phone-month-sheet
//   npm run docs:screenshots -- --list
//   npm run docs:screenshots -- --base-url http://127.0.0.1:5442   (reuse a stack)
//   npm run docs:screenshots -- --import-iphone <dir>   (compress real iPhone captures)
//
//   npm run docs:screenshots -- --seed-month 2026-10     (see SEED_MONTH)
//
// It starts its own isolated stack (Vite 5442, Wrangler 8842, inspector 9442,
// D1 in .wrangler/state-guide) and never touches 5173/8787 or real data. The
// stack's Worker runs the showcase demo dataset (Ethan and Serene, the data
// of the public demo site: DEMO_DATASET=showcase) around a fixed seed month,
// so the data is the same on every run. The script reseeds it through POST
// /api/demo/reseed, reveals money totals, then walks each workflow at desktop
// 1280x800 in Chromium and on an iPhone 13 profile in WebKit (Safari's engine;
// `npx playwright install webkit` once).
// Output: WebP files plus thumbnails under public/faq/guide/{desktop,phone,iphone}/
// (the "On your iPhone" gallery is shot on the phone profile at the iphone size).
/* global window, document, HTMLElement -- only inside page.evaluate / waitForFunction / addInitScript, which run in the browser */
import { copyFile, mkdir, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { chromium, devices, webkit } from "@playwright/test";
import sharp from "sharp";
import { prepareStack, startStack } from "./e2e-stack.mjs";
import { pickCategory } from "../tests/e2e/helpers.js";

// The showcase's seed month: its last month (M0), with 16 months of history
// before it, seeded in full. The Import inbox asks for files against the
// real current month, so the inbox shot shows the showcase's intended state
// (one missing statement) only when this is the month you capture in; pass
// --seed-month with the current month when regenerating later.
const seedMonthArg = process.argv.indexOf("--seed-month");
const SEED_MONTH = seedMonthArg === -1 ? "2026-09" : process.argv[seedMonthArg + 1];
if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(SEED_MONTH ?? "")) throw new Error("--seed-month needs a YYYY-MM month.");

function addMonths(month, count) {
  const [year, monthNumber] = month.split("-").map(Number);
  const index = year * 12 + (monthNumber - 1) + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

// Most shots show the last complete month (M-1): every statement imported.
// The showcase stories are relative to the seed month (demo-showcase-data.ts).
const MONTH = addMonths(SEED_MONTH, -1);
// The oldest month (M-16): a range from it holds last month's same month a
// year earlier (M-13), so the check-in can show a same-season comparison.
const OLDEST_MONTH = addMonths(SEED_MONTH, -16);
const OUT_DIR = path.resolve("public/faq/guide");
// E2E_PORT_OFFSET moves the ports as it does for the e2e shards, so two
// worktrees can capture at once.
const PORT_OFFSET = Number(process.env.E2E_PORT_OFFSET) || 0;
const GUIDE_STACK = {
  index: "guide",
  uiPort: 5442 + PORT_OFFSET,
  apiPort: 8842 + PORT_OFFSET,
  inspectorPort: 9442 + PORT_OFFSET,
  baseURL: `http://127.0.0.1:${5442 + PORT_OFFSET}`,
  apiOrigin: `http://127.0.0.1:${8842 + PORT_OFFSET}`,
  persistTo: ".wrangler/state-guide",
  viteCacheDir: "node_modules/.vite-guide",
  serverLog: "test-results/guide-screenshots/servers.log",
  // Over wrangler.test.jsonc: reseed builds the showcase around SEED_MONTH.
  // AI_ALERT_EMAILS "*" as wrangler.jsonc ships it, so Settings lists Ask
  // and AI as it does in production (Claude is not set up here).
  vars: { DEMO_DATASET: "showcase", DEMO_SEED_MONTH: SEED_MONTH, AI_ALERT_EMAILS: "*" }
};

// Output sizes. Desktop shots are taken at 1280x800 (device scale 1); phone
// shots at the iPhone 13 profile (390x664 CSS px, scale 3) and scaled down.
const SIZES = {
  desktop: { full: 1280, thumb: 640, quality: 72, thumbQuality: 70 },
  phone: { full: 780, thumb: 390, quality: 70, thumbQuality: 68 },
  iphone: { full: 600, thumb: 300, quality: 68, thumbQuality: 66 }
};

// ---------------------------------------------------------------------------
// Page helpers

async function waitUsable(page, { timeout = 45_000 } = {}) {
  await page.waitForFunction(() => {
    const work = window.__MONIES_MAP_ROUTE_WORK__;
    return Boolean(work && work.usable);
  }, null, { timeout });
  // Let charts finish their entry animation and the check-in settle.
  await page.waitForTimeout(900);
}

async function open(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await waitUsable(page);
}

// Ask, asked how much went on public transport this month.
async function openAskAnswer(page) {
  await open(page, `/ask?view=person-ethan&month=${MONTH}&scope=direct_plus_shared`);
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill("How much on public transport?");
  await message.press("Enter");
  await page.locator(".ask-answer[data-ask-answer]:not([data-ask-answer=''])").waitFor();
  await message.blur();
  await waitUsable(page);
}

async function hideCaret(page) {
  await page.addStyleTag({ content: "*{caret-color:transparent !important} ::-webkit-scrollbar{display:none}" });
}

// While files are in review the import bar is stuck to the top (about
// 120 px at 1280 wide); shots below it scroll their subject under it.
const STUCK_IMPORT_BAR_OFFSET = 140;

async function scrollToLocator(page, locator, offset = 90) {
  await locator.first().waitFor({ state: "visible", timeout: 20_000 });
  await locator.first().evaluate((element, top) => {
    const rect = element.getBoundingClientRect();
    window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - top), behavior: "instant" });
  }, offset);
  await page.waitForTimeout(350);
}

async function reseed(page) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await page.request.post("/api/demo/reseed").catch(() => null);
    if (response?.ok()) return;
    await page.waitForTimeout(750);
  }
  throw new Error("Could not reseed the demo data.");
}

// Settings sections start collapsed; open one by its heading.
async function openSettingsSection(page, heading) {
  await open(page, "/settings?view=household");
  const toggle = page.locator(".settings-section-toggle").filter({ has: page.getByRole("heading", { name: heading, exact: true }) }).first();
  await toggle.click();
  await page.waitForTimeout(500);
  await scrollToLocator(page, toggle, 20);
}

// A sanitized UOB card export (it names "UOB One Card", which the showcase
// does not have), copied under the bank's plain file name so the batch name
// does not carry the test fixture's suffix.
const SAMPLE_EXPORT_NAME = "CC_TXN_History_06052026211223";
const SAMPLE_CARD_ACCOUNT = "UOB One Card (new)";
async function sampleCardExport() {
  const target = path.resolve("test-results/guide-screenshots", `${SAMPLE_EXPORT_NAME}.xls`);
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile("tests/fixtures/uob-current-transactions/CC_TXN_History_06052026211223-onecard-tim-06-may.xls", target);
  return target;
}

// Two sanitized bank files sent the way the phone's Shortcut sends them,
// with a key made for the demo household.
async function sendSampleFiles(page) {
  const keyResponse = await page.request.post("/api/settings/file-intake/new-key");
  const { key } = await keyResponse.json();
  const files = [
    ["eStatement_UOB_One_Apr2026.pdf", "application/pdf", "tests/fixtures/locked-pdf/uob-one-savings-apr-2026.plain.pdf"],
    ["ACC_TXN_History_04052026210351.xls", "application/vnd.ms-excel", "tests/fixtures/uob-current-transactions/ACC_TXN_History_04052026210351.xls"]
  ];
  for (const [name, mimeType, source] of files) {
    const response = await page.request.post("/api/shortcuts/files/send", {
      headers: { "X-Monies-Files-Key": key },
      multipart: { file: { name, mimeType, buffer: await readFile(source) } }
    });
    if (!response.ok()) throw new Error(`Could not send ${name}: ${response.status()}`);
  }
}

const splitsUrl = (view = "person-ethan", extra = "") => `/splits?view=${view}&month=${MONTH}${extra}`;

// "Usually shared, not on Splits yet". While split links wait for review it
// sits inside the folded "Things to check" line, so open that line first.
async function openUsuallyShared(page) {
  const section = page.getByRole("region", { name: "Usually shared, not on Splits yet" });
  const checks = page.locator(".split-checks > summary");
  await section.or(checks).first().waitFor({ timeout: 30_000 });
  if (!(await section.isVisible())) await checks.click();
  await section.waitFor({ timeout: 30_000 });
  return section;
}

// ---------------------------------------------------------------------------
// The problems the Check my books shots show, made through the public routes
// on the showcase household (today is the real today, so dates are relative).
async function seedCheckProblems(page) {
  const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const create = async (entry) => {
    const response = await page.request.post("/api/entries/create", { data: { ownershipType: "direct", ...entry } });
    if (!response.ok()) throw new Error(`Could not add "${entry.description}": ${await response.text()}`);
  };
  for (const [index, amountMinor] of [[1, 80_000], [2, 45_000], [3, 32_000]]) {
    await create({ date: day(-(20 + index)), description: `FAST to Serene ${index}`, accountName: "UOB One Account", categoryName: "Transfer", entryType: "transfer", transferDirection: "out", amountMinor, ownerName: "Ethan" });
    await create({ date: day(-(20 + index)), description: `FAST from Ethan ${index}`, accountName: "OCBC 360 Account", categoryName: "Transfer", entryType: "transfer", transferDirection: "in", amountMinor, ownerName: "Serene" });
  }
  // A purchase of the first pair's amount two days before it, on a third
  // account: that pair is no longer a clear pair, so it keeps its own card
  // with "Link these two", while the other two make the clear-pairs line.
  await create({ date: day(-23), description: "Sofa deposit", accountName: "Citi Rewards Card", categoryName: "Shopping", entryType: "expense", amountMinor: 80_000, ownerName: "Ethan" });
  for (let copy = 0; copy < 2; copy += 1) {
    await create({ date: day(-12), description: "Kopi and kaya toast", accountName: "UOB One Account", categoryName: "Other", entryType: "expense", amountMinor: 680, ownerName: "Ethan" });
  }
  await create({ date: day(40), description: "Concert tickets", accountName: "UOB One Account", categoryName: "Other", entryType: "expense", amountMinor: 18_000, ownerName: "Ethan" });
}

// The shots. `reseed: true` restores the demo first, because the shot (or the
// one before it) changes data. Read-only shots come first.

const SHOTS = [
  // Start here
  {
    name: "summary-household", device: "desktop",
    run: (page) => open(page, `/summary?view=household&month=${MONTH}`)
  },
  {
    // What a new account sees: Summary opens in Simple until Plan is chosen.
    name: "summary-simple", device: "desktop", leadView: "default",
    run: (page) => open(page, `/summary?view=household&month=${MONTH}`)
  },
  {
    name: "summary-person", device: "desktop",
    run: (page) => open(page, `/summary?view=person-ethan&month=${MONTH}`)
  },
  {
    // The column + line chart above "Earned vs spent by month" (Simple), a
    // range of months, after it has grown in.
    name: "summary-month-chart", device: "desktop", leadView: "default",
    run: async (page) => {
      await open(page, `/summary?view=household&month=${MONTH}`);
      await scrollToLocator(page, page.getByRole("heading", { name: "Earned vs spent", exact: true }), 20);
      await page.locator('[data-earned-spent-chart]:is([data-chart-motion="done"], [data-chart-motion="off"])').waitFor({ timeout: 15_000 });
    }
  },
  {
    name: "money-hidden", device: "desktop", hidden: true,
    run: (page) => open(page, `/summary?view=household&month=${MONTH}`)
  },
  {
    name: "summary-insight-expanded", device: "desktop",
    run: async (page) => {
      // From the oldest month, the range holds last month's same month a year
      // earlier, so the Long view can compare them (docs/demo-tour.md, step 2).
      // Its month-level lines talk about the range's latest month (MONTH).
      await open(page, `/summary?view=household&month=${MONTH}&summary_start=${OLDEST_MONTH}&summary_end=${MONTH}`);
      await page.getByRole("button", { name: "See all insights" }).first().click();
      await scrollToLocator(page, page.locator(".financial-insight"), 20);
    }
  },
  {
    name: "summary-range-picker", device: "desktop",
    run: async (page) => {
      await open(page, `/summary?view=household&month=${MONTH}`);
      await page.locator(".period-range-segment").first().click();
      await page.waitForTimeout(400);
    }
  },
  {
    name: "summary-charts", device: "desktop",
    run: async (page) => {
      await open(page, `/summary?view=household&month=${MONTH}`);
      await scrollToLocator(page, page.getByRole("heading", { name: "Spending Mix" }), 20);
    }
  },
  {
    name: "summary-wallets", device: "desktop",
    run: async (page) => {
      await open(page, `/summary?view=household&month=${MONTH}`);
      // The card is titled "Accounts" (DOMAIN.md, the Summary "wallets" row group).
      await scrollToLocator(page, page.getByRole("heading", { name: "Accounts", exact: true }), 120);
    }
  },
  // Month
  {
    name: "month-person", device: "desktop",
    run: (page) => open(page, `/month?view=person-ethan&month=${MONTH}`)
  },
  {
    // The month wrap-up: a month that has ended, after Money insights.
    name: "month-wrap-up", device: "desktop",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      const card = page.locator("#month-wrap-up");
      await card.waitFor({ timeout: 30_000 });
      await scrollToLocator(page, card, 90);
      await page.waitForTimeout(500);
    }
  },
  {
    name: "month-household", device: "desktop",
    run: async (page) => {
      await open(page, `/month?view=household&month=${MONTH}`);
      await scrollToLocator(page, page.getByText("Household adds everyone's plans together", { exact: false }), 200);
    }
  },
  {
    // Plan Studio: the full-width bar, how the month is going beside What if
    // I save more?, and the one list of lines grouped by money job.
    name: "month-plan-studio", device: "desktop", planMode: "studio",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      await scrollToLocator(page, page.locator("[data-plan-studio]"), 20);
      await page.waitForTimeout(800);
    }
  },
  {
    // The card a slider shows about its line: last month, the average, so far
    // and what a change does to Left over. The showcase month has months before it.
    name: "month-plan-studio-info", device: "desktop", planMode: "studio",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      const slider = page.locator('[data-ps-group="spend"] [data-ps-row]').nth(2).getByRole("slider");
      await scrollToLocator(page, slider, 320);
      await slider.focus();
      await page.keyboard.press("ArrowRight");
      await page.locator("[data-ps-info]").waitFor();
      await page.waitForTimeout(500);
    }
  },
  {
    name: "month-edit-row", device: "desktop",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      const row = page.locator("tr").filter({ hasText: "Food & Drinks" }).first();
      await scrollToLocator(page, row, 220);
      await row.locator(".month-cell-item").click();
      await page.locator(".month-inline-action-row").first().waitFor();
      await page.waitForTimeout(300);
    }
  },
  {
    name: "month-link-entries", device: "desktop",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      const row = page.locator("tr").filter({ hasText: "AIA premium" }).first();
      await scrollToLocator(page, row, 300);
      await row.locator(".planned-link-manage-trigger").first().click();
      await page.getByRole("dialog").first().waitFor();
      await page.waitForTimeout(500);
    }
  },
  {
    name: "month-actions", device: "desktop",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      await page.getByRole("button", { name: "Actions", exact: true }).click();
      await page.waitForTimeout(400);
    }
  },
  // Entries
  {
    name: "entries-person", device: "desktop",
    run: (page) => open(page, `/entries?view=person-ethan&month=${MONTH}`)
  },
  {
    name: "entries-add", device: "desktop",
    run: async (page) => {
      await open(page, `/entries?view=person-ethan&month=${MONTH}`);
      // The round + opens Ask's new entry card; Edit in form opens the form.
      await page.locator(".entries-fab:not(.splits-fab)").click();
      await page.getByRole("textbox", { name: "What it was" }).fill("Kopi and kaya toast");
      await page.getByRole("textbox", { name: "Amount" }).fill("6.80");
      await page.getByRole("button", { name: "Edit in form" }).click();
      // The Ask panel stays beside the page; the picture is of the form.
      await page.getByRole("button", { name: "Close Ask" }).click({ timeout: 3000 }).catch(() => {});
      const composer = page.locator(".entry-composer").first();
      await composer.getByLabel("Description").fill("Kopi and kaya toast");
      await composer.getByLabel("Amount").fill("6.80");
      // The shared category list (design.md "Category list"), as the e2e tests pick it.
      await pickCategory(page, composer.getByRole("button", { name: /^Category,/ }).first(), "Food & Drinks");
      await page.waitForTimeout(200);
      await scrollToLocator(page, composer, 60);
      await hideCaret(page);
    }
  },
  {
    name: "entries-edit", device: "desktop",
    run: async (page) => {
      await open(page, `/entries?view=person-ethan&month=${MONTH}`);
      const row = page.locator(".entry-row").filter({ hasText: "GOLDEN VILLAGE" }).first();
      await scrollToLocator(page, row, 160);
      await row.click();
      await page.getByRole("button", { name: "Done editing entry" }).waitFor();
      await scrollToLocator(page, page.locator(".entry-row.is-inline-editing"), 90);
      await hideCaret(page);
    }
  },
  {
    name: "entries-filtered", device: "desktop",
    run: async (page) => {
      await open(page, `/entries?view=household&month=${MONTH}&entry_category=Bills`);
      await scrollToLocator(page, page.locator(".entries-filter-bar"), 20);
    }
  },
  // Splits
  {
    name: "splits-person", device: "desktop",
    run: (page) => open(page, splitsUrl())
  },
  {
    name: "splits-add-expense", device: "desktop",
    run: async (page) => {
      await open(page, splitsUrl("person-ethan", "&split_group=split-group-dinners"));
      await page.locator(".splits-lead").getByRole("button", { name: "+ Add expense" }).click();
      const dialog = page.getByRole("dialog", { name: "New split expense" });
      await dialog.getByLabel("Description").fill("Dinner at Din Tai Fung");
      await pickCategory(page, dialog.locator("[data-row='category']"), "Food & Drinks");
      await dialog.getByLabel("Expense total").fill("86.40");
      await dialog.getByLabel("Note").fill("Birthday dinner");
      // Back to the top, so the shot leads with the card and its total.
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
      await dialog.locator(".split-dialog-scroll").evaluate((element) => { element.scrollTop = 0; });
      await page.waitForTimeout(400);
      await hideCaret(page);
    }
  },
  {
    name: "splits-settle-group", device: "desktop",
    run: async (page) => {
      await open(page, splitsUrl("person-ethan", "&split_group=split-group-dinners"));
      await page.getByRole("button", { name: "Settle up", exact: true }).first().click();
      await page.getByRole("dialog").first().waitFor();
      await page.waitForTimeout(400);
    }
  },
  {
    name: "splits-matches", device: "desktop",
    run: (page) => open(page, splitsUrl("person-ethan", "&split_mode=matches"))
  },
  {
    // "Usually shared, not on Splits yet" lists shops Serene usually shares.
    // It reads the last 90 days before today, so which shops it shows
    // depends on how far today is from SEED_MONTH (with the current month
    // as the seed month, her FairPrice top-ups the showcase leaves off).
    name: "splits-usually-shared", device: "desktop",
    run: async (page) => {
      await open(page, splitsUrl());
      const section = await openUsuallyShared(page);
      await section.getByRole("button", { name: "Review" }).click();
      await section.locator(".split-usually-group").first().waitFor();
      await scrollToLocator(page, section, 90);
    }
  },
  {
    name: "splits-create-group", device: "desktop",
    run: async (page) => {
      await open(page, splitsUrl());
      await page.locator(".splits-strip").getByRole("button", { name: "Create group" }).click();
      const dialog = page.getByRole("dialog", { name: "Create group" });
      await dialog.getByLabel("Group name").fill("Seoul trip");
      await dialog.getByLabel("Group currency").selectOption("KRW");
      await page.waitForTimeout(300);
      await hideCaret(page);
    }
  },
  // Imports
  {
    name: "imports-inbox", device: "desktop",
    run: (page) => open(page, `/imports?view=household&month=${MONTH}`)
  },
  {
    name: "imports-upload", device: "desktop",
    run: async (page) => {
      await open(page, `/imports?view=household&month=${MONTH}`);
      await scrollToLocator(page, page.getByText("Import and certify", { exact: true }), 20);
    }
  },
  // Settings
  {
    name: "settings-overview", device: "desktop",
    run: (page) => open(page, "/settings?view=household")
  },
  {
    name: "settings-accounts", device: "desktop",
    run: async (page) => {
      await openSettingsSection(page, "Accounts");
    }
  },
  {
    name: "settings-add-account", device: "desktop",
    run: async (page) => {
      await openSettingsSection(page, "Accounts");
      await page.getByRole("button", { name: "+ Add account" }).first().click();
      await page.getByRole("dialog").first().waitFor();
      await page.waitForTimeout(400);
      await hideCaret(page);
    }
  },
  {
    name: "settings-reconcile", device: "desktop",
    run: async (page) => {
      await openSettingsSection(page, "Accounts");
      await page.getByRole("button", { name: "Reconcile" }).first().click();
      await page.getByRole("dialog").first().waitFor();
      await page.waitForTimeout(400);
      await hideCaret(page);
    }
  },
  {
    name: "settings-people", device: "desktop",
    run: async (page) => {
      await openSettingsSection(page, "People");
    }
  },
  {
    name: "settings-trust", device: "desktop",
    run: async (page) => {
      await openSettingsSection(page, "Balance trust rules");
    }
  },
  {
    name: "settings-category-rules", device: "desktop",
    run: async (page) => {
      await open(page, "/settings?view=household&settings_section=categoryRules");
      await scrollToLocator(page, page.getByRole("heading", { name: "Category matching", exact: true }), 20);
    }
  },
  {
    name: "settings-shortcut", device: "desktop",
    run: async (page) => {
      await openSettingsSection(page, "Apple Pay shortcut");
    }
  },
  {
    name: "settings-payment-ways", device: "desktop",
    run: async (page) => {
      await openSettingsSection(page, "Payment ways");
    }
  },
  // Help
  {
    name: "faq-tabs", device: "desktop",
    run: async (page) => {
      await open(page, "/faq?view=household");
      await page.getByRole("navigation", { name: "Contents" }).waitFor();
    }
  },
  // Troubleshooting: a page that could not load, with its retry button.
  {
    name: "page-load-error", device: "desktop",
    run: async (page) => {
      await page.route("**/api/month-page**", (route) => route.fulfill({ status: 503, contentType: "text/plain", body: "Service unavailable" }));
      await page.goto(`/month?view=person-ethan&month=${MONTH}`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: /Try/ }).first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(400);
      await page.unroute("**/api/month-page**");
    }
  },
  // A trip's own page (DOMAIN.md "Trip page"): the showcase's Japan trip,
  // linked to its split group, with one day opened.
  {
    name: "trip-page", device: "desktop",
    run: async (page) => {
      await open(page, `/trips/showcase-trip-japan?view=household&month=${MONTH}`);
      await page.locator("[data-trip-page] [data-trip-day] .trip-row-main").nth(1).click();
      await page.locator("[data-trip-page] .trip-day.is-open [data-trip-entry]").first().waitFor();
      await waitUsable(page);
    }
  },
  // Phone
  {
    name: "phone-trip-page", device: "phone",
    run: (page) => open(page, `/trips/showcase-trip-japan?view=household&month=${MONTH}`)
  },
  {
    name: "phone-summary", device: "phone",
    run: (page) => open(page, `/summary?view=person-ethan&month=${MONTH}`)
  },
  {
    name: "phone-month", device: "phone",
    run: (page) => open(page, `/month?view=person-ethan&month=${MONTH}`)
  },
  {
    name: "phone-view-scope", device: "phone",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      await page.locator(".mobile-context-trigger").first().click();
      await page.getByRole("dialog").first().waitFor();
      await page.waitForTimeout(500);
    }
  },
  {
    // The Summary tab's "Pick a month" sheet, opened from the month in the
    // floating bar with a month picked.
    name: "phone-month-picker", device: "phone",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      await page.locator(".mobile-month-choice-open").click();
      await page.getByRole("dialog", { name: "Pick a month" }).waitFor();
      await page.waitForTimeout(600);
    }
  },
  {
    // Tapping a row's amount in Plan Studio: the amount sheet.
    name: "phone-month-plan-studio", device: "phone", planMode: "studio",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      const amount = page.locator("[data-ps-row] [data-ps-amount]").first();
      await scrollToLocator(page, amount, 260);
      await amount.tap();
      await page.getByRole("dialog").first().waitFor();
      await page.waitForTimeout(600);
      await hideCaret(page);
    }
  },
  {
    name: "phone-month-sheet", device: "phone",
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      const row = page.locator("tr").filter({ hasText: "Food & Drinks" }).first();
      await scrollToLocator(page, row, 260);
      await row.locator(".month-cell-item").click();
      await page.getByRole("dialog").first().waitFor();
      await page.waitForTimeout(600);
      await hideCaret(page);
    }
  },
  {
    name: "phone-entries", device: "phone",
    run: (page) => open(page, `/entries?view=person-ethan&month=${MONTH}`)
  },
  {
    // The round + button opens Just paid on the Ask page's new entry; its
    // way out, Type it instead, shows the empty card low, above the chips.
    name: "phone-entries-add", device: "phone",
    run: async (page) => {
      await open(page, `/entries?view=person-ethan&month=${MONTH}`);
      await page.locator(".entries-fab:not(.splits-fab)").click();
      await page.getByRole("dialog", { name: "Just paid" }).getByRole("button", { name: "Type it instead" }).click();
      await page.locator('[data-ask-card="draft"]').waitFor();
      await page.locator(".ask-composer textarea, .ask-composer input").first().blur().catch(() => {});
      await page.waitForTimeout(600);
      await hideCaret(page);
    }
  },
  {
    // Desktop Ask: asked from the bottom-right field on Entries, docked
    // beside the page, which narrows (1,280 px).
    name: "desktop-ask-docked", device: "desktop",
    run: async (page) => {
      await open(page, `/entries?view=person-ethan&month=${MONTH}`);
      await page.getByRole("textbox", { name: "Ask", exact: true }).click();
      // The field goes once the conversation is in the panel.
      await page.locator(".ask-dock-field").waitFor({ state: "detached" });
      const message = page.getByRole("textbox", { name: "Message" });
      await message.fill("How much on public transport?");
      await message.press("Enter");
      await page.locator(".ask-dock .ask-answer[data-ask-answer]:not([data-ask-answer=''])").waitFor();
      await message.blur();
      await waitUsable(page);
      await hideCaret(page);
    }
  },
  {
    // A smaller window (1,024 px): the same conversation as a popup over
    // the page.
    name: "desktop-ask-popup", device: "desktop",
    run: async (page) => {
      await page.setViewportSize({ width: 1024, height: 768 });
      await open(page, `/summary?view=person-ethan&month=${MONTH}`);
      await page.getByRole("textbox", { name: "Ask", exact: true }).click();
      await page.getByRole("textbox", { name: "Message" }).waitFor();
      await page.getByRole("textbox", { name: "Message" }).blur();
      await waitUsable(page);
      await hideCaret(page);
    }
  },
  {
    // The Ask tab, opened after Summary so "Since you last looked" has
    // the insights Summary loaded.
    name: "phone-ask", device: "phone",
    run: async (page) => {
      await open(page, `/summary?view=person-ethan&month=${MONTH}`);
      await page.locator("nav.tab-strip").getByRole("link", { name: "Ask" }).click();
      await page.getByRole("heading", { name: "Ask", exact: true }).waitFor();
      await waitUsable(page);
    }
  },
  {
    // To do at the top of Ask (docs/flows/reminders-flow.md): whatever the
    // fixed rules raise for the showcase household today, read from the real
    // route. Opened after Summary, as the Ask tab is.
    name: "phone-ask-reminders", device: "phone",
    run: async (page) => {
      await open(page, `/summary?view=person-ethan&month=${MONTH}`);
      await page.locator("nav.tab-strip").getByRole("link", { name: "Ask" }).click();
      await page.getByRole("heading", { name: "Ask", exact: true }).waitFor();
      await page.locator(".reminders .reminder-card").first().waitFor({ timeout: 20_000 });
      await waitUsable(page);
      await hideCaret(page);
    }
  },
  {
    // Later on a phone: the bottom sheet over the card.
    name: "phone-ask-reminders-later", device: "phone",
    run: async (page) => {
      await open(page, `/summary?view=person-ethan&month=${MONTH}`);
      await page.locator("nav.tab-strip").getByRole("link", { name: "Ask" }).click();
      // The first card with Later (a To do card such as the transfers one has "This is fine" instead).
      const withLater = page.locator(".reminders .reminder-card").filter({ has: page.getByRole("button", { name: "Later" }) }).first();
      await withLater.waitFor({ timeout: 20_000 });
      await withLater.getByRole("button", { name: "Later" }).click();
      await page.getByRole("dialog", { name: "Remind me later" }).waitFor();
      await page.waitForTimeout(500);
      await hideCaret(page);
    }
  },
  {
    // The same cards in the docked panel beside Entries (up to three).
    name: "desktop-ask-reminders", device: "desktop",
    run: async (page) => {
      await open(page, `/entries?view=person-ethan&month=${MONTH}`);
      await page.getByRole("textbox", { name: "Ask", exact: true }).click();
      await page.locator(".ask-dock .reminders .reminder-card").first().waitFor({ timeout: 20_000 });
      await waitUsable(page);
      await hideCaret(page);
    }
  },
  {
    // A question answered on Ask: the total, the count and the filters,
    // with Open in Entries first in the chips.
    name: "phone-ask-answer", device: "phone",
    run: async (page) => {
      await openAskAnswer(page);
      await hideCaret(page);
    }
  },
  {
    // Open in Entries from that answer: the list it counted, with the
    // From Ask chip above the View and scope bar.
    name: "phone-entries-from-ask", device: "phone",
    run: async (page) => {
      await openAskAnswer(page);
      await page.getByRole("group", { name: "Suggestions" }).getByRole("button", { name: "Open in Entries" }).click();
      await page.getByRole("group", { name: "From Ask" }).waitFor();
      await waitUsable(page);
    }
  },
  {
    name: "phone-splits", device: "phone",
    run: (page) => open(page, splitsUrl())
  },
  {
    // On a phone the section is one count row; its sheet opens the shops.
    name: "phone-splits-usually-shared", device: "phone", also: ["phone-splits-usually-shared-sheet"],
    run: async (page, capture) => {
      await open(page, splitsUrl());
      const section = await openUsuallyShared(page);
      await scrollToLocator(page, section, 120);
      await capture("phone-splits-usually-shared");
      await section.getByRole("button", { name: "Review" }).click();
      await page.getByRole("dialog", { name: "Usually shared" }).waitFor();
      await page.waitForTimeout(500);
    }
  },
  {
    name: "phone-faq", device: "phone",
    run: async (page) => {
      await open(page, "/faq?view=household");
      // On a phone the contents are folded into one row.
      await page.getByRole("button", { name: "Contents" }).waitFor();
    }
  },
  {
    name: "phone-more", device: "phone",
    run: async (page) => {
      await open(page, `/summary?view=household&month=${MONTH}`);
      await page.getByRole("button", { name: /More pages/ }).first().click();
      await page.waitForTimeout(500);
    }
  },
  // The "On your iPhone" gallery: each screen as it opens on an iPhone, in
  // WebKit, saved at the iphone size under public/faq/guide/iphone/.
  ...[
    ["01-summary", `/summary?view=person-ethan&month=${MONTH}`],
    ["02-month", `/month?view=person-ethan&month=${MONTH}`],
    ["03-entries", `/entries?view=person-ethan&month=${MONTH}`],
    ["04-splits", splitsUrl()],
    ["05-imports", "/imports?view=household"],
    ["06-settings", "/settings?view=household"],
    ["07-faq", "/faq?view=household"],
    ["08-household-summary", `/summary?view=household&month=${MONTH}`]
  ].map(([name, url]) => ({
    name, device: "phone", kind: "iphone",
    run: (page) => open(page, url)
  })),
  {
    name: "entries-add-to-splits", device: "desktop",
    run: async (page) => {
      await open(page, `/entries?view=person-ethan&month=${MONTH}`);
      const row = page.locator(".entry-row").filter({ hasText: "GOLDEN VILLAGE" }).first();
      await scrollToLocator(page, row, 160);
      await row.click();
      await page.getByRole("button", { name: "Add to splits" }).first().click();
      await page.getByRole("dialog", { name: "Add to splits" }).waitFor();
      await page.waitForTimeout(400);
    }
  },
  // Workflows that change data: each starts from a fresh demo. `also` names
  // the extra step shots the workflow captures on the way.
  {
    name: "imports-mapping", device: "desktop", reseed: true, also: ["imports-preview", "imports-committed", "imports-rollback"],
    run: async (page, capture) => {
      // The sample export is from May 2026. Serene's showcase cards already
      // have confirmed May statements, which keep every row of an old export
      // out, so the export goes to a new card that has no statement yet.
      const reference = await (await page.request.get("/api/reference-data")).json();
      const serene = reference.accounts.find((account) => account.name === "UOB Lady's Card")?.ownerPersonId;
      await page.request.post("/api/accounts/create", {
        data: { name: SAMPLE_CARD_ACCOUNT, institution: "UOB", kind: "credit_card", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: serene ?? null, isJoint: false }
      });
      await open(page, `/imports?view=household&month=${MONTH}`);
      // The import defaults sit behind "Paste rows or set defaults".
      await page.getByRole("button", { name: "Paste rows or set defaults" }).click();
      await page.getByLabel("Default account").selectOption({ label: `${SAMPLE_CARD_ACCOUNT} - Serene` });
      await page.locator("input[type=file]").first().setInputFiles(await sampleCardExport());
      // The stuck import bar folds this line away, so wait for it to exist.
      await page.getByText(/ready for review/).first().waitFor({ state: "attached", timeout: 60_000 });
      await page.waitForTimeout(1500);
      await scrollToLocator(page, page.getByText("Preview rows", { exact: true }), STUCK_IMPORT_BAR_OFFSET);
      // The export names the card ("UOB One Card"): map it to the account.
      await capture("imports-mapping");
      await page.getByRole("combobox").filter({ has: page.locator("option", { hasText: "Choose account" }) }).first().selectOption({ label: `${SAMPLE_CARD_ACCOUNT} - Serene` });
      await page.locator("button:has-text('Commit import to ledger'):enabled").first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      await scrollToLocator(page, page.getByText("Preview rows", { exact: true }), STUCK_IMPORT_BAR_OFFSET);
      await capture("imports-preview");
      await page.getByRole("button", { name: "Commit import to ledger" }).first().click();
      await page.getByText(/^File imported:/).first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(800);
      // Recent imports starts closed.
      await page.locator(".import-history-toggle").click();
      await scrollToLocator(page, page.getByRole("heading", { name: "Recent imports", exact: true }), STUCK_IMPORT_BAR_OFFSET);
      await capture("imports-committed");
      // The showcase's own imports are stamped later in the seed month, so
      // the new batch is not the first row: roll back that one.
      const batch = page.locator(".import-card-compact").filter({ hasText: SAMPLE_EXPORT_NAME }).first();
      await scrollToLocator(page, batch, 300);
      await batch.getByRole("button", { name: "Rollback import" }).click();
      await page.getByRole("button", { name: "Confirm rollback" }).first().waitFor();
      await page.waitForTimeout(300);
    }
  },
  {
    name: "splits-edit", device: "desktop", reseed: true, also: ["splits-delete", "splits-history-restore"],
    run: async (page, capture) => {
      await open(page, splitsUrl("person-ethan", "&split_group=split-group-dinners"));
      const card = page.locator(".split-activity-card").filter({ hasText: "Jumbo Seafood dinner" }).first();
      await scrollToLocator(page, card, 200);
      await card.click();
      // An open expense is the same card as New split expense, in the list
      // in place of its row.
      const editor = page.locator(".split-inline-editor-card");
      await editor.waitFor();
      // Back to the top, so the shot leads with the card and its total.
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
      await scrollToLocator(page, editor, 60);
      await hideCaret(page);
      await capture("splits-edit");
      await editor.getByRole("button", { name: "Delete", exact: true }).click();
      const confirm = page.getByRole("dialog", { name: "Delete split row" });
      await confirm.waitFor();
      await page.waitForTimeout(300);
      await capture("splits-delete");
      await confirm.getByRole("button", { name: "Delete split row" }).click();
      await page.getByRole("dialog").first().waitFor({ state: "hidden", timeout: 30_000 });
      await waitUsable(page);
      await page.getByRole("button", { name: "Activity history" }).click();
      await page.getByRole("dialog", { name: "Split activity history" }).getByRole("button", { name: "Restore" }).first().waitFor();
      await page.waitForTimeout(400);
    }
  },
  {
    // The showcase already holds an open simplified settlement (Home & Bills
    // with Dinners out), waiting for its bank transfer.
    name: "splits-simplify", device: "desktop", reseed: true,
    run: async (page) => {
      await open(page, splitsUrl("person-ethan", "&split_group=split-group-home-bills"));
      await page.locator(".split-checkpoint-panel").first().waitFor({ timeout: 30_000 });
      await scrollToLocator(page, page.locator(".split-checkpoint-panel"), 120);
    }
  },
  {
    // A flight entered twice in a group and counted twice by a settle-up (its
    // payment already made). The check-up's fix opens the correction dialog,
    // and adding it puts a correction row in the open period.
    name: "splits-settled-correction", device: "desktop", reseed: true, also: ["splits-correction-row"],
    run: async (page, capture) => {
      const post = async (url, data) => {
        const response = await page.request.post(url, { data });
        if (!response.ok()) throw new Error(`${url} failed: ${await response.text()}`);
        return response.json();
      };
      // The showcase holds one open simplified settlement: mark it paid so a new one can be made.
      const before = await (await page.request.get(`/api/splits-page?view=person-ethan&month=${MONTH}`)).json();
      for (const checkpoint of before.splitsPage.settlementCheckpoints.filter((item) => item.status === "open" && !item.settledAt)) {
        await post("/api/splits/checkpoints/mark-paid", { checkpointId: checkpoint.id });
      }
      const group = await post("/api/splits/groups/create", { name: "Japan flights", currency: "SGD", expenseSource: "mixed" });
      for (let copy = 0; copy < 2; copy += 1) {
        await post("/api/splits/expenses/create", {
          groupId: group.groupId, date: `${MONTH}-03`, description: "Singapore Airlines flights", categoryName: "Travel", payerPersonName: "Ethan",
          amountMinor: 105_185, splitAmountMinor: 52_592, currency: "SGD", paymentMethod: "cash", paymentStatus: "recorded"
        });
      }
      const checkpoint = await post("/api/splits/checkpoints/create", { viewerPersonId: "person-ethan", date: `${MONTH}-10`, currency: "SGD" });
      await post("/api/splits/checkpoints/mark-paid", { checkpointId: checkpoint.checkpointId });
      const report = await (await page.request.get("/api/ledger-checkup")).json();
      const fix = report.findings.find((item) => item.kind === "settled_period_error" && item.fix)?.fix;
      if (!fix) throw new Error("The check-up did not offer the settled correction.");
      await open(page, fix.path.replace("view=household", "view=person-ethan"));
      const dialog = page.getByRole("dialog", { name: "Correct a settled mistake" });
      await dialog.getByRole("button", { name: "Add correction" }).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(400);
      await capture("splits-settled-correction");
      await dialog.getByRole("button", { name: "Add correction" }).click();
      await dialog.waitFor({ state: "hidden", timeout: 30_000 });
      await waitUsable(page);
      const row = page.locator(".split-activity-card").filter({ hasText: "Correction: Singapore Airlines flights" }).first();
      await scrollToLocator(page, row, 260);
      await hideCaret(page);
      await capture("splits-correction-row");
    }
  },
  {
    name: "month-add-planned", device: "desktop", reseed: true,
    run: async (page) => {
      await open(page, `/month?view=person-ethan&month=${MONTH}`);
      const add = page.getByRole("button", { name: "+ Add bill or dated payment" });
      await scrollToLocator(page, add, 200);
      await add.click();
      await page.locator(".month-inline-action-row").first().waitFor();
      await page.waitForTimeout(400);
      await hideCaret(page);
    }
  },
  {
    // A money question answered on Ask: July (the over-plan month) against
    // its plan, the change from June, where it went and the biggest costs,
    // with Open in Entries and Open Month first in the chips.
    name: "phone-ask-money-answer", device: "phone",
    run: async (page) => {
      await open(page, `/ask?view=household&month=${MONTH}&scope=direct_plus_shared`);
      const message = page.getByRole("textbox", { name: "Message" });
      await message.fill(`Why was ${new Date(`${addMonths(SEED_MONTH, -2)}-01T00:00:00Z`).toLocaleString("en-SG", { month: "long", timeZone: "UTC" })} so expensive?`);
      await message.press("Enter");
      await page.locator("[data-ask-money-answer]").waitFor();
      await message.blur();
      await waitUsable(page);
      await hideCaret(page);
    }
  },
  // Check my books, with a few problems made on purpose: two transfers whose
  // other side is not linked, a purchase entered twice and an entry dated far
  // ahead. They add entries, so each reseeds first.
  {
    name: "check-books", device: "desktop", reseed: true,
    run: async (page) => {
      await seedCheckProblems(page);
      await open(page, "/check?view=household");
      await page.locator("#check-summary-title").waitFor({ timeout: 60_000 });
      await page.waitForTimeout(500);
    }
  },
  {
    name: "phone-check-books", device: "phone", reseed: true,
    run: async (page) => {
      await seedCheckProblems(page);
      await open(page, "/check?view=household");
      await page.locator("#check-summary-title").waitFor({ timeout: 60_000 });
      await page.waitForTimeout(500);
    }
  },
  // "Link these N clear pairs": the confirmation, before anything is linked.
  {
    name: "check-link-pairs", device: "desktop", reseed: true,
    run: async (page) => {
      await seedCheckProblems(page);
      await open(page, "/check?view=household");
      await page.locator("#check-summary-title").waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: /^Link these \d+ clear pairs of transfers$/ }).click();
      await page.getByRole("dialog").first().waitFor();
      await page.locator(".check-pairs-list li").first().waitFor();
      await page.waitForTimeout(500);
    }
  },
  {
    name: "phone-check-link-pairs", device: "phone", reseed: true,
    run: async (page) => {
      await seedCheckProblems(page);
      await open(page, "/check?view=household");
      await page.locator("#check-summary-title").waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: /^Link these \d+ clear pairs of transfers$/ }).click();
      await page.getByRole("dialog").first().waitFor();
      await page.locator(".check-pairs-list li").first().waitFor();
      await page.waitForTimeout(500);
    }
  },
  // "Link these two": the small confirmation over Check my books, and the way
  // back ("‹ Check my books") on the page a fix opened.
  {
    name: "check-link-two", device: "desktop", reseed: true,
    run: async (page) => {
      await seedCheckProblems(page);
      await open(page, "/check?view=household");
      await page.locator("#check-summary-title").waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: /^Link these two/ }).first().click();
      await page.getByRole("dialog").first().waitFor();
      await page.locator(".check-two-list li").first().waitFor();
      await page.waitForTimeout(500);
    }
  },
  {
    name: "phone-check-link-two", device: "phone", reseed: true,
    run: async (page) => {
      await seedCheckProblems(page);
      await open(page, "/check?view=household");
      await page.locator("#check-summary-title").waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: /^Link these two/ }).first().click();
      await page.getByRole("dialog").first().waitFor();
      await page.locator(".check-two-list li").first().waitFor();
      await page.waitForTimeout(500);
    }
  },
  {
    name: "phone-entries-from-check", device: "phone", reseed: true,
    run: async (page) => {
      await seedCheckProblems(page);
      await open(page, "/check?view=household");
      await page.locator("#check-summary-title").waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: /^Open in Entries/ }).first().click();
      await page.locator("a.return-to-check").waitFor({ timeout: 60_000 });
      // The entry's sheet covers the page while it is open; close it, then
      // scroll up to the way back the caption names.
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
      await scrollToLocator(page, page.locator("a.return-to-check"), 20);
    }
  },
  {
    // The check before an answer: the settle-up Serene still owes, paid by
    // PayNow and filed as spending and income, is asked about first.
    // Adds two entries, so it reseeds first and runs near the end.
    name: "phone-ask-money-check", device: "phone", reseed: true,
    run: async (page) => {
      const splits = await (await page.request.get(`/api/splits-page?view=person-ethan&month=${MONTH}`)).json();
      const checkpoint = splits.splitsPage.settlementCheckpoints.find((item) => item.status === "open");
      const date = checkpoint.settlementDate.replace(/\d{2}$/, (day) => String(Math.min(28, Number(day) + 2)).padStart(2, "0"));
      for (const entry of [
        { description: "PAYNOW TRANSFER TO ETHAN", accountName: "UOB One Account", categoryName: "Other", entryType: "expense", ownerName: "Serene" },
        { description: "PAYNOW FROM SERENE", accountName: "OCBC 360 Account", categoryName: "Other - Income", entryType: "income", ownerName: "Ethan" }
      ]) {
        await page.request.post("/api/entries/create", { data: { ...entry, date, amountMinor: checkpoint.amountMinor, ownershipType: "direct" } });
      }
      await open(page, `/ask?view=household&month=${date.slice(0, 7)}&scope=direct_plus_shared`);
      const message = page.getByRole("textbox", { name: "Message" });
      await message.fill("How am I doing against the plan?");
      await message.press("Enter");
      await page.locator('[data-skew-check="open"]').waitFor();
      await message.blur();
      await waitUsable(page);
      await hideCaret(page);
    }
  },
  {
    // A card filled in by hand and saved, with its follow-up chips. Last,
    // because it adds an entry.
    name: "phone-ask-saved", device: "phone", reseed: true,
    run: async (page) => {
      await open(page, `/ask?view=person-ethan&month=${MONTH}&mode=add&from=entries`);
      await page.getByRole("textbox", { name: "What it was" }).fill("Koufu lunch");
      await page.getByRole("textbox", { name: "Amount" }).fill("12.50");
      await page.getByLabel("Date", { exact: true }).fill(`${MONTH}-28`);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.locator('[data-ask-card="saved"]').waitFor();
      await page.waitForTimeout(600);
      await hideCaret(page);
    }
  },
  {
    // Three receipt photos sent at once (docs/flows/ask-flow.md "Many
    // receipts at once"): the first on its card, the list's progress line.
    // The receipt reader is stubbed with invented receipts, and the photos
    // are plain coloured squares: no real receipt is used.
    name: "phone-ask-receipts", device: "phone", reseed: true,
    run: async (page) => {
      const answers = [["Kopi Corner", 860], ["Ah Seng Noodles", 1_450], ["Pages & Pens", 2_390]];
      let read = 0;
      await page.route("**/api/ai-assist/receipt-read", async (route) => {
        const [merchant, amountMinor] = answers[Math.min(read, answers.length - 1)];
        read += 1;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, available: true, receipt: { source: "ai", merchant: { value: merchant, confidence: "high" }, date: { value: `${MONTH}-26`, confidence: "high" }, total: { amountMinor, currency: "SGD", confidence: "high" }, cardLast4: null, lineItems: [], questions: [] } })
        });
      });
      await open(page, `/ask?view=person-ethan&month=${MONTH}&scope=direct_plus_shared`);
      const photos = [];
      for (const colour of ["#f2e3c9", "#e8d9c4", "#efe6d8"]) {
        photos.push({ name: `receipt-${photos.length + 1}.png`, mimeType: "image/png", buffer: await sharp({ create: { width: 90, height: 140, channels: 3, background: colour } }).png().toBuffer() });
      }
      await page.locator(".ask-file-input").nth(1).setInputFiles(photos);
      await page.getByRole("textbox", { name: "What it was" }).waitFor();
      await page.locator(".ask-receipts-head", { hasText: "Receipt 1 of 3" }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(600);
      await hideCaret(page);
    }
  },
  {
    // A dinner for two read from its receipt (docs/flows/ask-flow.md "Items
    // and whose they are"): shared on Splits, two items marked, the shares
    // below. Invented receipt; the reader is stubbed.
    name: "phone-ask-receipt-items", device: "phone", reseed: true,
    run: async (page) => {
      const lines = [["Nasi Lemak Set", 890, 1], ["Mee Goreng", 750, 1], ["Teh Tarik", 560, 2], ["Satay 10 sticks", 1_200, 1], ["Svc Chg 10%", 340, null], ["GST 9%", 337, null]];
      await page.route("**/api/ai-assist/receipt-read", (route) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, available: true, receipt: { source: "ai", merchant: { value: "Warung Hijau Dining", confidence: "high" }, date: { value: `${MONTH}-26`, confidence: "high" }, total: { amountMinor: 4_077, currency: "SGD", confidence: "high" }, cardLast4: null, lineItems: lines.map(([description, amountMinor, quantity]) => ({ description, amountMinor, quantity })), questions: [] } })
      }));
      await open(page, `/ask?view=person-ethan&month=${MONTH}&scope=direct_plus_shared`);
      const photo = await sharp({ create: { width: 90, height: 140, channels: 3, background: "#f2e3c9" } }).png().toBuffer();
      await page.locator(".ask-file-input").nth(1).setInputFiles([{ name: "receipt.png", mimeType: "image/png", buffer: photo }]);
      await page.getByRole("textbox", { name: "What it was" }).waitFor();
      await page.getByRole("switch").click();
      const items = page.locator("[data-receipt-items='ok']");
      await items.locator("[data-receipt-item='0'] .ask-receipt-item-choice").first().click();
      await items.locator("[data-receipt-item='1'] .ask-receipt-item-choice").nth(1).click();
      await items.locator("[data-receipt-item='1']").evaluate((element) => element.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(600);
      await hideCaret(page);
    }
  },
  {
    // Files sent from the phone wait in the queue (DOMAIN.md "Waiting File").
    // They are removed again once captured, so no later shot sees them.
    name: "imports-sent-files", device: "desktop",
    run: async (page, capture) => {
      await sendSampleFiles(page);
      await open(page, `/imports?view=household&month=${MONTH}`);
      await page.locator(".import-intake-arrival").first().waitFor({ timeout: 60_000 });
      // The queue's heading names the files once they are waiting ("2 files"),
      // so scroll to the queue itself.
      await scrollToLocator(page, page.locator('[data-import-target="intake-queue"]'), 20);
      await capture("imports-sent-files");
      const listed = await (await page.request.get("/api/imports-page")).json();
      for (const file of listed.importsPage.waitingFiles ?? []) {
        await page.request.post("/api/waiting-files/remove", { data: { id: file.id } });
      }
    }
  },
  {
    name: "settings-send-files", device: "desktop",
    run: async (page) => {
      await page.request.post("/api/settings/file-intake/new-key");
      await openSettingsSection(page, "Send files to Monies Map");
    }
  },
  {
    // The quick pad (DOMAIN.md "Cash Entry", "Quick Entry"): Ethan's cash
    // wallet, a trip in rupiah on today, an amount typed, the chips and the
    // words box after Save, a few words read into a change card, then a card
    // payment ("Paid with" his card). The guide's Worker cannot fetch rates,
    // so the save carries the test rate. Last, because it adds an account, a
    // trip and entries.
    name: "phone-cash-pad", device: "phone", reseed: true, also: ["phone-cash-saved", "phone-quick-words", "phone-quick-pad-card"],
    run: async (page, capture) => {
      const wallet = await (await page.request.post("/api/accounts/create", { data: { name: "Ethan's cash", institution: "Cash", kind: "cash", currency: "SGD", ownerPersonId: "person-ethan" } })).json();
      await page.request.post("/api/settings/payment-ways/save", { data: { personId: "person-ethan", bankTransferAccountId: "", cashAccountId: wallet.accountId } });
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const shift = (days) => {
        const date = new Date(`${today}T00:00:00Z`);
        date.setUTCDate(date.getUTCDate() + days);
        return date.toISOString().slice(0, 10);
      };
      await page.request.post("/api/trip-events/save", { data: { name: "Lombok trip", startDate: shift(-2), endDate: shift(5), currency: "IDR" } });
      await page.route("**/api/cash-entries/create", (route) => route.continue({ headers: { ...route.request().headers(), "x-cash-test-rate": "SGD/IDR=12500" } }));
      // The + on Entries opens the pad at once on a phone.
      await open(page, `/entries?view=person-ethan&month=${MONTH}`);
      await page.locator(".entries-fab:not(.splits-fab)").click();
      const pad = page.getByRole("dialog", { name: "Just paid" });
      await pad.locator(".cash-pad-line").filter({ hasText: "IDR" }).waitFor();
      for (const name of ["3", "5", "Three zeros"]) await pad.getByRole("button", { name, exact: true }).click();
      await page.waitForTimeout(400);
      await capture("phone-cash-pad");
      await pad.getByRole("button", { name: "Save", exact: true }).click();
      await pad.locator(".cash-pad-saved-line").waitFor();
      await page.waitForTimeout(400);
      await capture("phone-cash-saved");
      await pad.getByRole("textbox", { name: "What was it?" }).fill("nasi goreng split with serene");
      await pad.getByRole("button", { name: "Add", exact: true }).click();
      await pad.locator('[data-change-draft="draft"]').waitFor();
      await page.waitForTimeout(400);
      await capture("phone-quick-words");
      await pad.locator('[data-change-draft="draft"]').getByRole("button", { name: "Save", exact: true }).click();
      await pad.locator('[data-change-draft="saved"]').waitFor();
      await pad.getByRole("button", { name: "Add another" }).click();
      await pad.locator(".cash-pad-line").click();
      const way = pad.locator(".cash-pad-choice-row").filter({ hasText: "Paid with" });
      await way.getByRole("button").nth(1).click();
      await pad.getByRole("button", { name: "Done", exact: true }).click();
      for (const name of ["8", "5", "Three zeros"]) await pad.getByRole("button", { name, exact: true }).click();
      await page.waitForTimeout(400);
    }
  }
];

// ---------------------------------------------------------------------------
// Encoding

async function writeImage(buffer, kind, name) {
  const size = SIZES[kind];
  const fullDir = path.join(OUT_DIR, kind);
  const thumbDir = path.join(fullDir, "thumbs");
  await mkdir(thumbDir, { recursive: true });
  await sharp(buffer).resize({ width: size.full, withoutEnlargement: true }).webp({ quality: size.quality, effort: 6 }).toFile(path.join(fullDir, `${name}.webp`));
  await sharp(buffer).resize({ width: size.thumb, withoutEnlargement: true }).webp({ quality: size.thumbQuality, effort: 6 }).toFile(path.join(thumbDir, `${name}.webp`));
}

async function importIphoneShots(sourceDir) {
  const files = (await readdir(sourceDir)).filter((file) => file.endsWith(".png")).sort();
  for (const file of files) {
    const { default: fs } = await import("node:fs/promises");
    await writeImage(await fs.readFile(path.join(sourceDir, file)), "iphone", file.replace(/\.png$/, ""));
    console.log(`iphone/${file.replace(/\.png$/, ".webp")}`);
  }
}

async function folderBytes(dir) {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? await folderBytes(full) : (await stat(full)).size;
  }
  return total;
}

// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { names: [], baseURL: null, list: false, importIphone: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--list") options.list = true;
    else if (arg === "--base-url") options.baseURL = argv[++index];
    else if (arg === "--import-iphone") options.importIphone = argv[++index];
    else if (arg === "--seed-month") index += 1; // read at the top, before SHOTS
    else options.names.push(arg);
  }
  return options;
}

// Summary and Month open in Simple until a person chooses (lead-view.js). The
// guide's text and shots explain the plan, so every shot pins the saved Plan
// choice (once per tab, so a switch inside a shot sticks) unless it sets
// `leadView: "default"` to show what a new account sees.
async function newContext(browser, device, baseURL, { hidden = false, leadView = "plan", planMode = "tables" } = {}) {
  // Reduced motion: the charts are drawn at rest, never mid-sweep or mid-grow
  // (design.md "Motion").
  const context = await browser.newContext(device === "phone"
    ? { ...devices["iPhone 13"], baseURL, locale: "en-SG", timezoneId: "Asia/Singapore", reducedMotion: "reduce" }
    : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, baseURL, locale: "en-SG", timezoneId: "Asia/Singapore", reducedMotion: "reduce" });
  await context.addInitScript((visible) => {
    window.localStorage.setItem("monies-map:money-totals-visible", visible ? "true" : "false");
  }, !hidden);
  if (leadView === "plan") {
    await context.addInitScript(() => {
      if (window.sessionStorage.getItem("guide-pinned-plan")) return;
      window.sessionStorage.setItem("guide-pinned-plan", "1");
      window.localStorage.setItem("monies-map:lead-view", "plan");
    });
  }
  // The Month plan opens in Studio (plan-mode.js), but most Month shots are of
  // the plan tables, so a shot pins Tables unless it is of Studio.
  await context.addInitScript((mode) => {
    if (window.sessionStorage.getItem("guide-pinned-plan-mode")) return;
    window.sessionStorage.setItem("guide-pinned-plan-mode", "1");
    window.localStorage.setItem("monies-map:plan-mode", mode);
  }, planMode);
  return context;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.list) {
    for (const shot of SHOTS) console.log(`${[shot.name, ...(shot.also ?? [])].join(", ")} (${shot.device})`);
    return;
  }
  if (options.importIphone) {
    await importIphoneShots(path.resolve(options.importIphone));
    return;
  }
  const unknown = options.names.filter((name) => !SHOTS.some((shot) => shot.name === name));
  if (unknown.length) throw new Error(`Unknown shot name(s): ${unknown.join(", ")}. Use --list.`);
  const selected = options.names.length ? SHOTS.filter((shot) => options.names.includes(shot.name)) : SHOTS;

  let stop = async () => {};
  let baseURL = options.baseURL;
  if (!baseURL) {
    await prepareStack(GUIDE_STACK);
    ({ stop } = await startStack(GUIDE_STACK));
    baseURL = GUIDE_STACK.baseURL;
  }
  const browsers = {};
  // Desktop shots use Chromium; phone shots use WebKit so they render like
  // iPhone Safari. Each engine starts only when a selected shot needs it.
  const browserFor = async (device) => {
    browsers[device] ??= await (device === "phone" ? webkit : chromium).launch();
    return browsers[device];
  };
  const failures = [];
  try {
    const setup = await newContext(await browserFor("desktop"), "desktop", baseURL);
    const setupPage = await setup.newPage();
    await reseed(setupPage);
    for (const shot of selected) {
      if (shot.reseed) await reseed(setupPage);
      const context = await newContext(await browserFor(shot.device), shot.device, baseURL, { hidden: shot.hidden, leadView: shot.leadView, planMode: shot.planMode });
      const page = await context.newPage();
      const captured = new Set();
      // `kind` picks the output folder and size when it differs from the
      // device (the iPhone gallery is shot on the phone profile).
      const kind = shot.kind ?? shot.device;
      const capture = async (name) => {
        await writeImage(await page.screenshot({ type: "png" }), kind, name);
        captured.add(name);
        console.log(`${kind}/${name}.webp`);
      };
      try {
        await shot.run(page, capture);
        if (!captured.has(shot.name)) await capture(shot.name);
        else if (shot.also?.length) await capture(shot.also[shot.also.length - 1]);
      } catch (error) {
        failures.push(shot.name);
        console.error(`FAILED ${shot.name}: ${error.message.split("\n")[0]}`);
        // Keep a picture of where it stopped, for debugging only.
        await mkdir("test-results/guide-screenshots", { recursive: true });
        await page.screenshot({ path: `test-results/guide-screenshots/${shot.name}-failed.png` }).catch(() => {});
      } finally {
        await context.close();
      }
    }
    await setup.close();
  } finally {
    await Promise.all(Object.values(browsers).map((browser) => browser.close()));
    await stop();
  }
  const kb = Math.round((await folderBytes(OUT_DIR)) / 1024);
  console.log(`public/faq/guide now holds ${kb} KB.`);
  if (failures.length) {
    console.error(`${failures.length} shot(s) failed: ${failures.join(", ")}`);
    process.exitCode = 1;
  }
}

await main();
