import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// The new look's category list, first open and second open (design.md "New
// look", the category list): a tap on an Entries row's category word to the
// first frame after the list's first row is on screen, at a 4x slower CPU,
// on the built client. The audit measured 930 ms first and 115 ms second
// (4 lazy files fetched on the tap, and the list held back up to 350 ms for
// the best guess). Its files now load once Entries is usable
// (chooser-warmup.js) and the list draws at once. Like the other harness
// specs it records and never asserts timing, so noise cannot fail it; it
// asserts that the harness is valid (the list opened each time) and that
// no list file was fetched on the tap.
// Report: test-results/performance/category-list-open.json, or
// PERFORMANCE_REPORT_DIR.

const SAMPLES = Number(process.env.PERFORMANCE_CATEGORY_SAMPLES ?? 3);
const ENTRIES_URL = "/entries?view=household&month=2026-05";

async function openOnce(page) {
  const files = [];
  const onRequest = (request) => {
    if (/category-pick|picker-sheet|category-popover/.test(request.url())) files.push(path.basename(new URL(request.url()).pathname));
  };
  page.on("request", onRequest);
  const word = page.locator(".entry-row-category-button").nth(1);
  const start = await page.evaluate(() => performance.now());
  await word.dispatchEvent("click");
  await page.locator(".category-pick-row").first().waitFor({ state: "visible", timeout: 30_000 });
  const end = await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now()))));
  page.off("request", onRequest);
  await page.keyboard.press("Escape");
  await expect(page.locator(".category-pick")).toHaveCount(0);
  return { ms: Math.round(end - start), files };
}

test("the new look's category list opens without fetching its files on the tap", async ({ browser }, testInfo) => {
  test.setTimeout(10 * 60_000);
  const mobile = testInfo.project.name.includes("mobile");
  const runs = [];
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const context = await browser.newContext({ ...testInfo.project.use, hasTouch: mobile });
    await context.addInitScript(() => {
      window.localStorage.setItem("monies.newLook.v1", "on");
      window.localStorage.setItem("monies-map:money-totals-visible", "true");
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.goto(ENTRIES_URL);
    await page.locator(".entry-row-category-button").nth(1).waitFor({ state: "visible", timeout: 90_000 });
    // The list loads ahead once the page is usable and quiet (the warmup
    // scheduler's quiet period is 2 s on a phone); let it go quiet.
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(3000);
    const first = await openOnce(page);
    const second = await openOnce(page);
    runs.push({ first, second });
    expect(first.files, "no list file is fetched on the first tap").toEqual([]);
    await context.close();
  }
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const report = {
    project: testInfo.project.name,
    cpuRate: 4,
    firstOpenMs: runs.map((run) => run.first.ms),
    secondOpenMs: runs.map((run) => run.second.ms),
    medianFirstMs: median(runs.map((run) => run.first.ms)),
    medianSecondMs: median(runs.map((run) => run.second.ms))
  };
  const dir = process.env.PERFORMANCE_REPORT_DIR || "test-results/performance";
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `category-list-open-${testInfo.project.name}.json`), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
});
