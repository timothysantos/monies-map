import { expect, test } from "@playwright/test";

import { reseedDemo } from "./helpers";

// Contracts for the shell chrome that H11 moves out of App.jsx: loading and
// error screens, route tabs with the "More pages" menu, the month and range
// pickers, and the login registration dialog. They pin behaviour and focus,
// so the extraction can be proven behaviour-preserving.

async function waitUsable(page) {
  await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 30_000 }).toBe(true);
}

test.describe("loading and error screens", () => {
  test.beforeEach(async ({ page }) => {
    await reseedDemo(page);
  });

  test("an app shell failure shows its error and retry recovers", async ({ page }) => {
    let fail = true;
    await page.route("**/api/app-shell**", (route) => (fail
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Shell exploded" }) })
      : route.continue()));
    await page.goto("/summary?view=household&month=2026-05");
    const panel = page.locator(".app-loading-panel-error");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".app-loading-error-copy")).not.toBeEmpty();
    fail = false;
    await panel.getByRole("button").click();
    await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
    await expect(panel).toHaveCount(0);
  });

  test("a reference data failure shows its own error and retry recovers", async ({ page }) => {
    let fail = true;
    await page.route("**/api/reference-data**", (route) => (fail
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Reference exploded" }) })
      : route.continue()));
    await page.goto("/summary?view=household&month=2026-05");
    const panel = page.locator(".app-loading-panel-error");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".app-loading-diagnosis")).toBeVisible();
    fail = false;
    await panel.getByRole("button").click();
    await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
  });

  test("a slow shell shows the loading panel until the page renders", async ({ page }) => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/app-shell**", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto("/summary?view=household&month=2026-05");
    await expect(page.locator(".app-loading-panel")).toBeVisible();
    await expect(page.locator(".app-loading-panel")).not.toHaveClass(/app-loading-panel-error/);
    release();
    await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
    await expect(page.locator(".app-loading-panel")).toHaveCount(0);
  });
});

test.describe("route tabs and the More pages menu", () => {
  test("desktop tabs keep the view and month, and mark the active route", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await reseedDemo(page);
    await page.goto("/summary?view=person-tim&month=2026-05");
    await waitUsable(page);
    const tabs = page.getByRole("navigation", { name: /./ }).first();
    // Month is no tab of its own; the Summary tab covers it. Ask is a phone
    // tab only for now: the wide header leaves it out.
    await expect(tabs.getByRole("link", { name: "Month", exact: true })).toHaveCount(0);
    await expect(tabs.locator("> a.tab:visible")).toHaveText(["Summary", "Entries", "Splits", "Imports", "Settings", "FAQ", "Check my books"]);
    await expect(tabs.getByRole("link", { name: "Ask" })).toBeHidden();
    await tabs.getByRole("link", { name: "Entries", exact: true }).click();
    await expect(page).toHaveURL(/\/entries\?.*view=person-tim/);
    await expect(page).toHaveURL(/month=2026-05/);
    await expect(tabs.getByRole("link", { name: "Entries", exact: true })).toHaveClass(/is-active/);
    await expect(tabs.getByRole("link", { name: "Entries", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link", { name: "Summary", exact: true })).not.toHaveClass(/is-active/);

    // A picked month (/month) marks the Summary tab.
    await page.goto("/month?view=person-tim&month=2026-05");
    await waitUsable(page);
    await expect(tabs.getByRole("link", { name: "Summary", exact: true })).toHaveClass(/is-active/);
    await expect(tabs.getByRole("link", { name: "Entries", exact: true })).not.toHaveClass(/is-active/);
  });

  test("the More pages menu opens by keyboard, lists the secondary pages and navigates", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await reseedDemo(page);
    await page.goto("/summary?view=household&month=2026-05");
    await waitUsable(page);
    const trigger = page.getByRole("button", { name: "More pages" });
    await expect(trigger).not.toHaveClass(/is-active/);
    await trigger.focus();
    await page.keyboard.press("Enter");
    const menu = page.locator(".tab-overflow-popover");
    await expect(menu).toBeVisible();
    // The phone's tab bar is Summary, Entries, Splits, Ask; Month is no page
    // of its own (the Summary tab's month choice), so it is not here either.
    await expect(menu.getByRole("link")).toHaveText(["Imports", "Settings", "FAQ", "Check my books"]);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    await menu.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings/);
    await expect(page.getByRole("button", { name: "More pages" })).toHaveClass(/is-active/);
  });
});

// The overlays' code (Radix popover and dialog) loads after the first screen
// (shell-overlays-loader.js). A trigger used before it arrives reads the same
// and opens its overlay the moment the code is in.
test.describe("shell overlays that load after the first screen", () => {
  const OVERLAYS_CHUNK = /\/shell-overlays(?:-[\w-]{8})?\.jsx?(?:\?|$)/;

  async function holdOverlays(page) {
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    let requested = false;
    await page.route(OVERLAYS_CHUNK, async (route) => {
      requested = true;
      await released;
      await route.continue();
    });
    return { release: () => release(), wasRequested: () => requested };
  }

  test("More pages tapped before its code arrives opens once it does, then works as before", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await reseedDemo(page);
    const hold = await holdOverlays(page);
    await page.goto("/summary?view=household&month=2026-05");
    await waitUsable(page);
    await expect.poll(hold.wasRequested, { message: "the overlays load once the page is usable" }).toBe(true);
    const trigger = page.getByRole("button", { name: "More pages" });
    await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.click();
    const menu = page.locator(".tab-overflow-popover");
    // Negative: nothing to show until the code is in.
    await expect(menu).toHaveCount(0);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    hold.release();
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("link")).toHaveText(["Imports", "Settings", "FAQ", "Check my books"]);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More pages" })).toHaveAttribute("aria-expanded", "false");
  });

  test("View and scope tapped before its code arrives opens once it does", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await reseedDemo(page);
    const hold = await holdOverlays(page);
    await page.goto("/summary?view=household&month=2026-05");
    await waitUsable(page);
    const trigger = page.locator(".mobile-context-sticky-wrap .mobile-context-trigger");
    await trigger.click();
    const dialog = page.locator(".mobile-context-dialog");
    await expect(dialog).toHaveCount(0);
    hold.release();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "View and scope" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("month and range pickers", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await reseedDemo(page);
  });

  // Entries keeps the header's single-month picker (the Summary tab picks
  // its month under the header instead).
  test("the month picker switches years, picks a month by keyboard, closes and returns focus", async ({ page }) => {
    await page.goto("/entries?view=household&month=2026-05");
    await waitUsable(page);
    const trigger = page.locator(".period-range-segment");
    await expect(trigger).toHaveText("May 2026");
    await trigger.click();
    const picker = page.locator(".period-picker-popover");
    await expect(picker).toBeVisible();
    await expect(picker.locator(".period-picker-head strong")).toHaveText("Month");
    await expect(picker.getByRole("tablist", { name: "Available years" }).getByRole("button")).toHaveText(["2025", "2026"]);
    await expect(picker.locator(".period-picker-year.is-active")).toHaveText("2026");
    await expect(picker.locator(".period-picker-month.is-active")).toHaveText("May");

    await picker.getByRole("button", { name: "2025", exact: true }).click();
    await expect(picker.locator(".period-picker-month")).toHaveText(["Jun", "Jul", "Aug", "Sep", "Oct"]);
    await picker.getByRole("button", { name: "Aug", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(page).toHaveURL(/month=2025-08/);
    await expect(trigger).toHaveText("Aug 2025");
    await expect(trigger).toBeFocused();
  });

  test("the summary range pickers disable months outside the range and stay open while choosing", async ({ page }) => {
    await page.goto("/summary?view=household&month=2026-05&scope=direct_plus_shared&summary_start=2025-08&summary_end=2025-10");
    await waitUsable(page);
    const [startTrigger, endTrigger] = [page.locator(".period-range-segment").nth(0), page.locator(".period-range-segment").nth(1)];
    await expect(startTrigger).toHaveText("Aug 2025");
    await expect(endTrigger).toHaveText("Oct 2025");

    await startTrigger.click();
    const picker = page.locator(".period-picker-popover");
    await expect(picker.locator(".period-picker-head strong")).toHaveText("Start month");
    await expect(picker.getByRole("tablist", { name: "Available start years" })).toBeVisible();
    await picker.getByRole("button", { name: "2025", exact: true }).click();
    await expect(picker.getByRole("button", { name: "Sep", exact: true })).toBeEnabled();
    await expect(picker.getByRole("button", { name: "Oct", exact: true })).toBeEnabled();
    await picker.getByRole("button", { name: "Jul", exact: true }).click();
    await expect(page).toHaveURL(/summary_start=2025-07/);
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(startTrigger).toBeFocused();
    await expect(startTrigger).toHaveText("Jul 2025");

    await endTrigger.click();
    await expect(picker.locator(".period-picker-head strong")).toHaveText("End month");
    await picker.getByRole("button", { name: "2025", exact: true }).click();
    await expect(picker.getByRole("button", { name: "Jun", exact: true })).toBeDisabled();
    await expect(picker.getByRole("button", { name: "Jul", exact: true })).toBeEnabled();
    await picker.getByRole("button", { name: "Sep", exact: true }).click();
    await expect(page).toHaveURL(/summary_end=2025-09/);
    await expect(endTrigger).toHaveText(/^Sept? 2025$/);
  });

  test("on Splits the period controls are passive", async ({ page }) => {
    await page.goto("/splits?view=person-tim&month=2026-05");
    await waitUsable(page);
    await expect(page.locator(".period-nav-cluster")).toHaveClass(/is-passive/);
    await expect(page.getByRole("button", { name: /previous/i }).first()).toBeDisabled();
  });

  // Imports, Settings and FAQ do not use a period. On a desktop the period
  // control keeps its place there, greyed out and disabled, and shows the
  // Summary range last opened (never the page name, as "Range Household"
  // once did). A phone hides it, as on Splits. The view switch still works.
  for (const [path, heading] of [["/imports", "Imports"], ["/settings", "Settings"], ["/faq", "FAQ"]]) {
    test(`on ${heading} the period controls are disabled and the view switch still works`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/summary?view=household&month=2026-05&summary_start=2025-07&summary_end=2025-09");
      await waitUsable(page);
      await page.locator(`nav.tab-strip > a.tab:has-text("${heading}")`).click();
      await waitUsable(page);
      const cluster = page.locator(".period-nav-cluster");
      await expect(cluster).toHaveClass(/is-passive/);
      await expect(page.getByRole("button", { name: "Previous period" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Next period" })).toBeDisabled();
      await expect(page.locator(".control-bar .period-display")).toHaveText(/^Range\s*Jul 2025 - Sept? 2025$/);
      await expect(page.locator(".control-bar .period-display button")).toHaveCount(0);

      // Opened directly, no range is known yet, so it shows the month.
      await page.goto(`${path}?view=household&month=2026-05`);
      await waitUsable(page);
      await expect(page.locator(".control-bar .period-display")).toHaveText(/^Month\s*May 2026$/);
      await expect(page.getByRole("button", { name: "Previous period" })).toBeDisabled();

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(cluster).toBeHidden();

      await page.setViewportSize({ width: 1280, height: 800 });
      await page.locator(".context-block .pill[title='Tim']").click();
      await expect(page).toHaveURL(/view=person-tim/);
      await expect(page.locator(".context-block .pill.is-active")).toHaveText("Tim");
    });
  }

  test("Summary and a picked month keep the range arrows", async ({ page }) => {
    await page.goto("/summary?view=household&month=2026-05&scope=direct_plus_shared");
    await waitUsable(page);
    await expect(page.locator(".period-nav-cluster")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Previous period" }).first()).toBeVisible();
    // With a month picked the header still moves the range, and the month
    // stays while the range still has it.
    await page.goto("/month?view=household&month=2025-08&scope=direct_plus_shared&summary_start=2025-07&summary_end=2025-09");
    await waitUsable(page);
    await expect(page.locator(".control-bar .period-mode")).toHaveText("Range");
    await expect(page.getByRole("button", { name: "Previous period" }).first()).toBeEnabled();
    await page.getByRole("button", { name: "Previous period" }).first().click();
    await expect(page).toHaveURL(/summary_start=2025-06&summary_end=2025-08/);
    await expect(page).toHaveURL(/month=2025-08(&|$)/);
  });
});

test.describe("login registration", () => {
  test("an unlinked login is asked to pick a profile, and saving links it and opens that view", async ({ browser }) => {
    const context = await browser.newContext({ extraHTTPHeaders: { "Cf-Access-Authenticated-User-Email": "new.viewer@example.com" } });
    const page = await context.newPage();
    await reseedDemo(page);
    await page.goto("/summary?view=household&month=2026-05");
    const dialog = page.getByRole("dialog", { name: "Set up this login" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("new.viewer@example.com");
    const profile = dialog.getByLabel("Household profile");
    const name = dialog.getByLabel("Display name");
    await expect(profile.locator("option")).toHaveText(["Tim", "Joyce"]);
    await profile.selectOption({ label: "Joyce" });
    await expect(name).toHaveValue("Joyce");
    await name.fill("Joyce T");
    await dialog.getByRole("button", { name: "Save login" }).click();
    await expect(dialog).toHaveCount(0);
    // Only Splits switches to the linked person; other routes keep their view.
    await expect(page).toHaveURL(/view=household/);
    await page.goto("/splits?month=2026-05");
    await expect(page).toHaveURL(/view=person-joyce/);
    await page.reload();
    await waitUsable(page);
    await expect(page.getByRole("dialog", { name: "Set up this login" })).toHaveCount(0);
    await context.close();
  });

  test("a failed save keeps the dialog and its draft, with the error shown", async ({ browser }) => {
    const context = await browser.newContext({ extraHTTPHeaders: { "Cf-Access-Authenticated-User-Email": "second.viewer@example.com" } });
    const page = await context.newPage();
    await reseedDemo(page);
    await page.route("**/api/login-identities/register", (route) => route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ ok: false, error: "That profile is taken." }) }));
    await page.goto("/summary?view=household&month=2026-05");
    const dialog = page.getByRole("dialog", { name: "Set up this login" });
    await dialog.getByLabel("Display name").fill("Kept draft");
    await dialog.getByRole("button", { name: "Save login" }).click();
    await expect(dialog.locator(".form-error")).toHaveText("That profile is taken.");
    await expect(dialog.getByLabel("Display name")).toHaveValue("Kept draft");
    await expect(dialog.getByRole("button", { name: "Save login" })).toBeEnabled();
    await context.close();
  });
});

// A first-load page failure must reach the page error screen even when the
// app shell resolves after the page request has already failed, and Retry
// must make exactly one new page request per attempt.
test.describe("first-load page failures", () => {
  const cases = [
    { name: "Summary", api: "/api/summary-page", path: "/summary?view=household&month=2026-05" },
    { name: "Month", api: "/api/month-page", path: "/month?view=household&month=2026-05&scope=direct_plus_shared" },
    { name: "Splits", api: "/api/splits-page", path: "/splits?view=person-tim&month=2026-05" },
    { name: "Imports", api: "/api/imports-page", path: "/imports?view=household&month=2026-05" },
    { name: "Settings", api: "/api/settings-page", path: "/settings?view=household&month=2026-05" }
  ];

  test.beforeEach(async ({ page }) => {
    await reseedDemo(page);
  });

  for (const { name, api, path } of cases) {
    test(`a ${name} page failure shows the page error and retry renders the page`, async ({ page }) => {
      let fail = true;
      let requests = 0;
      // Hold the first shell response until the page request has failed, so
      // the shell always lands after the failure (the order that used to wipe
      // the page error and leave the loading panel up).
      let releaseShell;
      const pageFailed = new Promise((resolve) => { releaseShell = resolve; });
      await page.route("**/api/app-shell**", async (route) => {
        await pageFailed;
        await route.continue();
      });
      await page.route(`**${api}**`, async (route) => {
        requests += 1;
        if (!fail) {
          await route.continue();
          return;
        }
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: `${name} exploded` }) });
        releaseShell();
      });
      await page.goto(path);

      const panel = page.locator(".app-loading-panel-error");
      await expect(panel).toBeVisible({ timeout: 30_000 });
      await expect(panel.locator(".app-loading-error-copy")).not.toBeEmpty();
      // The panel names the page that failed, in plain words; the server's
      // reason stays off the screen (on the panel as data) and never blames
      // the app shell.
      await expect(panel).toContainText(`The ${name} page could not load.`);
      await expect(panel.locator(".app-loading-issue-inline")).toHaveText("We couldn't reach your data just now.");
      await expect(panel).not.toContainText(`${name} exploded`);
      await expect(panel).not.toContainText("status 500");
      await expect(panel).toHaveAttribute("data-technical-detail", new RegExp(`${name} exploded`));
      await expect(panel).not.toContainText("App shell");
      const retry = panel.getByRole("button", { name: "Try loading again" });
      await expect(retry).toBeVisible();
      // The error must stick: no silent re-request and no fallback to the
      // loading panel once the shell and reference data settle.
      await page.waitForTimeout(1_500);
      await expect(panel).toBeVisible();
      expect(requests).toBe(1);

      // A retry that fails again keeps the error screen and costs one request.
      await retry.click();
      await expect.poll(() => requests).toBe(2);
      await expect(panel).toBeVisible();
      await expect(retry).toBeEnabled();

      fail = false;
      await retry.click();
      await waitUsable(page);
      await expect(page.locator(".app-loading-panel")).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/${name.toLowerCase()}\\?`));
      await page.waitForTimeout(1_000);
      expect(requests).toBe(3);
    });
  }

  test("a shell and page failure together recover through both error screens", async ({ page }) => {
    let failShell = true;
    let failPage = true;
    let pageRequests = 0;
    await page.route("**/api/app-shell**", (route) => (failShell
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Shell exploded" }) })
      : route.continue()));
    await page.route("**/api/month-page**", (route) => {
      pageRequests += 1;
      return failPage
        ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Month exploded" }) })
        : route.continue();
    });
    await page.goto("/month?view=household&month=2026-05&scope=direct_plus_shared");

    const panel = page.locator(".app-loading-panel-error");
    await expect(panel.getByRole("button", { name: "Try loading dashboard again" })).toBeVisible({ timeout: 30_000 });
    failShell = false;
    await panel.getByRole("button").click();

    // The shell recovered but the page never loaded: its own error must show
    // instead of an endless loading panel.
    const retryPage = panel.getByRole("button", { name: "Try loading again" });
    await expect(retryPage).toBeVisible();
    expect(pageRequests).toBe(1);
    failPage = false;
    await retryPage.click();
    await waitUsable(page);
    await expect(page.locator(".app-loading-panel")).toHaveCount(0);
    expect(pageRequests).toBe(2);
  });
});
