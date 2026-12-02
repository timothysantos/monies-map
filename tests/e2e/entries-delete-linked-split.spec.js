import { expect, test } from "@playwright/test";

import { loadEntriesPage, postJson, reseedDemo } from "./helpers";
import { expectFits } from "./fit-check";

// Deleting an entry that is also in Splits (owner, 2026-12-02): the in-app
// delete dialog asks "Remove it from Splits too?" with Remove from both
// (primary), Keep it in Splits and Cancel. A settled split offers only Keep
// it in Splits. An entry in no split gets today's "Delete entry?".
// DELETE_DIALOG_SHOTS=<dir> saves the dialogs as PNGs for the owner.

const MONTH = "2026-05";
const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 375, height: 667 };
const SHOTS = process.env.DELETE_DIALOG_SHOTS ?? "";

async function linkedEntry(page, description, splitGroupId = "split-group-okaeri") {
  const { entryId } = await postJson(page, "/api/entries/create", {
    date: `${MONTH}-24`,
    description,
    accountName: "UOB One",
    categoryName: "Groceries",
    amountMinor: 6_000,
    entryType: "expense",
    ownershipType: "direct",
    ownerName: "Tim"
  });
  const { splitExpenseId } = await postJson(page, "/api/splits/expenses/from-entry", { entryId, splitGroupId });
  return { entryId, splitExpenseId };
}

async function openDeleteDialog(page, entryId, description, { phone }) {
  if (phone) {
    await page.goto(`/entries?view=person-tim&month=${MONTH}&editing_entry=${entryId}`);
    const sheet = page.locator('.entry-mobile-sheet[aria-label="Edit entry"]');
    await expect(sheet).toBeVisible({ timeout: 60_000 });
    await sheet.getByRole("button", { name: "Delete entry" }).click();
  } else {
    await page.goto(`/entries?view=person-tim&month=${MONTH}`);
    await page.locator(".entry-row").filter({ hasText: description }).first().click();
    await page.getByRole("button", { name: "Delete entry" }).click();
  }
  const dialog = page.getByRole("dialog", { name: "Delete entry?" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function entryExists(page, entryId) {
  const payload = await loadEntriesPage(page, { view: "person-tim", month: MONTH });
  return payload.monthPage.entries.some((entry) => entry.id === entryId);
}

for (const layout of ["desktop", "phone"]) {
  const phone = layout === "phone";

  test.describe(`deleting an entry that is in Splits (${layout})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(phone ? PHONE : DESKTOP);
      await reseedDemo(page);
    });

    test("asks about the split; Remove from both deletes the entry and its split in one request", async ({ page }) => {
      const description = `Okaeri groceries ${layout} ${Date.now()}`;
      const { entryId, splitExpenseId } = await linkedEntry(page, description);
      const browserDialogs = [];
      page.on("dialog", (dialog) => {
        browserDialogs.push(dialog.type());
        void dialog.dismiss();
      });
      const deleteBodies = [];
      page.on("request", (request) => {
        if (request.url().includes("/api/entries/delete")) deleteBodies.push(request.postDataJSON());
      });

      const dialog = await openDeleteDialog(page, entryId, description, { phone });
      await expect(dialog.locator(".lsd-note")).toHaveText("This entry is also in Splits (Okaeri, half each). Remove it from Splits too?");
      const buttons = dialog.locator(".lsd-bottom button");
      await expect(buttons).toHaveText(["Cancel", "Keep it in Splits", "Remove from both"]);
      // Remove from both is the highlighted choice.
      await expect(dialog.getByRole("button", { name: "Remove from both" })).toHaveClass(/lsd-primary/);
      // It fits every phone size, and no label is cut: every button shows
      // all of its words.
      const sizes = phone ? [{ width: 320, height: 568 }, { width: 375, height: 557 }, { width: 390, height: 844 }, PHONE] : [DESKTOP];
      for (const size of sizes) {
        await page.setViewportSize(size);
        if (phone) await expectFits(page, { root: ".entry-delete-dialog" });
        const cut = await buttons.evaluateAll((nodes) => nodes
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.textContent));
        expect(cut, `${size.width}x${size.height}`).toEqual([]);
        if (size.width === 320) await shot(page, "phone-320-open-split");
      }
      await shot(page, `${layout}-open-split`);

      // Cancel deletes nothing.
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      expect(deleteBodies).toEqual([]);

      const again = await openDeleteDialog(page, entryId, description, { phone });
      const deleted = page.waitForResponse((response) => response.url().includes("/api/entries/delete"));
      await again.getByRole("button", { name: "Remove from both" }).click();
      const response = await deleted;
      expect(response.ok()).toBe(true);
      expect(await response.json()).toMatchObject({ ok: true, deleted: true, splitRemoved: true });
      await expect(again).toHaveCount(0);
      expect(deleteBodies).toEqual([{ entryId, withLinkedSplit: true }]);
      expect(browserDialogs).toEqual([]);
      await expect.poll(() => entryExists(page, entryId)).toBe(false);
      // The split left the open activity for Splits activity history.
      const { splitsPage } = await (await page.request.get(`/api/splits-page?view=person-tim&month=${MONTH}`)).json();
      expect(splitsPage.activity.some((item) => item.id === splitExpenseId)).toBe(false);
      expect(splitsPage.activityHistory.filter((item) => item.recordId === splitExpenseId).map((item) => [item.action, item.groupName]))
        .toEqual([["deleted", "Okaeri"]]);
    });

    test("Keep it in Splits deletes only the entry", async ({ page }) => {
      const description = `Okaeri lamp ${layout} ${Date.now()}`;
      const { entryId, splitExpenseId } = await linkedEntry(page, description);
      const deleteBodies = [];
      page.on("request", (request) => {
        if (request.url().includes("/api/entries/delete")) deleteBodies.push(request.postDataJSON());
      });

      const dialog = await openDeleteDialog(page, entryId, description, { phone });
      const deleted = page.waitForResponse((response) => response.url().includes("/api/entries/delete") && response.ok());
      await dialog.getByRole("button", { name: "Keep it in Splits" }).click();
      expect(await (await deleted).json()).not.toHaveProperty("splitRemoved");
      expect(deleteBodies).toEqual([{ entryId }]);
      await expect.poll(() => entryExists(page, entryId)).toBe(false);
      // The split is still on Splits, no longer linked to an entry.
      const { splitsPage } = await (await page.request.get(`/api/splits-page?view=person-tim&month=${MONTH}`)).json();
      const kept = splitsPage.activity.find((item) => item.id === splitExpenseId);
      expect({ groupName: kept?.groupName, totalAmountMinor: kept?.totalAmountMinor, linkedTransactionId: kept?.linkedTransactionId })
        .toEqual({ groupName: "Okaeri", totalAmountMinor: 6_000, linkedTransactionId: undefined });
    });

    test("a settled split offers only Keep it in Splits", async ({ page }) => {
      const description = `Settled dinner ${layout} ${Date.now()}`;
      const { entryId } = await linkedEntry(page, description, null);
      await postJson(page, "/api/splits/checkpoints/create", { viewerPersonId: "person-tim", date: `${MONTH}-28`, currency: "SGD" });
      const deleteBodies = [];
      page.on("request", (request) => {
        if (request.url().includes("/api/entries/delete")) deleteBodies.push(request.postDataJSON());
      });

      const dialog = await openDeleteDialog(page, entryId, description, { phone });
      await expect(dialog.locator(".lsd-note")).toHaveText("This entry is also in Splits (half each), and that split is already settled. Deleting the entry keeps the split in Splits, so the settled balance does not change.");
      await expect(dialog.locator(".lsd-bottom button")).toHaveText(["Cancel", "Keep it in Splits"]);
      await expect(dialog.getByRole("button", { name: "Remove from both" })).toHaveCount(0);
      if (phone) await expectFits(page, { root: ".entry-delete-dialog" });
      await shot(page, `${layout}-settled-split`);

      const deleted = page.waitForResponse((response) => response.url().includes("/api/entries/delete") && response.ok());
      await dialog.getByRole("button", { name: "Keep it in Splits" }).click();
      await deleted;
      expect(deleteBodies).toEqual([{ entryId }]);
      await expect.poll(() => entryExists(page, entryId)).toBe(false);
    });

    test("an entry in no split gets today's dialog, with no split read", async ({ page }) => {
      const description = `Just mine ${layout} ${Date.now()}`;
      const { entryId } = await postJson(page, "/api/entries/create", {
        date: `${MONTH}-24`, description, accountName: "UOB One", categoryName: "Groceries",
        amountMinor: 1_500, entryType: "expense", ownershipType: "direct", ownerName: "Tim"
      });
      let splitReads = 0;
      page.on("request", (request) => {
        if (request.url().includes("/api/entries/linked-split")) splitReads += 1;
      });

      const dialog = await openDeleteDialog(page, entryId, description, { phone });
      await expect(dialog.locator(".lsd-note")).toHaveText("This removes the ledger entry.");
      await expect(dialog.locator(".lsd-bottom button")).toHaveText(["Cancel", "Delete entry"]);
      await shot(page, `${layout}-no-split`);
      expect(splitReads).toBe(0);
    });
  });
}
