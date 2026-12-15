// Statement checkpoints: saving (or correcting) one, its Undo and Delete
// checkpoint each write the checkpoint row and the audit event in one
// db.batch(), so a failure on either statement leaves the database as it
// was. Undo's write and audit event are both conditional on the row still
// holding what the save wrote. Real local D1, demo household.
import assert from "node:assert/strict";
import test from "node:test";

import { deleteAccountCheckpointRecord, restoreAccountCheckpointRecord, saveAccountCheckpointRecord } from "../src/domain/app-repository-checkpoints.ts";
import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase
} from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const CARD = "acct-citi-rewards";
const MONTH = "2026-12";
const IMPORTED = {
  accountId: CARD, checkpointMonth: MONTH, statementStartDate: "2026-11-13", statementEndDate: "2026-12-12",
  statementBalanceMinor: 84216, minimumPaymentMinor: 491230, paymentDueDate: "2027-01-05"
};

function countingBatches(db) {
  const batches = [];
  const proxy = new Proxy(db, {
    get(target, property) {
      if (property === "batch") {
        return (statements) => {
          batches.push(statements.length);
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  return { proxy, batches };
}

const undoOf = (result) => ({
  accountId: result.accountId, checkpointMonth: result.checkpointMonth, previous: result.previous, written: result.written, savedAt: result.savedAt
});

// Each command runs on a database where the statement is saved; `seeded`
// is that save's answer.
const commands = [
  ["correcting the minimum and due date", (db) => saveAccountCheckpointRecord(db, { ...IMPORTED, minimumPaymentMinor: 0, paymentDueDate: null }), /INSERT INTO account_balance_checkpoints/],
  ["Undo back to the imported statement", (db, { edited }) => restoreAccountCheckpointRecord(db, undoOf(edited)), /UPDATE account_balance_checkpoints/],
  ["Delete checkpoint", (db) => deleteAccountCheckpointRecord(db, { accountId: CARD, checkpointMonth: MONTH }), /DELETE FROM account_balance_checkpoints/],
  ["Undo of a new checkpoint", (db, { seeded }) => restoreAccountCheckpointRecord(db, undoOf(seeded)), /DELETE FROM account_balance_checkpoints/]
];

// The statement as imported, then (for the edit's Undo) corrected by hand.
async function setUp(db, name) {
  const seeded = await saveAccountCheckpointRecord(db, IMPORTED);
  const edited = name === "Undo back to the imported statement"
    ? await saveAccountCheckpointRecord(db, { ...IMPORTED, minimumPaymentMinor: 0 })
    : null;
  return { seeded, edited };
}

for (const [name, run, pattern] of commands) {
  for (const [what, match] of [["its write", pattern], ["its audit event", /INSERT INTO audit_events/]]) {
    test(`${name}: a failure on ${what} leaves the database as it was`, async (t) => {
      const { db } = await openSeededDatabase(t, template);
      const setup = await setUp(db, name);
      const before = await dumpDatabase(db);
      const faulty = failingStatement(db, match);
      await assert.rejects(run(faulty.db, setup), /injected_failure_missing_table/);
      assert.equal(faulty.state.fired, true);
      assertSameDatabase(await dumpDatabase(db), before);
    });
  }

  test(`${name}: success commits the write and its audit event in one batch`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    const setup = await setUp(db, name);
    const { proxy, batches } = countingBatches(db);
    await run(proxy, setup);
    assert.deepEqual(batches, [2]);
  });
}

test("Undo of a checkpoint that changed since: refused before any batch, and the database is as it was", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const { seeded } = await setUp(db, "");
  const later = await saveAccountCheckpointRecord(db, { ...IMPORTED, minimumPaymentMinor: 100 });
  assert.ok(later.written);
  const before = await dumpDatabase(db);
  const { proxy, batches } = countingBatches(db);
  await assert.rejects(restoreAccountCheckpointRecord(proxy, undoOf(seeded)), /changed since/);
  assert.deepEqual(batches, []);
  assertSameDatabase(await dumpDatabase(db), before);
});
