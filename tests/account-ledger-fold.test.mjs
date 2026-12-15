// The import preview builds its accounts from the ledger it already read
// (loadAccounts' ledgerRows) instead of two more full ledger reads. The
// accounts must come out the same, field for field: balances, latest dates,
// unresolved transfers and every statement checkpoint's computed balance.
import assert from "node:assert/strict";
import test from "node:test";

import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";
import { buildLargeHousehold } from "./support/large-household.mjs";
import { seedSettledSplitHistory } from "./support/settled-split-history.mjs";
import { loadAccounts, summarizeAccountLedger } from "../src/domain/app-repository-settings.ts";
import { DEFAULT_HOUSEHOLD_ID } from "../src/domain/app-repository-constants.ts";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

// The counted ledger as the preview reads it.
async function countedLedger(db) {
  const read = await db.prepare(`
    SELECT transactions.account_id, transactions.transaction_date, transactions.post_date, transactions.amount_minor,
      transactions.entry_type, transactions.transfer_direction, transactions.transfer_group_id, imports.imported_at
    FROM transactions
    LEFT JOIN imports ON imports.id = transactions.import_id
    INNER JOIN accounts ON accounts.id = transactions.account_id
    WHERE transactions.household_id = ?
      AND (transactions.import_id IS NULL OR imports.status = 'completed')
  `).bind(DEFAULT_HOUSEHOLD_ID).all();
  return read.results;
}

test("accounts folded from the preview's ledger equal the accounts loadAccounts reads, on the demo household", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const ledger = await countedLedger(db);
  assert.ok(ledger.length > 20, `demo ledger has ${ledger.length} rows`);
  assert.deepEqual(await loadAccounts(db, { ledgerRows: ledger }), await loadAccounts(db));
});

test("and on the 10k-entry household with settled split history", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  await buildLargeHousehold(db);
  await seedSettledSplitHistory(db);
  const ledger = await countedLedger(db);
  assert.ok(ledger.length > 10_000);
  assert.deepEqual(await loadAccounts(db, { ledgerRows: Promise.resolve(ledger) }), await loadAccounts(db));
});

test("negative: a transfer whose pair is missing counts as unresolved, a paired one does not", () => {
  const row = (overrides) => ({ account_id: "a", transaction_date: "2026-01-02", post_date: null, amount_minor: 500, entry_type: "transfer", transfer_direction: "out", transfer_group_id: null, imported_at: null, ...overrides });
  const [accounts, days] = summarizeAccountLedger([
    row({}),
    row({ transfer_group_id: "g1" }),
    row({ account_id: "b", transfer_direction: "in", transfer_group_id: "g1" }),
    row({ entry_type: "income", transfer_direction: null, post_date: "2026-01-03", imported_at: "2026-01-04T00:00:00Z" })
  ]);
  assert.deepEqual(accounts.results.find((account) => account.account_id === "a"), {
    account_id: "a", balance_minor: -500 - 500 + 500, latest_transaction_date: "2026-01-02", latest_imported_at: "2026-01-04T00:00:00Z", unresolved_transfer_count: 1
  });
  assert.deepEqual(days.results.filter((day) => day.account_id === "a"), [
    { account_id: "a", cleared_date: "2026-01-02", net_minor: -1000 },
    { account_id: "a", cleared_date: "2026-01-03", net_minor: 500 }
  ]);
});
