// "Not in any bank file" through the real Worker and a real local D1: the
// check names the Apple Pay tap its own statement did not list beside the
// bank's row of the same purchase on another card; "Move to {account}" merges
// it into that row (category, note, split go with it, the tap is removed) and
// Undo puts both back exactly; anything the check would not name is refused
// and changes nothing.
import assert from "node:assert/strict";
import test from "node:test";

import { assertSameDatabase, createSeededTemplate, dumpDatabase, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { insertEntry } from "./support/ledger-checkup-seed.mjs";
import { seedUnlistedTap } from "./support/unlisted-entry-seed.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

async function unlistedFinding(workspace, entryId) {
  const { status, payload } = await workspace.api("/api/ledger-checkup");
  assert.equal(status, 200);
  return payload.findings.find((item) => item.id === `unlisted_entry:${entryId}`) ?? null;
}

test("Move to the bank row's card carries the category, note and split, removes the tap, and Undo puts both back", async (t) => {
  const workspace = await openSeededDatabase(t, template);
  const { db } = workspace;
  const seeded = await seedUnlistedTap(db);
  const found = await unlistedFinding(workspace, seeded.tapId);
  assert.ok(found, "the check names the tap");
  assert.equal(found.tier, "note");
  assert.equal(found.summary.startsWith("Test One Card's statement has $60.17 at SABAI SABAI on "), true, found.summary);
  assert.deepEqual(found.unlisted, { entryId: seeded.tapId, description: "Sabai Sabai", date: `${seeded.month}-10`, bankEntryId: seeded.bankId, bankAccountName: "Test One Card" });
  assert.match(found.evidence[0].label, /^Apple Pay, on Test Lady's Card · Food & Drinks · split with Joyce$/);

  const tapBefore = (await rows(db, "SELECT * FROM transactions WHERE id = ?", seeded.tapId))[0];
  const bankBefore = (await rows(db, "SELECT category_id, note FROM transactions WHERE id = ?", seeded.bankId))[0];

  const moved = await workspace.api("/api/ledger-checkup/move-entry", { entryId: seeded.tapId, bankEntryId: seeded.bankId });
  assert.equal(moved.status, 200, JSON.stringify(moved.payload));
  assert.equal(moved.payload.accountName, "Test One Card");
  assert.match(moved.payload.moveId, /^move-/);
  assert.equal((await rows(db, "SELECT id FROM transactions WHERE id = ?", seeded.tapId)).length, 0, "the tap is removed");
  const bankAfter = (await rows(db, "SELECT category_id, note, bank_certification_status FROM transactions WHERE id = ?", seeded.bankId))[0];
  assert.deepEqual(bankAfter, { category_id: seeded.food, note: "Lunch with Joyce", bank_certification_status: "statement_certified" });
  assert.equal((await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", seeded.splitId))[0].linked_transaction_id, seeded.bankId);
  const [audit] = await rows(db, "SELECT action, detail FROM audit_events WHERE entity_id = ? AND action = 'entry_moved_to_bank_row'", seeded.tapId);
  assert.match(audit.detail, /^Moved Sabai Sabai from Test Lady's Card to Test One Card's row SABAI SABAI/);
  assert.equal(await unlistedFinding(workspace, seeded.tapId), null, "the check no longer names it");

  const undone = await workspace.api("/api/ledger-checkup/undo-move-entry", { moveId: moved.payload.moveId });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.deepEqual((await rows(db, "SELECT * FROM transactions WHERE id = ?", seeded.tapId))[0], tapBefore, "the tap is back exactly");
  assert.deepEqual((await rows(db, "SELECT category_id, note FROM transactions WHERE id = ?", seeded.bankId))[0], bankBefore);
  assert.equal((await rows(db, "SELECT linked_transaction_id FROM split_expenses WHERE id = ?", seeded.splitId))[0].linked_transaction_id, seeded.tapId);
  assert.ok(await unlistedFinding(workspace, seeded.tapId), "the check names it again");

  const again = await workspace.api("/api/ledger-checkup/undo-move-entry", { moveId: moved.payload.moveId });
  assert.equal(again.status, 409, "an Undo runs once");
});

test("a move the check would not offer is refused and changes nothing", async (t) => {
  const workspace = await openSeededDatabase(t, template);
  const { db } = workspace;
  const seeded = await seedUnlistedTap(db);
  // Another open tap of the same amount near the bank row's day: the row is no longer clear.
  await insertEntry(db, { account: seeded.bankCard, date: `${seeded.month}-12`, amountMinor: 6_017, description: "Sabai Sabai", externalReference: "shortcut:tap-other" });
  // The first request files the seeded split into its open batch (the app's own upkeep).
  await workspace.api("/api/ledger-checkup");
  const before = await dumpDatabase(db);
  const contested = await workspace.api("/api/ledger-checkup/move-entry", { entryId: seeded.tapId, bankEntryId: seeded.bankId });
  assert.equal(contested.status, 409);
  assert.equal(contested.payload.error, "This entry has changed since the check. Check again.");
  assertSameDatabase(await dumpDatabase(db), before);

  for (const body of [
    { entryId: seeded.tapId, bankEntryId: "txn-not-there" },
    { entryId: seeded.bankId, bankEntryId: seeded.tapId },
    { entryId: "bad id;", bankEntryId: seeded.bankId },
    {}
  ]) {
    const refused = await workspace.api("/api/ledger-checkup/move-entry", body);
    assert.equal(refused.status, 409, JSON.stringify(body));
  }
  assertSameDatabase(await dumpDatabase(db), before);
});
