// applyRememberedTransferPurposesForImport finds the transfers out an import
// committed and the earlier transfers out its rows were matched with. Its
// query was one OR across import and transfer group, which scanned every
// transaction on each commit; it is now two indexed halves joined with
// UNION. Both must find the same entries for every import.
import assert from "node:assert/strict";
import test from "node:test";

import { createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { buildLargeHousehold } from "./support/large-household.mjs";
import { DEFAULT_HOUSEHOLD_ID } from "../src/domain/app-repository-constants.ts";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const OLD = `
  SELECT id FROM transactions
  WHERE household_id = ? AND entry_type = 'transfer' AND transfer_direction = 'out' AND transfer_purpose_category_id IS NULL
    AND (import_id = ? OR transfer_group_id IN (SELECT transfer_group_id FROM transactions WHERE household_id = ? AND import_id = ? AND transfer_group_id IS NOT NULL))`;
const NEW = `
  SELECT id FROM transactions
  WHERE import_id = ? AND household_id = ? AND entry_type = 'transfer' AND transfer_direction = 'out' AND transfer_purpose_category_id IS NULL
  UNION
  SELECT id FROM transactions
  WHERE transfer_group_id IN (SELECT transfer_group_id FROM transactions WHERE import_id = ? AND household_id = ? AND transfer_group_id IS NOT NULL)
    AND household_id = ? AND entry_type = 'transfer' AND transfer_direction = 'out' AND transfer_purpose_category_id IS NULL`;

async function sameForEveryImport(db) {
  const imports = await rows(db, "SELECT id FROM imports");
  let found = 0;
  for (const { id } of imports) {
    const before = (await rows(db, OLD, DEFAULT_HOUSEHOLD_ID, id, DEFAULT_HOUSEHOLD_ID, id)).map((row) => row.id).sort();
    const after = (await rows(db, NEW, id, DEFAULT_HOUSEHOLD_ID, id, DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID)).map((row) => row.id).sort();
    assert.deepEqual(after, before, id);
    found += before.length;
  }
  return found;
}

test("both queries find the same transfers out for every import, transfer groups included", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  // An imported transfer out paired with a manual one, and an unpaired one.
  const [importRow] = await rows(db, "SELECT id FROM imports LIMIT 1");
  const accountIds = (await rows(db, "SELECT id FROM accounts ORDER BY id LIMIT 2")).map((row) => row.id);
  await db.batch([
    db.prepare("INSERT INTO transfer_groups (id, household_id) VALUES ('tg-test', ?)").bind(DEFAULT_HOUSEHOLD_ID),
    db.prepare("INSERT INTO transactions (id, household_id, import_id, account_id, transaction_date, description, amount_minor, currency, entry_type, transfer_direction, transfer_group_id) VALUES ('t-imported-out', ?, ?, ?, '2026-05-02', 'TO SAVINGS', 1000, 'SGD', 'transfer', 'out', 'tg-test')").bind(DEFAULT_HOUSEHOLD_ID, importRow.id, accountIds[0]),
    db.prepare("INSERT INTO transactions (id, household_id, account_id, transaction_date, description, amount_minor, currency, entry_type, transfer_direction, transfer_group_id) VALUES ('t-manual-out', ?, ?, '2026-05-02', 'TO SAVINGS', 1000, 'SGD', 'transfer', 'out', 'tg-test')").bind(DEFAULT_HOUSEHOLD_ID, accountIds[1]),
    db.prepare("INSERT INTO transactions (id, household_id, import_id, account_id, transaction_date, description, amount_minor, currency, entry_type, transfer_direction) VALUES ('t-unpaired-out', ?, ?, ?, '2026-05-03', 'PAYNOW OUT', 500, 'SGD', 'transfer', 'out')").bind(DEFAULT_HOUSEHOLD_ID, importRow.id, accountIds[0])
  ]);
  const ids = (await rows(db, NEW, importRow.id, DEFAULT_HOUSEHOLD_ID, importRow.id, DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID)).map((row) => row.id).sort();
  assert.deepEqual(ids, ["t-imported-out", "t-manual-out", "t-unpaired-out"]);
  assert.ok(await sameForEveryImport(db) >= 3);
});

test("and on the 10k-entry household; the new query reads by index, not the whole table", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  await buildLargeHousehold(db);
  await sameForEveryImport(db);
  const plan = (await rows(db, `EXPLAIN QUERY PLAN ${NEW}`, "scale-import-1", DEFAULT_HOUSEHOLD_ID, "scale-import-1", DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID)).map((row) => row.detail);
  assert.ok(!plan.some((detail) => /^SCAN transactions$/.test(detail)), plan.join(" | "));
});
