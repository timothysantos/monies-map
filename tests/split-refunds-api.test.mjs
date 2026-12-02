// Split refunds through the real Worker and a real local D1 seeded with the
// demo household (DOMAIN.md "Split Refund"). A refund of a shared purchase is
// money in; "Things to check" on Splits (GET /api/splits/usually-shared,
// `refunds`) names it with the purchase it refunds, and Add to Splits
// (POST /api/splits/expenses/add-refund) puts it on Splits as a credit with
// the purchase's own shares, in ONE all-or-nothing batch with an audit event.
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSameDatabase,
  createEntry,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows,
  snapshotTotals
} from "./support/d1-workspace.mjs";
import { recalculateMonthlySnapshots } from "../src/domain/app-repository-snapshots.ts";
import { todayInAppTimeZone } from "../src/lib/app-calendar.ts";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const GROUP = "split-group-baby-river";
const AIRLINE = "SINGAPORE AIRLINES 6181234567";

function daysAgo(days) {
  const date = new Date(`${todayInAppTimeZone()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

// Tim booked flights 40 days ago, split half each in Baby River; the airline
// refunded the cancelled flight and the seat 10 and 5 days ago.
async function seed(api, { purchaseMinor = 120_000, refunds = [80_000, 6_000], refundDescription = "SINGAPORE AIRLINES REFUND", groupId = GROUP } = {}) {
  await api("/api/ask/habits/setting", { enabled: false });
  const purchaseEntryId = await createEntry(api, { date: daysAgo(40), description: AIRLINE, amountMinor: purchaseMinor, categoryName: "Travel" });
  const added = await api("/api/splits/expenses/from-entry", { entryId: purchaseEntryId, splitGroupId: groupId });
  assert.equal(added.status, 200, JSON.stringify(added.payload));
  const refundIds = [];
  for (const [index, amountMinor] of refunds.entries()) {
    refundIds.push(await createEntry(api, {
      date: daysAgo(10 - index * 5),
      description: refundDescription,
      amountMinor,
      entryType: "income",
      categoryName: "Travel"
    }));
  }
  return { purchaseEntryId, purchaseSplitId: added.payload.splitExpenseId, refundIds };
}

async function sharesOf(db, splitExpenseId) {
  return rows(db, `
    SELECT people.display_name AS name, split_expense_shares.ratio_basis_points AS ratio, split_expense_shares.amount_minor AS amount
    FROM split_expense_shares INNER JOIN people ON people.id = split_expense_shares.person_id
    WHERE split_expense_id = ? ORDER BY people.display_name
  `, splitExpenseId);
}

// What Joyce owes Tim in the group, from the stored shares (payer's partner's
// share counts towards the payer).
async function joyceOwesTim(db) {
  const [row] = await rows(db, `
    SELECT COALESCE(SUM(CASE
      WHEN payer.display_name = 'Tim' AND people.display_name = 'Joyce' THEN split_expense_shares.amount_minor
      WHEN payer.display_name = 'Joyce' AND people.display_name = 'Tim' THEN -split_expense_shares.amount_minor
      ELSE 0 END), 0) AS owed
    FROM split_expenses
    INNER JOIN people AS payer ON payer.id = split_expenses.payer_person_id
    INNER JOIN split_expense_shares ON split_expense_shares.split_expense_id = split_expenses.id
    INNER JOIN people ON people.id = split_expense_shares.person_id
    WHERE split_expenses.split_group_id = ? AND split_expenses.deleted_at IS NULL
  `, GROUP);
  return row.owed;
}

test("Things to check names each refund with the split purchase it refunds, and writes nothing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { purchaseSplitId, refundIds } = await seed(api);
  await api("/api/splits/usually-shared");
  const before = await dumpDatabase(db);
  const { status, payload } = await api("/api/splits/usually-shared");
  assertSameDatabase(await dumpDatabase(db), before);

  assert.equal(status, 200, JSON.stringify(payload));
  const mine = payload.refunds.filter((refund) => refundIds.includes(refund.refundEntryId));
  assert.deepEqual(mine.map((refund) => [refund.refundEntryId, refund.refundAmountMinor, refund.purchaseSplitExpenseId]), [
    [refundIds[1], 6_000, purchaseSplitId],
    [refundIds[0], 80_000, purchaseSplitId]
  ]);
  assert.equal(mine[0].purchaseDescription, AIRLINE);
  assert.equal(mine[0].purchaseDate, daysAgo(40));
  assert.equal(mine[0].purchaseTotalMinor, 120_000);
  assert.equal(mine[0].groupId, GROUP);
  assert.equal(mine[0].groupName, "Baby River");
  assert.equal(mine[0].firstBasisPoints, 5000);
  assert.equal(mine[0].currency, "SGD");
});

test("Add to Splits credits the refund with the purchase's shares, so Joyce gets her half back; the entry is untouched", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { purchaseSplitId, refundIds } = await seed(api);
  const owedBefore = await joyceOwesTim(db);
  const entryBefore = await rows(db, "SELECT * FROM transactions WHERE id = ?", refundIds[0]);
  const auditBefore = (await rows(db, "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'split_refund_added'"))[0].n;

  const { status, payload } = await api("/api/splits/expenses/add-refund", { entryId: refundIds[0], splitExpenseId: purchaseSplitId });
  assert.equal(status, 200, JSON.stringify(payload));
  assert.equal(payload.refundsSplitExpenseId, purchaseSplitId);
  assert.equal(payload.totalAmountMinor, -80_000);
  assert.deepEqual(payload.undoSplitExpenseIds, [payload.splitExpenseId]);

  const [split] = await rows(db, `
    SELECT split_expenses.total_amount_minor, split_expenses.refunds_split_expense_id, split_expenses.linked_transaction_id,
      split_expenses.split_group_id, payer.display_name AS payer, categories.name AS category
    FROM split_expenses
    INNER JOIN people AS payer ON payer.id = split_expenses.payer_person_id
    LEFT JOIN categories ON categories.id = split_expenses.category_id
    WHERE split_expenses.id = ?
  `, payload.splitExpenseId);
  assert.deepEqual(split, {
    total_amount_minor: -80_000,
    refunds_split_expense_id: purchaseSplitId,
    linked_transaction_id: refundIds[0],
    split_group_id: GROUP,
    payer: "Tim",
    category: "Travel"
  });
  assert.deepEqual(await sharesOf(db, payload.splitExpenseId), [
    { name: "Joyce", ratio: 5000, amount: -40_000 },
    { name: "Tim", ratio: 5000, amount: -40_000 }
  ]);
  // Joyce owed Tim her 60,000 half of the flights; the refund gives her 40,000 back.
  assert.equal(await joyceOwesTim(db), owedBefore - 40_000);
  assert.deepEqual(await rows(db, "SELECT * FROM transactions WHERE id = ?", refundIds[0]), entryBefore);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'split_refund_added'"))[0].n, auditBefore + 1);

  // On the entry, each person's part of the money in reads as a plain amount,
  // which is what every person view counts (person-entry-amount.ts).
  const month = daysAgo(10).slice(0, 7);
  const entriesPage = await api(`/api/entries-page?view=household&month=${month}`);
  const refundEntry = entriesPage.payload.monthPage.entries.find((entry) => entry.id === refundIds[0]);
  assert.deepEqual(refundEntry.linkedSplitShares.map((share) => share.amountMinor), [40_000, 40_000]);

  // On Splits, Joyce gets her 40,000 back and Tim owes it back.
  const [joyce] = await rows(db, "SELECT id FROM people WHERE display_name = 'Joyce'");
  const [tim] = await rows(db, "SELECT id FROM people WHERE display_name = 'Tim'");
  for (const [personId, label, tone] of [[joyce.id, "you get back", "in"], [tim.id, "you owe back", "short"]]) {
    const page = await api(`/api/splits-page?view=${personId}&month=${month}`);
    const row = page.payload.splitsPage.activity.find((item) => item.id === payload.splitExpenseId);
    assert.ok(row, `the refund is on ${label}'s Splits`);
    assert.equal(row.totalAmountMinor, -80_000);
    assert.equal(row.viewerAmountMinor, 40_000);
    assert.equal(row.viewerDirectionLabel, label);
    assert.equal(row.viewerTone, tone);
    assert.deepEqual(row.refundOf, { splitExpenseId: purchaseSplitId, description: AIRLINE, date: daysAgo(40) });
  }

  const stored = await snapshotTotals(db, month);
  await recalculateMonthlySnapshots(db, month);
  assert.deepEqual(stored, await snapshotTotals(db, month), "stored month totals are stale");

  // A refund already on Splits is not named again; the seat refund still is.
  const after = await api("/api/splits/usually-shared");
  const named = after.payload.refunds.map((refund) => refund.refundEntryId);
  assert.equal(named.includes(refundIds[0]), false);
  assert.equal(named.includes(refundIds[1]), true);

  // Undo takes the credit off again.
  const undone = await api("/api/splits/expenses/remove-added", { splitExpenseIds: payload.undoSplitExpenseIds });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.equal(await joyceOwesTim(db), owedBefore);
});

test("an uneven purchase gives an uneven refund in the same proportion", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await api("/api/ask/habits/setting", { enabled: false });
  const purchaseEntryId = await createEntry(api, { date: daysAgo(20), description: "IKEA Tampines", amountMinor: 10_000, categoryName: "Home" });
  // Tim (the first person) 70%.
  const added = await api("/api/splits/expenses/from-entry", { entryId: purchaseEntryId, splitGroupId: GROUP, splitBasisPoints: 7000 });
  assert.equal(added.status, 200, JSON.stringify(added.payload));
  const refundId = await createEntry(api, { date: daysAgo(5), description: "IKEA TAMPINES REFUND", amountMinor: 3_000, entryType: "income", categoryName: "Home" });

  const { status, payload } = await api("/api/splits/expenses/add-refund", { entryId: refundId, splitExpenseId: added.payload.splitExpenseId });
  assert.equal(status, 200, JSON.stringify(payload));
  assert.deepEqual(await sharesOf(db, payload.splitExpenseId), [
    { name: "Joyce", ratio: 3000, amount: -900 },
    { name: "Tim", ratio: 7000, amount: -2_100 }
  ]);
});

test("a refund from a different shop is not named", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const { refundIds } = await seed(api, { refundDescription: "SCOOT TIGERAIR REFUND" });
  const { payload } = await api("/api/splits/usually-shared");
  assert.equal(payload.refunds.some((refund) => refundIds.includes(refund.refundEntryId)), false);
});

test("a refund before the purchase, or larger than it, is not named", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  await api("/api/ask/habits/setting", { enabled: false });
  const purchaseEntryId = await createEntry(api, { date: daysAgo(20), description: "Courts Tampines", amountMinor: 5_000, categoryName: "Home" });
  const added = await api("/api/splits/expenses/from-entry", { entryId: purchaseEntryId, splitGroupId: GROUP });
  assert.equal(added.status, 200, JSON.stringify(added.payload));
  const before = await createEntry(api, { date: daysAgo(25), description: "COURTS TAMPINES CR", amountMinor: 1_000, entryType: "income", categoryName: "Home" });
  const larger = await createEntry(api, { date: daysAgo(5), description: "COURTS TAMPINES CR", amountMinor: 5_001, entryType: "income", categoryName: "Home" });
  const { payload } = await api("/api/splits/usually-shared");
  const named = payload.refunds.map((refund) => refund.refundEntryId);
  assert.equal(named.includes(before), false);
  assert.equal(named.includes(larger), false);
});

test("a refund larger than what is left of the purchase is refused and changes nothing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { purchaseSplitId, refundIds } = await seed(api, { purchaseMinor: 82_000, refunds: [80_000, 6_000] });
  const first = await api("/api/splits/expenses/add-refund", { entryId: refundIds[0], splitExpenseId: purchaseSplitId });
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  // 82,000 less the 80,000 already refunded leaves 2,000: the 6,000 seat refund is too large.
  const named = (await api("/api/splits/usually-shared")).payload.refunds.map((refund) => refund.refundEntryId);
  assert.equal(named.includes(refundIds[1]), false);

  const before = await dumpDatabase(db);
  const refused = await api("/api/splits/expenses/add-refund", { entryId: refundIds[1], splitExpenseId: purchaseSplitId });
  assert.equal(refused.status, 400);
  assert.equal(refused.payload.error, "This refund is more than what is left of the purchase it refunds on Splits.");
  assertSameDatabase(await dumpDatabase(db), before);
});

test("an expense, a refund already on Splits, or a refund of another refund is refused and changes nothing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { purchaseEntryId, purchaseSplitId, refundIds } = await seed(api);
  const first = await api("/api/splits/expenses/add-refund", { entryId: refundIds[0], splitExpenseId: purchaseSplitId });
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  const before = await dumpDatabase(db);
  for (const [body, error] of [
    [{ entryId: purchaseEntryId, splitExpenseId: purchaseSplitId }, "Only money in, such as a refund, can be added to Splits as a refund."],
    [{ entryId: refundIds[0], splitExpenseId: purchaseSplitId }, "This entry is already linked to a split expense."],
    [{ entryId: refundIds[1], splitExpenseId: first.payload.splitExpenseId }, "Choose the purchase itself, not another refund of it."],
    [{ entryId: refundIds[1], splitExpenseId: "split-expense-missing" }, "The purchase this refunds is no longer on Splits."]
  ]) {
    const refused = await api("/api/splits/expenses/add-refund", body);
    assert.equal(refused.status, 400, JSON.stringify(refused.payload));
    assert.equal(refused.payload.error, error);
  }
  assertSameDatabase(await dumpDatabase(db), before);
});

test("a refund after a settle-up goes in the group's open batch and leaves the settled one as it was", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  // A group of its own, so Joyce's 60,000 settles it to zero.
  const group = await api("/api/splits/groups/create", { name: "Flights", currency: "SGD", expenseSource: "mixed" });
  assert.equal(group.status, 200, JSON.stringify(group.payload));
  const { purchaseSplitId, refundIds } = await seed(api, { groupId: group.payload.groupId });
  const settled = await api("/api/splits/settlements/create", {
    groupId: group.payload.groupId,
    date: daysAgo(20),
    fromPersonName: "Joyce",
    toPersonName: "Tim",
    amountMinor: 60_000,
    currency: "SGD",
    paymentMethod: "bank",
    paymentStatus: "recorded"
  });
  assert.equal(settled.status, 200, JSON.stringify(settled.payload));
  const [purchaseBatch] = await rows(db, "SELECT split_batches.id, split_batches.closed_on FROM split_expenses INNER JOIN split_batches ON split_batches.id = split_expenses.split_batch_id WHERE split_expenses.id = ?", purchaseSplitId);
  assert.ok(purchaseBatch.closed_on, "the settle-up closed the purchase's batch");
  const closedBefore = await rows(db, "SELECT * FROM split_batches WHERE id = ?", purchaseBatch.id);
  const purchaseBefore = await rows(db, "SELECT * FROM split_expenses WHERE id = ?", purchaseSplitId);

  const { status, payload } = await api("/api/splits/expenses/add-refund", { entryId: refundIds[0], splitExpenseId: purchaseSplitId });
  assert.equal(status, 200, JSON.stringify(payload));
  const [refundBatch] = await rows(db, "SELECT split_batches.id, split_batches.closed_on FROM split_expenses INNER JOIN split_batches ON split_batches.id = split_expenses.split_batch_id WHERE split_expenses.id = ?", payload.splitExpenseId);
  assert.notEqual(refundBatch.id, purchaseBatch.id);
  assert.equal(refundBatch.closed_on, null);
  assert.deepEqual(await rows(db, "SELECT * FROM split_batches WHERE id = ?", purchaseBatch.id), closedBefore);
  assert.deepEqual(await rows(db, "SELECT * FROM split_expenses WHERE id = ?", purchaseSplitId), purchaseBefore);
});

for (const [label, pattern] of [
  ["the refund's split row", /INSERT INTO split_expenses \(/],
  ["its shares", /INSERT INTO split_expense_shares/],
  ["the audit event", /INSERT INTO audit_events/]
]) {
  test(`a failure writing ${label} leaves everything as it was`, async (t) => {
    const { db, api } = await openSeededDatabase(t, template);
    const { purchaseSplitId, refundIds } = await seed(api);
    const before = await dumpDatabase(db);
    const faulty = failingStatement(db, pattern);
    const result = await api("/api/splits/expenses/add-refund", { entryId: refundIds[0], splitExpenseId: purchaseSplitId }, { database: faulty.db });
    assert.equal(faulty.state.fired, true);
    assert.notEqual(result.status, 200);
    assertSameDatabase(await dumpDatabase(db), before);
  });
}
