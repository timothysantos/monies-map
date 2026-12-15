// Statement checkpoints: saving (or correcting) one, its Undo and Delete
// checkpoint each write the checkpoint row and the audit event in one
// db.batch(), so a failure on either statement leaves the database as it
// was. Real local D1, demo household.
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

const commands = [
  ["correcting the minimum and due date", (db) => saveAccountCheckpointRecord(db, { ...IMPORTED, minimumPaymentMinor: 0, paymentDueDate: null }), /INSERT INTO account_balance_checkpoints/],
  ["Undo back to the imported statement", (db) => restoreAccountCheckpointRecord(db, {
    accountId: CARD, checkpointMonth: MONTH,
    previous: { statementStartDate: "2026-11-13", statementEndDate: "2026-12-12", statementBalanceMinor: -84216, paymentDueDate: "2027-01-05", minimumPaymentMinor: 491230, note: null }
  }), /INSERT INTO account_balance_checkpoints/],
  ["Delete checkpoint", (db) => deleteAccountCheckpointRecord(db, { accountId: CARD, checkpointMonth: MONTH }), /DELETE FROM account_balance_checkpoints/],
  ["Undo of a new checkpoint", (db) => restoreAccountCheckpointRecord(db, { accountId: CARD, checkpointMonth: MONTH, previous: null }), /DELETE FROM account_balance_checkpoints/]
];

for (const [name, run, pattern] of commands) {
  for (const [what, match] of [["its write", pattern], ["its audit event", /INSERT INTO audit_events/]]) {
    test(`${name}: a failure on ${what} leaves the database as it was`, async (t) => {
      const { db } = await openSeededDatabase(t, template);
      await saveAccountCheckpointRecord(db, IMPORTED);
      const before = await dumpDatabase(db);
      const faulty = failingStatement(db, match);
      await assert.rejects(run(faulty.db), /injected_failure_missing_table/);
      assert.equal(faulty.state.fired, true);
      assertSameDatabase(await dumpDatabase(db), before);
    });
  }

  test(`${name}: success commits the write and its audit event in one batch`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    await saveAccountCheckpointRecord(db, IMPORTED);
    const { proxy, batches } = countingBatches(db);
    await run(proxy);
    assert.deepEqual(batches, [2]);
  });
}
