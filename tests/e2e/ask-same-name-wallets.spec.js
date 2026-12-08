import { devices, expect, test } from "@playwright/test";

import { expectFits } from "./fit-check";
import { postJson, reseedDemo } from "./helpers";

// Two wallets with one name (production, 2026-12-08): a "UOB One" for each
// person. Ask used to leave the wallet off, say it could not find "UOB One",
// then ask "Which wallet was it?" with two chips that both read "UOB One"; a
// tap sent "UOB One" again, the question came back for ever and Save never
// showed, even after the wallet was picked on the card. The model is stubbed
// as in ask-ai-turn.spec.js: the real Worker checks its answer.

const iPhone = devices["iPhone 12 Pro"].viewport;
const MONTH = "2026-04";
const TEXT = "I paid Shok 15.75 by PayNow from UOB One today for aquarium tickets";
const DRAFT = { action: "draft_entry", entry: { type: "expense", description: "Shok aquarium tickets", amount: "15.75", date: "today", wallet: "UOB One" } };

async function stubModel(page, replies) {
  const seen = [];
  await page.route("**/api/ask/turn", async (route) => {
    seen.push(route.request().postDataJSON());
    const reply = replies.shift();
    const headers = { ...route.request().headers() };
    if (reply) headers["x-ask-turn-test-reply"] = JSON.stringify(reply);
    await route.fulfill({ response: await route.fetch({ headers }) });
  });
  return seen;
}

async function send(page, text) {
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill(text);
  await message.press("Enter");
}

// The fit check reads the chip row, the part this changes (the longer
// "UOB One - Joyce" labels); the card above it is unchanged and is still
// scrolling into place when the reply lands.
const CHIP_ROW = { root: ".ask-chips" };
const saveButton = (page) => page.getByRole("button", { name: "Save", exact: true });
const chips = (page) => page.locator(".ask-chips");

test.describe("Ask, two wallets with one name", () => {
  test.use({ viewport: iPhone });

  let joyceUobOne = "";
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    await page.goto("/");
    await reseedDemo(page);
    // The demo has Tim's UOB One; Joyce gets one with the same name.
    const made = await postJson(page, "/api/accounts/create", { name: "UOB One", institution: "UOB", kind: "bank", ownerPersonId: "person-joyce" });
    joyceUobOne = made.accountId;
  });

  test("the owner's message in Tim's view: his own UOB One is drafted, Ask says which, Save is there and saves on his wallet", async ({ page }) => {
    await stubModel(page, [DRAFT]);
    await page.goto(`/ask?month=${MONTH}&view=person-tim`);
    await send(page, TEXT);
    await expect(page.locator('[data-ask-card="draft"]')).toBeVisible();
    await expect(page.getByText('Two wallets are called "UOB One". I used UOB One - Tim.')).toBeVisible();
    // No wallet question, and nothing that hides Save.
    await expect(page.locator(".ask-question")).toHaveCount(0);
    await expect(page.getByText("I couldn't find a wallet")).toHaveCount(0);
    await expect(saveButton(page)).toBeVisible();
    await page.getByText('Two wallets are called "UOB One". I used UOB One - Tim.').scrollIntoViewIfNeeded();
    await page.screenshot({ path: "test-results/ask-same-name-own-wallet.png", fullPage: false });
    await expectFits(page, CHIP_ROW);

    const created = page.waitForRequest((request) => request.url().includes("/api/entries/create"));
    await saveButton(page).click();
    expect((await created).postDataJSON().accountId).toBe("acct-uob-one");
    await expect(page.locator('[data-ask-card="saved"]')).toBeVisible();
  });

  test("household view: the two chips read apart, a tap names that wallet and does not ask again, and Save shows", async ({ page }) => {
    // The second answer is the model repeating the chip without its owner.
    const seen = await stubModel(page, [DRAFT, { action: "edit_draft", entry: { wallet: "UOB One" } }]);
    await page.goto(`/ask?month=${MONTH}&view=household`);
    await send(page, TEXT);
    await expect(page.locator('[data-ask-card="draft"]')).toBeVisible();
    await expect(chips(page).getByRole("button", { name: "On UOB One - Tim", exact: true })).toBeVisible();
    const hers = chips(page).getByRole("button", { name: "On UOB One - Joyce", exact: true });
    await expect(hers).toBeVisible();
    await expect(saveButton(page)).toHaveCount(0);
    await page.screenshot({ path: "test-results/ask-same-name-chips.png", fullPage: false });
    await expectFits(page, CHIP_ROW);
    for (const size of [{ width: 320, height: 568 }, { width: 375, height: 557 }]) {
      await page.setViewportSize(size);
      await expectFits(page, CHIP_ROW);
    }
    await page.setViewportSize(iPhone);

    await hers.click();
    await expect.poll(() => seen.length).toBe(2);
    expect(seen[1].text).toBe("On UOB One - Joyce");
    // Answered: no question comes back, and the card can be saved.
    await expect(page.locator(".ask-question")).toHaveCount(0);
    await expect(saveButton(page)).toBeVisible();
    const created = page.waitForRequest((request) => request.url().includes("/api/entries/create"));
    await saveButton(page).click();
    expect((await created).postDataJSON().accountId).toBe(joyceUobOne);
  });

  test("picking the wallet on the card answers the wallet question: the chips go and Save shows", async ({ page }) => {
    await stubModel(page, [DRAFT]);
    await page.goto(`/ask?month=${MONTH}&view=household`);
    await send(page, TEXT);
    await expect(chips(page).getByRole("button", { name: "On UOB One - Joyce", exact: true })).toBeVisible();
    await expect(saveButton(page)).toHaveCount(0);

    await page.locator('[data-ask-row="wallet"]').click();
    await page.getByRole("dialog").getByText("UOB One - Joyce", { exact: true }).click();
    await expect(page.locator('[data-ask-row="wallet"]')).toContainText("UOB One");
    await expect(chips(page).getByRole("button", { name: /^On UOB One/ })).toHaveCount(0);
    await expect(page.locator(".ask-question")).toHaveCount(0);
    await expect(saveButton(page)).toBeVisible();
    await page.screenshot({ path: "test-results/ask-same-name-picked-by-hand.png", fullPage: false });
    const created = page.waitForRequest((request) => request.url().includes("/api/entries/create"));
    await saveButton(page).click();
    expect((await created).postDataJSON().accountId).toBe(joyceUobOne);
  });

  test("negative: picking another row on the card leaves the wallet question up", async ({ page }) => {
    await stubModel(page, [DRAFT]);
    await page.goto(`/ask?month=${MONTH}&view=household`);
    await send(page, TEXT);
    const hers = chips(page).getByRole("button", { name: "On UOB One - Joyce", exact: true });
    await expect(hers).toBeVisible();
    await page.locator('[data-ask-row="category"]').click();
    await page.getByRole("dialog").getByText("Groceries", { exact: true }).click();
    await expect(hers).toBeVisible();
    await expect(saveButton(page)).toHaveCount(0);
  });

  test("with AI off: Tim's view drafts his own UOB One; the household view asks with two chips that read apart, and a tap picks that wallet", async ({ page }) => {
    await page.goto(`/ask?month=${MONTH}&view=person-tim`);
    await send(page, TEXT);
    await expect(page.locator('[data-ask-card="draft"]')).toBeVisible();
    await expect(page.locator('[data-ask-row="wallet"]')).toContainText("UOB One");
    await expect(saveButton(page)).toBeVisible();
    const mine = page.waitForRequest((request) => request.url().includes("/api/entries/create"));
    await saveButton(page).click();
    expect((await mine).postDataJSON().accountId).toBe("acct-uob-one");

    await page.goto(`/ask?month=${MONTH}&view=household`);
    await send(page, TEXT);
    await expect(page.locator('[data-ask-card="draft"]')).toBeVisible();
    await expect(chips(page).getByRole("button", { name: "UOB One - Tim", exact: true })).toBeVisible();
    await page.screenshot({ path: "test-results/ask-same-name-rules-chips.png", fullPage: false });
    await chips(page).getByRole("button", { name: "UOB One - Joyce", exact: true }).click();
    await expect(saveButton(page)).toBeVisible();
    const hers = page.waitForRequest((request) => request.url().includes("/api/entries/create"));
    await saveButton(page).click();
    expect((await hers).postDataJSON().accountId).toBe(joyceUobOne);
  });
});
