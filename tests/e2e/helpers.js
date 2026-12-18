import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { APP_SHELL_PERSISTED_CACHE_KEY } from "../../src/client/app-shell-query.js";

export async function gotoPageAfterApi(page, path, apiPath, readyLocator) {
  let lastError = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const pageReady = page.waitForResponse(
        (response) => response.url().includes(apiPath) && response.ok(),
        { timeout: 60_000 }
      );
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await pageReady;
      await readyLocator().waitFor({ state: "visible", timeout: 30_000 });
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error(`${path} did not become ready.`);
}

// The Month plan opens in Studio by default, but the suite starts every test on
// a device that chose Tables (playwright.config.js). A Plan Studio spec calls
// this before it visits: Studio is chosen once per browser tab, so a spec can
// still switch to Tables and reload to see that the choice is remembered.
export async function chooseStudio(page) {
  await page.addInitScript(() => {
    try {
      if (window.sessionStorage.getItem("chose-studio")) return;
      window.sessionStorage.setItem("chose-studio", "1");
      window.localStorage.setItem("monies-map:plan-mode", "studio");
    } catch {
      // Storage blocked: the default (Studio) applies.
    }
  });
}

// The header's link to a page. On a long desktop page a kept-in-view copy of
// these links floats at the bottom under its own landmark name, so a bare
// link name would match two links.
export function sectionLink(page, name) {
  return page.getByRole("navigation", { name: "Dashboard sections", exact: true }).getByRole("link", { name, exact: true });
}

// The reseed goes past the app, so a shell the page already saved (people,
// views) is from before it: on a fresh stack that is the empty household, and
// the next load would read the demo's person views as unknown and fall back to
// the household. Drop it so the next load asks again, as the app does after
// its own changes (clearPersistedAppShell).
async function dropPersistedAppShell(page) {
  try {
    await page.evaluate((key) => window.localStorage.removeItem(key), APP_SHELL_PERSISTED_CACHE_KEY);
  } catch {
    // No app page open yet (about:blank): nothing saved to drop.
  }
}

export async function reseedDemo(page) {
  let lastText = "";
  let lastOk = false;

  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const response = await page.request.post("/api/demo/reseed");
      lastOk = response.ok();
      lastText = await response.text();
      if (lastOk) {
        await dropPersistedAppShell(page);
        return;
      }
    } catch (error) {
      lastOk = false;
      lastText = String(error?.message ?? error);
    }

    if (attempt < 9) {
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }

  throw new Error(lastText || "Failed to reseed demo data.");
}

export async function postJson(page, path, body) {
  let lastError = null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const response = await page.request.post(path, { data: body });
      const responseText = await response.text();
      if (!response.ok()) {
        if ((responseText.includes("worker restarted mid-request") || responseText.includes("socket hang up")) && attempt < 7) {
          continue;
        }
        expect(response.ok(), responseText).toBeTruthy();
      }
      return responseText ? JSON.parse(responseText) : {};
    } catch (error) {
      lastError = error;
      const errorMessage = String(error?.message ?? error);
      // A local Worker restart drops the connection (hang up or reset).
      if (attempt < 7 && (errorMessage.includes("worker restarted mid-request") || errorMessage.includes("socket hang up") || errorMessage.includes("ECONNRESET"))) {
        continue;
      }
      throw error;
    }
  }

  throw lastError ?? new Error(`POST ${path} failed`);
}

export async function loadSplitsPage(page, { view = "person-tim", month = "2025-10" } = {}) {
  let lastError = null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const response = await page.request.get(`/api/splits-page?view=${view}&month=${month}`);
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    } catch (error) {
      lastError = error;
      const errorMessage = String(error?.message ?? error);
      if (attempt < 7 && (errorMessage.includes("ECONNRESET") || errorMessage.includes("socket hang up"))) {
        continue;
      }
      throw error;
    }
  }

  throw lastError ?? new Error("GET /api/splits-page failed");
}

// A settled split expense is not in the Splits page (its section's rows load
// on demand): the section that holds it, with its rows, or null.
export async function loadSettledSplitSection(page, { view = "person-tim", recordId }) {
  const response = await page.request.get(`/api/splits/settled-rows?view=${view}&record=${encodeURIComponent(recordId)}`);
  expect(response.ok(), await response.text()).toBeTruthy();
  const data = await response.json();
  return data.items.length ? data : null;
}

// A split record as the Splits screen has it: from the page, or from its
// settled section when a settlement covers it.
export async function findSplitRow(page, { view = "person-tim", month = "2025-10", recordId }) {
  const data = await loadSplitsPage(page, { view, month });
  const row = data.splitsPage.activity.find((item) => item.id === recordId)
    ?? (await loadSettledSplitSection(page, { view, recordId }))?.items.find((item) => item.id === recordId);
  return { row, data };
}

export async function loadImportsPage(page) {
  let lastError = null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const response = await page.request.get("/api/imports-page");
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    } catch (error) {
      lastError = error;
      const errorMessage = String(error?.message ?? error);
      if (attempt < 7 && (
        errorMessage.includes("ECONNRESET")
        || errorMessage.includes("socket hang up")
        || errorMessage.includes("worker restarted mid-request")
      )) {
        continue;
      }
      throw error;
    }
  }

  throw lastError ?? new Error("GET /api/imports-page failed");
}

export async function loadEntriesPage(page, { view = "person-tim", month = "2026-04" } = {}) {
  let lastError = null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const response = await page.request.get(`/api/entries-page?view=${view}&month=${month}`);
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    } catch (error) {
      lastError = error;
      const errorMessage = String(error?.message ?? error);
      if (attempt < 7 && (errorMessage.includes("ECONNRESET") || errorMessage.includes("socket hang up"))) {
        continue;
      }
      throw error;
    }
  }

  throw lastError ?? new Error("GET /api/entries-page failed");
}

export async function loadAppShell(page, { month = "2026-04", scope = "direct_plus_shared" } = {}) {
  const response = await page.request.get(`/api/app-shell?month=${month}&scope=${scope}`);
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

export async function loadReferenceData(page) {
  const response = await page.request.get("/api/reference-data");
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

export async function loadMonthPage(page, { view = "person-tim", month = "2026-04", scope = "direct_plus_shared" } = {}) {
  const response = await page.request.get(`/api/month-page?view=${view}&month=${month}&scope=${scope}`);
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

export async function loadSummaryPage(
  page,
  {
    view = "person-tim",
    month = "2026-04",
    scope = "direct_plus_shared",
    summaryStart = "2025-06",
    summaryEnd = "2026-04"
  } = {}
) {
  const response = await page.request.get(
    `/api/summary-page?view=${view}&month=${month}&scope=${scope}&summary_start=${summaryStart}&summary_end=${summaryEnd}`
  );
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

export async function loadSummaryAccountPills(page, { view = "person-tim" } = {}) {
  const response = await page.request.get(`/api/summary-account-pills?view=${view}`);
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

export async function loadSettingsPage(page) {
  let lastError = null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const response = await page.request.get("/api/settings-page");
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    } catch (error) {
      lastError = error;
      const errorMessage = String(error?.message ?? error);
      if (attempt < 7 && (
        errorMessage.includes("ECONNRESET")
        || errorMessage.includes("socket hang up")
        || errorMessage.includes("worker restarted mid-request")
      )) {
        continue;
      }
      throw error;
    }
  }

  throw lastError ?? new Error("GET /api/settings-page failed");
}

// Imports keeps pasted rows and the import defaults behind "Paste rows or
// set defaults"; these open it (when it is closed) before using a field.
export async function openPasteRowsAndDefaults(page) {
  const toggle = page.getByRole("button", { name: "Paste rows or set defaults" });
  await toggle.waitFor({ state: "visible", timeout: 60_000 });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

export async function fillImportField(page, label, value) {
  await openPasteRowsAndDefaults(page);
  await page.getByLabel(label).fill(value);
}

export async function selectImportField(page, label, option) {
  await openPasteRowsAndDefaults(page);
  await page.getByLabel(label).selectOption(option);
}

// Recent imports starts closed on Imports; this opens it.
export async function openRecentImports(page) {
  const toggle = page.locator(".import-history-toggle");
  await toggle.waitFor({ state: "visible", timeout: 60_000 });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

// Drops files on an element the way a browser does: dragenter, dragover,
// then drop, all carrying the same DataTransfer.
export async function dropFiles(page, selector, files, { drop = true } = {}) {
  const payload = await Promise.all(files.map(async (file) => ({
    name: file.name,
    type: file.type,
    base64: (await readFile(file.path)).toString("base64")
  })));
  const dataTransfer = await page.evaluateHandle((items) => {
    const transfer = new DataTransfer();
    for (const item of items) {
      const bytes = Uint8Array.from(atob(item.base64), (char) => char.charCodeAt(0));
      transfer.items.add(new File([bytes], item.name, { type: item.type }));
    }
    return transfer;
  }, payload);
  await page.dispatchEvent(selector, "dragenter", { dataTransfer });
  await page.dispatchEvent(selector, "dragover", { dataTransfer });
  if (drop) {
    await page.dispatchEvent(selector, "drop", { dataTransfer });
  }
}

// Once a file is in review the Bring files step says how many rows are
// ready. The import bar folds that line away while it is stuck to the top,
// so this reads the step whether or not the line is shown.
export async function expectImportRowsReady(page, text, { timeout = 60_000 } = {}) {
  await expect(page.locator(".import-stepper-step").first()).toContainText(text, { timeout });
}

// What the Summary and Month lead show, worked out from a page DTO by hand
// (DOMAIN.md "Money job"): money filed under Investments or Savings was moved,
// not spent, and the savings target and Investments plan rows are not spend
// plan. `spent` and `planned` are the lead's headline and its plan, `kept` is
// the Saved figure. Pass the Summary page (its "Planned investments" card) or
// the Month page (its plan rows).
export function leadFigures(page) {
  const summaryPage = page.summaryPage?.metricCards ? page.summaryPage : null;
  const cards = summaryPage ? summaryPage.metricCards : page.monthPage.metricCards;
  const card = (label) => cards.find((item) => item.label === label)?.amountMinor ?? 0;
  const chart = summaryPage ? summaryPage.categoryShareChart : page.monthPage.categoryShareChart;
  const slice = (label) => chart.find((item) => item.label === label)?.valueMinor ?? 0;
  const rows = summaryPage ? [] : page.monthPage.planSections.flatMap((section) => section.rows);
  const investPlan = summaryPage
    ? card("Planned investments")
    : rows.filter((row) => row.label !== "Savings" && row.categoryName === "Investments").reduce((sum, row) => sum + row.plannedMinor, 0);
  const income = summaryPage ? card("Actual income") : page.summaryPage.months[0].actualIncomeMinor;
  const invested = slice("Investments");
  const spent = Math.max(0, card("Actual spend") - invested - slice("Savings"));
  const planned = Math.max(0, card("Planned spend") - card("Savings target") - investPlan);
  return { income, invested, spent, planned, savingsTarget: card("Savings target"), kept: income - spent - invested };
}

// The Entries + button. On a phone it opens the new entry with the Just paid
// pad already open (src/client/new-entry-pad.js, "Amount first"): by default
// this takes the pad's own way out, "Type it instead", to the typed new entry
// as a person does; `pad: "keep"` returns the open pad. On a wide screen the
// + opens the Ask panel with no pad, and this returns null.
export async function tapAddEntry(page, { pad = "leave", tap = false } = {}) {
  const fab = page.locator(".entries-fab:not(.splits-fab)");
  await (tap ? fab.tap() : fab.click());
  if ((page.viewportSize()?.width ?? 1280) > 760) return null;
  const sheet = page.getByRole("dialog", { name: "Just paid" });
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  if (pad === "keep") return sheet;
  await sheet.getByRole("button", { name: "Type it instead" }).click();
  await expect(sheet).toBeHidden();
  return null;
}

// The Entries + to the Just paid pad: on a phone it is open already; on a
// wide screen the new entry's Just paid chip opens it.
export async function openJustPaid(page) {
  const sheet = await tapAddEntry(page, { pad: "keep" });
  if (!sheet) {
    await page.getByRole("button", { name: "Just paid", exact: true }).click({ timeout: 60_000 });
  }
  const pad = page.getByRole("dialog", { name: "Just paid" });
  await expect(pad).toBeVisible();
  return pad;
}

// Opens the Entries page's new-entry form on a wide screen. The inline "+ Add
// entry" button left the totals; the round + button opens Ask's new entry
// card, whose "Edit in form" opens the form (the same route a person takes).
export async function openEntryComposer(page) {
  await tapAddEntry(page);
  await page.getByRole("button", { name: "Edit in form" }).click();
  await expect(page.locator(".entry-composer")).toBeVisible();
}

// The shared category list (design.md "Category list"): open it from its
// trigger (an Entries row's label, a Category Detail row, a filter) and pick
// a category by name, on a wide screen (popover) and on a phone (sheet).
export const categoryList = (page) => page.getByRole("listbox", { name: "Categories" });
export const categoryOption = (page, name) => page.locator(`[data-category-option="${name}"]`);
export const categorySearch = (page) => page.getByRole("combobox", { name: "Search categories" });

// The category names the entry form offers: opens its category list, reads the
// names and closes it again (the form's own category control, not a filter).
export async function categoryNamesInForm(page) {
  await page.getByRole("button", { name: /^Category,/ }).first().click();
  await expect(categoryList(page)).toBeVisible();
  const names = await categoryList(page).locator(".category-pick-row-label").allTextContents();
  await page.keyboard.press("Escape");
  await expect(categoryList(page)).toHaveCount(0);
  return names;
}

export async function pickCategory(page, trigger, name) {
  await trigger.click();
  await expect(categoryList(page)).toBeVisible();
  await categoryOption(page, name).click();
}

// Hides (or shows) money totals the way the person would on this screen: the
// header eye on a wide screen, the last row of the ••• menu on a phone, where
// the eye moved in Dec 2026. The menu stays open on its new state, so close it.
export async function toggleMoneyTotals(page, name = "Hide money totals") {
  const header = page.getByRole("button", { name }).first();
  if (await header.isVisible()) {
    await header.click();
    return;
  }
  await page.getByRole("button", { name: "More pages" }).first().click();
  const popover = page.locator(".tab-overflow-popover");
  await popover.getByRole("button", { name }).click();
  await page.keyboard.press("Escape");
  await popover.waitFor({ state: "hidden" }).catch(() => {});
}
