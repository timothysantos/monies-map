import { expect, test } from "@playwright/test";

import { reseedDemo } from "./helpers";

// Settings in a few plain groups (owner sweep, 2026-12-18; settings-flow.md
// "Groups"): each row sits under one heading, in a sensible order, and the
// rows that can need a look are together near the top instead of rows 14
// and 15 of one flat list.
const GROUPS = [
  ["Household", ["People", "Accounts", "Cards and rewards", "Payment ways"]],
  ["Things to check", ["Balance trust rules", "Unresolved transfers", "Recent balance activity", "Error diagnostics"]],
  ["Adding entries", ["Apple Pay shortcut", "Send files to Monies Map", "Purchases from another app"]],
  ["Sorting entries", ["Categories", "Category matching", "What Ask remembers"]],
  ["Ask and the app", ["Ask and AI", "Colours", "Summary view", "Try the new look"]]
];

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await reseedDemo(page);
});

test("Settings rows sit under five plain headings, in order, and the rows to check are the second group", async ({ page }) => {
  await page.goto("/settings?view=household");
  const groups = page.locator("[data-settings-group]");
  await expect(groups.first()).toBeVisible({ timeout: 60_000 });
  await expect(groups.locator(".settings-group-title")).toHaveText(GROUPS.map(([title]) => title));
  // Ask and AI shows only where AI alerts are set up, and Demo state only on
  // the demo site; every other row is always there, in this order.
  const OPTIONAL = new Set(["Ask and AI", "Demo state"]);
  for (const [title, rows] of GROUPS) {
    const titles = page.getByRole("region", { name: title, exact: true }).locator(".settings-section-title");
    const shown = await titles.allTextContents();
    const expected = [...rows, ...(title === "Ask and the app" ? ["Demo state"] : [])].filter((row) => !OPTIONAL.has(row) || shown.includes(row));
    await expect(titles).toHaveText(expected);
  }
  // Every row is in a group: none is left in a list of its own.
  const allRows = await page.locator(".settings-section-title").count();
  const grouped = await page.locator("[data-settings-group] .settings-section-title").count();
  expect(grouped).toBe(allRows);
  // A row that needs a look shows its chip inside Things to check, never in
  // another group.
  const checks = page.getByRole("region", { name: "Things to check", exact: true });
  await expect(checks.locator(".settings-section-value").filter({ hasText: /to (check|pair)/ }).first()).toBeVisible();
  for (const [title] of GROUPS.filter(([name]) => name !== "Things to check")) {
    await expect(page.getByRole("region", { name: title, exact: true }).locator(".settings-section-value").filter({ hasText: /\bto (check|pair)\b/ })).toHaveCount(0);
  }
  // A group's rows still open in place.
  const people = checks.page().getByRole("button", { name: /^People/ });
  await people.click();
  await expect(people).toHaveAttribute("aria-expanded", "true");
});
