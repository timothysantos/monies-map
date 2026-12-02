// "Say what this is" and "Who you pay" are all-or-nothing: the entry
// changes, the payee rule, the audit event and the month refresh markers
// commit together or not at all (docs/code-spec.md "Persistence Atomicity
// Contract"). Real local D1.
import assert from "node:assert/strict";
import test from "node:test";

import { forgetPayeeRule, loadPayeeRules, savePayeeAnswer, updatePayeeRule } from "../src/domain/app-repository-payee-rules.ts";
import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase
} from "./support/d1-workspace.mjs";
import { SAVINGS, daysAgo, insertEntry } from "./support/ledger-checkup-seed.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const KOPI = "FAST PAYMENT via PayNow-UEN to KOPI CORNER PTE LTD";

async function seed(db) {
  const ids = [];
  // Two months, so the batch carries two month markers.
  for (const back of [30, 37, 60]) {
    ids.push(await insertEntry(db, { account: SAVINGS, date: daysAgo(back), amountMinor: 1840, type: "transfer", direction: "out", description: KOPI }));
  }
  return ids;
}

const saveInput = (ids) => ({ entryId: ids[0], entryIds: ids, answer: "spending", categoryName: "Food & Drinks", remember: true });

for (const [what, pattern] of [
  ["an entry change", /UPDATE transactions/],
  ["the rule", /INSERT INTO payee_rules/],
  ["the audit event", /INSERT INTO audit_events/],
  ["a month refresh marker", /INSERT INTO monthly_snapshot_refreshes/]
]) {
  test(`save: a failure on ${what} leaves the database as it was`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    const ids = await seed(db);
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern);
    await assert.rejects(savePayeeAnswer(faulty.db, saveInput(ids)), /injected_failure_missing_table/);
    assert.equal(faulty.state.fired, true);
    assertSameDatabase(await dumpDatabase(db), before);
  });
}

test("save writes exactly the entries, one rule, one audit event and the month markers", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const ids = await seed(db);
  const before = await dumpDatabase(db);
  const result = await savePayeeAnswer(db, saveInput(ids));
  assert.equal(result.changedCount, 3);
  const after = await dumpDatabase(db);
  const changed = Object.keys(after).filter((table) => JSON.stringify(after[table]) !== JSON.stringify(before[table])).sort();
  // Month totals refresh after the batch (monthly_snapshots), as for every command.
  assert.deepEqual(changed.filter((table) => !["monthly_snapshots", "monthly_snapshot_refreshes"].includes(table)), ["audit_events", "payee_rules", "transactions"]);
  assert.equal(after.payee_rules.length, 1);
  assert.equal(after.audit_events.length, before.audit_events.length + 1);
});

for (const [name, run, pattern] of [
  ["change", (db, id) => updatePayeeRule(db, { id, answer: "investing" }), /UPDATE payee_rules/],
  ["forget", (db, id) => forgetPayeeRule(db, id), /DELETE FROM payee_rules/]
]) {
  for (const [what, match] of [["its write", pattern], ["its audit event", /INSERT INTO audit_events/]]) {
    test(`${name}: a failure on ${what} leaves the database as it was`, async (t) => {
      const { db } = await openSeededDatabase(t, template);
      const ids = await seed(db);
      await savePayeeAnswer(db, saveInput(ids));
      const [rule] = (await loadPayeeRules(db)).rules;
      const before = await dumpDatabase(db);
      const faulty = failingStatement(db, match);
      await assert.rejects(run(faulty.db, rule.id), /injected_failure_missing_table/);
      assert.equal(faulty.state.fired, true);
      assertSameDatabase(await dumpDatabase(db), before);
    });
  }
}
