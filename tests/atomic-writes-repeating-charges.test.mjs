// Subscriptions and bills' choices (keep, take off, show again, rename,
// restore): each writes its row and its audit event in one db.batch(), so
// a failure on either leaves the database as it was. Real local D1, demo
// household.
import assert from "node:assert/strict";
import test from "node:test";

import { chooseRepeatingCharge, loadRepeatingMarks, markRepeatingCharge, RepeatingChoiceRefused } from "../src/domain/app-repository-repeating-charges.ts";
import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows
} from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const KEY = "NETFLIX COM|monthly";
// A choice already there, so show again and restore write (not a no-op).
const seed = (db) => chooseRepeatingCharge(db, { seriesKey: KEY, action: "keep" });

const commands = [
  ["keep", (db) => chooseRepeatingCharge(db, { seriesKey: "SPOTIFY|monthly", action: "keep" }), /INSERT INTO repeating_charge_choices/],
  ["take off", (db) => chooseRepeatingCharge(db, { seriesKey: KEY, action: "take_off" }), /INSERT INTO repeating_charge_choices/],
  ["show again", (db) => chooseRepeatingCharge(db, { seriesKey: KEY, action: "show_again" }), /DELETE FROM repeating_charge_choices/],
  ["rename", (db) => chooseRepeatingCharge(db, { seriesKey: KEY, action: "rename", displayName: "Netflix" }), /INSERT INTO repeating_charge_choices/],
  ["restore", (db) => chooseRepeatingCharge(db, { seriesKey: KEY, action: "restore", choice: null, displayName: null }), /DELETE FROM repeating_charge_choices/]
];

for (const [name, run, pattern] of commands) {
  for (const [what, match] of [["its write", pattern], ["its audit event", /INSERT INTO audit_events/]]) {
    test(`${name}: a failure on ${what} leaves the database as it was`, async (t) => {
      const { db } = await openSeededDatabase(t, template);
      await seed(db);
      const before = await dumpDatabase(db);
      const faulty = failingStatement(db, match);
      await assert.rejects(run(faulty.db), /injected_failure_missing_table/);
      assert.equal(faulty.state.fired, true);
      assertSameDatabase(await dumpDatabase(db), before);
    });
  }

  test(`${name}: success commits the write and its audit event in one batch`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    await seed(db);
    const batches = [];
    const counting = new Proxy(db, {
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
    await run(counting);
    assert.deepEqual(batches, [2]);
  });
}

// Said by hand on an entry: set, clear and restore each write the mark and
// its audit event in one db.batch().
const firstExpense = async (db) => (await rows(db, `
  SELECT id, description, amount_minor, transaction_date FROM transactions
  WHERE entry_type = 'expense' AND amount_minor > 0 ORDER BY transaction_date DESC, id LIMIT 1
`))[0];

const markCommands = [
  ["set", (db, id) => markRepeatingCharge(db, { entryId: id, action: "set", period: "quarterly", endsMonth: null }), /INSERT INTO repeating_charge_marks/],
  ["clear", (db, id) => markRepeatingCharge(db, { entryId: id, action: "clear" }), /DELETE FROM repeating_charge_marks/],
  ["restore", (db, id) => markRepeatingCharge(db, { entryId: id, action: "restore", previous: { period: "yearly", endsMonth: null } }), /INSERT INTO repeating_charge_marks/]
];

for (const [name, run, pattern] of markCommands) {
  for (const [what, match] of [["its write", pattern], ["its audit event", /INSERT INTO audit_events/]]) {
    test(`mark ${name}: a failure on ${what} leaves the database as it was`, async (t) => {
      const { db } = await openSeededDatabase(t, template);
      const entry = await firstExpense(db);
      await markRepeatingCharge(db, { entryId: entry.id, action: "set", period: "monthly", endsMonth: null });
      const before = await dumpDatabase(db);
      const faulty = failingStatement(db, match);
      await assert.rejects(run(faulty.db, entry.id), /injected_failure_missing_table/);
      assert.equal(faulty.state.fired, true);
      assertSameDatabase(await dumpDatabase(db), before);
    });
  }
}

test("mark: set, change, clear and restore, each answering the state before", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const entry = await firstExpense(db);
  const month = entry.transaction_date.slice(0, 7);
  const set = await markRepeatingCharge(db, { entryId: entry.id, action: "set", period: "half_yearly", endsMonth: null });
  assert.equal(set.previous, null);
  assert.deepEqual(set.current, { period: "half_yearly", endsMonth: null });
  assert.deepEqual(await loadRepeatingMarks(db), [{ payeeKey: set.payeeKey, amountMinor: set.amountMinor, period: "half_yearly", endsMonth: null }]);

  const changed = await markRepeatingCharge(db, { entryId: entry.id, action: "set", period: "monthly", endsMonth: month });
  assert.deepEqual(changed.previous, { period: "half_yearly", endsMonth: null });
  assert.deepEqual(changed.current, { period: "monthly", endsMonth: month });

  const cleared = await markRepeatingCharge(db, { entryId: entry.id, action: "clear" });
  assert.deepEqual(cleared.previous, { period: "monthly", endsMonth: month });
  assert.deepEqual(await loadRepeatingMarks(db), []);

  await markRepeatingCharge(db, { entryId: entry.id, action: "restore", previous: cleared.previous });
  assert.deepEqual((await loadRepeatingMarks(db)).map((mark) => [mark.period, mark.endsMonth]), [["monthly", month]]);
  const audit = await rows(db, "SELECT detail FROM audit_events WHERE action = 'repeating_charge_marked' ORDER BY rowid");
  assert.equal(audit.length, 4);
  assert.match(audit[0].detail, /repeats every 6 months\.$/);
  assert.match(audit[2].detail, /no longer said to repeat\.$/);
});

test("mark: refuses money coming in, an unknown entry, a wrong period and an end before the charge", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  const entry = await firstExpense(db);
  const income = (await rows(db, "SELECT id FROM transactions WHERE entry_type <> 'expense' LIMIT 1"))[0];
  const before = await dumpDatabase(db);
  await assert.rejects(markRepeatingCharge(db, { entryId: income.id, action: "set", period: "monthly" }), RepeatingChoiceRefused);
  await assert.rejects(markRepeatingCharge(db, { entryId: "txn-nope", action: "set", period: "monthly" }), /That entry was not found/);
  await assert.rejects(markRepeatingCharge(db, { entryId: entry.id, action: "set", period: "weekly" }), /Say how often/);
  await assert.rejects(markRepeatingCharge(db, { entryId: entry.id, action: "set", period: "monthly", endsMonth: "2001-01" }), /can't be before/);
  await assert.rejects(markRepeatingCharge(db, { entryId: entry.id, action: "set", period: "monthly", endsMonth: "next year" }), /as a month/);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("marks: a database without the table reads as no marks", async () => {
  const missing = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("D1_ERROR: no such table: repeating_charge_marks"); } }) }) };
  assert.deepEqual(await loadRepeatingMarks(missing), []);
});
