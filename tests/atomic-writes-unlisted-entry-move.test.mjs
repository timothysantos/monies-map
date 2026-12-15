// "Move to {account}" (Not in any bank file) and its Undo are all-or-nothing:
// the move record, the carries, the bank row's update, the removal, the audit
// event and the month markers commit together or not at all (docs/code-spec.md
// "Persistence Atomicity Contract"). Real local D1.
import assert from "node:assert/strict";
import test from "node:test";

import { moveUnlistedEntry, undoUnlistedEntryMove } from "../src/domain/app-repository-unlisted-entry-move.ts";
import { assertSameDatabase, createSeededTemplate, dumpDatabase, failingStatement, openSeededDatabase } from "./support/d1-workspace.mjs";
import { seedUnlistedTap } from "./support/unlisted-entry-seed.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const MOVE_WRITES = [
  ["the move record", /INSERT INTO unlisted_entry_moves/],
  ["the split's link", /UPDATE split_expenses SET linked_transaction_id/],
  ["the bank row's update", /UPDATE transactions\s+SET category_id/],
  ["the removal", /DELETE FROM transactions/],
  ["its audit event", /INSERT INTO audit_events/],
  ["its month marker", /INSERT INTO monthly_snapshot_refreshes/]
];

for (const [what, pattern] of MOVE_WRITES) {
  test(`move: a failure on ${what} leaves the database as it was`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    const seeded = await seedUnlistedTap(db);
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern);
    await assert.rejects(moveUnlistedEntry(faulty.db, { entryId: seeded.tapId, bankEntryId: seeded.bankId }), /injected_failure_missing_table/);
    assert.equal(faulty.state.fired, true);
    assertSameDatabase(await dumpDatabase(db), before);
  });
}

const UNDO_WRITES = [
  ["the tap's return", /INSERT INTO transactions/],
  ["the split's link", /UPDATE split_expenses SET linked_transaction_id/],
  ["the bank row's restore", /UPDATE transactions SET category_id/],
  ["the move record", /UPDATE unlisted_entry_moves/],
  ["its audit event", /INSERT INTO audit_events/]
];

for (const [what, pattern] of UNDO_WRITES) {
  test(`undo: a failure on ${what} leaves the database as it was`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    const seeded = await seedUnlistedTap(db);
    const { moveId } = await moveUnlistedEntry(db, { entryId: seeded.tapId, bankEntryId: seeded.bankId });
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern);
    await assert.rejects(undoUnlistedEntryMove(faulty.db, { moveId }), /injected_failure_missing_table/);
    assert.equal(faulty.state.fired, true);
    assertSameDatabase(await dumpDatabase(db), before);
  });
}

test("a move writes only its record, the carries, the bank row, the removal, one audit event and month markers; Undo returns the ledger", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const seeded = await seedUnlistedTap(db);
  const before = await dumpDatabase(db);
  const { moveId } = await moveUnlistedEntry(db, { entryId: seeded.tapId, bankEntryId: seeded.bankId });
  const after = await dumpDatabase(db);
  const changed = Object.keys(after).filter((table) => JSON.stringify(after[table]) !== JSON.stringify(before[table])).sort();
  assert.deepEqual(changed.filter((table) => !/^monthly_snapshot/.test(table)), ["audit_events", "split_expenses", "transactions", "unlisted_entry_moves"]);
  assert.equal(after.audit_events.length, before.audit_events.length + 1);
  await undoUnlistedEntryMove(db, { moveId });
  const undone = await dumpDatabase(db);
  const ledger = (dump) => JSON.stringify(dump.transactions.map(({ updated_at: _u, ...row }) => row).sort((a, b) => a.id.localeCompare(b.id)));
  assert.equal(ledger(undone), ledger(before));
  assert.deepEqual(undone.split_expenses, before.split_expenses);
});
