import { expect, test } from "@playwright/test";

import {
  gotoPageAfterApi,
  loadSummaryPage,
  reseedDemo
} from "./helpers";
import { SUMMARY_CALM_LINES } from "../../src/domain/money-signals/summary-signals.ts";

// A calm Summary says one of its twelve calm lines, chosen by the range's
// last month (the year rule), so any of them may show.
const escapeText = (line) => line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SUMMARY_CALM = new RegExp(`^(?:${SUMMARY_CALM_LINES.map(escapeText).join("|")})$`);

test.describe("summary workflow", () => {
  test.beforeEach(async ({ page }) => {
    await reseedDemo(page);
  });

  test("summary controls stay usable on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    const summaryBefore = await loadSummaryPage(page, { view: "household", month: "2026-04" });
    const targetMonth = summaryBefore.summaryPage.months[0].month;

    await page.goto(`/summary?view=household&month=${targetMonth}&scope=direct_plus_shared&summary_start=2025-06&summary_end=${targetMonth}`);
    await expect(page.getByRole("heading", { name: "Summary" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Spending mix" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Plan vs actual" })).toBeVisible();
    // The month is picked in the floating bar. This range is one month, so
    // the control names it in place of All months (2026-12-18).
    const monthLabel = new Date(`${targetMonth}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
    await expect(page.locator(".mobile-context-sticky-wrap").locator(".mobile-month-choice-all")).toHaveText(new RegExp(monthLabel));
    await expect(page.locator(".summary-mix-total-amount")).toBeVisible();
  });

  // Summary follows the route's scope, so on desktop a compact switch above
  // Income and Saved names the scope its figures count and switches it in one click.
  test("summary shows the active scope and switching scope updates the figures", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    await page.setViewportSize({ width: 1280, height: 900 });
    const range = { view: "person-joyce", month: "2025-10", summaryStart: "2025-10", summaryEnd: "2025-10" };
    const [sharedPage, directPage, combinedPage] = await Promise.all(
      ["shared", "direct", "direct_plus_shared"].map((scope) => loadSummaryPage(page, { ...range, scope }))
    );
    const actualSpendMinor = (data) => data.summaryPage.metricCards.find((card) => card.label === "Actual spend").amountMinor;
    // Seeded October 2025 has direct and split-linked entries, so each scope
    // has its own figure and a stale screen cannot pass.
    expect(new Set([sharedPage, directPage, combinedPage].map(actualSpendMinor)).size).toBe(3);
    const money = (minor) => new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" }).format(minor / 100);

    await page.goto("/summary?view=person-joyce&month=2025-10&scope=shared&summary_start=2025-10&summary_end=2025-10");
    await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
    const scope = page.getByRole("group", { name: "Scope" });
    const actualSpend = page.locator(".summary-lead-spent");
    const direct = scope.getByRole("button", { name: "Direct", exact: true });
    const shared = scope.getByRole("button", { name: "Shared", exact: true });
    const both = scope.getByRole("button", { name: "Direct + Shared", exact: true });
    await expect(scope).toBeVisible();
    await expect(scope.getByRole("button")).toHaveCount(3);
    await expect(shared).toHaveAttribute("aria-pressed", "true");
    await expect(direct).toHaveAttribute("aria-pressed", "false");
    await expect(both).toHaveAttribute("aria-pressed", "false");
    // What each scope counts is its hover tooltip, not a text row.
    await expect(direct).toHaveAttribute("title", "Joyce's entries that are not part of a split.");
    await expect(shared).toHaveAttribute("title", "Joyce's share of split expenses.");
    await expect(both).toHaveAttribute("title", "Joyce's entries plus their share of split expenses.");
    await expect(page.getByText("Joyce's share of split expenses.")).toHaveCount(0);
    await expect(actualSpend).toHaveText(money(actualSpendMinor(sharedPage)));

    await direct.click();
    await expect(page).toHaveURL(/scope=direct(&|$)/);
    await expect(direct).toHaveAttribute("aria-pressed", "true");
    await expect(shared).toHaveAttribute("aria-pressed", "false");
    await expect(actualSpend).toHaveText(money(actualSpendMinor(directPage)));
    // The Summary check-in follows the scope with the figures: Joyce's
    // one-month Direct range has nothing that needs a look.
    await expect(page.locator(".financial-insight-summary")).toContainText("Money insights");
    await expect(page.locator(".financial-insight-summary")).toHaveAttribute("data-checkin-mode", "calm");
    await expect(page.locator(".financial-insight-summary .checkin-fact")).toHaveText(SUMMARY_CALM);

    // The keyboard reaches and presses it too; desktop has no floating bar.
    await expect(page.locator(".mobile-context-sticky-wrap")).toBeHidden();
    await both.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/scope=direct_plus_shared/);
    await expect(both).toHaveAttribute("aria-pressed", "true");
    await expect(actualSpend).toHaveText(money(actualSpendMinor(combinedPage)));

    // The household view always counts every entry, so it offers no scope.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/summary?view=household&month=2025-10&scope=shared&summary_start=2025-10&summary_end=2025-10");
    await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
    await expect(page.locator(".summary-lead")).toBeVisible();
    await expect(page.getByRole("group", { name: "Scope" })).toHaveCount(0);
  });

  // The desktop scope switch sits in the title row, after "Viewing • Tim",
  // above the full-width lead (design.md "Summary lead"), in Plan and Simple.
  test("the desktop scope switch sits in the Summary title row, whole, above the lead", async ({ page }) => {
    for (const width of [1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await gotoPageAfterApi(
        page,
        "/summary?view=person-tim&month=2026-05&scope=direct_plus_shared&summary_start=2025-06&summary_end=2026-05",
        "/api/summary-page",
        () => page.getByRole("group", { name: "Scope" })
      );
      const scope = page.getByRole("group", { name: "Scope" });
      await expect(scope.getByRole("button", { name: "Direct + Shared", exact: true })).toHaveAttribute("aria-pressed", "true");
      // The lead shows once the range's cards arrive; measure the header with it.
      await expect(page.locator(".summary-lead .summary-lead-spent")).toBeVisible();
      const switchBox = await scope.boundingBox();
      const titleBox = await page.locator(".summary-head h2").boundingBox();
      const viewer = await page.locator(".summary-head .panel-context").boundingBox();
      const lead = await page.locator(".summary-lead").boundingBox();
      await expect(page.locator(".summary-head .panel-context")).toHaveText("Viewing • Tim");

      // One row: the title, the viewer, then the switch, all above the lead.
      expect(viewer.x, `${width}`).toBeGreaterThan(titleBox.x + titleBox.width);
      expect(switchBox.x, `${width}`).toBeGreaterThan(viewer.x + viewer.width);
      expect(switchBox.y, `${width}`).toBeLessThan(titleBox.y + titleBox.height);
      expect(switchBox.y + switchBox.height, `${width}`).toBeGreaterThan(titleBox.y);
      expect(switchBox.y + switchBox.height, `${width}`).toBeLessThanOrEqual(lead.y);
      // Nothing in the row is cut.
      const cut = await page.locator(".summary-head .panel-context, .summary-scope-switch .pill").evaluateAll((elements) => elements
        .filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => element.textContent));
      expect(cut, `${width}`).toEqual([]);
      // No second copy in the lead's column.
      await expect(page.locator(".summary-support-context")).toHaveCount(0);
    }

    // Simple keeps the same title row.
    await page.evaluate(() => window.localStorage.setItem("monies-map:lead-view", "simple"));
    await page.reload();
    await expect(page.locator(".summary-lead-group[data-lead-view=simple]")).toBeVisible({ timeout: 30_000 });
    const simpleTitle = await page.locator(".summary-head h2").boundingBox();
    const simpleSwitch = await page.getByRole("group", { name: "Scope" }).boundingBox();
    expect(simpleSwitch.y).toBeLessThan(simpleTitle.y + simpleTitle.height);
    expect(simpleSwitch.x).toBeGreaterThan(simpleTitle.x + simpleTitle.width);

    // The household counts every entry and has no switch.
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoPageAfterApi(
      page,
      "/summary?view=household&month=2026-05&scope=direct_plus_shared&summary_start=2025-06&summary_end=2026-05",
      "/api/summary-page",
      () => page.locator(".summary-lead")
    );
    await expect(page.getByRole("group", { name: "Scope" })).toHaveCount(0);
    await expect(page.locator(".summary-scope-switch")).toHaveCount(0);
  });

  // A phone has one scope control on every page: the floating View and scope
  // bar. Summary shows it instead of the inline pills, and the bar's dialog
  // switches the scope and says what it counts.
  test("on a phone summary switches scope through the View and scope bar", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    await page.setViewportSize({ width: 1280, height: 900 });
    const range = { view: "person-joyce", month: "2025-10", summaryStart: "2025-10", summaryEnd: "2025-10" };
    const [sharedPage, directPage] = await Promise.all(
      ["shared", "direct"].map((scope) => loadSummaryPage(page, { ...range, scope }))
    );
    const actualSpendMinor = (data) => data.summaryPage.metricCards.find((card) => card.label === "Actual spend").amountMinor;
    expect(actualSpendMinor(sharedPage)).not.toBe(actualSpendMinor(directPage));
    const money = (minor) => new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" }).format(minor / 100);

    await page.goto("/summary?view=person-joyce&month=2025-10&scope=shared&summary_start=2025-10&summary_end=2025-10");
    await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
    const inlineScope = page.getByRole("group", { name: "Scope" });
    const stickyBar = page.locator(".mobile-context-sticky-wrap");
    const trigger = stickyBar.locator(".mobile-context-trigger");
    const triggerScope = trigger.locator(".mobile-context-scope");
    const actualSpend = page.locator(".summary-lead-spent");
    await expect(inlineScope).toBeVisible();

    // Turning to the phone layout swaps the switch for the bar without a reload.
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(stickyBar).toBeVisible();
    await expect(inlineScope).toHaveCount(0);
    await expect(page.locator(".summary-scope-switch")).toHaveCount(0);
    await expect(trigger.locator(".mobile-context-person-chip")).toHaveText("Joyce");
    await expect(triggerScope).toHaveText("Shared");
    // A screen reader hears the same view and scope the bar shows.
    await expect(trigger).toHaveAccessibleName("Joyce · Shared View and scope");
    await expect(actualSpend).toHaveText(money(actualSpendMinor(sharedPage)));

    await trigger.click();
    const dialog = page.locator(".mobile-context-dialog");
    const scopeSection = dialog.getByRole("group", { name: "Scope" });
    await expect(scopeSection).toBeVisible();
    await expect(scopeSection.getByRole("button", { name: "Shared", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.locator(".mobile-context-lead")).toContainText("Joyce's share of split expenses.");

    await scopeSection.getByRole("button", { name: "Direct", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/scope=direct(&|$)/);
    await expect(actualSpend).toHaveText(money(actualSpendMinor(directPage)));
    await expect(triggerScope).toHaveText("Direct");
    await expect(page.locator(".financial-insight-summary")).toHaveAttribute("data-checkin-mode", "calm");
    await expect(page.locator(".financial-insight-summary .checkin-fact")).toHaveText(SUMMARY_CALM);

    await trigger.click();
    await expect(scopeSection.getByRole("button", { name: "Direct", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.locator(".mobile-context-lead")).toContainText("Joyce's entries that are not part of a split.");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
    const widths = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }));
    expect(widths.document).toBeLessThanOrEqual(widths.viewport + 1);

    // The household counts every entry: the bar switches the view only.
    await page.goto("/summary?view=household&month=2025-10&scope=shared&summary_start=2025-10&summary_end=2025-10");
    await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
    await expect(trigger.locator(".mobile-context-person-chip")).toHaveText("Household");
    await expect(trigger).not.toContainText("Shared");
    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(scopeSection).toHaveCount(0);
    await dialog.getByRole("button", { name: "Joyce", exact: true }).click();
    await expect(page).toHaveURL(/view=person-joyce/);
    await expect(scopeSection).toBeVisible();
  });

  test("summary spending mix rows keep readable text columns on desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto("/summary?view=household&month=2026-05&scope=direct_plus_shared&summary_start=2026-05&summary_end=2026-05");
    await expect(page.getByRole("heading", { name: "Spending mix" })).toBeVisible();
    await page.getByRole("button", { name: "Show money totals" }).click();
    const firstCard = page.locator(".summary-mix-list .summary-mix-row").first();
    await expect(firstCard).toBeVisible();

    const layout = await firstCard.evaluate((card) => {
      const textButton = card.querySelector(".summary-mix-main");
      const title = textButton?.querySelector("strong");
      const amount = textButton?.querySelector(".summary-mix-amount");
      const cardBox = card.getBoundingClientRect();
      const textBox = textButton?.getBoundingClientRect();
      const titleStyle = title ? getComputedStyle(title) : null;
      const titleLineHeight = titleStyle ? parseFloat(titleStyle.lineHeight) : 0;
      return {
        cardWidth: cardBox.width,
        textWidth: textBox?.width ?? 0,
        titleLines: title && titleLineHeight ? Math.round(title.getBoundingClientRect().height / titleLineHeight) : 0,
        amountText: amount?.textContent ?? "",
        overflows: card.scrollWidth > card.clientWidth + 1 || card.scrollHeight > card.clientHeight + 1
      };
    });

    expect(layout.cardWidth).toBeGreaterThan(300);
    expect(layout.textWidth).toBeGreaterThan(170);
    expect(layout.titleLines).toBeLessThanOrEqual(1);
    expect(layout.amountText).toMatch(/^\$/);
    expect(layout.overflows).toBe(false);
  });
});
