// Deleting an entry that is also in Splits (owner decision, 2026-12-02): the
// Entries delete dialog asks "Remove it from Splits too?". It reads the
// linked split first (POST /api/entries/linked-split: group, the payer's
// share and whether a settlement holds it), then deletes with or without
// `withLinkedSplit`. A settled split is never removed with its entry: the
// read says so, and the delete refuses `withLinkedSplit` as a whole.
// Runs against a real local D1 (Miniflare) seeded with the demo household.
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSameDatabase,
  createEntry,
  createSeededTemplate,
  dumpDatabase,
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

const DATE = "2026-05-16";

async function linkedEntry(api, { description, splitGroupId = "split-group-okaeri", splitBasisPoints } = {}) {
  const entryId = await createEntry(api, { date: DATE, description, amountMinor: 6_000 });
  const split = await api("/api/splits/expenses/from-entry", { entryId, splitGroupId, ...(splitBasisPoints ? { splitBasisPoints } : {}) });
  assert.equal(split.status, 200, JSON.stringify(split.payload));
  return { entryId, splitExpenseId: split.payload.splitExpenseId };
}

test("the linked split read names the group, the payer's share and that it is open", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const even = await linkedEntry(api, { description: "Okaeri groceries" });
  const uneven = await linkedEntry(api, { description: "Okaeri lamp", splitBasisPoints: 7000 });
  const loose = await linkedEntry(api, { description: "Hawker dinner", splitGroupId: null });

  const evenRead = await api("/api/entries/linked-split", { entryId: even.entryId });
  assert.equal(evenRead.status, 200, JSON.stringify(evenRead.payload));
  assert.deepEqual(evenRead.payload.linkedSplit, { splitExpenseId: even.splitExpenseId, groupName: "Okaeri", payerShareBasisPoints: 5000, settled: false });

  const unevenRead = await api("/api/entries/linked-split", { entryId: uneven.entryId });
  assert.deepEqual(unevenRead.payload.linkedSplit, { splitExpenseId: uneven.splitExpenseId, groupName: "Okaeri", payerShareBasisPoints: 7000, settled: false });

  // No group: no group name (the page words it without one).
  const looseRead = await api("/api/entries/linked-split", { entryId: loose.entryId });
  assert.deepEqual(looseRead.payload.linkedSplit, { splitExpenseId: loose.splitExpenseId, groupName: null, payerShareBasisPoints: 5000, settled: false });
});

test("an entry with no split reads as none, and an unknown entry is refused", async (t) => {
  const { api } = await openSeededDatabase(t, template);
  const entryId = await createEntry(api, { date: DATE, description: "Just mine", amountMinor: 1_000 });
  const plain = await api("/api/entries/linked-split", { entryId });
  assert.equal(plain.status, 200);
  assert.equal(plain.payload.linkedSplit, null);

  const missing = await api("/api/entries/linked-split", { entryId: "txn-does-not-exist" });
  assert.equal(missing.status, 404);
  assert.equal(missing.payload.ok, false);
  const empty = await api("/api/entries/linked-split", {});
  assert.equal(empty.status, 400);
});

test("Remove from both: the entry and its split go in one delete", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId } = await linkedEntry(api, { description: "Remove both" });

  const removed = await api("/api/entries/delete", { entryId, withLinkedSplit: true });
  assert.equal(removed.status, 200, JSON.stringify(removed.payload));
  assert.equal(removed.payload.splitRemoved, true);
  assert.deepEqual(await rows(db, "SELECT id FROM transactions WHERE id = ?", entryId), []);
  const [split] = await rows(db, "SELECT deleted_at IS NOT NULL AS archived FROM split_expenses WHERE id = ?", splitExpenseId);
  assert.equal(split.archived, 1);
  assert.deepEqual(await rows(db, "SELECT record_kind, action, group_name FROM split_activity_history WHERE record_id = ?", splitExpenseId), [
    { record_kind: "expense", action: "deleted", group_name: "Okaeri" }
  ]);
});

test("Keep it in Splits: the entry goes and the split stays, no longer linked", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId } = await linkedEntry(api, { description: "Keep split" });

  const removed = await api("/api/entries/delete", { entryId });
  assert.equal(removed.status, 200, JSON.stringify(removed.payload));
  assert.equal(removed.payload.splitRemoved, undefined);
  assert.deepEqual(await rows(db, "SELECT deleted_at, linked_transaction_id, total_amount_minor FROM split_expenses WHERE id = ?", splitExpenseId), [
    { deleted_at: null, linked_transaction_id: null, total_amount_minor: 6_000 }
  ]);
});

test("a settled split reads as settled, and deleting its entry with it is refused and writes nothing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId } = await linkedEntry(api, { description: "Settled split", splitGroupId: null });
  const checkpoint = await api("/api/splits/checkpoints/create", { viewerPersonId: "person-tim", date: "2026-05-20", currency: "SGD" });
  assert.equal(checkpoint.status, 200, JSON.stringify(checkpoint.payload));

  const read = await api("/api/entries/linked-split", { entryId });
  assert.deepEqual(read.payload.linkedSplit, { splitExpenseId, groupName: null, payerShareBasisPoints: 5000, settled: true });

  const before = await dumpDatabase(db);
  const refused = await api("/api/entries/delete", { entryId, withLinkedSplit: true });
  assert.equal(refused.status, 409, JSON.stringify(refused.payload));
  assert.equal(refused.payload.ok, false);
  assert.equal(refused.payload.code, "split_settlement_locked");
  assert.equal(refused.payload.checkpointId, checkpoint.payload.checkpointId);
  assertSameDatabase(await dumpDatabase(db), before);

  // Keeping it in Splits still deletes the entry; the settled split is untouched.
  const kept = await api("/api/entries/delete", { entryId });
  assert.equal(kept.status, 200, JSON.stringify(kept.payload));
  assert.deepEqual(await rows(db, "SELECT deleted_at, linked_transaction_id FROM split_expenses WHERE id = ?", splitExpenseId), [{ deleted_at: null, linked_transaction_id: null }]);
});

test("a split in a settled group batch reads as settled too", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId } = await linkedEntry(api, { description: "Group settled" });
  const [split] = await rows(db, "SELECT split_batch_id FROM split_expenses WHERE linked_transaction_id = ?", entryId);
  await db.prepare("UPDATE split_batches SET closed_on = ? WHERE id = ?").bind("2026-05-20", split.split_batch_id).run();

  const read = await api("/api/entries/linked-split", { entryId });
  assert.equal(read.payload.linkedSplit.settled, true);
  const refused = await api("/api/entries/delete", { entryId, withLinkedSplit: true });
  assert.equal(refused.status, 409);
});
