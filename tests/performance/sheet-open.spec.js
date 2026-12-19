import { expect, test } from "@playwright/test";

// How long the six most-used sheets take to open in the new look on a
// phone (docs/audits/new-look-sheets.md; the owner's rule: a sheet opens in
// 120 ms or less): the entry sheet, add (the Just paid pad), a split's
// sheet, Settle up, View and scope and the category list. Each is timed
// inside the page, from the tap to the frame after its first control is
// drawn, at 4x CPU, cold (the first open in a fresh visit) and warm (the
// second), SAMPLES fresh visits each, and the median reported. Like the
// other harness specs it records and never asserts timing, so noise cannot
// fail it; it asserts only that every sheet opened.

const SAMPLES = Number(process.env.PERFORMANCE_SHEET_SAMPLES ?? 3);
const ENTRIES = "/entries?view=household&month=2026-05";
const SPLITS = "/splits?view=person-tim&month=2025-10";
const SHEETS = [
  { name: "entry sheet", url: ENTRIES, trigger: ".entry-row .entry-row-amount", nth: 2, ready: ".entry-mobile-sheet button[type=submit]" },
  { name: "add (Just paid)", url: ENTRIES, trigger: ".entries-fab:not(.splits-fab)", nth: 0, ready: ".cash-pad-key" },
  { name: "split sheet", url: SPLITS, trigger: ".split-activity-card", nth: 0, ready: "[role=dialog] button[type=submit]" },
  { name: "settle up", url: SPLITS, trigger: ".splits-lead-settle", nth: 0, ready: "[role=dialog] button[type=submit]" },
  { name: "View and scope", url: ENTRIES, trigger: "[data-row='filters']", nth: 0, ready: ".mobile-context-dialog button" },
  { name: "category list", url: ENTRIES, trigger: ".entry-row-category-button", nth: 1, ready: ".is-category-sheet .category-pick-row" }
];

// The tap to the frame after the ready control is drawn, timed in the page.
function timeOpen(page, sheet) {
  return page.evaluate(({ trigger, nth, ready }) => new Promise((resolve, reject) => {
    const element = document.querySelectorAll(trigger)[nth];
    if (!(element instanceof HTMLElement)) {
      reject(new Error(`no ${trigger}`));
      return;
    }
    const start = performance.now();
    element.click();
    const check = () => {
      const drawn = [...document.querySelectorAll(ready)].some((node) => {
        const box = node.getBoundingClientRect();
        return box.height > 0 && box.bottom > 0 && box.top < innerHeight;
      });
      if (drawn) requestAnimationFrame(() => resolve(Math.round(performance.now() - start)));
      else if (performance.now() - start > 20_000) reject(new Error(`${ready} never drew`));
      else requestAnimationFrame(check);
    };
    check();
  }), sheet);
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

test("the six most-used sheets open, cold and warm, at 4x CPU", async ({ browser }, testInfo) => {
  test.skip(!testInfo.project.name.includes("mobile"), "the sheets are the phone's");
  test.setTimeout(15 * 60_000);
  const results = [];
  for (const sheet of SHEETS) {
    const cold = [];
    const warm = [];
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 1 });
      await context.addInitScript(() => {
        window.localStorage.setItem("monies.newLook.v1", "on");
        window.localStorage.setItem("monies-map:money-totals-visible", "true");
      });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await page.goto(sheet.url, { waitUntil: "domcontentloaded" });
      await expect(page.locator(".nl-words").first()).toBeVisible({ timeout: 60_000 });
      await page.waitForLoadState("networkidle");
      await expect(page.locator(sheet.trigger).nth(sheet.nth)).toBeAttached();
      cold.push(await timeOpen(page, sheet));
      await page.keyboard.press("Escape");
      await expect(page.locator(sheet.ready)).toHaveCount(0);
      // Closing the pad leaves for the new entry; come back to the list.
      if (!(await page.locator(sheet.trigger).count())) await page.goBack();
      await expect(page.locator(sheet.trigger).nth(sheet.nth)).toBeAttached();
      await page.waitForTimeout(500);
      warm.push(await timeOpen(page, sheet));
      await context.close();
    }
    results.push({ sheet: sheet.name, coldMs: median(cold), warmMs: median(warm), cold, warm });
  }
  const report = results.map((row) => `${row.sheet.padEnd(16)} cold ${String(row.coldMs).padStart(4)} ms  warm ${String(row.warmMs).padStart(4)} ms`).join("\n");
  console.log(`Sheet open, 4x CPU, median of ${SAMPLES}:\n${report}`);
  await testInfo.attach("sheet-open.json", { body: JSON.stringify(results, null, 2), contentType: "application/json" });
  expect(results).toHaveLength(SHEETS.length);
});
