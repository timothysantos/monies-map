import { expect, test } from "@playwright/test";

import { gotoPageAfterApi, postJson, reseedDemo } from "./helpers";

test("entries search filters visible rows and preserves the query in the URL", async ({ page }) => {
  const month = "2026-06";
  const targetDescription = `Playwright search FairPrice ${Date.now()}`;
  const otherDescription = `Playwright search Grab ${Date.now()}`;

  await reseedDemo(page);
  await postJson(page, "/api/entries/create", {
    date: `${month}-12`,
    description: targetDescription,
    accountName: "UOB One",
    categoryName: "Groceries",
    amountMinor: 4280,
    entryType: "expense",
    ownershipType: "direct",
    ownerName: "Tim",
    note: "weekly shop"
  });
  await postJson(page, "/api/entries/create", {
    date: `${month}-12`,
    description: otherDescription,
    accountName: "UOB One",
    categoryName: "Taxi",
    amountMinor: 1890,
    entryType: "expense",
    ownershipType: "direct",
    ownerName: "Tim",
    note: "airport"
  });

  await gotoPageAfterApi(
    page,
    `/entries?view=person-tim&month=${month}`,
    "/api/entries-page",
    () => page.locator(".entry-row").filter({ hasText: targetDescription }).first()
  );

  await expect(page.locator(".entry-row").filter({ hasText: targetDescription })).toHaveCount(1);
  await expect(page.locator(".entry-row").filter({ hasText: otherDescription })).toHaveCount(1);

  await page.getByRole("combobox", { name: "Search" }).fill("fairprice 42.80");

  await expect(page.locator(".entry-row").filter({ hasText: targetDescription })).toHaveCount(1);
  await expect(page.locator(".entry-row").filter({ hasText: otherDescription })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("entry_search")).toBe("fairprice 42.80");
});

// The search box shows what was typed at once, while the URL (which holds
// the query) catches up: typed quickly right after the page loads, no key
// is lost, a space between words stays, and Reset filters still empties it.
test("entries search keeps every key typed quickly right after the page loads", async ({ page }) => {
  await reseedDemo(page);
  await gotoPageAfterApi(page, "/entries?view=person-tim&month=2026-05", "/api/entries-page", () => page.locator(".entry-row").first());
  const search = page.getByRole("combobox", { name: "Search" });
  await search.click();
  await page.keyboard.type("food court");
  await expect(search).toHaveValue("food court");
  await expect.poll(() => new URL(page.url()).searchParams.get("entry_search")).toBe("food court");
  // A space typed last stays in the box (the URL keeps the trimmed words).
  await page.keyboard.type(" 2");
  await expect(search).toHaveValue("food court 2");
  await expect.poll(() => new URL(page.url()).searchParams.get("entry_search")).toBe("food court 2");
  // A change from outside the box still shows in it.
  await page.getByRole("button", { name: "Reset filters" }).first().click();
  await expect(search).toHaveValue("");
  expect(new URL(page.url()).searchParams.get("entry_search")).toBeNull();
});

// The phone's one search is at the top of Entries since 2026-12-18 ("every
// screen opens on its answer"), not in the View and scope sheet: its icon
// and field share one line, and its label is for screen readers.
test("entries mobile search sits at the top with its icon and field on one line", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await reseedDemo(page);

  await gotoPageAfterApi(
    page,
    "/entries?view=person-tim&month=2026-06",
    "/api/entries-page",
    () => page.locator(".mobile-context-sticky-wrap")
  );

  const control = page.locator(".entries-search-row .search-filter-control");
  const [iconBox, inputBox] = await Promise.all([control.locator("svg").first().boundingBox(), control.locator("input").boundingBox()]);
  expect(Math.abs((iconBox.y + iconBox.height / 2) - (inputBox.y + inputBox.height / 2))).toBeLessThanOrEqual(8);
  await expect(page.getByRole("combobox", { name: "Search" })).toBeInViewport();
  await page.locator(".mobile-context-trigger").click();
  await expect(page.locator(".mobile-context-dialog")).toBeVisible();
  await expect(page.locator(".mobile-context-dialog .search-filter")).toHaveCount(0);
});

test("splits search filters activity and preserves the query in the URL", async ({ page }) => {
  const month = "2026-06";
  const targetDescription = `Playwright split search Din Tai Fung ${Date.now()}`;
  const otherDescription = `Playwright split search Groceries ${Date.now()}`;

  await reseedDemo(page);
  await postJson(page, "/api/splits/expenses/create", {
    date: `${month}-12`,
    description: targetDescription,
    categoryName: "Food & Drinks",
    payerPersonName: "Joyce",
    amountMinor: 8880,
    groupId: null,
    note: "birthday dinner"
  });
  await postJson(page, "/api/splits/expenses/create", {
    date: `${month}-12`,
    description: otherDescription,
    categoryName: "Groceries",
    payerPersonName: "Joyce",
    amountMinor: 3210,
    groupId: null,
    note: "weekly shop"
  });

  await gotoPageAfterApi(
    page,
    `/splits?view=person-tim&month=${month}&split_group=split-group-none`,
    "/api/splits-page",
    () => page.locator(".split-activity-card").filter({ hasText: targetDescription }).first()
  );

  await expect(page.locator(".split-activity-card").filter({ hasText: targetDescription })).toHaveCount(1);
  await expect(page.locator(".split-activity-card").filter({ hasText: otherDescription })).toHaveCount(1);

  await page.getByRole("combobox", { name: "Search" }).fill("din 88.80");

  await expect(page.locator(".split-activity-card").filter({ hasText: targetDescription })).toHaveCount(1);
  await expect(page.locator(".split-activity-card").filter({ hasText: otherDescription })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("split_search")).toBe("din 88.80");
});

test("manual split rows keep delete inside the editor", async ({ page }) => {
  const month = "2026-06";
  const description = `Playwright manual split delete ${Date.now()}`;

  await reseedDemo(page);
  await postJson(page, "/api/splits/expenses/create", {
    date: `${month}-12`,
    description,
    categoryName: "Food & Drinks",
    payerPersonName: "Joyce",
    amountMinor: 8880,
    groupId: null,
    note: "duplicate manual split"
  });

  await gotoPageAfterApi(
    page,
    `/splits?view=person-tim&month=${month}&split_group=split-group-none`,
    "/api/splits-page",
    () => page.locator(".split-activity-card").filter({ hasText: description }).first()
  );

  const row = page.locator(".split-activity-card").filter({ hasText: description }).first();
  await expect(row).toContainText("Manual split");
  await expect(row.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await row.click();

  const editor = page.locator(".split-inline-editor-card");
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("textbox", { name: "Description" })).toHaveValue(description);
  await editor.getByRole("button", { name: "Delete", exact: true }).click();

  const deleteDialog = page.locator(".split-delete-dialog");
  await expect(deleteDialog).toBeVisible();
  await expect(deleteDialog).toContainText(description);
  await deleteDialog.getByRole("button", { name: "Delete split row" }).click();

  await expect(deleteDialog).toBeHidden();
  await expect(page.locator(".split-activity-card").filter({ hasText: description })).toHaveCount(0);
});

test("mobile split editor can delete an existing manual split", async ({ page }) => {
  const month = "2026-06";
  const description = `Playwright mobile manual split delete ${Date.now()}`;

  await page.setViewportSize({ width: 390, height: 844 });
  await reseedDemo(page);
  await postJson(page, "/api/splits/expenses/create", {
    date: `${month}-12`,
    description,
    categoryName: "Food & Drinks",
    payerPersonName: "Joyce",
    amountMinor: 7250,
    groupId: null,
    note: "mobile duplicate manual split"
  });

  await gotoPageAfterApi(
    page,
    `/splits?view=person-tim&month=${month}&split_group=split-group-none`,
    "/api/splits-page",
    () => page.locator(".split-activity-card").filter({ hasText: description }).first()
  );

  await page.locator(".split-activity-card").filter({ hasText: description }).first().click();
  const editDialog = page.locator(".split-dialog-content").filter({ hasText: "Edit split" });
  await expect(editDialog).toBeVisible();
  await editDialog.getByRole("button", { name: "Delete" }).click();

  const deleteDialog = page.locator(".split-delete-dialog");
  await expect(deleteDialog).toBeVisible();
  await deleteDialog.getByRole("button", { name: "Delete split row" }).click();

  await expect(deleteDialog).toBeHidden();
  await expect(page.locator(".split-activity-card").filter({ hasText: description })).toHaveCount(0);
});

test("splits search is its own field under the lead card on desktop and mobile", async ({ page }) => {
  await reseedDemo(page);

  await gotoPageAfterApi(
    page,
    "/splits?view=person-tim&month=2026-06&split_group=split-group-none",
    "/api/splits-page",
    () => page.locator(".splits-search")
  );

  async function expectSearchUnderLead() {
    const search = page.locator(".splits-search");
    await expect(search).toBeVisible();
    const [leadBox, searchBox, labelBox, iconBox, inputBox] = await Promise.all([
      page.locator(".splits-lead").boundingBox(),
      search.boundingBox(),
      search.locator(".entries-filter-label").boundingBox(),
      search.locator(".search-filter-control svg").first().boundingBox(),
      search.locator("input").boundingBox()
    ]);
    // Under the card and as wide as it, not a strip beside other controls.
    expect(searchBox.y).toBeGreaterThanOrEqual(leadBox.y + leadBox.height - 1);
    expect(Math.abs(searchBox.width - leadBox.width)).toBeLessThanOrEqual(2);
    // The label stays for assistive tech but takes no room; the icon sits left of the field.
    expect(labelBox.width).toBeLessThanOrEqual(1);
    expect(iconBox.x).toBeLessThan(inputBox.x + 24);
    expect(Math.abs((iconBox.y + iconBox.height / 2) - (inputBox.y + inputBox.height / 2))).toBeLessThanOrEqual(8);
  }

  // Named for what it searches, and still found by its label.
  await expect(page.getByRole("combobox", { name: "Search" })).toHaveAttribute("placeholder", "Search Non-group expenses");
  await expectSearchUnderLead();
  await expect(page.locator(".split-search-bar")).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expectSearchUnderLead();
});
