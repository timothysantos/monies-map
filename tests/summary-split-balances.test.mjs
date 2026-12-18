// Summary's Splits tile reads one balance per split group from the Summary
// page (pages/summary-split-balances.ts). It must be the figure the Splits
// page shows on the same group's tile, in every view, including a group with
// a settled section, a closed batch, and a settle-up on top of the expenses.
import assert from "node:assert/strict";
import test from "node:test";

import { formatCurrencyMinor } from "../src/domain/split-currency.ts";
import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";
import { SETTLED_HISTORY, seedSettledSplitHistory } from "./support/settled-split-history.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const SUMMARY = "/api/summary-page?month=2026-08&scope=direct_plus_shared&summary_start=2026-03&summary_end=2026-08";

async function readBoth(app, view) {
  const summary = await app.api(`${SUMMARY}&view=${view}`);
  assert.equal(summary.status, 200, JSON.stringify(summary.payload).slice(0, 200));
  const splits = await app.api(`/api/splits-page?view=${view}&month=2026-08`);
  assert.equal(splits.status, 200);
  return { balances: summary.payload.summaryPage.splitBalances ?? [], groups: splits.payload.splitsPage.groups };
}

test("each group's balance equals the Splits page's, in the household and both person views", async (t) => {
  const app = await openSeededDatabase(t, template);
  const { db } = app;
  await seedSettledSplitHistory(db);
  // A closed batch (its expense is not open) and an extra open settle-up.
  await db.batch([
    db.prepare("INSERT INTO split_batches (id, household_id, split_group_id, batch_name, opened_on, closed_on) VALUES ('batch-closed', 'household-1', ?, 'Closed trip', '2025-03-01', '2025-04-01')").bind(SETTLED_HISTORY.smallGroupId),
    db.prepare("UPDATE split_expenses SET split_batch_id = 'batch-closed' WHERE id = 'prod-shape-exp-0350'"),
    db.prepare("INSERT INTO split_settlements (id, household_id, split_group_id, from_person_id, to_person_id, settlement_date, amount_minor, currency, payment_method) VALUES ('extra-settle', 'household-1', ?, 'person-tim', 'person-joyce', '2025-09-20', 4321, 'SGD', 'cash')").bind(SETTLED_HISTORY.bigGroupId)
  ]);

  let compared = 0;
  for (const view of ["household", "person-tim", "person-joyce"]) {
    const { balances, groups } = await readBoth(app, view);
    assert.ok(balances.length > 0, `${view} has split balances`);
    for (const balance of balances) {
      const group = groups.find((candidate) => candidate.id === balance.id);
      assert.ok(group, `${view}: the Splits page has the group ${balance.id}`);
      assert.equal(balance.balanceMinor, group.balanceMinor, `${view} ${group.name}`);
      assert.equal(balance.name, group.name);
      const words = balance.balanceMinor === 0 ? "Settled up" : `${balance.owes} ${formatCurrencyMinor(Math.abs(balance.balanceMinor), balance.currency)}`;
      assert.equal(words, group.summaryText, `${view} ${group.name}: the wording is the page's`);
      compared += 1;
    }
  }
  assert.ok(compared >= 6, "both seeded groups were compared in every view");
});

test("a group that was never used is left out, and with no split at all the field is absent", async (t) => {
  const app = await openSeededDatabase(t, template);
  const { db } = app;
  await db.prepare("DELETE FROM split_settlements").run();
  await db.prepare("DELETE FROM split_expense_shares").run();
  await db.prepare("DELETE FROM split_expenses").run();
  await db.prepare("INSERT INTO split_groups (id, household_id, group_name, currency) VALUES ('split-group-unused', 'household-1', 'Never used', 'SGD')").run();
  const { payload } = await app.api(`${SUMMARY}&view=household`);
  assert.equal("splitBalances" in payload.summaryPage, false);
});

test("the household's Splits balance names both people and a settle-up either way moves it the right way", async (t) => {
  const app = await openSeededDatabase(t, template);
  const { db } = app;
  const group = "split-group-owes-words";
  await db.batch([
    db.prepare("INSERT INTO split_groups (id, household_id, group_name, currency) VALUES (?, 'household-1', 'Owes words', 'SGD')").bind(group),
    // Tim paid $100 shared half each: Joyce owes Tim $50.
    db.prepare("INSERT INTO split_expenses (id, household_id, split_group_id, expense_date, description, payer_person_id, total_amount_minor, currency) VALUES ('owes-exp', 'household-1', ?, '2026-08-02', 'Dinner', 'person-tim', 10000, 'SGD')").bind(group),
    db.prepare("INSERT INTO split_expense_shares (id, split_expense_id, person_id, ratio_basis_points, amount_minor, created_at) VALUES ('owes-s1', 'owes-exp', 'person-tim', 5000, 5000, '2026-08-02 10:00:00'), ('owes-s2', 'owes-exp', 'person-joyce', 5000, 5000, '2026-08-02 10:00:01')")
  ]);
  const read = async (view) => (await readBoth(app, view)).balances.find((balance) => balance.id === group);
  const before = await read("household");
  assert.deepEqual([before.balanceMinor, before.owes, before.between], [5000, "Joyce owes Tim", true]);
  assert.equal((await read("person-joyce")).owes, "You owe Tim");

  // Tim pays Joyce $20 (the first person paying): the household balance goes
  // UP to $70, as Tim's own view does; it used to go down whichever way.
  await db.prepare("INSERT INTO split_settlements (id, household_id, split_group_id, from_person_id, to_person_id, settlement_date, amount_minor, currency, payment_method) VALUES ('owes-settle', 'household-1', ?, 'person-tim', 'person-joyce', '2026-08-03', 2000, 'SGD', 'cash')").bind(group).run();
  const after = await read("household");
  assert.equal(after.balanceMinor, (await read("person-tim")).balanceMinor);
  assert.deepEqual([after.balanceMinor, after.owes], [7000, "Joyce owes Tim"]);
  // A person's balance is theirs: no `between`.
  assert.equal("between" in (await read("person-tim")), false);
});

test("the Splits page's household balance, read on its own: a first-person settle-up raises what the second owes", async (t) => {
  const app = await openSeededDatabase(t, template);
  const { db } = app;
  const group = "split-group-direct-household";
  await db.batch([
    db.prepare("INSERT INTO split_groups (id, household_id, group_name, currency) VALUES (?, 'household-1', 'Direct household', 'SGD')").bind(group),
    // Tim paid $100 shared half each: Joyce owes Tim $50.
    db.prepare("INSERT INTO split_expenses (id, household_id, split_group_id, expense_date, description, payer_person_id, total_amount_minor, currency) VALUES ('direct-exp', 'household-1', ?, '2026-08-02', 'Dinner', 'person-tim', 10000, 'SGD')").bind(group),
    // The shares stored Joyce first: the balance must not depend on their order.
    db.prepare("INSERT INTO split_expense_shares (id, split_expense_id, person_id, ratio_basis_points, amount_minor, created_at) VALUES ('direct-s1', 'direct-exp', 'person-joyce', 5000, 5000, '2026-08-02 10:00:00'), ('direct-s2', 'direct-exp', 'person-tim', 5000, 5000, '2026-08-02 10:00:01')")
  ]);
  const household = async () => {
    const response = await app.api("/api/splits-page?view=household&month=2026-08");
    assert.equal(response.status, 200);
    return response.payload.splitsPage.groups.find((candidate) => candidate.id === group);
  };
  const before = await household();
  assert.deepEqual([before.balanceMinor, before.summaryText], [5000, "Joyce owes Tim $50.00"]);

  // Tim (the first person) pays Joyce $20: Joyce now owes Tim $70. The old
  // household reading took every settle-up off the balance ($30 here).
  await db.prepare("INSERT INTO split_settlements (id, household_id, split_group_id, from_person_id, to_person_id, settlement_date, amount_minor, currency, payment_method) VALUES ('direct-settle-1', 'household-1', ?, 'person-tim', 'person-joyce', '2026-08-03', 2000, 'SGD', 'cash')").bind(group).run();
  const afterTimPays = await household();
  assert.deepEqual([afterTimPays.balanceMinor, afterTimPays.summaryText], [7000, "Joyce owes Tim $70.00"]);

  // Joyce pays Tim $70: settled.
  await db.prepare("INSERT INTO split_settlements (id, household_id, split_group_id, from_person_id, to_person_id, settlement_date, amount_minor, currency, payment_method) VALUES ('direct-settle-2', 'household-1', ?, 'person-joyce', 'person-tim', '2026-08-04', 7000, 'SGD', 'cash')").bind(group).run();
  const settled = await household();
  assert.deepEqual([settled.balanceMinor, settled.summaryText], [0, "Settled up"]);
});
