import { expect, test } from "@playwright/test";
import { expectFits } from "./fit-check.js";
import { postJson, reseedDemo } from "./helpers";

test("stale import banner opens Imports and FAQ remains reachable", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      pageErrors.push(message.text());
    }
  });

  await reseedDemo(page);
  await page.goto("/summary?view=household&month=2026-08&summary_start=2025-09&summary_end=2026-08", {
    waitUntil: "domcontentloaded"
  });

  await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open import inbox" })).toBeVisible();

  await page.getByRole("button", { name: "Open import inbox" }).click();
  await expect(page).toHaveURL(/\/imports\?/);
  await expect(page.getByRole("heading", { name: "Imports", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Import inbox", exact: true })).toBeVisible();

  const firstInboxOwner = page.locator(".import-inbox-owner-group").first();
  await expect(firstInboxOwner.locator(".import-inbox-owner-label")).toHaveText(/\S/);
  await expect(firstInboxOwner.locator(".import-inbox-file-row").first()).toContainText(/\(\d{4}-\d{2}\)/);

  await page.getByRole("link", { name: "FAQ", exact: true }).click();
  await expect(page).toHaveURL(/\/faq\?/);
  await expect(page.getByRole("heading", { name: "FAQ", exact: true })).toBeVisible();

  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
});

test("Summary and Month reuse the optional import-banner warmup instead of refetching Imports", async ({ page }) => {
  await reseedDemo(page);
  const importsPageRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/imports-page") {
      importsPageRequests.push(request);
    }
  });

  const importsPageReady = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/imports-page" && response.ok(),
    { timeout: 10_000 }
  );
  await page.goto("/summary?view=household&month=2026-08&summary_start=2025-09&summary_end=2026-08", {
    waitUntil: "domcontentloaded"
  });
  await expect(page.getByRole("heading", { name: "Summary", exact: true })).toBeVisible();
  await importsPageReady;

  // A month picked in the Summary tab's month row is the Month page.
  await page.getByRole("group", { name: "Month" }).getByRole("button").nth(1).click();
  await expect(page.getByRole("heading", { name: "Month", exact: true })).toBeVisible();
  await page.waitForTimeout(1_500);

  expect(importsPageRequests).toHaveLength(1);
});

// Which statements are missing (DOMAIN.md "Statement Schedule"): cards saved
// relative to today in Singapore, so the lines hold on any day. One with a
// month missing between saved statements, one with no statement for months,
// one up to date, and (on days 2 to 26) one whose statement has closed but is
// not out yet. Dates only: with money hidden the lines read the same.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const NEXT_LINE = /^Next statement around \d{1,2} [A-Z][a-z]{2}$/;

function singaporeToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function shiftMonth(month, count) {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function monthWord(month, today) {
  const name = MONTHS[Number(month.slice(5, 7)) - 1];
  return month.slice(0, 4) === today.slice(0, 4) ? name : `${name} ${month.slice(0, 4)}`;
}

async function seedScheduleCards(page) {
  await reseedDemo(page);
  const today = singaporeToday();
  const thisMonth = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  const card = async (name, statements) => {
    const { accountId } = await postJson(page, "/api/accounts/create", {
      name, institution: "Test Bank", kind: "credit_card", currency: "SGD", openingBalanceMinor: 0, ownerPersonId: "person-tim", isJoint: false
    });
    for (const [checkpointMonth, statementEndDate] of statements) {
      await postJson(page, "/api/accounts/reconcile", {
        accountId, checkpointMonth, statementStartDate: `${statementEndDate.slice(0, 8)}01`, statementEndDate, statementBalanceMinor: 0
      });
    }
  };
  // Saved two months ago and this month (closing today): last month is a gap.
  await card("Gap Test Card", [[shiftMonth(thisMonth, -2), `${shiftMonth(thisMonth, -2)}-10`], [thisMonth, today]]);
  // Closing on the 1st, last saved five months ago: one is out on the 4th of each month since.
  await card("Overdue Test Card", [[shiftMonth(thisMonth, -6), `${shiftMonth(thisMonth, -6)}-01`], [shiftMonth(thisMonth, -5), `${shiftMonth(thisMonth, -5)}-01`]]);
  await card("Current Test Card", [[thisMonth, today]]);
  const notOutYet = day >= 2 && day <= 26;
  if (notOutYet) {
    // Closing on yesterday's day: this month's closed yesterday and is out in two days.
    await card("Not Out Test Card", [[shiftMonth(thisMonth, -1), `${shiftMonth(thisMonth, -1)}-${String(day - 1).padStart(2, "0")}`]]);
  }
  const overdueTo = day >= 4 ? thisMonth : shiftMonth(thisMonth, -1);
  const overdueCount = day >= 4 ? 5 : 4;
  return {
    notOutYet,
    gap: `${monthWord(shiftMonth(thisMonth, -1), today)} is missing, between the ${monthWord(shiftMonth(thisMonth, -2), today)} and ${monthWord(thisMonth, today)} statements.`,
    overdue: `No statement since ${monthWord(shiftMonth(thisMonth, -5), today)}: ${overdueCount} missing, ${monthWord(shiftMonth(thisMonth, -4), today)} to ${monthWord(overdueTo, today)}.`,
    overdueCount,
    cameOut: new RegExp(`^The ${monthWord(overdueTo, today)} one came out around 4 [A-Z][a-z]{2}$`),
    notOut: new RegExp(`^${MONTHS[Number(thisMonth.slice(5, 7)) - 1]}'s statement is not out yet\\. Expected around ${day + 2} [A-Z][a-z]{2}$`)
  };
}

for (const size of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`at ${size.width}px the account check says which statements are missing and when the next is expected`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(size);
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "false"));
    const expected = await seedScheduleCards(page);
    await page.goto("/imports?view=household");
    const inbox = page.locator(".import-inbox-section");
    await expect(inbox).toBeVisible({ timeout: 30_000 });
    const toggle = inbox.locator(".import-inbox-fold-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click();
    }
    const check = inbox.locator(".import-account-check");
    await expect(check).toHaveAttribute("open", "");
    await expect(check.locator("summary")).toContainText(/ · \d+ statements missing$/);
    const row = (name) => check.locator(".import-account-check-row").filter({ hasText: name });
    const lines = (name) => row(name).locator(".import-account-check-statements p");

    await expect(row("Gap Test Card").locator(".lsd-chip.is-butter")).toHaveText("1 missing");
    await expect(lines("Gap Test Card")).toHaveText([expected.gap, NEXT_LINE]);

    await expect(row("Overdue Test Card").locator(".lsd-chip.is-rose")).toHaveText(`${expected.overdueCount} missing`);
    await expect(lines("Overdue Test Card")).toHaveText([expected.overdue, expected.cameOut]);
    await expect(row("Overdue Test Card")).not.toContainText("Still to bring in");

    // Up to date: when the next one is expected, and no chip.
    await expect(lines("Current Test Card")).toHaveText([NEXT_LINE]);
    await expect(row("Current Test Card").locator(".lsd-chip")).toHaveCount(0);

    if (expected.notOutYet) {
      await expect(lines("Not Out Test Card")).toHaveText([expected.notOut]);
      await expect(row("Not Out Test Card").locator(".lsd-chip")).toHaveCount(0);
    }
    expect((await check.locator(".import-account-check-statements").allInnerTexts()).join("\n")).not.toContain("$");
    if (size.width < 760) {
      await expectFits(page, { root: ".import-account-check" });
    }
  });
}
