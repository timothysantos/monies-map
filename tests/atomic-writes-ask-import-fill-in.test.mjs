// Habits filling in a bank file's new entries, and Undo all, are each one
// all-or-nothing batch: the fill-ins, their Done for you lines and the month
// refresh markers, or none of them (AGENTS.md "Persistence commands are
// all-or-nothing"). A failure fills in nothing and leaves the saved import
// exactly as it was. Real local D1, demo household.
import assert from "node:assert/strict";
import test from "node:test";

import { applyHabitsToImport } from "../src/server/ask-import-fill-in.ts";
import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows,
  statementSql
} from "./support/d1-workspace.mjs";
import { commitFile, FILE_LINES, seedHabits } from "./support/import-fill-in-fixture.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

// The file saved; the fill-in (its own request) not yet asked for.
async function savedImport(t) {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  const { commit } = await commitFile(api, FILE_LINES, "UOB activity", { fill: false });
  return { db, api, importId: commit.importId };
}

const fillInWrites = [
  ["the split row", /INSERT INTO split_expenses/, 0],
  ["a category change", /UPDATE transactions SET category_id = \?/, 0],
  ["the import's Done for you line", /INSERT INTO audit_events/, 2],
  ["the last Done for you line", /INSERT INTO audit_events/, 5],
  ["a month refresh marker", /INSERT INTO monthly_snapshot_refreshes/, 0]
];

for (const [what, pattern, skip] of fillInWrites) {
  test(`fill-in: a failure on ${what} fills in nothing and leaves the import as it was`, async (t) => {
    const { db, importId } = await savedImport(t);
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern, { skip });

    const summary = await applyHabitsToImport(faulty.db, importId);

    assert.equal(faulty.state.fired, true);
    assert.equal(summary, null);
    assertSameDatabase(await dumpDatabase(db), before);
    // Not marked as checked: asking again fills it in.
    assert.equal((await applyHabitsToImport(db, importId)).entryCount, 2);
  });
}

test("fill-in: success writes every change, both audit events, the log and the markers in one batch", async (t) => {
  const { db, importId } = await savedImport(t);
  const batches = [];
  const counting = new Proxy(db, {
    get(target, property) {
      if (property === "batch") return (statements) => { batches.push(statements.map(statementSql)); return target.batch(statements); };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });

  const summary = await applyHabitsToImport(counting, importId);

  assert.deepEqual({ ...summary, groupId: typeof summary.groupId }, { groupId: "string", entryCount: 2, categoryCount: 2, splitCount: 1 });
  const writes = batches.filter((sql) => sql.some((statement) => /INSERT INTO audit_events/.test(statement)));
  assert.equal(writes.length, 1);
  const count = (pattern) => writes[0].filter((statement) => pattern.test(statement)).length;
  assert.equal(count(/INSERT INTO split_expenses/), 1);
  assert.equal(count(/UPDATE transactions SET category_id = \?/), 2);
  // The two commands' audit events, the import's line, three change lines
  // and the mark that this import was checked.
  assert.equal(count(/INSERT INTO audit_events/), 7);
  assert.ok(count(/INSERT INTO monthly_snapshot_refreshes/) >= 1);
  assert.deepEqual(await rows(db, "SELECT month_key FROM monthly_snapshot_refreshes"), [], "the month totals were refreshed after");
});

const undoWrites = [
  ["the split removal", /UPDATE split_expenses SET deleted_at/, 0],
  ["a category put back", /UPDATE transactions SET category_id = \?/, 0],
  ["an undone line", /INSERT INTO audit_events/, 2]
];

for (const [what, pattern, skip] of undoWrites) {
  test(`Undo all: a failure on ${what} puts nothing back`, async (t) => {
    const { db, api, importId } = await savedImport(t);
    const summary = await applyHabitsToImport(db, importId);
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern, { skip });

    const result = await api("/api/ask/done/undo-all", { id: summary.groupId }, { database: faulty.db });

    assert.equal(faulty.state.fired, true);
    assert.equal(result.status, 400);
    assertSameDatabase(await dumpDatabase(db), before);
    // With the database working, it goes through.
    assert.equal((await api("/api/ask/done/undo-all", { id: summary.groupId })).status, 200);
  });
}

test("through the page's request: a failed fill-in answers ok with no fill-ins, and the import is as it was", async (t) => {
  const { db, api, importId } = await savedImport(t);
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /UPDATE transactions SET category_id = \?/);

  const result = await api("/api/ask/done/fill-import", { importId }, { database: faulty.db });

  assert.equal(faulty.state.fired, true);
  assert.deepEqual(result, { status: 200, payload: { ok: true } });
  assertSameDatabase(await dumpDatabase(db), before);
});
