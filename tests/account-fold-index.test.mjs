// The account folds (loadAccounts: each account's balance and its net per
// cleared day) add up every counted entry, so they read the whole ledger on
// every Summary-pills, Imports and Settings load. They cannot read fewer
// entries, but on the 10k fixture they read each one 3-4 times: the
// GROUP BY sorted every row in a temp B-tree (read back once more), and the
// transfer-group count scanned the whole ledger again for its 2 transfer
// rows. Two indexes (schema.sql, ensureHotReadIndexes) remove both:
// idx_transactions_household_account_cleared walks the ledger already in
// (account, cleared day) order and covers every column the folds read, and
// idx_transactions_household_transfer_group reads only the transfer rows.
import assert from "node:assert/strict";
import test from "node:test";

import { countingDatabase } from "./support/d1-counting.mjs";
import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";
import { buildLargeHousehold } from "./support/large-household.mjs";
import { loadAccounts } from "../src/domain/app-repository-settings.ts";
import { ensureDemoSchema } from "../src/domain/app-repository-schema.ts";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const isFold = (sql) => /WITH counted AS|AS cleared_date/.test(sql);

async function foldReads(db) {
  const counting = countingDatabase(db);
  const accounts = await loadAccounts(counting.db);
  const folds = counting.calls.filter((call) => isFold(call.sql));
  assert.equal(folds.length, 2, "both account folds ran");
  const plans = [];
  for (const call of folds) {
    const plan = await db.prepare(`EXPLAIN QUERY PLAN ${call.sql}`).bind(...(call.params ?? [])).all();
    plans.push(plan.results.map((row) => row.detail).join(" | "));
  }
  return { accounts, rowsRead: folds.reduce((sum, call) => sum + call.rowsRead, 0), plans };
}

test("the account folds walk the ledger once, in index order, with the transfer count on its own index", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  await buildLargeHousehold(db);
  const counted = (await db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE household_id = 'household-1'").first()).n;
  assert.ok(counted >= 10_000);

  const { accounts, rowsRead, plans } = await foldReads(db);
  for (const plan of plans) {
    assert.match(plan, /SEARCH transactions USING COVERING INDEX idx_transactions_household_account_cleared \(household_id=\?\)/);
    assert.doesNotMatch(plan, /TEMP B-TREE/);
  }
  assert.match(plans[0], /SEARCH transactions USING INDEX idx_transactions_household_transfer_group \(household_id=\? AND transfer_group_id>\?\)/);
  // Each counted entry once plus its import's status, in each of the two
  // folds (71,218 rows on this fixture before the indexes; ~40,500 now).
  assert.ok(rowsRead <= counted * 2 * 2 + 1_000, `folds read ${rowsRead} rows for ${counted} entries`);

  // Without the indexes (a database the schema check has not reached yet)
  // the same folds give the same balances, just by reading more.
  await db.prepare("DROP INDEX idx_transactions_household_account_cleared").run();
  await db.prepare("DROP INDEX idx_transactions_household_transfer_group").run();
  const unindexed = await foldReads(db);
  assert.deepEqual(unindexed.accounts, accounts);
  assert.ok(unindexed.rowsRead > rowsRead + counted, `unindexed folds read ${unindexed.rowsRead} rows`);

  // The cold-start schema check puts them back on an older database.
  await ensureDemoSchema(db);
  const restored = await foldReads(db);
  assert.equal(restored.rowsRead, rowsRead);
  assert.deepEqual(restored.accounts, accounts);
});
