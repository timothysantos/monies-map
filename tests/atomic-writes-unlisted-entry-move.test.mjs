// "Move to {account}" (Not in any bank file) and its Undo are all-or-nothing:
// the move record, the carries, the bank row's update, the removal, the audit
// event and the month markers commit together or not at all (docs/code-spec.md
// "Persistence Atomicity Contract"). Real local D1.
import assert from "node:assert/strict";
import test from "node:test";

import { rollbackImportBatch } from "../src/domain/app-repository-import-commit.ts";
import { moveUnlistedEntry, undoUnlistedEntryMove } from "../src/domain/app-repository-unlisted-entry-move.ts";
import { assertSameDatabase, createSeededTemplate, dumpDatabase, failingStatement, openSeededDatabase, statementSql } from "./support/d1-workspace.mjs";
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

// ---- Review fixes (2026-12-15) ----------------------------------------------------------------

async function bankImportId(db, bankId) {
  return (await db.prepare("SELECT import_id FROM transactions WHERE id = ?").bind(bankId).first()).import_id;
}

test("rolling back the import whose row took a moved entry puts the entry back with its category, note and split, and closes the move", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const seeded = await seedUnlistedTap(db);
  const tapBefore = await db.prepare("SELECT * FROM transactions WHERE id = ?").bind(seeded.tapId).first();
  const { moveId } = await moveUnlistedEntry(db, { entryId: seeded.tapId, bankEntryId: seeded.bankId });
  await rollbackImportBatch(db, { importId: await bankImportId(db, seeded.bankId) });
  assert.equal(await db.prepare("SELECT id FROM transactions WHERE id = ?").bind(seeded.bankId).first(), null, "the bank row is gone");
  assert.deepEqual(await db.prepare("SELECT * FROM transactions WHERE id = ?").bind(seeded.tapId).first(), tapBefore, "the tap is back exactly");
  assert.equal((await db.prepare("SELECT linked_transaction_id FROM split_expenses WHERE id = ?").bind(seeded.splitId).first()).linked_transaction_id, seeded.tapId);
  assert.ok((await db.prepare("SELECT undone_at FROM unlisted_entry_moves WHERE id = ?").bind(moveId).first()).undone_at, "the move is closed");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE entity_id = ? AND action = 'entry_restored_by_import_rollback'").bind(seeded.tapId).first()).n, 1);
  await assert.rejects(undoUnlistedEntryMove(db, { moveId }), /nothing to undo/);
});

for (const [what, pattern] of [["the entry's return", /unlisted move rollback: entry/], ["the move's closing", /unlisted move rollback: closed/]]) {
  test(`rollback: a failure on ${what} leaves the database as it was`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    const seeded = await seedUnlistedTap(db);
    await moveUnlistedEntry(db, { entryId: seeded.tapId, bankEntryId: seeded.bankId });
    const importId = await bankImportId(db, seeded.bankId);
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern);
    await assert.rejects(rollbackImportBatch(faulty.db, { importId }), /injected_failure_missing_table/);
    assert.equal(faulty.state.fired, true);
    assertSameDatabase(await dumpDatabase(db), before);
  });
}

test("an entry changed between the move's read and its batch: nothing moves", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const seeded = await seedUnlistedTap(db);
  // Someone edits the entry's note just before the batch runs.
  const racing = new Proxy(db, {
    get(target, property) {
      if (property === "batch") {
        return async (statements) => {
          // Only the move's write batch (it starts with the move record).
          if (/INSERT INTO unlisted_entry_moves/.test(statementSql(statements[0]))) {
            await target.prepare("UPDATE transactions SET note = 'Edited meanwhile' WHERE id = ?").bind(seeded.tapId).run();
          }
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  const before = await dumpDatabase(db);
  await assert.rejects(moveUnlistedEntry(racing, { entryId: seeded.tapId, bankEntryId: seeded.bankId }), /changed since the check/);
  const after = await dumpDatabase(db);
  // Only the edit itself landed.
  const tap = after.transactions.find((row) => row.id === seeded.tapId);
  assert.equal(tap.note, "Edited meanwhile");
  assertSameDatabase({ ...after, transactions: after.transactions.map((row) => (row.id === seeded.tapId ? { ...row, note: "Lunch with Joyce", updated_at: row.updated_at } : row)) }, before);
  assert.equal((await db.prepare("SELECT linked_transaction_id FROM split_expenses WHERE id = ?").bind(seeded.splitId).first()).linked_transaction_id, seeded.tapId);
});
