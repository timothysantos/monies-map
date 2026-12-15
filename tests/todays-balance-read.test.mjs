// The Imports page's account check carries each account's balance as of
// today (DOMAIN.md "Today's Balance"): the opening balance plus every
// counted entry cleared up to today, in the app's own sign (a card's amount
// owed is minus). It comes from the per-day ledger fold loadAccounts already
// reads, so it costs no extra read.
import assert from "node:assert/strict";
import test from "node:test";

import { createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { loadAccounts } from "../src/domain/app-repository-settings.ts";
import { buildImportsPageDto } from "../src/domain/pages/imports-page.ts";
import { todayInAppTimeZone } from "../src/lib/app-calendar.ts";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

async function insertEntry(db, account, { id, date, amountMinor, entryType = "expense" }) {
  await db.prepare(`
    INSERT INTO transactions (id, household_id, account_id, transaction_date, description, amount_minor, entry_type, bank_certification_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'provisional')
  `).bind(id, account.household_id, account.id, date, `Test ${id}`, amountMinor, entryType).run();
}

async function activeAccount(db, kind) {
  const [account] = await rows(db, "SELECT id, household_id FROM accounts WHERE account_kind = ? AND is_active = 1 ORDER BY id LIMIT 1", kind);
  return account;
}

test("today's balance counts entries up to today and leaves out a future-dated one, for a card and a bank account", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const card = await activeAccount(db, "credit_card");
  const bank = await activeAccount(db, "bank");
  const today = "2030-06-15";

  const before = await loadAccounts(db, { balanceOn: today });
  const cardBefore = before.find((account) => account.id === card.id).balanceOnDateMinor;
  const bankBefore = before.find((account) => account.id === bank.id).balanceOnDateMinor;
  assert.equal(typeof cardBefore, "number");
  assert.equal(typeof bankBefore, "number");

  await insertEntry(db, card, { id: "t-card-today", date: today, amountMinor: 1250 });
  await insertEntry(db, card, { id: "t-card-later", date: "2030-06-16", amountMinor: 9900 });
  await insertEntry(db, bank, { id: "t-bank-today", date: today, amountMinor: 30000, entryType: "income" });
  await insertEntry(db, bank, { id: "t-bank-later", date: "2031-01-01", amountMinor: 7700 });

  const after = await loadAccounts(db, { balanceOn: today });
  const cardAfter = after.find((account) => account.id === card.id);
  const bankAfter = after.find((account) => account.id === bank.id);
  // A card purchase today makes the amount owed bigger: more minus.
  assert.equal(cardAfter.balanceOnDateMinor, cardBefore - 1250);
  assert.equal(bankAfter.balanceOnDateMinor, bankBefore + 30000);
  // The all-time balance does count the future-dated entries.
  assert.equal(cardAfter.balanceMinor, cardAfter.balanceOnDateMinor - 9900);
  assert.equal(bankAfter.balanceMinor, bankAfter.balanceOnDateMinor - 7700);
});

test("negative: without a day asked for, accounts carry no today's balance (other pages' payloads are unchanged)", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const accounts = await loadAccounts(db);
  assert.ok(accounts.length > 0);
  assert.ok(accounts.every((account) => !("balanceOnDateMinor" in account)));
});

test("the Imports page's account check carries today's balance for each account", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const card = await activeAccount(db, "credit_card");
  await insertEntry(db, card, { id: "t-card-future", date: "2099-01-01", amountMinor: 123456 });
  const { importsPage } = await buildImportsPageDto(db);
  const expected = (await loadAccounts(db, { balanceOn: todayInAppTimeZone() })).find((account) => account.id === card.id).balanceOnDateMinor;
  const check = importsPage.importInbox.accountChecks.find((item) => item.accountId === card.id);
  assert.equal(check.todayBalanceMinor, expected);
  assert.ok(importsPage.importInbox.accountChecks.every((item) => Number.isInteger(item.todayBalanceMinor)));
});
