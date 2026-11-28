// The Splits page's "Add expense" command commits in one batch: a failure on
// any of its writes (the batch, the expense, a share) leaves the database as
// it was. It used to write the expense and its shares one statement at a time.
import assert from "node:assert/strict";
import test from "node:test";

import { createSplitExpenseRecord } from "../src/domain/app-repository-splits.ts";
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

for (const pattern of [/INSERT INTO split_batches/, /INSERT INTO split_expenses/, /INSERT INTO split_expense_shares/]) {
  test(`split expense create: a failure on ${pattern.source} leaves the database as it was`, async (t) => {
    const { db } = await openSeededDatabase(t, template);
    await db.prepare("INSERT INTO split_groups (id, household_id, group_name, currency) VALUES ('split-group-fresh', 'household-1', 'Fresh group', 'SGD')").run();
    const [partner] = await rows(db, "SELECT display_name FROM people WHERE household_id = 'household-1' AND role = 'partner'");
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern);
    await assert.rejects(createSplitExpenseRecord(faulty.db, {
      groupId: "split-group-fresh", date: "2031-03-03", description: "Ferry tickets", categoryName: "Travel",
      payerPersonName: partner.display_name, amountMinor: 6000, splitAmountMinor: 2000, paymentMethod: "card", paymentStatus: "awaiting_statement"
    }), /injected_failure_missing_table/);
    assert.equal(faulty.state.fired, true);
    assertSameDatabase(await dumpDatabase(db), before);
  });
}

test("split expense create: with no failure it writes the expense and both shares", async (t) => {
  const { db } = await openSeededDatabase(t, template);
  await db.prepare("INSERT INTO split_groups (id, household_id, group_name, currency) VALUES ('split-group-fresh', 'household-1', 'Fresh group', 'SGD')").run();
  const [partner] = await rows(db, "SELECT display_name FROM people WHERE household_id = 'household-1' AND role = 'partner'");
  await createSplitExpenseRecord(db, {
    groupId: "split-group-fresh", date: "2031-03-03", description: "Ferry tickets", categoryName: "Travel",
    payerPersonName: partner.display_name, amountMinor: 6000, splitAmountMinor: 2000, paymentMethod: "card", paymentStatus: "awaiting_statement"
  });
  const [expense] = await rows(db, "SELECT id, total_amount_minor FROM split_expenses WHERE split_group_id = 'split-group-fresh'");
  assert.equal(expense.total_amount_minor, 6000);
  const shares = await rows(db, "SELECT amount_minor FROM split_expense_shares WHERE split_expense_id = ?", expense.id);
  assert.equal(shares.length, 2);
});
